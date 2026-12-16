/**
 * @file `RandomSource` driven port.
 *
 * A pure, immutable, deterministic random source. Each draw returns the value
 * *and* the next source; the source itself is never mutated. That is what makes
 * byte-identical replay, snapshotting, and substreaming possible (ADR-005),
 * which a mutating generator cannot offer.
 *
 * The shape is inspired by `pure-rand`'s immutable generator, but this port
 * imports nothing: `pure-rand` stays a dev-only dependency of `fast-check`.
 *
 * Seeding, rehydration from a snapshot, and the sfc32 step function are adapter
 * concerns (roadmap 1.3.3). The pure tick consumes the `RandomSourceSnapshot`
 * *value*, not this port.
 *
 * @example
 * ```ts
 * const [word, next] = source.nextUint32();
 * const [unit, after] = next.nextUnitInterval();
 * ```
 */

import type { SubstreamLabel } from "@domain/model/branded";
import type { RandomSourceSnapshot } from "@domain/model/random-source-snapshot";

/** Pure, immutable, deterministic random source (sfc32; ADR-005). */
export interface RandomSource {
  /** Draw a uint32 and the advanced source. */
  readonly nextUint32: () => readonly [value: number, next: RandomSource];
  /** Draw a float in `[0, 1)` and the advanced source. */
  readonly nextUnitInterval: () => readonly [value: number, next: RandomSource];
  /**
   * Derive an independent substream.
   *
   * The same label always yields the same substream, so a feature that needs
   * its own stream cannot accidentally share one with another feature.
   */
  readonly fork: (label: SubstreamLabel) => RandomSource;
  /** Serialise the current state for persistence and replay. */
  readonly snapshot: () => RandomSourceSnapshot;
}
