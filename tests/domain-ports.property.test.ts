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
import { isoTimestamp, runId, tickIndex } from "@domain/model/branded";
import type { DomainEvent, RunState } from "@domain/model/placeholders";
import type {
  EventLogEntry,
  GameStateRepository,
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
    await fc.assert(
      fc.asyncProperty(CURSOR_BATCH_SIZES, async (batchSizes) => {
        const { repository, snapshots } = inMemoryRepository();
        await commitBatches(repository, batchSizes);

        for (const snapshot of snapshots()) {
          const replayed = await repository.eventsSince(RUN, 1);
          const applied = replayed.filter(
            (entry) => entry.sequence <= snapshot.lastAppliedSequence,
          );
          // The cursor must equal the highest sequence actually present up
          // to it, never a gap.
          expect(applied.at(-1)?.sequence ?? 0).toBe(snapshot.lastAppliedSequence);
        }
      }),
    );
  });
});
