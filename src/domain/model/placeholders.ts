/**
 * @file Opaque stand-ins for aggregates owned by later roadmap tasks.
 *
 * Each type here is a *deliberate dead end*: it has no usable structure, so a
 * consumer cannot read a field that does not exist yet and cannot construct a
 * value from an object literal. That turns every premature dependency into a
 * compile error (and every `as` cast into a greppable escape hatch) instead of
 * a silent break when the real aggregate lands.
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
 * // ...but reading a field is a compile error until 1.3.1 lands:
 * // stored.state.tick; // error
 * ```
 */

/**
 * @placeholder:1.3.1 Replace with the Valibot-backed aggregate.
 *
 * Opaque on purpose: `RunState` is the root simulation aggregate and its shape
 * is task 1.3.1's work.
 */
export type RunState = { readonly __placeholder: "RunState@1.3.1" };

/**
 * @placeholder:1.3.1 Replace with the archive-listing projection.
 *
 * A small summary is what the run index lists; it is distinct from `RunState`.
 */
export type RunSummary = { readonly __placeholder: "RunSummary@1.3.1" };

/**
 * @placeholder:2.1.1 Replace with the event discriminated union.
 *
 * Emitted by `simulateTick` and persisted through the event log.
 */
export type DomainEvent = { readonly __placeholder: "DomainEvent@2.1.1" };

/**
 * @placeholder:5.3.1 Replace with the telemetry record union.
 *
 * Per-run telemetry drained from `SimTickOutput` into a `TelemetrySink`.
 */
export type TelemetryEvent = { readonly __placeholder: "TelemetryEvent@5.3.1" };

/**
 * @placeholder:8.3.4 Replace with the decoded runtime asset.
 *
 * What the `AssetCatalogue` returns once the manifest loader is real.
 */
export type LoadedAsset = { readonly __placeholder: "LoadedAsset@8.3.4" };
