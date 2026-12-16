/**
 * @file Serialisable snapshot of the deterministic random source.
 *
 * The pure simulation tick consumes this *value*, never the `RandomSource`
 * port, so replay and self-play need no live generator. ADR-005
 * §"Save-identity fields for the PRNG" fixes every field here; changing the
 * name, variant, or version is a PRNG change that forces a parameter-pack MAJOR
 * bump and quarantines existing runs.
 *
 * @example
 * ```ts
 * const snapshot: RandomSourceSnapshot = {
 *   name: "sfc32",
 *   variant: "bryc-2022",
 *   version: 1,
 *   state: [1, 2, 3, 4],
 * };
 * ```
 */

/** Serialisable sfc32 state plus PRNG identity (ADR-005). */
export type RandomSourceSnapshot = {
  /** Algorithm name, pinned as a stable string. */
  readonly name: "sfc32";
  /** Reference port the algorithm was transcribed from. */
  readonly variant: "bryc-2022";
  /** Bumped only when the step function or output convention changes. */
  readonly version: 1;
  /** Four uint32 words: `[a, b, c, d]`. */
  readonly state: readonly [number, number, number, number];
};
