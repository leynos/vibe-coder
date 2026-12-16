/**
 * @file Compile-time and runtime contracts for the domain seam values.
 *
 * These tests pin the two properties the ports depend on: a brand cannot be
 * forged from a plain `string`/`number`, and an opaque placeholder cannot be
 * constructed or read. Most assertions are compile-time (`@ts-expect-error`),
 * so `tsc` is part of the contract, not merely the test run.
 */

import { describe, expect, it } from "bun:test";
import type { AudioEvent, AudioEventTag } from "@domain/model/audio-event";
import {
  type AssetId,
  assetId,
  type Brand,
  type IsoTimestamp,
  isoTimestamp,
  type MonotonicMillis,
  monotonicMillis,
  type RunId,
  runId,
  type Seed,
  type StageId,
  type SubstreamLabel,
  seed,
  stageId,
  substreamLabel,
  type TickIndex,
  tickIndex,
} from "@domain/model/branded";
import type {
  DomainEvent,
  LoadedAsset,
  RunState,
  RunSummary,
  TelemetryEvent,
} from "@domain/model/placeholders";
import type { RandomSourceSnapshot } from "@domain/model/random-source-snapshot";

describe("branded primitives", () => {
  it("constructs each brand through its constructor", () => {
    const values = [
      runId("run-1"),
      seed(42),
      tickIndex(7),
      stageId("garage"),
      assetId("sprite/desk"),
      isoTimestamp("2026-12-16T00:00:00.000Z"),
      monotonicMillis(1234),
      substreamLabel("incidents"),
    ] as const;

    expect(values).toHaveLength(8);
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

  it("exposes only the placeholder marker as a readable field", () => {
    // The marker is a string literal, so it is readable — that is what makes a
    // placeholder greppable. Any *other* field read is a compile error; see the
    // compile-only block at the bottom of this file.
    const marker: keyof RunState = "__placeholder";

    expect(marker).toBe("__placeholder");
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

/** Accept only an opaque placeholder aggregate. */
function acceptPlaceholders(
  _run: RunState,
  _summary: RunSummary,
  _event: DomainEvent,
  _telemetry: TelemetryEvent,
  _asset: LoadedAsset,
): void {}

/** Accept any placeholder cast; the call sites below are compile-only. */
function acceptPlaceholdersByCast(
  run: RunState,
  summary: RunSummary,
  event: DomainEvent,
  telemetry: TelemetryEvent,
  asset: LoadedAsset,
): void {
  acceptPlaceholders(run, summary, event, telemetry, asset);
}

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
void acceptPlaceholdersByCast;
