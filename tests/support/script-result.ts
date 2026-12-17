/** @file Result shape returned by tests that spawn a repository script. */

/**
 * Captured outcome of a spawned script.
 *
 * Tests assert on the exit code and on the diagnostics the script wrote, so
 * both streams are decoded to text as soon as the process exits.
 */
export type ScriptResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

/**
 * Headroom for tests that spawn a `bun` child process.
 *
 * Bun's default 5 s timeout is tight when the whole suite runs in parallel and
 * the host is busy; a cold start alone can approach it. The scripts themselves
 * finish well under a second, so the longer bound only absorbs scheduling
 * delay.
 */
export const SCRIPT_TIMEOUT_MS = 30_000;
