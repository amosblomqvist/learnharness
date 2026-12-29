/** Settings constants shared by the backend and the browser bundle (no Node imports here). */

/** Dialogues use 2 or 3 speakers, so the learner chooses at most 3 voices for them. */
export const MAX_DIALOGUE_VOICES = 3;
export const SHOW_QUESTIONS = ["start", "after_playback"] as const;
export type ShowQuestions = (typeof SHOW_QUESTIONS)[number];

/** Silence added between dialogue lines, in seconds: a slider from 0 to 1.5 in 0.1 steps. */
export const LINE_PAUSE = { min: 0, max: 1.5, step: 0.1, default: 0.4 } as const;

/** A saved or requested pause, or undefined when it isn't a valid slider value. */
export function readLinePause(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < LINE_PAUSE.min || value > LINE_PAUSE.max) return undefined;
  // Snap to the slider's step; toFixed removes float noise such as 0.30000000000000004.
  return Number((Math.round(value / LINE_PAUSE.step) * LINE_PAUSE.step).toFixed(3));
}

/** "Show who's speaking" is on until the learner turns it off. */
export const SHOW_SPEAKER_DEFAULT = true;

/** A voice or model ID goes into the agent's instructions as it is, so it is one token: up to 64 letters, digits,
 * "_", "-" and ".", with no spaces. */
const ID_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const isIdToken = (value: unknown): value is string => typeof value === "string" && ID_TOKEN.test(value);

/** The same rule applies to typed, listed, saved and requested Voice IDs. */
export function voiceIdProblem(value: unknown): string | undefined {
  if (typeof value !== "string" || !isIdToken(value.trim())) return "Enter a valid Voice ID.";
  return undefined;
}
