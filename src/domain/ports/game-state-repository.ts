/**
 * @file `GameStateRepository` driven port, segregated by concern.
 *
 * ADR-004 asks for periodic snapshots plus an append-only event log: fast loads,
 * replay evidence, and bounded storage growth. Those three concerns have
 * different access patterns and evolve at different rates, so the port is
 * segregated rather than monolithic:
 *
 * - {@link RunIndex} — the small, stable list of runs.
 * - {@link SnapshotStore} — point reads by `[runId, tick]`.
 * - {@link EventLog} — append-only, ordered by a monotonic sequence.
 *
 * A single adapter (the Dexie repository, roadmap 1.4.x) implements all three,
 * and {@link GameStateRepository} composes them. Segregation lets the event-log
 * API change without a version bump for run-index consumers.
 *
 * Everything here is a domain concept: a run id, a tick index, a monotonic
 * sequence, an opaque snapshot, and a `since(sequence)` cursor. No Dexie
 * compound keys, schema-version integers, or IndexedDB cursors appear.
 *
 * @example
 * ```ts
 * // Commit the events and the snapshot that covers them as one durable unit,
 * // so a crash can never leave a cursor naming an event that was not stored.
 * // A fresh run starts from an initial snapshot whose cursor is 0; the first
 * // committed event is sequence 1.
 * await repository.commitSnapshot({ events: batch, snapshot });
 *
 * // The snapshot records how far it had replayed, so a restart needs no
 * // in-memory cursor. `eventsSince` is inclusive, hence the `+ 1`.
 * const latest = await repository.latestSnapshot(runId);
 * const tail = await repository.eventsSince(
 *   runId,
 *   latest === undefined ? 1 : latest.lastAppliedSequence + 1,
 * );
 * ```
 */

import type { IsoTimestamp, RunId, TickIndex } from "@domain/model/branded";
import type { DomainEvent, RunState, RunSummary } from "@domain/model/placeholders";

/** Point-read key for a stored snapshot: one run, one tick. */
export type SnapshotKey = readonly [runId: RunId, tick: TickIndex];

/**
 * A persisted simulation snapshot.
 *
 * `state` is opaque to the port until 1.3.1 defines `RunState`; the adapter
 * persists it as a blob and never interprets it.
 *
 * `lastAppliedSequence` is the replay cursor made durable. Without it a caller
 * that restarts cannot tell which events the snapshot already contains, and
 * replaying from zero would reapply them. A snapshot is therefore a
 * *consistent cut*: it captures state as of this sequence, and replay resumes
 * at the next one.
 *
 * `sequence` is unique across the whole run, not per tick: it never restarts,
 * so ordering survives ticks, snapshots, and reloads. A run with no applied
 * events uses `0` as its sentinel, and the first real event is sequence `1`.
 * Replay therefore starts at `1` for a fresh run, and at
 * `lastAppliedSequence + 1` after a snapshot.
 */
export type RunSnapshot = {
  /** The run this snapshot belongs to. */
  readonly runId: RunId;
  /** Simulation tick the snapshot was taken at. */
  readonly tick: TickIndex;
  /** Wall-clock instant the snapshot was written. */
  readonly createdAt: IsoTimestamp;
  /** Highest event sequence already folded into `state`. */
  readonly lastAppliedSequence: number;
  /** The opaque aggregate state at this tick. */
  readonly state: RunState;
};

/**
 * One persisted domain event.
 *
 * `sequence` is unique per run and monotonic; `0` is reserved for "nothing
 * applied yet", so the first event is `1`.
 */
export type EventLogEntry = {
  /** The run this event belongs to. */
  readonly runId: RunId;
  /** Tick during which the event occurred. */
  readonly tick: TickIndex;
  /** Run-unique, monotonic ordering key. */
  readonly sequence: number;
  /** The opaque domain event. */
  readonly event: DomainEvent;
};

/** Small, stable run index. */
export interface RunIndex {
  /** Create or replace the stored state for a run. */
  readonly save: (run: RunState) => Promise<void>;
  /** Load a run's latest state, or `undefined` when it is not saved. */
  readonly load: (id: RunId) => Promise<RunState | undefined>;
  /** List the runs available for the archive view. */
  readonly list: () => Promise<readonly RunSummary[]>;
}

/**
 * A batch of events plus the snapshot that covers them, persisted as one
 * durable unit.
 *
 * Persisting the pair atomically is what makes a crash safe: either both the
 * events and the cursor that names them survive, or neither does, so a
 * restart can never see a cursor pointing at an event that was not stored.
 */
export type SnapshotCommit = {
  /** Events applied since the previous commit, in ascending sequence order. */
  readonly events: readonly EventLogEntry[];
  /** The snapshot whose `lastAppliedSequence` covers exactly those events. */
  readonly snapshot: RunSnapshot;
};

/** Point-read snapshot store keyed by `[runId, tick]`. */
export interface SnapshotStore {
  /**
   * Persist a batch of events and the snapshot covering them atomically.
   *
   * ADAPTER OBLIGATION: this is the only method that guarantees crash-safety.
   * An implementation must make the pair durable under one transaction, so that
   * after any crash the store holds either both or neither. The snapshot's
   * `lastAppliedSequence` must equal the highest sequence in `commit.events`,
   * or the previous cursor when `events` is empty.
   */
  readonly commitSnapshot: (commit: SnapshotCommit) => Promise<void>;
  /**
   * Store one snapshot. Re-putting the same key overwrites it.
   *
   * Safe as a separate write only when no event is pending: use it for the
   * initial snapshot (cursor 0) and for snapshots taken without new events.
   * When a snapshot covers newly appended events, write both through
   * {@link SnapshotStore.commitSnapshot} so a crash cannot desynchronise them.
   */
  readonly putSnapshot: (snapshot: RunSnapshot) => Promise<void>;
  /** Return the highest-tick snapshot for a run, if any. */
  readonly latestSnapshot: (runId: RunId) => Promise<RunSnapshot | undefined>;
  /** Return the snapshot at an exact key, if any. */
  readonly snapshotAt: (key: SnapshotKey) => Promise<RunSnapshot | undefined>;
}

/** Append-only event log; ordered by monotonic `sequence`. */
export interface EventLog {
  /**
   * Append a batch of events.
   *
   * INVARIANT: the log is append-only and monotonic in `sequence`. There is no
   * update and no delete, so replay can trust that history never rewrites.
   *
   * WHO ENFORCES IT: the adapter. The port cannot check a sequence across
   * calls, so an implementation must reject or order out-of-sequence appends.
   * A test fake that stores events verbatim does not enforce it, and a test
   * relying on the invariant must use a fake that does, or assert the invariant
   * itself.
   */
  readonly appendEvents: (entries: readonly EventLogEntry[]) => Promise<void>;
  /**
   * Replay events at or after `fromSequence`.
   *
   * The bound is **inclusive**: `fromSequence` itself is returned. Pass the
   * *next unprocessed* sequence, not the last one already handled, or that
   * event is replayed twice. A `since(sequence)` cursor rather than a tick
   * range keeps replay independent of snapshot cadence.
   */
  readonly eventsSince: (runId: RunId, fromSequence: number) => Promise<readonly EventLogEntry[]>;
}

/** One adapter implements all three concerns. */
export type GameStateRepository = RunIndex & SnapshotStore & EventLog;
