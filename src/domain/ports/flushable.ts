/**
 * @file Optional `Flushable` capability for adapters that buffer work.
 *
 * Some driven adapters accumulate work before acting: an audio sink batches
 * events, a telemetry sink batches records. A PWA needs to drain that work
 * before the page goes away (`pagehide`, `visibilitychange`).
 *
 * `Flushable` is a *capability*, not a port: adapters that can flush compose it
 * with their port (`AudioEventSink & Flushable`), and callers that do not need
 * flushing never see it. Adding it later is backward compatible.
 *
 * `pagehide` is a *best-effort* fallback, not a completion guarantee: once the
 * document is terminating the browser may discard pending asynchronous work.
 * Flush when the document becomes hidden, which fires while the page can still
 * run, and treat `pagehide` as the last chance rather than the plan.
 *
 * @example
 * ```ts
 * const sink: AudioEventSink & Flushable = new WebAudioSink();
 * document.addEventListener("visibilitychange", () => {
 *   if (document.visibilityState === "hidden") {
 *     void sink.flush();
 *   }
 * });
 * ```
 */

/** Optional capability: drain buffered work. */
export interface Flushable {
  /** Drain everything buffered so far. Never throws. */
  readonly flush: () => Promise<void>;
}
