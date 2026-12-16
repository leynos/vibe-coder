/**
 * @file Tests for the domain placeholder-honesty guard.
 *
 * The guard protects the pure domain seam from three failure modes that a
 * types-only review tends to miss: permissive placeholder types that let
 * downstream code compile against a lie, unmarked or malformed placeholders
 * that quietly survive into production, and imports that drag a third-party
 * runtime package into `domain/model` or `domain/ports`.
 */

import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  findDomainPlaceholderViolations,
  formatViolation,
  getDomainSourceFiles,
  main,
  PLACEHOLDER_BUDGET,
} from "../scripts/check-domain-placeholders";
import type { SourceFileInput } from "../scripts/import-boundaries";

/**
 * Build a source-file fixture rooted anywhere in the guarded domain subtree.
 *
 * @param sourceText - Source text for the fixture.
 * @param path - Repository-relative path; defaults to the model placeholders file.
 * @returns A {@link SourceFileInput} fixture.
 *
 * @example
 * ```ts
 * buildFile("export type RunState = unknown;");
 * // { path: "src/domain/model/placeholders.ts", sourceText: "export type RunState = unknown;" }
 * ```
 */
function buildFile(sourceText: string, path = "src/domain/model/placeholders.ts"): SourceFileInput {
  return { path, sourceText };
}

/**
 * Return the guard messages produced for one fixture file.
 *
 * @param sourceText - Source text for the fixture.
 * @param budget - Marker budget; defaults to the checked-in budget.
 * @param path - Repository-relative path; defaults to the model placeholders file.
 * @returns The violation messages in report order.
 *
 * @example
 * ```ts
 * messagesFor("export type RunState = unknown;", 0);
 * // ["declares a type using \"unknown\" ..."]
 * ```
 */
function messagesFor(
  sourceText: string,
  budget = PLACEHOLDER_BUDGET,
  path = "src/domain/model/placeholders.ts",
): readonly string[] {
  return findDomainPlaceholderViolations([buildFile(sourceText, path)], budget).map(
    (violation) => violation.message,
  );
}

