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

/**
 * Widen a branded value back to its underlying primitive.
 *
 * A brand adds only a phantom type, so this is an ordinary checked widening:
 * if a constructor changed the primitive type, it would stop compiling.
 *
 * @example
 * ```ts
 * unbrand(runId("run-1")); // "run-1"
 * ```
 */
function unbrand<T, B extends string>(value: T & { readonly __brand: B }): T {
  return value;
}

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
    commitSnapshot: async (commit: SnapshotCommit) => {
      // Enforce the port's ordering invariant here, so the properties exercise
      // a check rather than accumulating whatever they are handed.
      const lastStored = events.at(-1)?.sequence ?? 0;
      commit.events.forEach((entry, offset) => {
        if (entry.sequence !== lastStored + offset + 1) {
          throw new Error(
            `non-contiguous append: expected ${lastStored + offset + 1}, got ${entry.sequence}`,
          );
        }
      });
      const cursor = commit.snapshot.lastAppliedSequence;
      if (cursor !== (commit.events.at(-1)?.sequence ?? lastStored)) {
        throw new Error(`snapshot cursor ${cursor} does not cover its batch`);
      }
      events.push(...commit.events);
      snapshots.push(commit.snapshot);
    },
    putSnapshot: (snapshot: RunSnapshot) => {
      snapshots.push(snapshot);
      return Promise.resolve();
    },
    latestSnapshot: (_id: RunId) =>
      Promise.resolve(snapshots.toSorted((left, right) => left.tick - right.tick).at(-1)),
    snapshotAt: (key) =>
      Promise.resolve(snapshots.find((s) => s.runId === key[0] && s.tick === key[1])),
    appendEvents: async (entries: readonly EventLogEntry[]) => {
      const lastStored = events.at(-1)?.sequence ?? 0;
      entries.forEach((entry, offset) => {
        if (entry.sequence !== lastStored + offset + 1) {
          throw new Error(
            `non-contiguous append: expected ${lastStored + offset + 1}, got ${entry.sequence}`,
          );
        }
      });
      events.push(...entries);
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
      const { repository, snapshots, events } = inMemoryRepository();
      const expected: number[] = [];
      let expectedNext = 1;

      for (const [index, size] of batchSizes.entries()) {
        await repository.commitSnapshot(buildCommit(expectedNext, size, tickIndex(index)));
        for (let offset = 0; offset < size; offset += 1) {
          expected.push(expectedNext + offset);
        }
        expectedNext += size;

        // Read back what the repository actually persisted, not what was sent
        // to it: a fake that silently dropped an event must fail here.
        const persisted = events().map((entry) => entry.sequence);
        expect(persisted).toEqual(expected);

        // The persisted history is contiguous from 1, so an interior gap such
        // as [1, 3] with cursor 3 cannot pass.
        expect(persisted.every((sequence, at) => sequence === at + 1)).toBe(true);

        // The cursor names the last persisted event, and inclusive replay from
        // after it returns exactly the tail, which is empty here.
        const latest = snapshots().at(-1);
        expect(latest?.lastAppliedSequence).toBe(persisted.at(-1));
        const fromCursor = await repository.eventsSince(
          RUN,
          (latest?.lastAppliedSequence ?? 0) + 1,
        );
        expect(fromCursor).toEqual([]);
      }
    });

    await fc.assert(property);
  });

  it("rejects an invalid append without changing stored state", async () => {
    const { repository, events, snapshots } = inMemoryRepository();
    await repository.commitSnapshot(buildCommit(1, 2, tickIndex(1)));

    const before = { events: events().length, snapshots: snapshots().length };

    // A gap in the sequence must be refused, and nothing must be stored.
    // SAFETY: the fake never inspects event payloads or state shape.
    await expect(
      repository.commitSnapshot({
        events: [{ runId: RUN, tick: tickIndex(2), sequence: 5, event: {} as DomainEvent }],
        snapshot: {
          runId: RUN,
          tick: tickIndex(2),
          createdAt: isoTimestamp("2026-12-17T00:00:00.000Z"),
          lastAppliedSequence: 5,
          state: {} as RunState,
        },
      }),
    ).rejects.toThrow(/non-contiguous/);

    expect(events().length).toBe(before.events);
    expect(snapshots().length).toBe(before.snapshots);
  });

  it("rejects a cursor that does not cover its batch", async () => {
    const { repository, events, snapshots } = inMemoryRepository();

    // SAFETY: the fake never inspects event payloads or state shape.
    await expect(
      repository.commitSnapshot({
        events: [{ runId: RUN, tick: tickIndex(1), sequence: 1, event: {} as DomainEvent }],
        snapshot: {
          runId: RUN,
          tick: tickIndex(1),
          createdAt: isoTimestamp("2026-12-17T00:00:00.000Z"),
          // Claims to have applied two events, but the batch holds one.
          lastAppliedSequence: 2,
          state: {} as RunState,
        },
      }),
    ).rejects.toThrow(/does not cover/);

    expect(events()).toHaveLength(0);
    expect(snapshots()).toHaveLength(0);
  });

  it("honours any inclusive replay bound", async () => {
    const property = fc.asyncProperty(
      fc.integer({ min: 1, max: 6 }),
      fc.integer({ min: 0, max: 8 }),
      async (eventCount, fromSequence) => {
        const { repository } = inMemoryRepository();
        const commit = buildCommit(1, eventCount, tickIndex(1));
        await repository.commitSnapshot(commit);

        const replayed = await repository.eventsSince(RUN, fromSequence);
        const expected = commit.events
          .map((entry) => entry.sequence)
          .filter((sequence) => sequence >= fromSequence);

        // The bound is inclusive and order is preserved.
        expect(replayed.map((entry) => entry.sequence)).toEqual(expected);
      },
    );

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

/** A four-word random-source state. */
type FourWords = readonly [number, number, number, number];

/**
 * A fake immutable random source over a four-word state.
 *
 * Each draw returns word 0 and advances it, leaving the other words alone, so
 * the property can predict the state after any number of draws from any start.
 *
 * @param state - Starting four-word state.
 * @returns A `RandomSource` that never mutates `state`.
 *
 * @example
 * ```ts
 * fakeSource([0, 0, 0, 0]).nextUint32(); // [0, source with [1, 0, 0, 0]]
 * ```
 */
function fakeSource(state: FourWords): RandomSource {
  // Wrap like a real PRNG, so a state near 2^32 does not drift off-word.
  const advanced: FourWords = [maskUint32(state[0] + 1), state[1], state[2], state[3]];
  return {
    nextUint32: () => [state[0], fakeSource(advanced)],
    nextUnitInterval: () => [state[0] / 2 ** 32, fakeSource(advanced)],
    fork: (label) => fakeSource([label.length, state[1], state[2], state[3]]),
    snapshot: () => ({ name: "sfc32", variant: "bryc-2022", version: 1, state }),
  };
}

/**
 * Reduce a number to an unsigned 32-bit value.
 *
 * @param value - Any integer.
 * @returns `value` modulo 2^32, as an unsigned integer.
 *
 * @example
 * ```ts
 * maskUint32(2 ** 32); // 0
 * ```
 */
function maskUint32(value: number): number {
  return value >>> 0;
}

/** Arbitrary four-word states, each word a uint32 value. */
const FOUR_WORD_STATE: fc.Arbitrary<FourWords> = fc.tuple(
  fc.integer({ min: 0, max: 4_294_967_295 }),
  fc.integer({ min: 0, max: 4_294_967_295 }),
  fc.integer({ min: 0, max: 4_294_967_295 }),
  fc.integer({ min: 0, max: 4_294_967_295 }),
);

describe("RandomSource transition properties", () => {
  it("advances the state by exactly one word per draw and never mutates", () => {
    const property = fc.asyncProperty(
      FOUR_WORD_STATE,
      fc.array(fc.constant(null), { minLength: 1, maxLength: 8 }),
      async (start, draws) => {
        // Keep the *original* source object, and a copy of its state, so the
        // property checks that object after the draws rather than rebuilding
        // an equivalent one.
        const original = fakeSource(start);
        const initial = [...original.snapshot().state];
        let source = original;

        for (const [index] of draws.entries()) {
          const [value, next] = source.nextUint32();
          expect(value).toBe(maskUint32(start[0] + index));
          source = next;
        }

        // The original source is untouched, and the advanced source moved by
        // exactly the number of draws, leaving the other words alone.
        expect(initial).toEqual([...start]);
        expect([...original.snapshot().state]).toEqual([...start]);
        const advanced = source.snapshot().state;
        expect(advanced[0]).toBe(maskUint32(start[0] + draws.length));
        expect([advanced[1], advanced[2], advanced[3]]).toEqual([start[1], start[2], start[3]]);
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
      // A brand adds only a phantom type, so every constructor must be the
      // identity. Compare with the original input, not a second call, or a
      // constructor that rewrites its argument would still pass.
      const brandedText = [
        runId(text),
        stageId(text),
        assetId(text),
        isoTimestamp(text),
        substreamLabel(text),
        seed(text),
      ];
      const brandedNumber = [seed(number), tickIndex(number), monotonicMillis(number)];

      const widenedText: readonly (string | number)[] = brandedText.map((value) => unbrand(value));
      const widenedNumber: readonly (string | number)[] = brandedNumber.map((value) =>
        unbrand(value),
      );

      expect(widenedText).toEqual([text, text, text, text, text, text]);
      expect(widenedNumber).toEqual([number, number, number]);
    });

    return fc.assert(property);
  });
});
