/** The audio control's own state and what it shows, with no DOM. The speech player (`player.ts`) owns playback; on top
 * of it the control remembers the player's last state, a new take being made, whether a clip has loaded, and the
 * speed switch. `mountAudioControl` keeps one `ControlState`, moves it with the transitions here, and draws the
 * views here. */
import type { PlaybackRate } from "./engine/limits.ts";
import type { PlayerState, RegenerateOutcome } from "./player.ts";

/** Pending questions explain the gate; answered replays do not. */
export type ControlMode = "pending" | "replay";
/** What is played, for the status text. */
export type ControlSubject = "listening" | "dialogue";

/** Regenerate audio: making a new take, or what happened to the last one. */
export type TakeState = { phase: "none" } | { phase: "loading" } | { phase: "ready" } | { phase: "failed"; message: string };

export interface ControlState {
  /** What the speech player last reported. */
  player: PlayerState;
  take: TakeState;
  /** A clip has loaded in this card, so there is something to regenerate. */
  loadedOnce: boolean;
  /** The speed switch: every card starts at 1×. */
  chosen: PlaybackRate;
}

export const INITIAL_CONTROL: ControlState = { player: { phase: "idle" }, take: { phase: "none" }, loadedOnce: false, chosen: 1 };

/** A load the learner is waiting for; a preload is quiet. */
const waitingForClip = (player: PlayerState) => player.phase === "loading" && !player.preload;

/** The player turned to an error from another state: one failed try to record. */
export function isNewFailure(previous: PlayerState, next: PlayerState): boolean {
  return next.phase === "error" && previous.phase !== "error";
}

/** The speech player reported `next`. A new take's note (or a failed take's error) stays until the learner uses the
 * player: any change but idle, a preload, or the end of a preload clears it, unless a take is still being made. */
export function playerChanged(control: ControlState, next: PlayerState): ControlState {
  const loadedOnce = control.loadedOnce || next.phase === "ready" || next.phase === "playing";
  const clearsTake = next.phase !== "idle" && control.take.phase !== "loading" && !next.preload && !(next.phase === "ready" && control.player.preload);
  return { player: next, take: clearsTake ? { phase: "none" } : control.take, loadedOnce, chosen: control.chosen };
}

/** A whole playback under way (or loading) changes speed at once; a single line keeps the speed it was started at. */
export function changesSpeedNow(player: PlayerState): boolean {
  return (player.phase === "playing" || player.phase === "paused" || player.phase === "loading") && player.line === undefined;
}

export function rateChosen(control: ControlState, rate: PlaybackRate): ControlState {
  return { ...control, chosen: rate };
}

/** What a press of the large Play does: nothing while a take is being made or a clip the learner waits for loads. */
export type PlayPress = "ignore" | "pause" | "resume" | "play";

export function playPressed(control: ControlState): PlayPress {
  if (control.take.phase === "loading" || waitingForClip(control.player)) return "ignore";
  if (control.player.phase === "playing") return "pause";
  if (control.player.phase === "paused") return "resume";
  return "play";
}

/** Regenerate audio pressed; undefined while a take is already being made. */
export function regenerateStarted(control: ControlState): ControlState | undefined {
  if (control.take.phase === "loading") return undefined;
  return { ...control, take: { phase: "loading" } };
}

/** What a finished regenerate leaves. Only a ready take locks Submit again (`onReady`); a
 * failed one shows its error and changes nothing else: it is not an audio failure, and Play
 * still plays the saved clip. */
export function takeAfter(result: RegenerateOutcome, onReady?: () => void): TakeState {
  if (result.outcome === "ready") { onReady?.(); return { phase: "ready" }; }
  if (result.outcome === "failed") return { phase: "failed", message: result.message };
  return { phase: "none" };
}

/** The large Play button: its label names what a press does; it stays focusable while busy. */
export function playButtonView(control: ControlState): { waiting: boolean; label: "Play" | "Pause" | "Resume" | "Retry"; icon: "play" | "pause" | "retry"; busy: boolean } {
  const { phase } = control.player;
  const waiting = waitingForClip(control.player);
  const label = phase === "playing" ? "Pause" : phase === "paused" ? "Resume" : phase === "error" ? "Retry" : "Play";
  const icon = phase === "playing" ? "pause" : phase === "error" ? "retry" : "play";
  return { waiting, label, icon, busy: control.take.phase === "loading" || waiting };
}

/** A pair of small Play and Slower buttons, for one line or (`line` undefined) the whole clip: both are off while a
 * take is being made, and the one whose clip the learner waits for is off while it loads. */
export function smallButtonsDisabled(control: ControlState, line: number | undefined): { play: boolean; slow: boolean } {
  const making = control.take.phase === "loading";
  const loadingThis = waitingForClip(control.player) && control.player.line === line;
  return { play: making || (loadingThis && control.player.rate === 1), slow: making || (loadingThis && control.player.rate === 0.75) };
}

/** The speed the time is counted at: the speed playing (or paused), else the switch. */
export function shownRate(control: ControlState): PlaybackRate {
  const { player } = control;
  return (player.phase === "playing" || player.phase === "paused") && player.rate ? player.rate : control.chosen;
}

/** The status line for a new take, until the learner presses Play; undefined: the usual status. */
export function takeStatus(take: TakeState, mode: ControlMode, subject: ControlSubject = "listening"): string | undefined {
  if (take.phase === "loading") return "Making a new take…";
  if (take.phase === "ready") {
    if (mode !== "pending") return "New take ready.";
    return subject === "dialogue" ? "New take ready. Listen to the whole dialogue once before submitting." : "New take ready. Listen all the way through once before submitting.";
  }
  if (take.phase === "failed") return take.message;
  return undefined;
}

export const UNAVAILABLE_TEXT = "Audio is unavailable. Submit to continue another way; listening will not be assessed.";
export const LOCKED_TEXT = "Submit unlocks after you listen all the way through once.";

/** The status line's text and fallback, and whether the transport offers Regenerate. */
export interface StatusView { text: string; error: boolean; offerContinue: boolean; offerRegenerate: boolean }

export function playerStatus(input: {
  take: TakeState;
  mode: ControlMode;
  subject?: ControlSubject;
  state: PlayerState;
  /** One full playback ended (pending cards). */
  completed: boolean;
  /** The learner chose Continue another way (pending cards). */
  unavailable: boolean;
  /** Continue another way may be offered now (after two failed tries). */
  continueAvailable: boolean;
  /** A clip has loaded in this card, so there is something to regenerate. */
  loadedOnce: boolean;
  lockedText?: string;
  /** Checking only for a saved replay should not announce loading. */
  quietPreload?: boolean;
}): StatusView {
  const { take, mode, state } = input;
  const pending = mode === "pending";
  const taken = takeStatus(take, mode, input.subject);
  const error = state.phase === "error" && !(pending && input.unavailable);
  const text = taken ?? (error ? state.message ?? ""
    : pending && input.unavailable ? UNAVAILABLE_TEXT
      : state.message ?? (state.phase === "loading" && !(state.preload && input.quietPreload) ? "Preparing audio…"
        : pending && !input.completed ? input.lockedText ?? LOCKED_TEXT : ""));
  const offerRegenerate = input.loadedOnce && take.phase !== "loading" && take.phase !== "ready" && !error && state.phase !== "loading"
    && !(pending && (input.unavailable || !input.completed));
  return { text, error: taken === undefined && error, offerContinue: taken === undefined && error && pending && input.continueAvailable, offerRegenerate };
}

/** m:ss, from whole seconds. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds + 1e-6));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
