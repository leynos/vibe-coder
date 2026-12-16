/**
 * @file Pure rules for the domain placeholder-honesty guard.
 *
 * Kept separate from the CLI so that the rules can be unit-tested without
 * touching the filesystem, and so the CLI file stays small. Every rule is
 * AST-based: `unknown` in a comment or a string must never trip the guard.
 *
 * @example
 * ```ts
 * const violations = findDomainPlaceholderViolations([{ path: "src/domain/model/x.ts", sourceText }], 0);
 * ```
 */

import { posix } from "node:path";

import ts from "typescript";

import type { SourceFileInput } from "./import-boundaries";

/**
 * A single guard finding, located at a repository-relative path.
 *
 * @property path - Repository-relative path of the offending file.
 * @property line - 1-based line number of the finding.
 * @property column - 1-based column number of the finding.
 * @property message - Human-readable description of the violated rule.
 */
export interface DomainPlaceholderViolation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

/** Repository-relative roots guarded by this check. */
export const GUARDED_ROOTS = ["src/domain/model", "src/domain/ports"] as const;

/**
 * Marker form required by the guard: `@placeholder:<dotted task id>`.
 *
 * The trailing lookahead is what makes "valid" mean *complete*. Without it the
 * pattern would match the numeric prefix of `@placeholder:1.3.1abc` or
 * `@placeholder:1.3.`, count it as a valid marker, and hide the malformed text
 * from the malformed-marker scan.
 */
const VALID_MARKER = /@placeholder:\d+(?:\.\d+)+(?![\w.-])/g;

/** The prefix that must always be followed by a dotted task id. */
const MARKER_PREFIX = "@placeholder";

/** TypeScript keywords that hide an undefined shape behind a permissive alias. */
const FORBIDDEN_TYPE_KEYWORDS = new Map<ts.SyntaxKind, string>([
  [ts.SyntaxKind.AnyKeyword, '"any"'],
  [ts.SyntaxKind.UnknownKeyword, '"unknown"'],
]);

/**
 * Return true when a repository path falls inside a guarded subtree.
 *
 * @param path - Repository-relative path to test.
 * @returns `true` for `src/domain/model/**` and `src/domain/ports/**`.
 *
 * @example
 * ```ts
 * isGuardedPath("src/domain/ports/clock.ts"); // true
 * isGuardedPath("src/app/app.tsx"); // false
 * ```
 */
export function isGuardedPath(path: string): boolean {
  const normalized = path.split("\\").join("/");
  return GUARDED_ROOTS.some((root) => normalized === root || normalized.startsWith(`${root}/`));
}

/**
 * Find every guard violation in the supplied domain source files.
 *
 * @param files - Source files to inspect. Files outside the guarded subtree are
 *   ignored, so callers may pass a whole repository scan.
 * @param budget - Expected total `@placeholder:` marker count.
 * @returns Violations in file order, then check order, each with a 1-based
 *   line and column.
 *
 * @example
 * ```ts
 * findDomainPlaceholderViolations(
 *   [{ path: "src/domain/model/x.ts", sourceText: "export type X = unknown;" }],
 *   0,
 * );
 * // [{ path: "src/domain/model/x.ts", line: 1, column: 18, message: '...' }]
 * ```
 */
export function findDomainPlaceholderViolations(
  files: ReadonlyArray<SourceFileInput>,
  budget: number,
): ReadonlyArray<DomainPlaceholderViolation> {
  const violations: DomainPlaceholderViolation[] = [];
  let markerCount = 0;

  for (const file of files) {
    if (!isGuardedPath(file.path)) {
      continue;
    }

    const source = ts.createSourceFile(
      file.path,
      file.sourceText,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );

    violations.push(
      ...findMarkerViolations(file, source, (count) => {
        markerCount += count;
      }),
    );
    violations.push(...findForbiddenTypeViolations(file, source));
    violations.push(...findImportHygieneViolations(file, source));
  }

  if (markerCount !== budget) {
    violations.push({
      path: GUARDED_ROOTS[0],
      line: 1,
      column: 1,
      message: `placeholder marker count ${markerCount} does not match the checked-in budget ${budget}; update PLACEHOLDER_BUDGET deliberately`,
    });
  }

  return violations;
}

/**
 * Validate every placeholder occurrence and report the valid marker count.
 *
 * @param file - Source file being inspected.
 * @param source - Parsed source file used for line/column lookup.
 * @param recordCount - Callback receiving the number of valid markers found.
 * @returns One violation per malformed marker occurrence.
 *
 * @example
 * ```ts
 * // "/** @placeholder:1.3.1 *​/" records count 1 and returns no violation.
 * // "/** @placeholder:soon *​/" records count 0 and returns one violation.
 * ```
 */
function findMarkerViolations(
  file: SourceFileInput,
  source: ts.SourceFile,
  recordCount: (count: number) => void,
): DomainPlaceholderViolation[] {
  const violations: DomainPlaceholderViolation[] = [];
  const validRanges: Array<readonly [number, number]> = [];

  for (const match of file.sourceText.matchAll(VALID_MARKER)) {
    const start = match.index ?? 0;
    validRanges.push([start, start + match[0].length]);
  }

  recordCount(validRanges.length);

  let cursor = 0;
  while (true) {
    const index = file.sourceText.indexOf(MARKER_PREFIX, cursor);
    if (index === -1) {
      break;
    }

    cursor = index + MARKER_PREFIX.length;

    // A prefix that begins inside an already-valid marker is the same marker.
    if (validRanges.some(([start, end]) => index >= start && index < end)) {
      continue;
    }

    const { line, character } = source.getLineAndCharacterOfPosition(index);
    violations.push({
      path: file.path,
      line: line + 1,
      column: character + 1,
      message: `malformed placeholder marker; expected "@placeholder:<dotted task id>" such as "@placeholder:1.3.1"`,
    });
  }

  return violations;
}

