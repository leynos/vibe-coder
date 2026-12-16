/**
 * @file Import-hygiene rules for the domain seam guard.
 *
 * A guarded file may only depend on types from inside `src/domain`. Every route
 * a dependency can take is checked here — static import and export
 * declarations, import-type expressions, runtime `import()` calls, and
 * `import x = require(...)` — because each one is a separate AST shape and a
 * rule that closes one gap leaves the others open.
 *
 * The rules are deliberately strict about what counts as "type-only":
 * `verbatimModuleSyntax` preserves several forms that look erased but still emit
 * a runtime `import {} from "..."`. Only the statement-level `import type` /
 * `export type` forms are accepted; an inline `type` on individual specifiers
 * is not, because it still emits an empty runtime import.
 *
 * @example
 * ```ts
 * const violations = findImportHygieneViolations(
 *   { path: "src/domain/ports/clock.ts", sourceText },
 *   sourceFile,
 * );
 * ```
 */

import { posix } from "node:path";

import ts from "typescript";

import type { SourceFileInput } from "./import-boundaries";
import type { DomainPlaceholderViolation } from "./placeholder-violation";

/**
 * Report imports and re-exports that break the domain seam.
 *
 * @param file - Source file being inspected.
 * @param source - Parsed source file used for line/column lookup.
 * @returns One violation per offending import expression.
 *
 * @example
 * ```ts
 * // export type X = typeof import("pure-rand");            -> violation
 * // export type X = typeof import("@domain/model/b");      -> accepted
 * // export const load = () => import("./branded");         -> violation
 * ```
 */
export function findImportHygieneViolations(
  file: SourceFileInput,
  source: ts.SourceFile,
): DomainPlaceholderViolation[] {
  const violations: DomainPlaceholderViolation[] = [];

  const record = (node: ts.Node, importPath: string, isTypeOnly: boolean): void => {
    const message = describeImportViolation(file.path, importPath, isTypeOnly);
    if (message !== null) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push({ path: file.path, line: line + 1, column: character + 1, message });
    }
  };

  const recordDirect = (node: ts.Node, message: string): void => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    violations.push({ path: file.path, line: line + 1, column: character + 1, message });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (specifier && ts.isStringLiteral(specifier)) {
        record(node, specifier.text, isTypeOnlyStatement(node));
      }
    }

    if (ts.isImportTypeNode(node)) {
      const literal = node.argument;
      if (ts.isLiteralTypeNode(literal) && ts.isStringLiteral(literal.literal)) {
        record(node, literal.literal.text, true);
      }
    }

    // `import type X = require("x")` is a type-only dependency that no other
    // branch sees.
    if (ts.isImportEqualsDeclaration(node)) {
      const reference = node.moduleReference;
      if (ts.isExternalModuleReference(reference) && reference.expression) {
        const expression = reference.expression;
        if (ts.isStringLiteral(expression)) {
          record(node, expression.text, node.isTypeOnly);
        }
      }
    }

    // A runtime `import()` is always a value import, and a computed argument
    // cannot be checked, so both are rejected outright. `require` is checked
    // too: Bun serves it inside ES modules, so ESM syntax alone does not
    // exclude that route.
    if (ts.isCallExpression(node) && isRuntimeLoader(node.expression)) {
      const [argument] = node.arguments;
      const importPath =
        argument && ts.isStringLiteralLike(argument) ? argument.text : "a computed specifier";
      recordDirect(
        node,
        `uses a runtime loader for "${importPath}"; guarded domain files must use type-only static imports`,
      );
    }

    ts.forEachChild(node, visit);
  };

  visit(source);
  return violations;
}

/**
 * Return true when an import or export clause carries only types.
 *
 * @example
 * ```ts
 * // import type { A } from "./x";        -> true
 * // import { type A } from "./x";        -> false  (emits `import {} from "x"`)
 * // import {} from "./x";                -> false
 * // export type { A } from "./x";        -> true
 * // export { type A } from "./x";        -> false
 * ```
 */
function isTypeOnlyStatement(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isImportDeclaration(node)) {
    return isTypeOnlyImport(node);
  }

  // Only `export type { ... }` is erased. `export { type A } from "x"` and
  // `export {} from "x"` both leave a runtime export behind.
  return node.isTypeOnly;
}

/**
 * Return true when an import declaration binds types only.
 *
 * @example
 * ```ts
 * // import type { A } from "./x";           -> true
 * // import Default, { type A } from "./x";  -> false
 * // import "./side-effect";                 -> false
 * ```
 */
function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (clause === undefined) {
    // A side-effect import (`import "x";`) carries no bindings and is a value import.
    return false;
  }

  // Only the statement-level modifier erases the import under
  // `verbatimModuleSyntax`; an inline `type` on named bindings still emits.
  return clause.isTypeOnly;
}

/**
 * Describe why one import specifier violates the seam, or `null` when it is fine.
 *
 * @example
 * ```ts
 * describeImportViolation("src/domain/ports/clock.ts", "pure-rand", true);
 * // 'imports third-party package "pure-rand"; ...'
 * ```
 */
