/** Sound on the word page. The speech part hands the repository part its loader, its one playback slot and its
 * "can speak this language" check through src/main.ts. Play speaks the written form. */
import { takeAfter, takeStatus, type TakeState } from "../../speech/audio-control-state.ts";
import { createSpeechPlayer, type LoadedAudio, type LoadOptions, type PlayerMedia, type PlayerState } from "../../speech/player.ts";
import type { PlaybackStore } from "../../speech/playback-state.ts";
import { PAUSE_ICON, PLAY_ICON } from "../cards/scene-audio.ts";
import { el } from "./words-nodes.ts";
import { REGENERATE_AUDIO, SET_UP_SPEECH, SLOW_PLAY, SLOW_PLAY_TITLE, pauseLabel, playLabel, resumeLabel, slowLabel } from "./words-text.ts";

/** What the speech part shares: the same loader, store (one playback slot) and readiness check as the summary card. */
export interface WordSound {
  load(text: string, language: string, options?: LoadOptions): Promise<LoadedAudio>;
  store: PlaybackStore;
  speaks(language: string): Promise<boolean>;
  /** Test seam; the browser's Audio by default. */
  media?: () => PlayerMedia;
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
export function mountPlayIcon(slot: HTMLElement, sound: WordSound, text: string, language: string, signal: AbortSignal): () => void {
  const button = playButton(slot.ownerDocument, text);
  const render = (state: PlayerState) => {
    button.dataset.state = state.phase;
    button.title = state.phase === "error" ? state.message ?? "" : "";
  };
  const player = createSpeechPlayer({
    load: () => sound.load(text, language),
    audio: sound.media ?? (() => new Audio()),
    createURL: blob => URL.createObjectURL(blob),
    revokeURL: url => URL.revokeObjectURL(url),
    slot: sound.store,
    changed: render,
  });
  render(player.state());
  button.addEventListener("click", event => {
    event.stopPropagation();
    if (player.state().phase === "playing") player.stop(); else void player.play(1);
  });
  slot.append(button);
  const dispose = () => { player.dispose(); button.remove(); };
  if (signal.aborted) dispose(); else signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

/** The small square icon Play of a tile, a quote and the word page. */
function playButton(document: Document, text: string): HTMLButtonElement {
  const button = el(document, "button", "lr-words-play");
  button.type = "button";
  button.innerHTML = PLAY_ICON;
  button.setAttribute("aria-label", playLabel(text));
  return button;
}

/** The word page's Play: beside the word, the icon Play, which pauses and resumes while the word plays, and a
 * Slower button (0.75×), both of a fixed size. Under the heading (`more`), once the word has played, a quiet "Regenerate audio"
 * and one status line for a new take or a failure. Returns its cleanup. */
export function mountWordAudio(slots: { play: HTMLElement; more: HTMLElement }, sound: WordSound, text: string, language: string, signal: AbortSignal): () => void {
  const document = slots.play.ownerDocument;
  const play = playButton(document, text);
  const slow = el(document, "button", "lr-words-speed", SLOW_PLAY);
  slow.type = "button";
  slow.title = SLOW_PLAY_TITLE;
  slow.setAttribute("aria-label", slowLabel(text));
  const more = el(document, "p", "lr-words-panel__audio");
  const regenerate = el(document, "button", "lr-words-more lr-words-regenerate", REGENERATE_AUDIO);
  regenerate.type = "button";
  const status = el(document, "span", "lr-words-small");
  status.setAttribute("role", "status");
  more.append(regenerate, status);
  let state: PlayerState = { phase: "idle" };
  let take: TakeState = { phase: "none" };
  /** A clip has loaded, so there is something to regenerate. */
  let loadedOnce = false;
  let disposed = false;
  const render = () => {
    const loading = state.phase === "loading";
    const making = take.phase === "loading";
    const icon = state.phase === "playing" ? PAUSE_ICON : PLAY_ICON;
    if (play.innerHTML !== icon) play.innerHTML = icon;
    play.setAttribute("aria-label", state.phase === "playing" ? pauseLabel(text) : state.phase === "paused" ? resumeLabel(text) : playLabel(text));
    const rate = state.rate ?? 1;
    // Play pauses and resumes at either speed; loading shows on the button that was pressed.
    play.dataset.state = loading && rate !== 1 ? "idle" : state.phase;
    slow.dataset.state = (state.phase === "playing" || state.phase === "loading") && rate === 0.75 ? state.phase : "idle";
    for (const [button, mine] of [[play, rate === 1], [slow, rate === 0.75]] as const) {
      if (loading && mine) button.setAttribute("aria-busy", "true"); else button.removeAttribute("aria-busy");
      button.disabled = making || (loading && mine);
    }
    play.title = state.phase === "error" ? state.message ?? "" : "";
    regenerate.hidden = !loadedOnce;
    regenerate.disabled = making;
    status.textContent = takeStatus(take, "replay") ?? (state.phase === "error" ? state.message ?? "" : "");
    more.hidden = !loadedOnce && !status.textContent;
  };
  const player = createSpeechPlayer({
    load: options => sound.load(text, language, options),
    audio: sound.media ?? (() => new Audio()),
    createURL: blob => URL.createObjectURL(blob),
    revokeURL: url => URL.revokeObjectURL(url),
    slot: sound.store,
    changed: next => {
      if (next.phase === "ready" || next.phase === "playing") loadedOnce = true;
      // Pressing Play after a new take returns to the usual status.
      if (next.phase !== "idle" && take.phase !== "loading") take = { phase: "none" };
      state = next;
      render();
    },
  });
  play.addEventListener("click", () => {
    if (state.phase === "playing") player.pause();
    else if (state.phase === "paused") void player.resume();
    else void player.play(1);
  });
  slow.addEventListener("click", () => { void player.play(0.75); });
  // A new take of the same text. It never plays on its own: the learner presses Play.
  regenerate.addEventListener("click", () => {
    if (take.phase === "loading" || disposed) return;
    take = { phase: "loading" };
    render();
    void player.regenerate().then(result => {
      if (disposed) return;
      take = takeAfter(result);
      render();
    });
  });
  render();
  slots.play.append(play, slow);
  slots.more.append(more);
  const view = document.defaultView;
  const onPageHide = () => { player.stop(); };
  view?.addEventListener("pagehide", onPageHide);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    view?.removeEventListener("pagehide", onPageHide);
    player.dispose();
    play.remove(); slow.remove(); more.remove();
  };
  if (signal.aborted) dispose(); else signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}

/** Where Play would be when speech is not set up. */
export function setUpSpeechLink(slot: HTMLElement, openSettings: () => void): void {
  const link = el(slot.ownerDocument, "button", "lr-words-more lr-words-setup", SET_UP_SPEECH);
  link.type = "button";
  link.addEventListener("click", openSettings);
  slot.append(link);
}
