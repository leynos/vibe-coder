/**
 * @file Shared finding type for the domain seam guards.
 *
 * The marker, type, and import rules each live in their own module but report
 * the same shape, so the type lives here to keep the rule modules independent.
 *
 * @example
 * ```ts
 * const finding: DomainPlaceholderViolation = {
 *   path: "src/domain/model/placeholders.ts",
 *   line: 30,
 *   column: 14,
 *   message: 'declares a type using "unknown"',
 * };
 * ```
 */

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
