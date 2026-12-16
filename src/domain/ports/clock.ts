/**
 * @file `Clock` driven port.
 *
 * Time as a capability the domain asks for, rather than a global it reaches
 * for. The pure simulation tick must never read this port: it receives
 * `dtSeconds` so that replay is independent of how fast the browser happened to
 * run (ADR-010). Wall-clock scheduling belongs to the TickService driving
 * adapter.
 *
 * There is no `Result` type here: a clock that cannot answer has failed, and a
 * thrown error is the honest signal (see ADR-002 and the port conventions in
 * `docs/developers-guide.md`).
 *
 * @example
 * ```ts
 * const now = clock.now();
 * const elapsed = clock.monotonicMillis();
 * ```
 */

import type { IsoTimestamp, MonotonicMillis } from "@domain/model/branded";

/** Time as a driven capability. */
export interface Clock {
  /** Wall-clock instant, for stamping saves, snapshots, and log entries. */
  readonly now: () => IsoTimestamp;
  /** Monotonic reading for measuring durations; never goes backwards. */
  readonly monotonicMillis: () => MonotonicMillis;
}
