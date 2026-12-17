/**
 * @file Contract tests for the six driven ports.
 *
 * The ports are only useful if an adapter can actually implement them, so each
 * test below writes a trivial in-line fake and assigns it to the interface. A
 * port that is impossible to implement, or that leaks a storage or browser
 * type, fails to compile here. The repository test additionally pins the
 * "save snapshot -> append events -> load latest -> replay since N" sequence
 * using domain vocabulary only.
 *
 * Most assertions are compile-time; `bun test` runs them and `tsc` proves them.
 */

import { describe, expect, it } from "bun:test";
import type { AudioEvent } from "@domain/model/audio-event";
import {
  type AssetId,
  assetId,
  type IsoTimestamp,
  isoTimestamp,
  type MonotonicMillis,
  monotonicMillis,
  type RunId,
  runId,
  type SubstreamLabel,
  substreamLabel,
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
import type {
  AssetCatalogue,
  AudioEventSink,
  Clock,
  EventLog,
  EventLogEntry,
  Flushable,
  GameStateRepository,
  RandomSource,
  RunIndex,
  RunSnapshot,
  SnapshotCommit,
  SnapshotStore,
  TelemetrySink,
} from "@domain/ports";

/** A minimal in-memory `Clock` fake. */
const fakeClock: Clock = {
  now: () => isoTimestamp("2026-12-16T00:00:00.000Z"),
  monotonicMillis: () => monotonicMillis(0),
};

/**
 * A minimal `RandomSource` fake.
 *
 * It is deliberately *not* a correct PRNG: the point is that the port's shape
 * is implementable with immutable stepping, which is what ADR-005 requires.
 */
function fakeRandomSource(state: readonly [number, number, number, number]): RandomSource {
  return {
    nextUint32: () => [state[0], fakeRandomSource(increment(state))] as const,
    nextUnitInterval: () => [state[0] / 2 ** 32, fakeRandomSource(increment(state))] as const,
    fork: (label: SubstreamLabel) => fakeRandomSource([label.length, 0, 0, 0] as const),
    snapshot: () => ({ name: "sfc32", variant: "bryc-2022", version: 1, state }),
  };
}

/** Advance a fake four-word state deterministically. */
function increment(
  state: readonly [number, number, number, number],
): readonly [number, number, number, number] {
  return [state[0] + 1, state[1], state[2], state[3]];
}

/** A minimal `AudioEventSink` fake that records emissions. */
function fakeAudioSink(sink: AudioEvent[]): AudioEventSink & Flushable {
  return {
    emit: (event) => {
      sink.push(event);
    },
    flush: () => Promise.resolve(),
  };
}

/** A minimal `TelemetrySink` fake that records emissions. */
function fakeTelemetrySink(sink: TelemetryEvent[]): TelemetrySink {
  return {
    record: (event) => {
      sink.push(event);
    },
  };
}

/** A minimal `AssetCatalogue` fake backed by a map. */
function fakeAssetCatalogue(assets: ReadonlyMap<string, LoadedAsset>): AssetCatalogue {
  return {
    get: (id: AssetId) => Promise.resolve(assets.get(id)),
  };
}

/**
 * A minimal `GameStateRepository` fake.
 *
 * The aggregate values are opaque, so the store casts at its own boundary —
 * exactly the greppable escape hatch the placeholders are designed to produce.
 */
function fakeRepository(): GameStateRepository {
  const snapshots = new Map<string, RunSnapshot>();
  const events: EventLogEntry[] = [];
  const runs = new Map<RunId, RunState>();

  const repository: GameStateRepository = {
    save: (run: RunState) => {
      runs.set(runId("run-1"), run);
      return Promise.resolve();
    },
    load: (id: RunId) => Promise.resolve(runs.get(id)),
    // SAFETY: an empty archive listing is a valid, fully-typed value.
    list: () => Promise.resolve([] as readonly RunSummary[]),
    commitSnapshot: (commit: SnapshotCommit) => {
      events.push(...commit.events);
      snapshots.set(`${commit.snapshot.runId}@${commit.snapshot.tick}`, commit.snapshot);
      return Promise.resolve();
    },
    putSnapshot: (snapshot: RunSnapshot) => {
      snapshots.set(`${snapshot.runId}@${snapshot.tick}`, snapshot);
      return Promise.resolve();
    },
    latestSnapshot: (id: RunId) => {
      const matching = [...snapshots.values()]
        .filter((snapshot) => snapshot.runId === id)
        .toSorted((left, right) => left.tick - right.tick);
      return Promise.resolve(matching.at(-1));
    },
    snapshotAt: (key) => Promise.resolve(snapshots.get(`${key[0]}@${key[1]}`)),
    appendEvents: (entries: readonly EventLogEntry[]) => {
      events.push(...entries);
      return Promise.resolve();
    },
    eventsSince: (id: RunId, fromSequence: number) =>
      Promise.resolve(
        events.filter((entry) => entry.runId === id && entry.sequence >= fromSequence),
      ),
  };

  return repository;
}

describe("each port is implementable", () => {
  it("accepts trivial fakes for every port", () => {
    expect(fakeClock).toBeDefined();
    expect(fakeRandomSource([1, 2, 3, 4])).toBeDefined();
    expect(fakeAudioSink([])).toBeDefined();
    expect(fakeTelemetrySink([])).toBeDefined();
    expect(fakeAssetCatalogue(new Map())).toBeDefined();
    expect(fakeRepository()).toBeDefined();
  });

  it("exports every port from the barrel", async () => {
    const ports = await import("@domain/ports");

    // The barrel is type-only; the imports above are the assertion.
    expect(Object.keys(ports)).toHaveLength(0);
  });
});

describe("Clock", () => {
  it("returns branded wall-clock and monotonic values", () => {
    const instant: IsoTimestamp = fakeClock.now();
    const reading: MonotonicMillis = fakeClock.monotonicMillis();

    expect(instant).toBe(isoTimestamp("2026-12-16T00:00:00.000Z"));
    expect(reading).toBe(monotonicMillis(0));
  });
});

describe("RandomSource", () => {
  it("returns the value and the next source without mutating", () => {
    const source = fakeRandomSource([1, 2, 3, 4]);
    const [value, next] = source.nextUint32();

    expect(value).toBe(1);
    expect(source.snapshot().state).toEqual([1, 2, 3, 4]);
    expect(next.snapshot().state).toEqual([2, 2, 3, 4]);
  });

  it("serializes to an ADR-005 snapshot", () => {
    const snapshot: RandomSourceSnapshot = fakeRandomSource([1, 2, 3, 4]).snapshot();

    expect(snapshot.name).toBe("sfc32");
    expect(snapshot.variant).toBe("bryc-2022");
    expect(snapshot.version).toBe(1);
    expect(snapshot.state).toHaveLength(4);
  });

  it("derives the same substream from the same label", () => {
    const source = fakeRandomSource([1, 2, 3, 4]);
    const first = source.fork(substreamLabel("incidents"));
    const second = source.fork(substreamLabel("incidents"));

    expect(first.snapshot()).toEqual(second.snapshot());
  });
});

describe("GameStateRepository", () => {
  it("supports the save, append, load-latest, replay-since sequence", async () => {
    const repository = fakeRepository();
    const id = runId("run-1");
    // SAFETY: the fake repository stores and returns state opaquely.
    const state = {} as RunState;

    await repository.save(state);

    // The contract requires an initial snapshot before the first append, with
    // cursor 0 (the empty-log sentinel) and the first event at sequence 1.
    await repository.putSnapshot({
      runId: id,
      tick: tickIndex(0),
      createdAt: isoTimestamp("2026-12-16T00:00:00.000Z"),
      lastAppliedSequence: 0,
      state,
    });

    // The batch and the snapshot covering it are written atomically, as the
    // port contract requires. Separate `appendEvents` plus `putSnapshot` would
    // be unsafe under a crash, so the fixture uses `commitSnapshot`.
    //
    // SAFETY: the placeholders are opaque by design; this fake stores events
    // without inspecting them, which is exactly the adapter's contract.
    await repository.commitSnapshot({
      events: [
        { runId: id, tick: tickIndex(10), sequence: 1, event: {} as DomainEvent },
        { runId: id, tick: tickIndex(11), sequence: 2, event: {} as DomainEvent },
      ],
      snapshot: {
        runId: id,
        tick: tickIndex(11),
        createdAt: isoTimestamp("2026-12-16T00:00:01.000Z"),
        lastAppliedSequence: 2,
        state,
      },
    });

    // The tail arrives after the snapshot; replay must include it.
    // SAFETY: the fake stores events without inspecting them.
    await repository.appendEvents([
      { runId: id, tick: tickIndex(12), sequence: 3, event: {} as DomainEvent },
    ]);

    const latest = await repository.latestSnapshot(id);
    expect(latest).toBeDefined();
    if (latest === undefined) {
      throw new Error("snapshot should have been persisted");
    }

    // The cursor survives the snapshot, so replay after a restart needs no
    // in-memory state.
    expect(latest.lastAppliedSequence).toBe(2);
    expect(latest.tick).toBe(tickIndex(11));

    // Replay resumes at the next unprocessed sequence, so the events already
    // folded into the snapshot are excluded and only the tail returns.
    const replayed = await repository.eventsSince(id, latest.lastAppliedSequence + 1);
    expect(replayed.map((entry) => entry.sequence)).toEqual([3]);

    // Querying from the cursor value itself pins the bound as inclusive and
    // proves the applied event is really stored: an `appendEvents` that
    // silently dropped it would return only [3] here too.
    const fromCursor = await repository.eventsSince(id, 2);
    expect(fromCursor.map((entry) => entry.sequence)).toEqual([2, 3]);

    expect(await repository.load(id)).toBe(state);
  });

  it("composes the three segregated concerns", () => {
    const repository: GameStateRepository = fakeRepository();

    // Compile-time proof that the composition exposes each concern.
    const index: RunIndex = repository;
    const snapshots: SnapshotStore = repository;
    const log: EventLog = repository;

    expect(index).toBeDefined();
    expect(snapshots).toBeDefined();
    expect(log).toBeDefined();
  });
});

describe("AudioEventSink and TelemetrySink", () => {
  it("are fire-and-forget and never return a value", () => {
    const audio: AudioEvent[] = [];
    const telemetry: TelemetryEvent[] = [];
    const sink = fakeAudioSink(audio);
    const events = fakeTelemetrySink(telemetry);

    // The `void` return is the contract: a sink hands back nothing, so there is
    // no value a caller could branch on or await.
    const emitted = sink.emit({ tag: "commit" });
    // SAFETY: the fake sink only counts records; it never reads the event.
    const recorded = events.record({} as TelemetryEvent);

    expect(emitted).toBeUndefined();
    expect(recorded).toBeUndefined();
    expect(audio).toHaveLength(1);
    expect(telemetry).toHaveLength(1);
  });

  it("lets a sink also expose the optional Flushable capability", async () => {
    const flushable: Flushable = fakeAudioSink([]);

    await expect(flushable.flush()).resolves.toBeUndefined();
  });
});

describe("AssetCatalogue", () => {
  it("reports absence as undefined rather than throwing", async () => {
    // SAFETY: the catalogue only stores and returns the value opaquely.
    const asset = {} as LoadedAsset;
    const catalogue = fakeAssetCatalogue(new Map([["sprite/desk", asset]]));

    expect(await catalogue.get(assetId("sprite/desk"))).toBe(asset);
    expect(await catalogue.get(assetId("sprite/missing"))).toBeUndefined();
  });

  it("reports load failure as a rejected promise", async () => {
    const failing: AssetCatalogue = {
      get: () => Promise.reject(new Error("decode failed")),
    };

    await expect(failing.get(assetId("sprite/desk"))).rejects.toThrow("decode failed");
  });
});

describe("strict-mode pins", () => {
  it("keeps exactOptionalPropertyTypes in force for optional port members", () => {
    type OptionalLabel = { readonly label?: string };

    // `bun test` does not type-check, so the runtime assertions below prove
    // nothing about the compiler flag. This pin is enforced by `bun
    // check:types`: if the flag were dropped, the `@ts-expect-error` would
    // become unused and `tsc` would fail. The object is built on one line so
    // the expected error stays attached to the directive.
    // @ts-expect-error: an explicit `undefined` needs the property to admit it.
    const explicitUndefined: OptionalLabel = { label: undefined };
    const omitted: OptionalLabel = {};

    expect("label" in explicitUndefined).toBe(true);
    expect(omitted.label).toBeUndefined();
  });

  it("keeps property-style members contravariant under strictFunctionTypes", () => {
    const wide: AudioEventSink = { emit: () => {} };

    expect(wide).toBeDefined();

    // Checked against the exported port, not a local stand-in: if
    // `AudioEventSink.emit` ever became method-syntax, this would start
    // compiling and the `@ts-expect-error` would report itself as unused.
    const narrow: AudioEventSink = {
      // @ts-expect-error: an adapter may not narrow the parameter type.
      emit: (_event: { readonly tag: "commit" }) => {},
    };

    expect(narrow).toBeDefined();
  });
});
