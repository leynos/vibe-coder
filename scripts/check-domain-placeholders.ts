#!/usr/bin/env bun
/**
 * @file CLI for the domain placeholder-honesty guard.
 *
 * The rules live in `./domain-placeholder-rules`; this file only finds the
 * guarded source files, runs the rules, and turns the result into an exit code.
 *
 * Use it to catch three failures before they reach review:
 *
 * 1. A permissive placeholder (`unknown`, `any`) that downstream code could
 *    compile against before the real aggregate exists.
 * 2. A malformed `@placeholder:` marker, or a marker count that drifted from
 *    the checked-in budget.
 * 3. A third-party package or value import crossing into `domain/model` or
 *    `domain/ports`.
 *
 * @example
 * ```sh
 * bun run scripts/check-domain-placeholders.ts   # exit 1 on any violation
 * ```
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { findDomainPlaceholderViolations } from "./domain-placeholder-rules";
import type { SourceFileInput } from "./import-boundaries";
import { type DomainPlaceholderViolation, formatViolation } from "./placeholder-violation";

export { findDomainPlaceholderViolations } from "./domain-placeholder-rules";
export { type DomainPlaceholderViolation, formatViolation } from "./placeholder-violation";

/**
 * Number of `@placeholder:` markers the guarded subtree is allowed to contain.
 *
 * Every downstream task drives this number towards zero, and adding or removing
 * a placeholder forces a conscious edit here rather than a silent drift.
 */
export const PLACEHOLDER_BUDGET = 6;

/**
 * Files scanned by the real CLI entry point.
 *
 * Every TypeScript source extension is covered: a `.tsx`/`.mts`/`.cts` file
 * under a guarded root must not escape the rules.
 */
const GUARDED_GLOB = "src/domain/{model,ports}/**/*.{ts,tsx,mts,cts}";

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

/**
 * Read every guarded domain source file.
 *
 * @param projectRoot - Repository root to scan from.
 * @returns Source files under `src/domain/model` and `src/domain/ports`.
 *
 * @example
 * ```ts
 * getDomainSourceFiles(process.cwd()).length; // number of guarded files
 * ```
 */
export function getDomainSourceFiles(projectRoot: string): SourceFileInput[] {
  // `dot: true` is essential: a hidden file under a guarded root must not be
  // the one place a permissive type can hide.
  const glob = new Bun.Glob(GUARDED_GLOB);
  return Array.from(glob.scanSync({ cwd: projectRoot, dot: true })).map((path) => ({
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

  writeInfo(
    `check-domain-placeholders: files=${sourceFiles.length} violations=${violations.length}`,
  );

  for (const violation of violations) {
    writeError(formatViolation(violation));
  }

  return violations.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exitCode = main();
}
