/**
 * @file `AssetCatalogue` driven port.
 *
 * Read-only access to runtime assets. The two failure modes are deliberately
 * distinct: `undefined` means "not in the catalogue", while a rejected Promise
 * means "the load failed". Conflating them would hide a corrupt asset behind a
 * missing one.
 *
 * There is no synchronous `has`: a sync membership check would bake a
 * sync-readable index into the port, and `get` already encodes absence. Add an
 * async `has` when a real call site needs one.
 *
 * @example
 * ```ts
 * const sprite = await catalogue.get(assetId("sprite/desk"));
 * if (sprite === undefined) {
 *   // Not in the catalogue; fall back to a placeholder.
 * }
 * ```
 */

import type { AssetId } from "@domain/model/branded";
import type { LoadedAsset } from "@domain/model/placeholders";

/** Read-only runtime asset catalogue. */
export interface AssetCatalogue {
  /**
   * Resolve one asset.
   *
   * @returns The loaded asset, or `undefined` when it is not in the catalogue.
   *   A rejected Promise means the asset exists but failed to load.
   */
  readonly get: (id: AssetId) => Promise<LoadedAsset | undefined>;
}
