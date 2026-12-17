/**
 * @file Domain ports barrel.
 *
 * Domain ports define the interfaces the domain requires from external systems.
 * Adapters implement these interfaces; domain code must not import adapter
 * implementations directly. See `docs/vibe-coder-high-level-design.md` section
 * "Module layout".
 *
 * This barrel is type-only by design: a port file holds no runtime values, so
 * importing it can never pull infrastructure into a pure domain module.
 */

export type { AssetCatalogue } from "./asset-catalogue";
export type { AudioEventSink } from "./audio-event-sink";
export type { Clock } from "./clock";
export type { Flushable } from "./flushable";
export type {
  EventLog,
  EventLogEntry,
  EventLogKey,
  GameStateRepository,
  RunIndex,
  RunSnapshot,
  SnapshotCommit,
  SnapshotKey,
  SnapshotStore,
} from "./game-state-repository";
export type { RandomSource } from "./random-source";
export type { TelemetrySink } from "./telemetry-sink";
