/**
 * @file Opaque stand-ins for aggregates owned by later roadmap tasks.
 *
 * Each type here is a *deliberate dead end*. The marker key is a `unique
 * symbol` that the module never exports, so a consumer can neither read a field
 * that does not exist yet nor fabricate a value from an object literal — even
 * with the correctly spelled key. Anything a caller does with a placeholder is
 * therefore either a type error or a greppable `as` cast, instead of a silent
 * break when the real aggregate lands.
 *
 * Each type carries a placeholder marker naming the task that replaces it. The
 * marker budget in `scripts/check-domain-placeholders.ts` stops one from
 * quietly surviving into production.
 *
 * @example
 * ```ts
 * // A repository may carry a RunState opaquely...
 * type StoredRun = { readonly state: RunState };
 *
 * // ...but neither reading a field nor building one compiles until 1.3.1:
 * // stored.state.tick;                              // error
 * // const forged: RunState = { [opaqueMarker]: 1 }; // error
 * ```
 */

/**
 * The marker key. Declared here and never exported, so it cannot be forged.
 * Each placeholder maps it to a task-tagged literal naming its replacement.
 */
declare const opaqueMarker: unique symbol;

/**
 * @placeholder:1.3.1 Replace with the Valibot-backed aggregate.
 *
 * Opaque on purpose: `RunState` is the root simulation aggregate and its shape
 * is task 1.3.1's work.
 */
export type RunState = {
  /** Opaque marker; names the task that replaces this placeholder. */
  readonly [opaqueMarker]: "RunState@1.3.1";
};

/**
 * @placeholder:1.3.1 Replace with the archive-listing projection.
 *
 * A small summary is what the run index lists; it is distinct from `RunState`.
 */
export type RunSummary = {
  /** Opaque marker; names the task that replaces this placeholder. */
  readonly [opaqueMarker]: "RunSummary@1.3.1";
};

/**
 * @placeholder:2.1.1 Replace with the event discriminated union.
 *
 * Emitted by `simulateTick` and persisted through the event log.
 */
export type DomainEvent = {
  /** Opaque marker; names the task that replaces this placeholder. */
  readonly [opaqueMarker]: "DomainEvent@2.1.1";
};

/**
 * @placeholder:5.3.1 Replace with the telemetry record union.
 *
 * Per-run telemetry drained from `SimTickOutput` into a `TelemetrySink`.
 */
export type TelemetryEvent = {
  /** Opaque marker; names the task that replaces this placeholder. */
  readonly [opaqueMarker]: "TelemetryEvent@5.3.1";
};

/**
 * @placeholder:8.3.4 Replace with the decoded runtime asset.
 *
 * What the `AssetCatalogue` returns once the manifest loader is real.
 */
export type LoadedAsset = {
  /** Opaque marker; names the task that replaces this placeholder. */
  readonly [opaqueMarker]: "LoadedAsset@8.3.4";
};