/**
 * Report each `any` or `unknown` type keyword inside a guarded file.
 *
 * @returns One violation per keyword occurrence.
 *
 * @example
 * ```ts
 * // "export type X = unknown;"                -> one violation
 * // "export type X = { readonly a: string };" -> no violation
 * ```
 */
function findForbiddenTypeViolations(
  file: SourceFileInput,
  source: ts.SourceFile,
): DomainPlaceholderViolation[] {
  const violations: DomainPlaceholderViolation[] = [];

  const visit = (node: ts.Node): void => {
    const label = FORBIDDEN_TYPE_KEYWORDS.get(node.kind);
    if (label !== undefined) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push({
        path: file.path,
        line: line + 1,
        column: character + 1,
        message: `declares a type using ${label}; use an opaque placeholder or a concrete type instead`,
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(source);
  return violations;
}

/**
 * Report imports and re-exports that break the domain seam.
 *
 * A guarded file may only use type-only imports whose specifier is relative
 * (and stays inside `src/domain/`) or rooted at `@domain`. Import-type
 * expressions (`typeof import("x")`) are checked too: they are type-position
 * imports, so they are type-only by construction, but the specifier itself must
 * still be a domain path.
 *
 * @example
 * ```ts
 * // export type X = typeof import("pure-rand");  -> violation
 * // export type X = typeof import("@domain/model/branded"); -> accepted
 * ```
 */
function findImportHygieneViolations(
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

    // A runtime `import()` is always a value import, and a computed argument
    // cannot be checked, so both are rejected outright.
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      const importPath =
        argument && ts.isStringLiteralLike(argument) ? argument.text : "a computed specifier";
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push({
        path: file.path,
        line: line + 1,
        column: character + 1,
        message: `uses a dynamic import of "${importPath}"; guarded domain files must use type-only static imports`,
      });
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
 * // import type { A } from "./x";      -> true
 * // import { type A } from "./x";      -> true  (all named bindings type-only)
 * // import { A } from "./x";           -> false
 * // export type { A } from "./x";      -> true
 * // export { A } from "./x";           -> false
 * ```
 */
function isTypeOnlyStatement(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isImportDeclaration(node)) {
    return isTypeOnlyImport(node);
  }

  if (node.isTypeOnly) {
    return true;
  }

  const clause = node.exportClause;
  if (clause === undefined || !ts.isNamedExports(clause) || clause.elements.length === 0) {
    // An empty `export {} from "x";` is likewise kept at runtime.
    return false;
  }

  return clause.elements.every((element) => element.isTypeOnly);
}

/**
 * Return true when an import declaration binds types only.
 *
 * A default binding (`clause.name`) is a runtime value even when every named
 * binding is type-only, so it has to be checked separately.
 *
 * @example
 * ```ts
 * // import type { Foo } from "./x";        -> true
 * // import Default, { type Foo } from "./x"; -> false
 * // import "./side-effect";                 -> false
 * ```
 */
function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (clause === undefined) {
    // A side-effect import (`import "x";`) carries no bindings and is a value import.
    return false;
  }

  if (clause.isTypeOnly) {
    return true;
  }

  // A default binding is a value binding, regardless of the named bindings.
  if (clause.name !== undefined) {
    return false;
  }

  const bindings = clause.namedBindings;
  if (bindings === undefined) {
    return false;
  }

  // An empty clause is not "all types": `every` would accept it vacuously, but
  // `verbatimModuleSyntax` keeps `import {} from "x";` at runtime.
  if (!ts.isNamedImports(bindings) || bindings.elements.length === 0) {
    return false;
  }

  return bindings.elements.every((element) => element.isTypeOnly);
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

  if (importPath.startsWith("@domain/") || importPath === "@domain") {
    // The alias maps onto `src/domain`, but the captured part may still
    // traverse out (`@domain/../../scripts/x`), so the same containment check
    // applies as for a relative import.
    const remainder = importPath === "@domain" ? "" : importPath.slice("@domain/".length);
    const resolved = posix.normalize(posix.join("src/domain", remainder));
    return isInsideDomain(resolved)
      ? null
      : `imports "${importPath}" outside src/domain; domain ports and model must not reach into another layer`;
  }

  if (importPath.startsWith(".")) {
    const resolved = posix.normalize(posix.join(posix.dirname(sourcePath), importPath));
    return isInsideDomain(resolved)
      ? null
      : `imports "${importPath}" outside src/domain; domain ports and model must not reach into another layer`;
  }

  return `imports third-party package "${importPath}"; domain model and port files must not import runtime packages`;
}

/** Return true when a repository path is the domain root or lives beneath it. */
function isInsideDomain(repositoryPath: string): boolean {
  return repositoryPath === "src/domain" || repositoryPath.startsWith("src/domain/");
}

/**
 * Render one violation in `path:line:column message` form for CLI output.
 *
 * @param violation - Violation to render.
 * @returns The formatted diagnostic string.
 *
 * @example
 * ```ts
 * formatViolation({ path: "src/domain/ports/a.ts", line: 1, column: 2, message: "x" });
 * // "src/domain/ports/a.ts:1:2 x"
 * ```
 */
export function formatViolation(violation: DomainPlaceholderViolation): string {
  return `${violation.path}:${violation.line}:${violation.column} ${violation.message}`;
}
