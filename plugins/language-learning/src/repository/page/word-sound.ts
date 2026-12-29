/** Sound on the word page. The speech part supplies the audio loaders and one shared playback slot. */
import { browserEnvironment, mountAudioControl, type PlayerEnvironment } from "../../speech/audio-control.ts";
import type { SharedSound } from "../../speech/main.ts";
import type { AudioRequest } from "../../speech/audio-work.ts";
import { createSpeechPlayer, type PlayerState } from "../../speech/player.ts";
import { PLAY_ICON } from "../cards/scene-audio.ts";
import { el } from "./words-nodes.ts";
import { SET_UP_SPEECH, playLabel } from "./words-text.ts";

export interface WordSound extends SharedSound {
  /** Test seam; browser media by default. */
  environment?: Partial<PlayerEnvironment>;
}

/** Whether speech can speak each language, asked once per language until speech settings change. */
export function createSpeechReadiness(sound: WordSound | undefined, changed: () => void, signal: AbortSignal) {
  const known = new Map<string, boolean>();
  /** A new set after each settings change: an answer to an earlier question is dropped. */
  let asked = new Set<string>();
  return {
    /** true or false once known; undefined while asking (and it asks). Without the speech part: false. */
    ready(language: string): boolean | undefined {
      if (!sound) return false;
      if (known.has(language)) return known.get(language);
      if (!asked.has(language)) {
        asked.add(language);
        const mine = asked;
        void sound.speaks(language).catch(() => false).then(value => {
          if (signal.aborted || mine !== asked) return;
          known.set(language, value);
          changed();
        });
      }
      return undefined;
    },
    /** Text-to-speech settings changed: ask again. */
    reset(): void { known.clear(); asked = new Set(); changed(); },
  };
}

/** A small icon Play for a tile or a quote. It never opens the panel. Returns its cleanup. */
export function mountPlayIcon(slot: HTMLElement, sound: WordSound, text: string, language: string, signal: AbortSignal, wordId?: number): () => void {
  const work = wordId === undefined ? undefined : sound.store.audioWork("word", String(wordId));
  const button = el(slot.ownerDocument, "button", "lr-words-play");
  button.type = "button";
  button.innerHTML = PLAY_ICON;
  button.setAttribute("aria-label", playLabel(text));
  const render = (state: PlayerState) => {
    button.dataset.state = state.phase;
    button.title = state.phase === "error" ? state.message ?? "" : "";
  };
  const player = createSpeechPlayer({
    load: () => work ? work.load(() => sound.load(text, language)) : sound.load(text, language),
    audio: sound.environment?.audio ?? (() => new Audio()),
    createURL: blob => URL.createObjectURL(blob),
    revokeURL: url => URL.revokeObjectURL(url),
    slot: sound.store,
    changed: render,
  });
  render(player.state());
  let joined: AudioRequest | undefined;
  const unsubscribe = work?.subscribe(request => {
    if (!request.regenerate) return;
    void request.result.then(take => {
      if (joined !== request && player.position()) player.replaced(take);
    }, () => {});
  });
  button.addEventListener("click", event => {
    event.stopPropagation();
    if (player.state().phase === "playing") player.stop();
    else {
      const request = joined = work?.current();
      void player.play(1, undefined, request?.result).then(() => { if (joined === request) joined = undefined; });
    }
  });
  slot.append(button);
  const dispose = () => { unsubscribe?.(); player.dispose(); button.remove(); };
  if (signal.aborted) dispose(); else signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

/** The same full player as the transcript, with a saved-only preview of the word if there is one. */
export function mountWordAudio(slot: HTMLElement, sound: WordSound, wordId: number, text: string, language: string, signal: AbortSignal): () => void {
  const work = sound.store.audioWork("word", String(wordId));
  return mountAudioControl(slot, {
    work, load: (options, knownSaved) => work.load(request => sound.load(text, language, request), options, knownSaved),
    loadCached: () => sound.loadCached(text, language),
    mode: "replay", audioName: text, slot: sound.store, signal,
    ...(sound.environment ? { environment: { ...browserEnvironment(slot.ownerDocument.defaultView), ...sound.environment } } : {}),
  });
}

/** Where Play would be when speech is not set up. */
export function setUpSpeechLink(slot: HTMLElement, openSettings: () => void): void {
  const link = el(slot.ownerDocument, "button", "lr-words-more lr-words-setup", SET_UP_SPEECH);
  link.type = "button";
  link.addEventListener("click", openSettings);
  slot.append(link);
}
