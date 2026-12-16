/**
 * @file `TelemetrySink` driven port.
 *
 * A one-way, best-effort pipe for per-run telemetry. The domain cannot observe
 * dropped events, and that is deliberate: telemetry must never be able to stall
 * or fail a tick.
 *
 * INVARIANT: a sink never throws. Remote telemetry is off by default; the
 * shipped adapter writes locally (HLD §"Security and privacy").
 *
 * @example
 * ```ts
 * for (const event of output.telemetry) {
 *   telemetrySink.record(event);
 * }
 * ```
 */

import type { TelemetryEvent } from "@domain/model/placeholders";

/** Outbound, one-way telemetry sink. */
export interface TelemetrySink {
  /** Record one telemetry event. Never throws. */
  readonly record: (event: TelemetryEvent) => void;
}
