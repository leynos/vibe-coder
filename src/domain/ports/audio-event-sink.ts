/**
 * @file `AudioEventSink` driven port.
 *
 * A one-way pipe from simulation to sound. The domain says what happened; the
 * Web Audio adapter decides how it sounds, owns the buses, and rate-limits
 * repeated events (ADR-009).
 *
 * INVARIANT: a sink never throws. A throw inside the tick's event-drain loop
 * would corrupt the tick, so a failing adapter must swallow the failure and
 * report it on its own terms. The application layer drains
 * `SimTickOutput.audioEvents` into this sink; domain code never calls it.
 *
 * @example
 * ```ts
 * for (const event of output.audioEvents) {
 *   audioSink.emit(event);
 * }
 * ```
 */

import type { AudioEvent } from "@domain/model/audio-event";

/** Outbound, one-way audio sink. */
export interface AudioEventSink {
  /** Emit one semantic audio event. Never throws. */
  readonly emit: (event: AudioEvent) => void;
}
