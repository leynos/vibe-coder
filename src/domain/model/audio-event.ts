/**
 * @file Semantic audio events emitted by the simulation.
 *
 * The simulation describes *what happened*; the Web Audio adapter decides how
 * that sounds. The discriminant set is fixed now because the audio adapter, the
 * silent test adapter, and the event-to-sound map all switch on it (ADR-009).
 * Payload fields arrive with the audio adapter in roadmap 7.2.1.
 *
 * @example
 * ```ts
 * function isLoud(event: AudioEvent): boolean {
 *   return event.tag === "incident" || event.tag === "endingTriggered";
 * }
 * ```
 */

/**
 * The semantic tags the simulation may emit.
 *
 * Adding a tag is a backward-compatible widening that breaks consumer `switch`
 * exhaustiveness — which is the desired safety. Widening the set goes through
 * an ADR.
 */
export type AudioEventTag =
  | "commit"
  | "incident"
  | "policyCommitted"
  | "alignmentWarning"
  | "stageUnlocked"
  | "powerShortage"
  | "endingTriggered";

/**
 * @placeholder:7.2.1 Add the per-tag payload fields.
 *
 * The discriminant set is fixed by the HLD §"Browser implementation"; only the
 * payloads are deferred to the audio adapter.
 */
export type AudioEvent = {
  /** The semantic tag telling the audio adapter what happened. */
  readonly tag: AudioEventTag;
};
