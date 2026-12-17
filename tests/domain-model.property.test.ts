/**
 * @file Property tests for the random source and the brand constructors.
 *
 * The repository's ordering properties live in
 * `tests/domain-ports.property.test.ts`; this file covers the two model-layer
 * invariants the ports depend on.
 */

import { describe, expect, it } from "bun:test";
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
import type { RandomSource } from "@domain/ports";
import fc from "fast-check";

/**
 * Widen a branded value back to its underlying primitive.
 *
 * @example
 * ```ts
 * unbrand(runId("run-1")); // "run-1"
 * ```
 */
function unbrand<T, B extends string>(value: T & { readonly __brand: B }): T {
  return value;
}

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
