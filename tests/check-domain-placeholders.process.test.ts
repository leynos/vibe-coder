/**
 * @file Process-level behavioural tests for the domain placeholder CLI.
 *
 * The unit tests call `main` in-process. These run the real script as a child
 * process against a temporary fixture tree, so the entry point, exit codes, and
 * stderr diagnostics are exercised end to end.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { PLACEHOLDER_BUDGET } from "../scripts/check-domain-placeholders";
import { SCRIPT_TIMEOUT_MS, type ScriptResult } from "./support/script-result";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const SCRIPT = path.join(REPO_ROOT, "scripts/check-domain-placeholders.ts");

let fixtureRoot = "";

/** Create an empty temporary project tree for one test. */
beforeEach(() => {
  fixtureRoot = mkdtempSync(path.join(tmpdir(), "vibe-domain-guard-"));
});

/** Remove the temporary project tree. */
afterEach(() => {
  rmSync(fixtureRoot, { recursive: true, force: true });
});

/**
 * Write a guarded source file into the fixture tree.
 *
 * @param relativePath - Path under the fixture root, such as `src/domain/model/x.ts`.
 * @param sourceText - File contents.
 *
 * @example
 * ```ts
 * writeFixture("src/domain/model/x.ts", "export type X = unknown;");
 * ```
 */
function writeFixture(relativePath: string, sourceText: string): void {
  const full = path.join(fixtureRoot, relativePath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, sourceText);
}

/**
 * Run the CLI in the fixture tree.
 *
 * @returns The captured exit code and output streams.
 *
 * @example
 * ```ts
 * runCli().exitCode; // 1 when the fixture has a violation
 * ```
 */
function runCli(): ScriptResult {
  const result = Bun.spawnSync([process.execPath, SCRIPT], {
    cwd: fixtureRoot,
    env: { ...process.env },
  });

  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

describe("check-domain-placeholders CLI", () => {
  it(
    "exits 0 and reports the scan when the guarded tree is clean",
    () => {
      // One marker per line, matching the checked-in budget exactly.
      const markers = Array.from(
        { length: PLACEHOLDER_BUDGET },
        (_unused, index) =>
          `/** @placeholder:1.${index + 1}.1 */\nexport type P${index} = { readonly __placeholder: "P${index}@1.${index + 1}.1" };\n`,
      ).join("");
      writeFixture("src/domain/model/ok.ts", markers);

      const result = runCli();

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("check-domain-placeholders: files=1");
    },
    SCRIPT_TIMEOUT_MS,
  );

  it(
    "exits 1 and names the file when a guarded file uses unknown",
    () => {
      writeFixture("src/domain/model/leak.ts", "export type RunState = unknown;\n");

      const result = runCli();

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("src/domain/model/leak.ts");
      expect(result.stderr).toContain('"unknown"');
    },
    SCRIPT_TIMEOUT_MS,
  );

  it(
    "exits 1 when a placeholder marker drifts from the budget",
    () => {
      writeFixture(
        "src/domain/model/ok.ts",
        '/** @placeholder:1.3.1 */\nexport type RunState = { readonly __placeholder: "RunState@1.3.1" };\n',
      );

      const result = runCli();

      // The checked-in budget is six, so a single marker is a deliberate
      // mismatch the CLI must report.
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("does not match the checked-in budget");
    },
    SCRIPT_TIMEOUT_MS,
  );
});
