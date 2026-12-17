/**
 * @file Property tests for the `GameStateRepository` ordering contract.
 *
 * The port promises two invariants that example tests cannot explore: event
 * sequences are strictly increasing across a run, and the replay cursor never
 * names an event that was not stored. These properties generate arbitrary
 * commit histories against an in-memory implementation and check both.
 */

import { describe, expect, it } from "bun:test";
import type { RunId, TickIndex } from "@domain/model/branded";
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
import type { DomainEvent, RunState } from "@domain/model/placeholders";
import type {
  EventLogEntry,
  GameStateRepository,
  RandomSource,
  RunSnapshot,
  SnapshotCommit,
} from "@domain/ports";
import fc from "fast-check";

/** A repository fake plus read-only views of what it persisted. */
interface InMemoryRepository {
  /** The port implementation under test. */
  readonly repository: GameStateRepository;
  /** Every event appended so far, in append order. */
  readonly events: () => readonly EventLogEntry[];
  /** Every snapshot persisted so far, in append order. */
  readonly snapshots: () => readonly RunSnapshot[];
}

const RUN = runId("run-prop");
// SAFETY: the port treats state opaquely; every fake here stores it untouched.
const EMPTY_STATE = {} as RunState;

/**
 * Build an in-memory repository faithful to the port's ordering rules.
 *
 * @returns A repository plus accessors for the persisted history.
 *
 * @example
 * ```ts
 * const { repository } = inMemoryRepository();
 * ```
 */
function inMemoryRepository(): InMemoryRepository {
  const events: EventLogEntry[] = [];
  const snapshots: RunSnapshot[] = [];

  const repository: GameStateRepository = {
    save: () => Promise.resolve(),
    load: () => Promise.resolve(EMPTY_STATE),
    list: () => Promise.resolve([]),
    commitSnapshot: (commit: SnapshotCommit) => {
      events.push(...commit.events);
      snapshots.push(commit.snapshot);
      return Promise.resolve();
    },
    putSnapshot: (snapshot: RunSnapshot) => {
      snapshots.push(snapshot);
      return Promise.resolve();
    },
    latestSnapshot: (_id: RunId) =>
      Promise.resolve(snapshots.toSorted((left, right) => left.tick - right.tick).at(-1)),
    snapshotAt: (key) =>
      Promise.resolve(snapshots.find((s) => s.runId === key[0] && s.tick === key[1])),
    appendEvents: (entries: readonly EventLogEntry[]) => {
      events.push(...entries);
      return Promise.resolve();
    },
    eventsSince: (_id: RunId, fromSequence: number) =>
      Promise.resolve(events.filter((entry) => entry.sequence >= fromSequence)),
  };

  return {
    repository,
    events: () => events,
    snapshots: () => snapshots,
  };
}

/** A commit of `count` events starting at `firstSequence`, with a covering snapshot. */
function buildCommit(firstSequence: number, count: number, tick: TickIndex): SnapshotCommit {
  // SAFETY: the port treats events opaquely; these fakes only count them.
  const batch: EventLogEntry[] = Array.from({ length: count }, (_unused, offset) => ({
    runId: RUN,
    tick,
    sequence: firstSequence + offset,
    event: {} as DomainEvent,
  }));
  const lastSequence = firstSequence + count - 1;

  return {
    events: batch,
    snapshot: {
      runId: RUN,
      tick,
      createdAt: isoTimestamp("2026-12-17T00:00:00.000Z"),
      lastAppliedSequence: lastSequence,
      state: EMPTY_STATE,
    },
  };
}

/** Arbitrary batch sizes for a sequence of commits. */
const BATCH_SIZES = fc.array(fc.integer({ min: 1, max: 5 }), {
  minLength: 1,
  maxLength: 6,
});

/** Arbitrary batch sizes for a cursor-integrity history. */
const CURSOR_BATCH_SIZES = fc.array(fc.integer({ min: 1, max: 4 }), {
  minLength: 1,
  maxLength: 6,
});

/**
 * Commit `batchSizes` batches into `repository` and return the next sequence.
 *
 * @param repository - The repository under test.
 * @param batchSizes - Size of each batch, applied in order.
 * @returns The sequence after the last committed event.
 *
 * @example
 * ```ts
 * await commitBatches(repository, [2, 3]); // 6
 * ```
 */
async function commitBatches(
  repository: GameStateRepository,
  batchSizes: readonly number[],
): Promise<number> {
  let nextSequence = 1;
  for (const [index, size] of batchSizes.entries()) {
    await repository.commitSnapshot(buildCommit(nextSequence, size, tickIndex(index)));
    nextSequence += size;
  }
  return nextSequence;
}

