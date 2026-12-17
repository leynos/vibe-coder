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

import { PLACEHOLDER_BUDGET } from "../scripts/check-domain-placeholders";
import { findDomainPlaceholderViolations } from "../scripts/domain-placeholder-rules";
import type { SourceFileInput } from "../scripts/import-boundaries";
import { formatViolation } from "../scripts/placeholder-violation";
import { importHygieneRejections } from "./import-hygiene-rejections";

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
  // Each case is a distinct way a permissive alias can hide, all with the same
  // assertion shape: one violation naming the offending keyword.
  const permissiveCases = [
    ["an unknown type alias", "export type RunState = unknown;", '"unknown"'],
    ["an any type alias", "export type RunSummary = any;", '"any"'],
    [
      "a bare Record<string, unknown>",
      "export type TelemetryEvent = Record<string, unknown>;",
      '"unknown"',
    ],
    [
      "an unknown nested inside an otherwise valid alias",
      "export type Snapshot = { readonly state: readonly unknown[] };",
      '"unknown"',
    ],
  ] as const;

  for (const [description, sourceText, expected] of permissiveCases) {
    it(`rejects ${description}`, () => {
      const messages = messagesFor(sourceText, 0);

      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(expected);
    });
  }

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
  // Each rejection has the same shape: one violation whose message names the
  // offending package, or reports a non-type-only import.
  const rejectionCases = importHygieneRejections;

  for (const [description, sourceText, expected] of rejectionCases) {
    it(`rejects ${description}`, () => {
      const messages = messagesFor(sourceText, 0);

      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(expected);
    });
  }

  const acceptanceCases = [
    [
      "an inline type-only default import",
      'import type Default, { Foo } from "@domain/model/placeholders";',
    ],
    ["a type-only import-equals of a domain module", 'import type B = require("./branded");'],
    [
      "type-only imports from the domain alias and relative paths",
      [
        'import type { RunId } from "@domain/model/branded";',
        'import type { RunState } from "../model/placeholders";',
        "export type { RunId, RunState };",
      ].join("\n"),
    ],
  ] as const;

  for (const [description, sourceText] of acceptanceCases) {
    it(`accepts ${description}`, () => {
      expect(messagesFor(sourceText, 0)).toHaveLength(0);
    });
  }

  const destructuringCases = [
    [
      "a plain require destructuring key",
      'const { require: load } = import.meta;\nexport const d = load("dexie");',
    ],
    [
      "a quoted require destructuring key",
      'const { "require": load } = import.meta;\nexport const d = load("dexie");',
    ],
    [
      "a computed require destructuring key",
      'const { ["require"]: load } = import.meta;\nexport const d = load("dexie");',
    ],
  ] as const;

  for (const [description, sourceText] of destructuringCases) {
    it(`rejects ${description}`, () => {
      const messages = messagesFor(sourceText, 0);

      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('runtime loader "require"');
    });
  }

  // Known limitation, pinned deliberately: the rule is syntactic and does not
  // follow an aliased receiver. If this ever starts reporting, the guard has
  // gained type information and this entry should move to the rejection table.
  const knownLimitationCases = [
    [
      "a require reached through an aliased global receiver",
      'const g = globalThis; export const d = g["require"]("dexie");',
    ],
  ] as const;

  for (const [description, sourceText] of knownLimitationCases) {
    it(`does not detect ${description}, which needs type information`, () => {
      expect(messagesFor(sourceText, 0)).toHaveLength(0);
    });
  }

  const nonAcquisitionCases = [
    ["a type member named require", "export type Requirement = { readonly require: boolean };"],
    [
      "new.target, which is not a module loader",
      "class A { constructor() { if (new.target === A) { throw new Error('x'); } } }",
    ],
    ["an ordinary value read named require", "export const r = rules.require;"],
    ["a property key named require", "const rules = { require: (v: boolean) => v };"],
  ] as const;

  for (const [description, sourceText] of nonAcquisitionCases) {
    it(`accepts ${description}, which loads nothing`, () => {
      expect(messagesFor(sourceText, 0)).toHaveLength(0);
    });
  }

  it("accepts an ordinary method that happens to be named require", () => {
    const messages = messagesFor(
      "const rules = { require: (v: boolean) => v };\nexport const d = rules.require(true);",
      0,
    );

    expect(messages).toHaveLength(0);
  });

  it("rejects an import.meta.require() call", () => {
    const messages = messagesFor('export const d = import.meta.require("pure-rand");', 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('runtime loader "require"');
  });

  it("rejects a domain alias that traverses out of src/domain", () => {
    const messages = messagesFor(
      'import type { X } from "@domain/../../scripts/import-boundaries";',
      0,
    );

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("outside src/domain");
  });

  it("accepts a valid relative import even with a backslash path", () => {
    // The path is normalized for resolution, so a Windows-style separator
    // must not turn an in-domain import into a false violation.
    const messages = messagesFor(
      'import type { X } from "./model";',
      0,
      String.raw`src\domain\ports\x.ts`,
    );

    expect(messages).toHaveLength(0);
  });

  it("rejects an escaping relative import even with a backslash path", () => {
    const messages = messagesFor(
      'import type { X } from "../../scripts/x";',
      0,
      String.raw`src\domain\ports\x.ts`,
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

describe("PLACEHOLDER_BUDGET", () => {
  it("is a non-negative integer", () => {
    expect(Number.isInteger(PLACEHOLDER_BUDGET)).toBe(true);
    expect(PLACEHOLDER_BUDGET).toBeGreaterThanOrEqual(0);
  });
});
