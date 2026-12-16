/**
 * @file Compile-time and runtime contracts for the domain seam values.
 *
 * These tests pin the two properties the ports depend on: a brand cannot be
 * forged from a plain `string`/`number`, and an opaque placeholder cannot be
 * constructed or read. Most assertions are compile-time (`@ts-expect-error`),
 * so `tsc` is part of the contract, not merely the test run.
 */

import { describe, expect, it } from "bun:test";
// The seam types are imported through the barrel, so a missing or broken
// re-export fails this file rather than passing silently.
import type {
  AssetId,
  AudioEvent,
  AudioEventTag,
  Brand,
  DomainEvent,
  IsoTimestamp,
  LoadedAsset,
  MonotonicMillis,
  RandomSourceSnapshot,
  RunId,
  RunState,
  RunSummary,
  Seed,
  StageId,
  SubstreamLabel,
  TelemetryEvent,
  TickIndex,
} from "@domain/model";
import {
  assetId,
  isoTimestamp,
  monotonicMillis,
  runId,
  seed,
  stageId,
  substreamLabel,
  tickIndex,
} from "@domain/model/branded";

/**
 * Widen a branded value back to its underlying primitive.
 *
 * A brand adds only a phantom type, so this is an ordinary, checked widening
 * rather than a cast: if a constructor ever changed the primitive type, the
 * assignment inside would stop compiling.
 *
 * @example
 * ```ts
 * unbrand(runId("run-1")); // "run-1"
 * ```
 */
function unbrand<T, B extends string>(value: Brand<T, B>): T {
  return value;
}

describe("branded primitives", () => {
  // Each constructor is a cast, so the only thing worth asserting is that it
  // returns its input unchanged. The runtime value is compared with the
  // *original* input rather than a second call, and without coercing it: a
  // `String(value)` or `Number(value)` wrapper would hide a constructor that
  // changed the primitive type. Every call is written out rather than driven from a table: a
  // table would call each constructor through a union of function types,
  // which intersects their parameter types and hides a signature change.
  it("runId returns its input unchanged", () => {
    expect<string | number>(unbrand(runId("run-1"))).toBe("run-1");
  });

  it("seed returns a numeric seed unchanged", () => {
    expect<string | number>(unbrand(seed(42))).toBe(42);
  });

  it("seed returns a string seed unchanged, as ADR-005 requires", () => {
    expect<string | number>(unbrand(seed("tiny-dragon"))).toBe("tiny-dragon");
  });

  it("tickIndex returns its input unchanged", () => {
    expect<string | number>(unbrand(tickIndex(7))).toBe(7);
  });

  it("stageId returns its input unchanged", () => {
    expect<string | number>(unbrand(stageId("garage"))).toBe("garage");
  });

  it("assetId returns its input unchanged", () => {
    expect<string | number>(unbrand(assetId("sprite/desk"))).toBe("sprite/desk");
  });

  it("isoTimestamp returns its input unchanged", () => {
    expect<string | number>(unbrand(isoTimestamp("2026-12-16T00:00:00.000Z"))).toBe(
      "2026-12-16T00:00:00.000Z",
    );
  });

  it("monotonicMillis returns its input unchanged", () => {
    expect<string | number>(unbrand(monotonicMillis(1234))).toBe(1234);
  });

  it("substreamLabel returns its input unchanged", () => {
    expect<string | number>(unbrand(substreamLabel("incidents"))).toBe("incidents");
  });

  it("keeps a brand assignable to its underlying primitive", () => {
    const asString: string = runId("run-1");
    const asNumber: number = tickIndex(7);

    expect(asString).toBe("run-1");
    expect(asNumber).toBe(7);
  });

  it("carries the brand through the shared Brand helper", () => {
    const branded: Brand<string, "RunId"> = runId("run-1");
    const underlying: string = branded;

    expect(underlying).toBe("run-1");
  });
});

describe("opaque placeholders", () => {
  it("cannot be constructed from an empty object", () => {
    // @ts-expect-error: RunState is an opaque placeholder, not an empty shape.
    const illegal: RunState = {};

    expect(illegal).toBeDefined();
  });

  it("cannot be constructed even with the correctly spelled marker key", () => {
    const forged = {
      // @ts-expect-error: the marker key is an unexported unique symbol, so an
      // object literal cannot satisfy it however it is spelled.
      __placeholder: "RunState@1.3.1",
    } satisfies RunState;

    expect(forged).toBeDefined();
  });

  it("names no readable field at all", () => {
    // The only key is an unexported `unique symbol`, so `keyof` is not even a
    // string. Nothing a consumer can write can reach a field of a placeholder.
    const noStringKeys: Extract<keyof RunState, string> extends never ? true : false = true;

    expect(noStringKeys).toBe(true);
  });
});