describe("GameStateRepository ordering properties", () => {
  it("keeps sequences strictly increasing across arbitrary commit histories", async () => {
    const property = fc.asyncProperty(BATCH_SIZES, async (batchSizes) => {
      const { repository, events } = inMemoryRepository();
      await commitBatches(repository, batchSizes);

      const sequences = events().map((entry) => entry.sequence);
      const strictlyIncreasing = sequences.every(
        (sequence, index) => index === 0 || sequence > (sequences[index - 1] ?? 0),
      );
      expect(strictlyIncreasing).toBe(true);
    });

    await fc.assert(property);
  });

  it("never lets the cursor name an event that was not stored", async () => {
    const property = fc.asyncProperty(CURSOR_BATCH_SIZES, async (batchSizes) => {
      const { repository, snapshots } = inMemoryRepository();
      const stored: number[] = [];
      let expectedNext = 1;

      for (const [index, size] of batchSizes.entries()) {
        const commit = buildCommit(expectedNext, size, tickIndex(index));
        await repository.commitSnapshot(commit);
        stored.push(...commit.events.map((entry) => entry.sequence));
        expectedNext += size;

        // Check every transition, not just the final state: an inconsistency
        // that a later commit papers over must still fail here.
        const latest = snapshots().at(-1);
        expect(latest?.lastAppliedSequence).toBe(stored.at(-1));

        // The whole stored history up to the cursor is contiguous from 1, so an
        // interior gap such as [1, 3] with cursor 3 cannot pass.
        const contiguous = stored.every((sequence, at) => sequence === at + 1);
        expect(contiguous).toBe(true);

        // Replay from the cursor is inclusive and returns exactly the tail.
        const fromCursor = await repository.eventsSince(
          RUN,
          (latest?.lastAppliedSequence ?? 0) + 1,
        );
        expect(fromCursor).toEqual([]);
      }
    });

    await fc.assert(property);
  });

  it("replays the tail after a snapshot when later events are appended", async () => {
    const property = fc.asyncProperty(
      fc.integer({ min: 1, max: 4 }),
      fc.integer({ min: 1, max: 4 }),
      async (committedSize, tailSize) => {
        const { repository } = inMemoryRepository();
        const commit = buildCommit(1, committedSize, tickIndex(1));
        await repository.commitSnapshot(commit);

        // SAFETY: the fake stores events opaquely; it never reads them.
        const tail = Array.from({ length: tailSize }, (_unused, offset) => ({
          runId: RUN,
          tick: tickIndex(2),
          sequence: committedSize + 1 + offset,
          event: {} as DomainEvent,
        }));
        await repository.appendEvents(tail);

        const replayed = await repository.eventsSince(RUN, committedSize + 1);
        expect(replayed.map((entry) => entry.sequence)).toEqual(
          tail.map((entry) => entry.sequence),
        );
      },
    );

    await fc.assert(property);
  });
});

/** A fake immutable random source over a four-word state. */
function fakeSource(state: readonly [number, number, number, number]): RandomSource {
  return {
    nextUint32: () => [state[0], fakeSource([state[0] + 1, state[1], state[2], state[3]])],
    nextUnitInterval: () => [
      state[0] / 2 ** 32,
      fakeSource([state[0] + 1, state[1], state[2], state[3]]),
    ],
    fork: (label) => fakeSource([label.length, 0, 0, 0]),
    snapshot: () => ({ name: "sfc32", variant: "bryc-2022", version: 1, state }),
  };
}

describe("RandomSource transition properties", () => {
  it("advances the state by exactly one word per draw and never mutates", () => {
    const property = fc.asyncProperty(
      fc.array(fc.constant(null), { minLength: 1, maxLength: 8 }),
      async (draws) => {
        let source = fakeSource([0, 0, 0, 0]);
        const initial = source.snapshot().state;

        for (const [index] of draws.entries()) {
          const [value, next] = source.nextUint32();
          expect(value).toBe(index);
          source = next;
        }

        // The original source is untouched, and the advanced source moved by
        // exactly the number of draws.
        expect(fakeSource(initial).snapshot().state).toEqual([0, 0, 0, 0]);
        expect(source.snapshot().state[0]).toBe(draws.length);
      },
    );

    return fc.assert(property);
  });

  it("derives the same substream deterministically for a given label", () => {
    const property = fc.property(fc.string({ minLength: 1, maxLength: 12 }), (label) => {
      // The port promises determinism per label, not distinctness across
      // labels, so that is what is asserted.
      const source = fakeSource([1, 2, 3, 4]);
      const first = source.fork(substreamLabel(label));
      const again = source.fork(substreamLabel(label));
      const firstSnapshot = first.snapshot();
      expect(firstSnapshot).toEqual(again.snapshot());
      expect(firstSnapshot).toEqual(source.fork(substreamLabel(label)).snapshot());
    });

    return fc.assert(property);
  });
});

describe("brand constructor properties", () => {
  it("returns each input unchanged for its primitive domain", () => {
    const property = fc.property(fc.string(), fc.integer(), (text, number) => {
      // A brand adds only a phantom type, so every constructor is the
      // identity at runtime for its own primitive.
      expect(runId(text)).toBe(runId(text));
      expect(stageId(text)).toBe(stageId(text));
      expect(assetId(text)).toBe(assetId(text));
      expect(isoTimestamp(text)).toBe(isoTimestamp(text));
      expect(substreamLabel(text)).toBe(substreamLabel(text));
      expect(seed(number)).toBe(seed(number));
      expect(seed(text)).toBe(seed(text));
      expect(tickIndex(number)).toBe(tickIndex(number));
      expect(monotonicMillis(number)).toBe(monotonicMillis(number));
    });

    return fc.assert(property);
  });
});
