/** Sound on the word page. The speech part supplies the audio loaders and one shared playback slot. */
import { browserEnvironment, mountAudioControl, type PlayerEnvironment } from "../../speech/audio-control.ts";
import type { SharedSound } from "../../speech/main.ts";
import type { WordClip } from "./word-speech.ts";
import { createSpeechPlayer, type PlayerState } from "../../speech/player.ts";
import { PLAY_ICON } from "../cards/scene-audio.ts";
import { el } from "./words-nodes.ts";
import { SET_UP_SPEECH, playLabel, stopLabel } from "./words-text.ts";

export interface WordSound extends SharedSound {
  /** Test seam; browser media by default. */
  environment?: Partial<PlayerEnvironment>;
}

/** A small icon Play: tiles share work with the panel, and quotes only load on an explicit press. */
export function mountPlayIcon(slot: HTMLElement, sound: WordSound, text: string, clip: WordClip, signal: AbortSignal, shared: boolean): () => void {
  const work = shared ? clip.work : undefined;
  let disposed = false;
  const button = el(slot.ownerDocument, "button", "lr-words-play");
  button.type = "button";
  button.innerHTML = PLAY_ICON;
  const render = (state: PlayerState) => {
    if (disposed) return;
    const request = work?.current();
    const busy = request || state.phase === "loading", playing = state.phase === "playing";
    button.dataset.state = busy && !playing ? "loading" : state.phase;
    button.setAttribute("aria-label", playing ? stopLabel(text) : playLabel(text));
    if (busy) button.setAttribute("aria-busy", "true"); else button.removeAttribute("aria-busy");
    if (request?.regenerate && !playing) button.setAttribute("aria-disabled", "true");
    else button.removeAttribute("aria-disabled");
    button.title = state.phase === "error" ? state.message ?? "" : "";
  };
  const player = createSpeechPlayer({
    load: () => work ? work.load(clip.load) : clip.load(),
    audio: sound.environment?.audio ?? (() => new Audio()),
    createURL: blob => URL.createObjectURL(blob),
    revokeURL: url => URL.revokeObjectURL(url),
    slot: sound.store,
    changed: render,
  });
  render(player.state());
  const unsubscribe = work?.subscribe(request => {
    render(player.state());
    void request.result.then(take => {
      if (disposed) return;
      // A normal Play already waiting for this load takes care of receiving it. Other empty tiles
      // keep the result for a later press, even if a newer Play elsewhere cancelled their wait.
      if (request.regenerate || (!player.hasClip() && player.state().phase !== "loading")) player.replaced(take);
      render(player.state());
    }, () => render(player.state()));
  });
  button.addEventListener("click", event => {
    event.stopPropagation();
    if (disposed) return;
    if (player.state().phase === "playing") player.stop();
    else if (!work?.current()?.regenerate) void player.play();
  });
  slot.append(button);
  const dispose = () => { disposed = true; signal.removeEventListener("abort", dispose); unsubscribe?.(); player.dispose(); button.remove(); };
  if (signal.aborted) dispose(); else signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

/** The same full player as the transcript, with a saved-only preview of the word if there is one. */
export function mountWordAudio(slot: HTMLElement, sound: WordSound, clip: WordClip, text: string, signal: AbortSignal): () => void {
  return mountAudioControl(slot, {
    work: clip.work, load: (options, knownSaved) => clip.work.load(clip.load, options, knownSaved),
    loadCached: clip.loadCached,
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
