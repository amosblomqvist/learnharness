/** The player of the listening, dialogue and drill cards, open and answered. While the card is open, Submit waits
 * for one full playback (or Continue another way after two failures), recorded in the playback store under the
 * card's id; once answered, a plain replay. The dictogloss card has a player of its own; the lesson summary uses the
 * plain control. */
import { mountAudioControl, type AudioControlOptions, type LineControls, type PlayerEnvironment } from "./audio-control.ts";
import { cardLoader, failed, finished, speedMemory, startedAt, type PlaybackRecord, type PlaybackStore } from "./playback-state.ts";
import type { LoadedAudio, LoadOptions } from "./player.ts";
import type { PlaybackRate } from "./engine/limits.ts";

/** What a card with audio may submit: the audio is unavailable (the learner chose Continue another way), or it plays
 * and has been listened to all the way through once or not, with the speeds at which playback started. */
export type AudioGate = { unavailable: true } | { unavailable: false; listened: boolean; playbackRates: PlaybackRate[] };

export function audioGate(record: PlaybackRecord): AudioGate {
  if (record.audioUnavailable) return { unavailable: true };
  return { unavailable: false, listened: record.completed && record.rates.length > 0, playbackRates: [...record.rates] };
}

/** Holds an open card's early request for its clip until the learner has had the card open. The host mounts a card
 * collapsed, or before its reveal, with `active` false, and nothing is sent to Text-to-speech from there. */
export function createOpenLatch(active: boolean) {
  let opened = active;
  const waiting: (() => void)[] = [];
  return {
    /** Runs `run` once the card has been open: at once if it has. */
    whenOpen: (run: () => void): void => { if (opened) run(); else waiting.push(run); },
    /** The card is open. */
    open(): void { opened = true; for (const run of waiting.splice(0)) run(); },
  };
}
export type WhenOpen = ReturnType<typeof createOpenLatch>["whenOpen"];

/** The player options of an open card: its clip asked for once the card is open and once per card (`kind`: see
 * `cardLoader`), and every playback event recorded under `id`. */
function pendingGate(store: PlaybackStore, id: string, load: (options?: LoadOptions) => Promise<LoadedAudio>, kind?: string, whenOpen?: WhenOpen) {
  return {
    load: cardLoader(store, id, load, kind),
    preload: whenOpen ?? true,
    completed: () => store.get(id).completed,
    unavailable: () => store.get(id).audioUnavailable,
    onStarted: rate => store.update(id, record => startedAt(record, rate)),
    onEnded: () => store.update(id, finished),
    onFailed: () => store.update(id, failed),
    work: store.audioWork("card", id),
    continueAnotherWay: {
      available: () => store.get(id).failures >= 2,
      run: () => store.update(id, record => ({ ...record, audioUnavailable: true })),
    },
  } satisfies Partial<AudioControlOptions>;
}

export type GatedAudio = {
  load(options?: LoadOptions): Promise<LoadedAudio>;
  /** For answered cards only: read a saved clip without generating on a miss. */
  loadCached?(): Promise<LoadedAudio | undefined>;
  subject: "listening" | "dialogue";
  /** The question or problem id its playback is recorded under, and its chat. */
  id: string;
  chatId: string;
  store: PlaybackStore;
  environment?: PlayerEnvironment;
  /** The open card's kept clip belongs to this group (see `cardLoader`). */
  kind?: string;
  /** The open card's status while Submit waits; the default is about a single clip. */
  lockedText?: string;
  /** A dialogue's line rows. */
  lines?: LineControls;
  /** When the open card may ask for its clip; at once without it. */
  whenOpen?: WhenOpen;
};

/** The player of a card: gated while open, a plain replay on the answered or submitted card. An answered card lets
 * the open card's kept clip go itself (`forgetClip`), before it mounts this. */
export function mountGatedAudio(container: HTMLElement, audio: GatedAudio, mode: "pending" | "replay", signal: AbortSignal): () => void {
  const { load, subject, id, store } = audio;
  // What the player shows and plays with, open or answered.
  const common = {
    speed: speedMemory(store, id, audio.chatId),
    ...(audio.environment ? { environment: audio.environment } : {}),
    ...(audio.lockedText ? { lockedText: audio.lockedText } : {}),
    ...(audio.lines ? { lines: audio.lines } : {}),
  };
  if (mode === "replay") {
    const work = store.audioWork("card", id);
    return mountAudioControl(container, { load: (options, knownSaved) => work.load(load, options, knownSaved), work, signal, slot: store, mode, subject, ...common, ...(audio.loadCached ? { loadCached: audio.loadCached } : {}) });
  }
  return mountAudioControl(container, { ...pendingGate(store, id, load, audio.kind, audio.whenOpen), signal, slot: store, mode, subject, ...common });
}
