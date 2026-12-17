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

// The named `posix` export, not the default: the default is the platform path
// module, whose `join` returns backslashes on Windows and would defeat the
// containment check below.
// oxlint-disable-next-line unicorn/import-style -- default export is platform-specific
import { posix } from "node:path";

import ts from "typescript";

import { isLoaderValueReference } from "./domain-runtime-loader";
import type { SourceFileInput } from "./import-boundaries";
import type { DomainPlaceholderViolation } from "./placeholder-violation";

/**
 * A guarded file plus the specifier being checked, grouped so rules take one
 * context value rather than several positional strings.
 */
interface ImportSpecifier {
  /** Repository-relative path of the guarded file. */
  readonly sourcePath: string;
}

/**
 * The module specifier under inspection, as written in the source.
 *
 * @example
 * ```ts
 * moduleSpecifier("pure-rand"); // a ModuleSpecifier value
 * ```
 */
class ModuleSpecifier {
  /**
   * @param value - The raw specifier text, such as `"@domain/model"`.
   */
  constructor(readonly value: string) {}

  /**
   * Return true when this specifier targets the domain by alias or path.
   *
   * @example
   * ```ts
   * moduleSpecifier("@domain/model").startsWith("@domain/"); // true
   * ```
   */
  isAlias(): boolean {
    return this.value.startsWith("@domain/") || this.value === "@domain";
  }

  /**
   * Return true when this is a relative specifier.
   *
   * @example
   * ```ts
   * moduleSpecifier("../model").isRelative(); // true
   * ```
   */
  isRelative(): boolean {
    return this.value.startsWith(".");
  }

  /**
   * Return the part after `@domain/`, or the whole value when unaliased.
   *
   * @example
   * ```ts
   * moduleSpecifier("@domain/model").aliasRemainder(); // "model"
   * ```
   */
  aliasRemainder(): string {
    return this.value === "@domain" ? "" : this.value.slice("@domain/".length);
  }
}

/** Build a {@link ModuleSpecifier}. */
function moduleSpecifier(value: string): ModuleSpecifier {
  return new ModuleSpecifier(value);
}

/** Records a violation for one specifier, classified by type-onlyness. */
type RecordImport = (node: ts.Node, specifier: ModuleSpecifier, isTypeOnly: boolean) => void;

/** Records a violation at a node with a fixed message. */
type RecordDirect = (node: ts.Node, message: string) => void;

/**
 * The two ways a rule reports a finding, grouped so each rule takes one
 * context argument instead of growing its parameter list.
 */
interface Rules {
  /** Report a bad specifier, with its type-only classification. */
  readonly record: RecordImport;
  /** Report a node-level finding with a fixed message. */
  readonly recordDirect: RecordDirect;
}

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

  const record = (node: ts.Node, specifierValue: ModuleSpecifier, isTypeOnly: boolean): void => {
    const message = describeImportViolation(specifier, specifierValue, isTypeOnly);
    if (message !== null) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push({ path: file.path, line: line + 1, column: character + 1, message });
    }
  };

  const recordAt = (position: number, message: string): void => {
    const { line, character } = source.getLineAndCharacterOfPosition(position);
    violations.push({ path: file.path, line: line + 1, column: character + 1, message });
  };

  const recordDirect = (node: ts.Node, message: string): void => {
    recordAt(node.getStart(source), message);
  };

  // Each route is checked by its own small predicate, so adding a route does
  // not deepen this traversal.
  const inspect = (node: ts.Node): void => {
    inspectStaticDeclaration(node, rules);
    inspectImportType(node, rules);
    inspectImportEquals(node, rules);
    inspectLoaderReference(node, rules);
    inspectDynamicImport(node, rules);
  };

  const specifier: ImportSpecifier = { sourcePath: file.path };
  const rules: Rules = { record, recordDirect };

  const visit = (node: ts.Node): void => {
    inspect(node);
    ts.forEachChild(node, visit);
  };

  // Triple-slash directives are stored outside the statement tree, so the
  // traversal above never sees them.
  for (const directive of source.typeReferenceDirectives) {
    recordAt(
      directive.pos,
      `uses a triple-slash types directive for "${directive.fileName}"; guarded domain files must not add external type dependencies`,
    );
  }

  for (const directive of source.referencedFiles) {
    recordAt(
      directive.pos,
      `uses a triple-slash path directive for "${directive.fileName}"; guarded domain files must not reach outside src/domain`,
    );
  }

  visit(source);
  return violations;
}