describe("findDomainPlaceholderViolations — permissive types", () => {
  it("rejects an unknown type alias", () => {
    const messages = messagesFor("export type RunState = unknown;", 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('"unknown"');
  });

  it("rejects an any type alias", () => {
    const messages = messagesFor("export type RunSummary = any;", 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('"any"');
  });

  it("rejects a bare Record<string, unknown>", () => {
    const messages = messagesFor("export type TelemetryEvent = Record<string, unknown>;", 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('"unknown"');
  });

  it("rejects an unknown nested inside an otherwise valid alias", () => {
    const messages = messagesFor(
      "export type Snapshot = { readonly state: readonly unknown[] };",
      0,
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('"unknown"');
  });

  it("accepts an opaque placeholder with a string-literal brand", () => {
    expect(
      messagesFor(
        '/** @placeholder:1.3.1 Opaque on purpose. */\nexport type RunState = {\n  readonly __placeholder: "RunState@1.3.1";\n};\n',
        1,
      ),
    ).toHaveLength(0);
  });
});

describe("findDomainPlaceholderViolations — marker honesty", () => {
  it("rejects a marker without a dotted task id", () => {
    const messages = messagesFor("/** @placeholder:soon */\nexport type RunState = {};", 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("@placeholder");
  });

  it("rejects a bare @placeholder word", () => {
    const messages = messagesFor("/** @placeholder */\nexport type RunState = {};", 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("@placeholder");
  });

  it("rejects a marker count below the checked-in budget", () => {
    const messages = messagesFor(
      '/** @placeholder:1.3.1 */\nexport type RunState = { readonly __placeholder: "RunState@1.3.1" };\n',
      2,
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("budget");
    expect(messages[0]).toContain("2");
  });

  it("rejects a marker count above the checked-in budget", () => {
    const messages = messagesFor(
      [
        '/** @placeholder:1.3.1 */\nexport type RunState = { readonly __placeholder: "RunState@1.3.1" };',
        '/** @placeholder:1.3.1 */\nexport type RunSummary = { readonly __placeholder: "RunSummary@1.3.1" };',
      ].join("\n"),
      0,
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("budget");
  });

  it("counts markers across every guarded file", () => {
    const violations = findDomainPlaceholderViolations(
      [
        buildFile("/** @placeholder:1.3.1 */\nexport type RunState = {};"),
        buildFile("/** @placeholder:1.3.1 */\nexport type RunSummary = {};"),
      ],
      2,
    );

    expect(violations).toHaveLength(0);
  });

  const malformedTrailing = [
    ["a trailing word", "@placeholder:1.3.1abc"],
    ["a trailing hyphen", "@placeholder:1.3.1-foo"],
    ["a trailing full stop", "@placeholder:1.3."],
    ["a trailing underscore", "@placeholder:1.3.1_x"],
  ] as const;

  for (const [description, marker] of malformedTrailing) {
    it(`rejects a marker followed by ${description}`, () => {
      const messages = messagesFor(`/** ${marker} */\nexport type RunState = {};`, 0);

      // Without an end boundary the pattern would match the numeric prefix and
      // count the malformed marker as valid, so the count assertion alone would
      // hide the defect.
      expect(messages.some((message) => message.includes("@placeholder"))).toBe(true);
    });
  }
});

describe("findDomainPlaceholderViolations — import hygiene", () => {
  it("rejects a third-party type import", () => {
    const messages = messagesFor('import type { RandomGenerator } from "pure-rand";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("pure-rand");
  });

  it("rejects a node builtin import", () => {
    const messages = messagesFor('import type { PathLike } from "node:fs";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("node:fs");
  });

  it("rejects a value import even from the domain", () => {
    const messages = messagesFor('import { runId } from "@domain/model/branded";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("type-only");
  });

  it("rejects an import-type expression", () => {
    const messages = messagesFor('export type External = typeof import("pure-rand");', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("pure-rand");
  });

  it("rejects a default value import even when named bindings are type-only", () => {
    const messages = messagesFor(
      'import Default, { type Foo } from "@domain/model/placeholders";',
      0,
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("type-only");
  });

  it("accepts an inline type-only default import", () => {
    expect(
      messagesFor('import type Default, { Foo } from "@domain/model/placeholders";', 0),
    ).toHaveLength(0);
  });

  it("rejects a value re-export", () => {
    const messages = messagesFor('export { runId } from "./branded";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("type-only");
  });

  it("rejects an inline type-specifier import, which still emits a runtime import", () => {
    const messages = messagesFor('import { type Seed } from "./branded";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("type-only");
  });

  it("rejects an inline type-specifier re-export", () => {
    const messages = messagesFor('export { type Seed } from "./branded";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("type-only");
  });

  it("rejects a type-only import-equals require of a third-party package", () => {
    const messages = messagesFor('import type TS = require("typescript");', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("typescript");
  });

  it("accepts a type-only import-equals of a domain module", () => {
    expect(messagesFor('import type B = require("./branded");', 0)).toHaveLength(0);
  });

  it("rejects a runtime import() call", () => {
    const messages = messagesFor('export const load = () => import("./branded");', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("runtime loader");
  });

  it("rejects a computed runtime import() call", () => {
    const messages = messagesFor("export const load = (p: string) => import(p);", 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("runtime loader");
  });

  it("rejects a runtime require() call, which Bun serves inside ESM", () => {
    const messages = messagesFor('export const d = require("pure-rand");', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("pure-rand");
  });

  it("rejects an import.meta.require() call", () => {
    const messages = messagesFor('export const d = import.meta.require("pure-rand");', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("pure-rand");
  });

  it("rejects a domain alias that traverses out of src/domain", () => {
    const messages = messagesFor(
      'import type { X } from "@domain/../../scripts/import-boundaries";',
      0,
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("outside src/domain");
  });

  it("rejects a relative import that escapes src/domain", () => {
    const messages = messagesFor('import type { X } from "../../scripts/x";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("outside src/domain");
  });

  it("rejects an empty named import, which verbatimModuleSyntax keeps at runtime", () => {
    const messages = messagesFor('import {} from "./branded";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("type-only");
  });

  it("rejects an empty named re-export", () => {
    const messages = messagesFor('export {} from "./branded";', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("type-only");
  });

  it("accepts type-only imports from the domain alias and relative paths", () => {
    expect(
      messagesFor(
        [
          'import type { RunId } from "@domain/model/branded";',
          'import type { RunState } from "../model/placeholders";',
          "export type { RunId, RunState };",
        ].join("\n"),
        0,
      ),
    ).toHaveLength(0);
  });
});

describe("findDomainPlaceholderViolations — scope", () => {
  it("ignores files outside the guarded domain subtree", () => {
    expect(
      messagesFor(
        'import { db } from "dexie";\nexport type Model = unknown;',
        0,
        "src/app/app.tsx",
      ),
    ).toHaveLength(0);
  });

  it("parses guarded .tsx files with the TSX grammar so JSX does not hide imports", () => {
    const messages = messagesFor(
      'import type { X } from "pure-rand";\nexport const C = () => <div />;\n',
      0,
      "src/domain/model/view.tsx",
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("pure-rand");
  });

  it("guards the ports subtree as well as the model subtree", () => {
    const messages = messagesFor(
      'import type { Whatever } from "valibot";',
      0,
      "src/domain/ports/clock.ts",
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("valibot");
  });
});

describe("formatViolation", () => {
  it("renders file, line and column before the message", () => {
    expect(
      formatViolation({
        path: "src/domain/model/placeholders.ts",
        line: 3,
        column: 14,
        message: 'declares a type using "unknown"',
      }),
    ).toBe('src/domain/model/placeholders.ts:3:14 declares a type using "unknown"');
  });
});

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
  it("discovers every TypeScript source extension, not only .ts", () => {
    const root = mkdtempSync(join(tmpdir(), "domain-guard-"));
    try {
      for (const name of ["a.ts", "b.tsx", "c.mts", "d.cts"]) {
        mkdirSync(join(root, "src/domain/model"), { recursive: true });
        writeFileSync(join(root, "src/domain/model", name), "export type X = string;\n");
      }
      mkdirSync(join(root, "src/app"), { recursive: true });
      writeFileSync(join(root, "src/app/outside.ts"), "export type X = string;\n");

      const discovered = getDomainSourceFiles(root)
        .map((file) => file.path)
        .sort();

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

describe("PLACEHOLDER_BUDGET", () => {
  it("is a non-negative integer", () => {
    expect(Number.isInteger(PLACEHOLDER_BUDGET)).toBe(true);
    expect(PLACEHOLDER_BUDGET).toBeGreaterThanOrEqual(0);
  });
});