function describeImportViolation(
  sourcePath: string,
  importPath: string,
  isTypeOnly: boolean,
): string | null {
  if (!isTypeOnly) {
    return `uses a value import of "${importPath}"; guarded domain files must use type-only imports ("import type" / "export type")`;
  }

  const outsideDomain = `imports "${importPath}" outside src/domain; domain ports and model must not reach into another layer`;

  if (importPath.startsWith("@domain/") || importPath === "@domain") {
    // The alias maps onto `src/domain`, but the captured part may still
    // traverse out (`@domain/../../scripts/x`), so the same containment check
    // applies as for a relative import.
    const remainder = importPath === "@domain" ? "" : importPath.slice("@domain/".length);
    return isInsideDomain(posix.normalize(posix.join("src/domain", remainder)))
      ? null
      : outsideDomain;
  }

  if (importPath.startsWith(".")) {
    return isInsideDomain(posix.normalize(posix.join(posix.dirname(sourcePath), importPath)))
      ? null
      : outsideDomain;
  }

  return `imports third-party package "${importPath}"; domain model and port files must not import runtime packages`;
}

/**
 * Return true for the callees that load a module at runtime.
 *
 * The `require` property is only a loader on a receiver that owns one:
 * `import.meta`, `module`, or the global object. Matching the bare property
 * name would reject an ordinary `rules.require(value)` call, and ignoring the
 * receiver would open a bypass. Parenthesised callees are unwrapped first,
 * because `(require)("x")` is the same call.
 *
 * @example
 * ```ts
 * // import("./x")                    -> true
 * // require("./x")                   -> true
 * // import.meta.require("./x")       -> true
 * // import.meta["require"]("./x")    -> true
 * // module.require("./x")            -> true
 * // rules.require(true)              -> false
 * // (require)("./x")                 -> true  (parentheses unwrapped)
 * ```
 */
function isRuntimeLoader(expression: ts.Expression): boolean {
  if (expression.kind === ts.SyntaxKind.ImportKeyword) {
    return true;
  }

  if (ts.isParenthesizedExpression(expression)) {
    return isRuntimeLoader(expression.expression);
  }

  if (ts.isIdentifier(expression)) {
    return expression.text === "require";
  }

  if (ts.isPropertyAccessExpression(expression)) {
    return isRequireOnLoaderReceiver(expression.expression, expression.name.text);
  }

  // `import.meta["require"](...)` is the same loader as the dotted form.
  if (ts.isElementAccessExpression(expression)) {
    const key = expression.argumentExpression;
    return (
      ts.isStringLiteralLike(key) && isRequireOnLoaderReceiver(expression.expression, key.text)
    );
  }

  return false;
}

/** Names of the receivers that own a module-loading `require`. */
const LOADER_RECEIVER_NAMES = new Set(["import.meta", "module", "globalThis", "global"]);

/**
 * Return true when `receiver.<name>` names a module loader.
 *
 * @example
 * ```ts
 * // isRequireOnLoaderReceiver(import.meta, "require") -> true
 * // isRequireOnLoaderReceiver(module, "require")      -> true
 * // isRequireOnLoaderReceiver(rules, "require")       -> false
 * // isRequireOnLoaderReceiver(import.meta, "resolve") -> false
 * ```
 */
function isRequireOnLoaderReceiver(receiver: ts.Expression, name: string): boolean {
  return name === "require" && LOADER_RECEIVER_NAMES.has(expressionText(receiver));
}

/**
 * Return the dotted name of a simple property-access chain, or the empty string.
 *
 * @example
 * ```ts
 * // expressionText(import.meta)              -> "import.meta"
 * // expressionText((import.meta))            -> "import.meta"
 * // expressionText(module)                   -> "module"
 * // expressionText(getRules())               -> ""
 * ```
 */
function expressionText(expression: ts.Expression): string {
  // `(import.meta).require(…)` is the same receiver as the bare form.
  if (ts.isParenthesizedExpression(expression)) {
    return expressionText(expression.expression);
  }

  if (ts.isIdentifier(expression)) {
    return expression.text;
  }

  // `import.meta` is a MetaProperty node, not a property-access chain.
  if (ts.isMetaProperty(expression)) {
    return `${expression.keywordToken === ts.SyntaxKind.ImportKeyword ? "import" : "new"}.${expression.name.text}`;
  }

  if (ts.isPropertyAccessExpression(expression)) {
    const owner = expressionText(expression.expression);
    return owner === "" ? "" : `${owner}.${expression.name.text}`;
  }

  return "";
}

/**
 * Return true when a repository path is the domain root or lives beneath it.
 *
 * @example
 * ```ts
 * // isInsideDomain("src/domain")                -> true
 * // isInsideDomain("src/domain/ports/x.ts")     -> true
 * // isInsideDomain("src/domainish/x.ts")        -> false
 * // isInsideDomain("scripts/x.ts")              -> false
 * ```
 */
function isInsideDomain(repositoryPath: string): boolean {
  return repositoryPath === "src/domain" || repositoryPath.startsWith("src/domain/");
}