/** Record a bad static import or re-export with a literal specifier. */
function inspectStaticDeclaration(node: ts.Node, rules: Rules): void {
  const { record } = rules;
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) {
    return;
  }

  const specifier = node.moduleSpecifier;
  if (specifier === undefined || !ts.isStringLiteral(specifier)) {
    return;
  }

  record(node, moduleSpecifier(specifier.text), isTypeOnlyStatement(node));
}

/** Record a bad `typeof import("x")` type expression with a literal specifier. */
function inspectImportType(node: ts.Node, rules: Rules): void {
  const { record } = rules;
  if (!ts.isImportTypeNode(node)) {
    return;
  }

  const literal = node.argument;
  if (ts.isLiteralTypeNode(literal) && ts.isStringLiteral(literal.literal)) {
    record(node, moduleSpecifier(literal.literal.text), true);
  }
}

/** Record a bad `import X = require("x")` declaration. */
function inspectImportEquals(node: ts.Node, rules: Rules): void {
  const { record } = rules;
  if (!ts.isImportEqualsDeclaration(node)) {
    return;
  }

  const reference = node.moduleReference;
  if (!ts.isExternalModuleReference(reference)) {
    return;
  }

  const expression: ts.Expression | undefined = reference.expression;
  // `import X = require()` always carries an expression, but `import X = Y`
  // does not, and the node type does not distinguish them.
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- external reference may lack an expression
  if (expression !== undefined && ts.isStringLiteral(expression)) {
    record(node, moduleSpecifier(expression.text), node.isTypeOnly);
  }
}

/** Record any reference to a runtime loader in a value position. */
function inspectLoaderReference(node: ts.Node, rules: Rules): void {
  const { recordDirect } = rules;
  if (isLoaderValueReference(node)) {
    recordDirect(
      node,
      `references the runtime loader "require"; guarded domain files must use type-only static imports`,
    );
  }
}

/** Record a runtime `import()` call, whose specifier may be computed. */
function inspectDynamicImport(node: ts.Node, rules: Rules): void {
  const { recordDirect } = rules;
  if (!ts.isCallExpression(node) || node.expression.kind !== ts.SyntaxKind.ImportKeyword) {
    return;
  }

  const argument = node.arguments.at(0);
  const importPath =
    argument !== undefined && ts.isStringLiteralLike(argument)
      ? argument.text
      : "a computed specifier";
  recordDirect(
    node,
    `uses a dynamic import of "${importPath}"; guarded domain files must use type-only static imports`,
  );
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
  return clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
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
  specifier: ImportSpecifier,
  importPath: ModuleSpecifier,
  isTypeOnly: boolean,
): string | null {
  if (!isTypeOnly) {
    return `uses a value import of "${importPath.value}"; guarded domain files must use type-only imports ("import type" / "export type")`;
  }

  const outsideDomain = `imports "${importPath.value}" outside src/domain; domain ports and model must not reach into another layer`;

  if (importPath.isAlias()) {
    // The alias maps onto `src/domain`, but the captured part may still
    // traverse out (`@domain/../../scripts/x`), so the same containment check
    // applies as for a relative import.
    const aliasTarget = posix.normalize(posix.join("src/domain", importPath.aliasRemainder()));
    return repoPath(aliasTarget).isInsideDomain() ? null : outsideDomain;
  }

  if (importPath.isRelative()) {
    const resolved = posix.normalize(
      posix.join(posix.dirname(specifier.sourcePath), importPath.value),
    );
    return repoPath(resolved).isInsideDomain() ? null : outsideDomain;
  }

  return `imports third-party package "${importPath.value}"; domain model and port files must not import runtime packages`;
}

/**
 * A normalized repository path that knows whether it is inside the domain.
 *
 * @example
 * ```ts
 * repoPath("src/domain/ports/x.ts").isInsideDomain(); // true
 * repoPath("scripts/x.ts").isInsideDomain();          // false
 * ```
 */
class RepoPath {
  /**
   * @param value - Repository-relative, POSIX-separated path.
   */
  constructor(private readonly value: string) {}

  /**
   * Return true when the path is the domain root or lives beneath it.
   *
   * @returns `true` for `src/domain` and `src/domain/**`.
   */
  isInsideDomain(): boolean {
    return this.value === "src/domain" || this.value.startsWith("src/domain/");
  }
}

/**
 * Build a {@link RepoPath}.
 *
 * @param value - Repository-relative path.
 * @returns A value object wrapping the path.
 *
 * @example
 * ```ts
 * repoPath("src/domain/ports/x.ts").isInsideDomain(); // true
 * ```
 */
function repoPath(value: string): RepoPath {
  return new RepoPath(value);
}
