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

import { isDirectCallee, isLoaderAcquisition, isRuntimeLoader } from "./domain-runtime-loader";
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

    // A loader is only a loader where it is called. Letting one be acquired
    // as a value (`const load = import.meta.require;`) would move the load
    // somewhere this rule cannot see. The check is scoped to initializer
    // positions rather than excluding shapes one by one: a property key, a
    // type member, or an ordinary `rules.require` read is a declaration or a
    // read, not an acquisition.
    if (isLoaderAcquisition(node)) {
      recordDirect(
        node,
        "acquires a runtime loader as a value; guarded domain files must use type-only static imports",
      );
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

  // Triple-slash directives are stored outside the statement tree, so the
  // traversal above never sees them.
  for (const directive of source.typeReferenceDirectives) {
    recordDirect(
      { ...source, getStart: () => directive.pos } as unknown as ts.Node,
      `uses a triple-slash types directive for "${directive.fileName}"; guarded domain files must not add external type dependencies`,
    );
  }

  for (const directive of source.referencedFiles) {
    recordDirect(
      { ...source, getStart: () => directive.pos } as unknown as ts.Node,
      `uses a triple-slash path directive for "${directive.fileName}"; guarded domain files must not reach outside src/domain`,
    );
  }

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
