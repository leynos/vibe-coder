/**
 * @file Tests for the domain placeholder guard CLI.
 *
 * The rule engine has its own suite; this file covers only the command
 * behaviour: exit codes, reporting, and which files the scan discovers.
 */

import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { getDomainSourceFiles, main } from "../scripts/check-domain-placeholders";

/** Build a model-subtree source fixture. */
function buildFile(sourceText: string) {
  return { path: "src/domain/model/placeholders.ts", sourceText };
}

describe("main", () => {
  it("returns 1 and reports each violation when the guard fails", () => {
    const reported: string[] = [];
    const exitCode = main({
      sourceFiles: [buildFile("export type RunState = unknown;")],
      budget: 0,
      writeError: (message) => reported.push(message),
      writeInfo: () => {},
    });

    expect(exitCode).toBe(1);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain("unknown");
  });

  it("returns 0 when the guarded source is clean", () => {
    const exitCode = main({
      sourceFiles: [buildFile('import type { RunId } from "@domain/model/branded";')],
      budget: 0,
      writeError: () => {},
      writeInfo: () => {},
    });

    expect(exitCode).toBe(0);
  });
});

describe("getDomainSourceFiles", () => {
  it("discovers JavaScript source files as well as TypeScript", () => {
    const root = mkdtempSync(path.join(tmpdir(), "domain-guard-js-"));
    try {
      mkdirSync(path.join(root, "src/domain/model"), { recursive: true });
      for (const name of ["a.js", "b.jsx", "c.mjs", "d.cjs"]) {
        writeFileSync(path.join(root, "src/domain/model", name), "export const x = 1;\n");
      }

      const discovered = getDomainSourceFiles(root)
        .map((file) => file.path)
        .toSorted();

      expect(discovered).toEqual([
        "src/domain/model/a.js",
        "src/domain/model/b.jsx",
        "src/domain/model/c.mjs",
        "src/domain/model/d.cjs",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("discovers hidden files and hidden directories", () => {
    const root = mkdtempSync(path.join(tmpdir(), "domain-guard-dot-"));
    try {
      mkdirSync(path.join(root, "src/domain/model/.internal"), { recursive: true });
      writeFileSync(path.join(root, "src/domain/model/.hidden.ts"), "export type X = string;\n");
      writeFileSync(
        path.join(root, "src/domain/model/.internal/nested.ts"),
        "export type X = string;\n",
      );

      const discovered = getDomainSourceFiles(root)
        .map((file) => file.path)
        .toSorted();

      expect(discovered).toEqual([
        "src/domain/model/.hidden.ts",
        "src/domain/model/.internal/nested.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("discovers every TypeScript source extension, not only .ts", () => {
    const root = mkdtempSync(path.join(tmpdir(), "domain-guard-"));
    try {
      for (const name of ["a.ts", "b.tsx", "c.mts", "d.cts"]) {
        mkdirSync(path.join(root, "src/domain/model"), { recursive: true });
        writeFileSync(path.join(root, "src/domain/model", name), "export type X = string;\n");
      }
      mkdirSync(path.join(root, "src/app"), { recursive: true });
      writeFileSync(path.join(root, "src/app/outside.ts"), "export type X = string;\n");

      const discovered = getDomainSourceFiles(root)
        .map((file) => file.path)
        .toSorted();

      expect(discovered).toEqual([
        "src/domain/model/a.ts",
        "src/domain/model/b.tsx",
        "src/domain/model/c.mts",
        "src/domain/model/d.cts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
