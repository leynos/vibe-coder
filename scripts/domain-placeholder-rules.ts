/**
 * @file Marker and type rules for the domain placeholder-honesty guard.
 *
 * Kept separate from the CLI so that the rules can be unit-tested without
 * touching the filesystem. Every rule is AST-based: `unknown` in a comment or a
 * string must never trip the guard. Import hygiene lives in
 * `./domain-import-hygiene` and is composed by `findDomainPlaceholderViolations`.
 *
 * @example
 * ```ts
 * const violations = findDomainPlaceholderViolations([{ path: "src/domain/model/x.ts", sourceText }], 0);
 * ```
 */

import ts from "typescript";

import { findImportHygieneViolations } from "./domain-import-hygiene";
import { getScriptKind } from "./import-boundary-paths";
import type { DomainPlaceholderViolation } from "./placeholder-violation";
import type { SourceFileInput } from "./import-boundaries";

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

    // A `.tsx` file needs the TSX grammar; under the TS grammar JSX produces
    // recovery errors and the recovered AST can hide what the rules inspect.
    // Normalize separators once, so a backslash path cannot defeat the
    // containment check that resolves relative imports.
    const normalizedFile: SourceFileInput = {
      path: file.path.split("\\").join("/"),
      sourceText: file.sourceText,
    };

    const source = ts.createSourceFile(
      normalizedFile.path,
      file.sourceText,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(file.path),
    );

    // Report against the path the caller supplied, not the normalized copy,
    // so a diagnostic always names the file it came from.
    violations.push(
      ...findMarkerViolations(normalizedFile, source, (count) => {
        markerCount += count;
      }).map((violation) => renamePath(violation, file.path)),
      ...findForbiddenTypeViolations(normalizedFile, source).map((violation) =>
        renamePath(violation, file.path),
      ),
      // Import hygiene is a separate rule group; see ./domain-import-hygiene.
      ...findImportHygieneViolations(normalizedFile, source).map((violation) =>
        renamePath(violation, file.path),
      ),
    );
  }

  if (markerCount !== budget) {
    violations.push({
      path: GUARDED_ROOTS[0],
      line: 1,
      column: 1,
      message: `placeholder marker count ${markerCount} does not match the checked-in budget ${budget}; update PLACEHOLDER_BUDGET deliberately`,
    });
  }

  return dedupeViolations(violations);
}

/**
 * Drop findings reported twice at the same location with the same message.
 *
 * Overlapping rules (a meta-property and the access that wraps it, for example)
 * can legitimately reach the same node twice; the report should still name it
 * once.
 *
 * @example
 * ```ts
 * dedupeViolations([v, v]); // [v]
 * ```
 */
function dedupeViolations(
  violations: ReadonlyArray<DomainPlaceholderViolation>,
): DomainPlaceholderViolation[] {
  const seen = new Set<string>();
  return violations.filter((violation) => {
    const key = `${violation.path}:${violation.line}:${violation.column}:${violation.message}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/**
 * Re-point a violation at the path the caller supplied.
 *
 * The rules run against a separator-normalized copy; a diagnostic must still
 * name the original file.
 *
 * @param violation - Finding from a rule run on the normalized copy.
 * @param path - The caller's original repository-relative path.
 * @returns A new finding carrying the original path.
 *
 * @example
 * ```ts
 * renamePath(violation, String.raw`src\domain\x.ts`).path; // "src\domain\x.ts"
 * ```
 */
function renamePath(
  violation: DomainPlaceholderViolation,
  path: string,
): DomainPlaceholderViolation {
  return { ...violation, path };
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
    const start = match.index;
    validRanges.push([start, start + match[0].length]);
  }

  recordCount(validRanges.length);

  let cursor = 0;
  for (;;) {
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
