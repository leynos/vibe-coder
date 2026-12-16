#!/usr/bin/env bun
/**
 * @file Guard for placeholder honesty and import hygiene in the domain seam.
 *
 * The domain model and ports are a published contract: downstream tasks compile
 * against them before the real aggregates exist. Three failure modes hide there:
 *
 * 1. A permissive placeholder (`unknown`, `any`, bare `Record<string, unknown>`)
 *    lets callers compile against a shape that does not exist yet, so the
 *    eventual real definition breaks them at a distance.
 * 2. A `@placeholder:` marker that is malformed, or whose total count drifts
 *    from a checked-in budget, silently survives into production.
 * 3. A third-party runtime package (or a value import) crossing into
 *    `domain/model` or `domain/ports` defeats the boundary the hexagon exists to
 *    protect.
 *
 * The checks are AST-based so that comments and string literals mentioning
 * `unknown` do not create false positives.
 *
 * @example
 * ```sh
 * bun run scripts/check-domain-placeholders.ts   # exit 1 on any violation
 * ```
 */

import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";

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
const GUARDED_ROOTS = ["src/domain/model", "src/domain/ports"] as const;

/**
 * Number of `@placeholder:` markers the guarded subtree is allowed to contain.
 *
 * Every downstream task drives this number towards zero, and adding or removing
 * a placeholder forces a conscious edit here rather than a silent drift.
 */
export const PLACEHOLDER_BUDGET = 0;

/** Marker form required by the guard: `@placeholder:<dotted task id>`. */
const VALID_MARKER = /@placeholder:\d+(?:\.\d+)+/g;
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
function isGuardedPath(path: string): boolean {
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
 * const violations = findDomainPlaceholderViolations(
 *   [{ path: "src/domain/model/placeholders.ts", sourceText: "export type X = unknown;" }],
 *   0,
 * );
 * // [{ path: "src/domain/model/placeholders.ts", line: 1, column: 18,
 * //    message: 'declares a type using "unknown"; ...' }]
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

    const markerViolations = findMarkerViolations(file, source, (count) => {
      markerCount += count;
    });
    violations.push(...markerViolations);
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
 * Validate every `@placeholder` occurrence and report the valid marker count.
 *
 * @param file - Source file being inspected.
 * @param source - Parsed source file used for line/column lookup.
 * @param recordCount - Callback receiving the number of valid markers found.
 * @returns One violation per malformed marker occurrence.
 *
 * @example
 * ```ts
 * // Internally, "&#64;placeholder:1.3.1" inside a doc comment records one marker.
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

/** Report each `any` or `unknown` type keyword inside a guarded file. */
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
 * (and stays inside `src/domain/`) or rooted at `@domain`.
 */
function findImportHygieneViolations(
  file: SourceFileInput,
  source: ts.SourceFile,
): DomainPlaceholderViolation[] {
  const violations: DomainPlaceholderViolation[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      const importPath = specifier && ts.isStringLiteral(specifier) ? specifier.text : undefined;

      if (importPath !== undefined) {
        const message = describeImportViolation(file.path, importPath, isTypeOnlyStatement(node));
        if (message !== null) {
          violations.push(locate(node, source, file.path, message));
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(source);
  return violations;
}

/** Return true when an import or export clause carries only types. */
function isTypeOnlyStatement(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isImportDeclaration(node)) {
    return isTypeOnlyImport(node);
  }

  if (node.isTypeOnly) {
    return true;
  }

  const clause = node.exportClause;
  return clause !== undefined && ts.isNamedExports(clause)
    ? clause.elements.every((element) => element.isTypeOnly)
    : false;
}

/** Return true when an import declaration binds types only. */
function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (clause === undefined || clause.isTypeOnly) {
    // A side-effect import (`import "x";`) carries no bindings and is a value import.
    return clause !== undefined;
  }

  const bindings = clause.namedBindings;
  if (bindings === undefined) {
    // A default import is a value binding.
    return false;
  }

  return ts.isNamedImports(bindings) && bindings.elements.every((element) => element.isTypeOnly);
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
    return null;
  }

  if (importPath.startsWith(".")) {
    const resolved = posix.normalize(posix.join(posix.dirname(sourcePath), importPath));
    if (resolved === "src/domain" || resolved.startsWith("src/domain/")) {
      return null;
    }
    return `imports "${importPath}" outside src/domain; domain ports and model must not reach into another layer`;
  }

  return `imports third-party package "${importPath}"; domain model and port files must not import runtime packages`;
}

/** Locate a finding at the start of a node. */
function locate(
  node: ts.Node,
  source: ts.SourceFile,
  path: string,
  message: string,
): DomainPlaceholderViolation {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { path, line: line + 1, column: character + 1, message };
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

/**
 * Test seam for the CLI, allowing tests to supply source files and sinks.
 *
 * @property sourceFiles - Pre-loaded files; skips the filesystem scan when set.
 * @property budget - Marker budget; defaults to {@link PLACEHOLDER_BUDGET}.
 * @property projectRoot - Repository root used for scanning.
 * @property writeError - Sink for formatted violations.
 * @property writeInfo - Sink for progress messages.
 */
export interface CheckDomainPlaceholdersDependencies {
  readonly sourceFiles?: ReadonlyArray<SourceFileInput>;
  readonly budget?: number;
  readonly projectRoot?: string;
  readonly writeError?: (message: string) => void;
  readonly writeInfo?: (message: string) => void;
}

const GUARDED_GLOB = "src/domain/{model,ports}/**/*.ts";

/**
 * Scan the guarded subtree for domain source files.
 *
 * @param projectRoot - Repository root to scan from.
 * @returns Source files under `src/domain/model` and `src/domain/ports`.
 *
 * @example
 * ```ts
 * getDomainSourceFiles(process.cwd()).length; // number of guarded files
 * ```
 */
function getDomainSourceFiles(projectRoot: string): SourceFileInput[] {
  const glob = new Bun.Glob(GUARDED_GLOB);
  return Array.from(glob.scanSync({ cwd: projectRoot })).map((path) => ({
    path,
    sourceText: readFileSync(resolve(projectRoot, path), "utf8"),
  }));
}

/**
 * Run the guard and return the intended process exit code.
 *
 * @param dependencies - Optional test seams for sources, budget and output.
 * @returns `1` when any violation is reported, otherwise `0`.
 *
 * @example
 * ```ts
 * main({ sourceFiles: [], budget: 0 }); // 0
 * ```
 */
export function main(dependencies: CheckDomainPlaceholdersDependencies = {}): number {
  const projectRoot = dependencies.projectRoot ?? process.cwd();
  const budget = dependencies.budget ?? PLACEHOLDER_BUDGET;
  const writeError = dependencies.writeError ?? console.error;
  const writeInfo = dependencies.writeInfo ?? console.info;

  const sourceFiles = dependencies.sourceFiles ?? getDomainSourceFiles(projectRoot);
  const violations = findDomainPlaceholderViolations(sourceFiles, budget);

  return report(violations, sourceFiles.length, writeError, writeInfo);
}

/** Write the violations and return the exit code. */
function report(
  violations: ReadonlyArray<DomainPlaceholderViolation>,
  fileCount: number,
  writeError: (message: string) => void,
  writeInfo: (message: string) => void,
): number {
  writeInfo(`check-domain-placeholders: files=${fileCount} violations=${violations.length}`);

  for (const violation of violations) {
    writeError(formatViolation(violation));
  }

  return violations.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = main();
}
