/**
 * @file Branded primitives shared across the domain seam.
 *
 * A brand is a compile-time tag: it costs nothing at runtime, but it stops a
 * `string` from standing in for a run id, or a `Seed` from standing in for a
 * `TickIndex`. Every brand here is a thin alias, so the *constructors* are the
 * only runtime values this module introduces — and they live in the model, not
 * in `ports/`, so the ports stay types-only.
 *
 * @example
 * ```ts
 * const id = runId("run-1");
 * loadRun(id);
 * loadRun("run-1"); // compile error: not a RunId
 * ```
 */

/**
 * Tag a primitive with a nominal brand.
 *
 * @example
 * ```ts
 * type UserId = Brand<string, "UserId">;
 * ```
 */
export type Brand<T, B extends string> = T & {
  /** Phantom tag distinguishing one brand from another; never present at runtime. */
  readonly __brand: B;
};

/** Identifier of one playthrough. */
export type RunId = Brand<string, "RunId">;

/**
 * User-facing seed: a 32-bit unsigned integer or a short string.
 *
 * ADR-005 §"Seeding strategy" accepts both forms, and hashing a string seed
 * with `xmur3` is the adapter's job (roadmap 1.3.3), so the domain carries the
 * user's input unchanged. Widening to `number | string` rather than hashing
 * here keeps the pure layer free of the PRNG.
 */
export type Seed = Brand<number | string, "Seed">;

/** Zero-based simulation tick counter. */
export type TickIndex = Brand<number, "TickIndex">;

/** Identifier of a progression stage in the parameter/content packs. */
export type StageId = Brand<string, "StageId">;

/** Identifier of a runtime asset in the manifest. */
export type AssetId = Brand<string, "AssetId">;

/** ISO-8601 wall-clock instant, stamped by the `Clock` port. */
export type IsoTimestamp = Brand<string, "IsoTimestamp">;

/** Milliseconds from an arbitrary monotonic origin; never goes backwards. */
export type MonotonicMillis = Brand<number, "MonotonicMillis">;

/**
 * Label selecting a deterministic random substream (ADR-005
 * §"Substream derivation").
 *
 * A brand rather than a raw `string`, so a typo becomes a compile error
 * instead of silently selecting a valid-but-wrong stream.
 */
export type SubstreamLabel = Brand<string, "SubstreamLabel">;

/**
 * Brand a run identifier.
 *
 * @param value - Raw identifier string.
 * @returns The same string, branded.
 *
 * @example
 * ```ts
 * runId("run-1"); // RunId
 * ```
 */
export const runId = (value: string): RunId => {
  // SAFETY: a brand adds only a phantom type, so the runtime value is
  // identical to the arguments; there is no shape to validate.
  return value as RunId;
};

/**
 * Brand a user-facing seed.
 *
 * @param value - Raw seed, as a 32-bit unsigned integer or a short string.
 * @returns The same value, branded.
 *
 * @example
 * ```ts
 * seed(42);            // Seed
 * seed("tiny-dragon"); // Seed
 * ```
 */
export const seed = (value: number | string): Seed => {
  // SAFETY: a brand adds only a phantom type, so the runtime value is
  // identical to the arguments; there is no shape to validate.
  return value as Seed;
};

/**
 * Brand a tick counter.
 *
 * @param value - Raw tick number.
 * @returns The same number, branded.
 *
 * @example
 * ```ts
 * tickIndex(7); // TickIndex
 * ```
 */
export const tickIndex = (value: number): TickIndex => {
  // SAFETY: a brand adds only a phantom type, so the runtime value is
  // identical to the arguments; there is no shape to validate.
  return value as TickIndex;
};

/**
 * Brand a stage identifier.
 *
 * @param value - Raw stage identifier.
 * @returns The same string, branded.
 *
 * @example
 * ```ts
 * stageId("garage"); // StageId
 * ```
 */
export const stageId = (value: string): StageId => {
  // SAFETY: a brand adds only a phantom type, so the runtime value is
  // identical to the arguments; there is no shape to validate.
  return value as StageId;
};

/**
 * Brand an asset identifier.
 *
 * @param value - Raw asset identifier.
 * @returns The same string, branded.
 *
 * @example
 * ```ts
 * assetId("sprite/desk"); // AssetId
 * ```
 */
export const assetId = (value: string): AssetId => {
  // SAFETY: a brand adds only a phantom type, so the runtime value is
  // identical to the arguments; there is no shape to validate.
  return value as AssetId;
};

/**
 * Brand an ISO-8601 instant.
 *
 * @param value - Raw timestamp string.
 * @returns The same string, branded.
 *
 * @example
 * ```ts
 * isoTimestamp("2026-12-16T00:00:00.000Z"); // IsoTimestamp
 * ```
 */
export const isoTimestamp = (value: string): IsoTimestamp => {
  // SAFETY: a brand adds only a phantom type, so the runtime value is
  // identical to the arguments; there is no shape to validate.
  return value as IsoTimestamp;
};

/**
 * Brand a monotonic millisecond reading.
 *
 * @param value - Raw millisecond reading.
 * @returns The same number, branded.
 *
 * @example
 * ```ts
 * monotonicMillis(1234); // MonotonicMillis
 * ```
 */
export const monotonicMillis = (value: number): MonotonicMillis => {
  // SAFETY: a brand adds only a phantom type, so the runtime value is
  // identical to the arguments; there is no shape to validate.
  return value as MonotonicMillis;
};

/**
 * Brand a random substream label.
 *
 * @param value - Raw label.
 * @returns The same string, branded.
 *
 * @example
 * ```ts
 * substreamLabel("incidents"); // SubstreamLabel
 * ```
 */
export const substreamLabel = (value: string): SubstreamLabel => {
  // SAFETY: a brand adds only a phantom type, so the runtime value is
  // identical to the arguments; there is no shape to validate.
  return value as SubstreamLabel;
};
