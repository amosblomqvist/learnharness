/** The player of the listening, dialogue and drill cards, open and answered. While the card is open, Submit waits
 * for one full playback (or Continue another way after two failures), recorded in the playback store under the
 * card's id; once answered, a plain replay. The dictogloss card has a player of its own; the lesson summary uses the
 * plain control. */
import { mountAudioControl, type AudioControlOptions, type LineControls, type PlayerEnvironment } from "./audio-control.ts";
import { cardLoader, failed, finished, regenerated, speedMemory, startedAt, type PlaybackRecord, type PlaybackStore } from "./playback-state.ts";
import type { LoadedAudio, LoadOptions } from "./player.ts";
import type { PlaybackRate } from "./engine/limits.ts";

/** What a card with audio may submit: the audio is unavailable (the learner chose Continue another way), or it plays
 * and has been listened to all the way through once or not, with the speeds at which playback started. */
export type AudioGate = { unavailable: true } | { unavailable: false; listened: boolean; playbackRates: PlaybackRate[] };

export function audioGate(record: PlaybackRecord): AudioGate {
  if (record.audioUnavailable) return { unavailable: true };
  return { unavailable: false, listened: record.completed && record.rates.length > 0, playbackRates: [...record.rates] };
}

/** The player options of an open card: its clip asked for as the card appears and once per card (`kind`: see
 * `cardLoader`), and every playback event recorded under `id`. */
function pendingGate(store: PlaybackStore, id: string, load: (options?: LoadOptions) => Promise<LoadedAudio>, kind?: string) {
  return {
    load: cardLoader(store, id, load, kind),
    preload: true,
    completed: () => store.get(id).completed,
    unavailable: () => store.get(id).audioUnavailable,
    onStarted: rate => store.update(id, record => startedAt(record, rate)),
    onEnded: () => store.update(id, finished),
    onFailed: () => store.update(id, failed),
    onRegenerated: () => store.update(id, regenerated),
    continueAnotherWay: {
      available: () => store.get(id).failures >= 2,
      run: () => store.update(id, record => ({ ...record, audioUnavailable: true })),
    },
  } satisfies Partial<AudioControlOptions>;
}

export type GatedAudio = {
  load(options?: LoadOptions): Promise<LoadedAudio>;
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
  if (mode === "replay") return mountAudioControl(container, { load, signal, slot: store, mode, subject, ...common });
  return mountAudioControl(container, { ...pendingGate(store, id, load, audio.kind), signal, slot: store, mode, subject, ...common });
}