describe("RandomSourceSnapshot", () => {
  it("accepts the ADR-005 identity fields and the four-word state", () => {
    const snapshot: RandomSourceSnapshot = {
      name: "sfc32",
      variant: "bryc-2022",
      version: 1,
      state: [1, 2, 3, 4],
    };

    expect(snapshot.state).toHaveLength(4);
  });

  it("rejects a three-word state", () => {
    const snapshot = {
      name: "sfc32",
      variant: "bryc-2022",
      version: 1,
      // @ts-expect-error: sfc32 keeps exactly four 32-bit words of state.
      state: [1, 2, 3],
    } satisfies RandomSourceSnapshot;

    expect(snapshot).toBeDefined();
  });

  it("rejects a different PRNG name", () => {
    const snapshot = {
      // @ts-expect-error: the accepted PRNG is sfc32 (ADR-005).
      name: "xoshiro128++",
      variant: "bryc-2022",
      version: 1,
      state: [1, 2, 3, 4],
    } satisfies RandomSourceSnapshot;

    expect(snapshot).toBeDefined();
  });
});

describe("AudioEvent", () => {
  it("accepts every tag fixed by the HLD", () => {
    const tags: readonly AudioEventTag[] = [
      "commit",
      "incident",
      "policyCommitted",
      "alignmentWarning",
      "stageUnlocked",
      "powerShortage",
      "endingTriggered",
    ];
    const events: readonly AudioEvent[] = tags.map((tag) => ({ tag }));

    expect(events).toHaveLength(7);
  });

  it("rejects an unknown tag", () => {
    const event = {
      // @ts-expect-error: the discriminant set is closed until 7.2.1 widens it.
      tag: "kaijuArrival",
    } satisfies AudioEvent;

    expect(event).toBeDefined();
  });
});

describe("barrel re-exports", () => {
  it("exposes every seam value from @domain/model", async () => {
    const model = await import("@domain/model");
    const exported = Object.keys(model);

    // The model barrel is type-only, so the runtime namespace is empty; the
    // compile-time imports above are the real assertion.
    expect(exported).toHaveLength(0);
  });
});

/** Accept only a branded run id. */
function acceptRunId(_value: RunId): void {}

/** Accept only a branded seed. */
function acceptSeed(_value: Seed): void {}

/** Accept only a branded tick index. */
function acceptTickIndex(_value: TickIndex): void {}

/** Accept only a branded stage id. */
function acceptStageId(_value: StageId): void {}

/** Accept only a branded asset id. */
function acceptAssetId(_value: AssetId): void {}

/** Accept only a branded ISO timestamp. */
function acceptIsoTimestamp(_value: IsoTimestamp): void {}

/** Accept only a branded monotonic millisecond reading. */
function acceptMonotonicMillis(_value: MonotonicMillis): void {}

/** Accept only a branded substream label. */
function acceptSubstreamLabel(_value: SubstreamLabel): void {}

/** Accept only an opaque placeholder aggregate, grouped to keep arity low. */
function acceptPlaceholders(values: {
  readonly run: RunState;
  readonly summary: RunSummary;
  readonly event: DomainEvent;
  readonly telemetry: TelemetryEvent;
  readonly asset: LoadedAsset;
}): void {
  void values;
}

/** Accept only a run summary, for the mutual-non-assignability checks below. */
function acceptRunSummary(_value: RunSummary): void {}

/** Accept only a telemetry event, for the mutual-non-assignability checks below. */
function acceptTelemetryEvent(_value: TelemetryEvent): void {}

// @ts-expect-error: plain strings must not satisfy branded ids.
acceptRunId("run-1");

// @ts-expect-error: plain numbers must not satisfy a branded seed.
acceptSeed(42);

// @ts-expect-error: a TickIndex and a Seed are different brands.
acceptTickIndex(seed(42));

// @ts-expect-error: plain strings must not satisfy branded stage ids.
acceptStageId("garage");

// @ts-expect-error: plain strings must not satisfy branded asset ids.
acceptAssetId("sprite/desk");

// @ts-expect-error: plain strings must not satisfy branded timestamps.
acceptIsoTimestamp("2026-12-16T00:00:00.000Z");

// @ts-expect-error: plain numbers must not satisfy monotonic readings.
acceptMonotonicMillis(1234);

// @ts-expect-error: plain strings must not satisfy substream labels.
acceptSubstreamLabel("incidents");

/** Read a field that does not exist yet; used only for its compile-time effect. */
function readPrematureField(state: RunState): number {
  // @ts-expect-error: premature field access must not compile before 1.3.1.
  return state.tick;
}

// Referencing the helpers keeps Biome's unused-code analysis quiet while leaving
// the compile-time assertions above in effect.
void readPrematureField;
void acceptRunSummary;
void acceptTelemetryEvent;
void acceptPlaceholders;

// RunState and RunSummary are distinct nominal types.
// The cast is intentionally unsound: it is the input the directive rejects.
// SAFETY: never executed; the assertion exists only to fail compilation.
// @ts-expect-error: a RunState is not a RunSummary.
acceptRunSummary({} as RunState);

// A TelemetryEvent is not a DomainEvent.
// SAFETY: never executed; the assertion exists only to fail compilation.
// @ts-expect-error: the placeholders do not collapse into one another.
acceptTelemetryEvent({} as DomainEvent);
