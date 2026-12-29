/** The audio control's DOM, one part per piece of the card: the full player (large Play, waveform, time and speed
 * switch), the compact pair of buttons, the status line, and a dialogue's line rows. Each part builds its elements
 * once and redraws them from the control's state; none of them holds playback state. */
import type { PlaybackRate } from "./engine/limits.ts";
import type { LineControls } from "./audio-control.ts";
import { playButtonView, smallButtonsDisabled, type ControlState, type StatusView } from "./audio-control-state.ts";

export const REGENERATE_NOTE = "Speech models are non-deterministic, so each take sounds a little different. If this one sounds off, make a new one.";

const SLOWER_TITLE = "0.75 times normal speed";

const svg = (body: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICONS = {
  play: svg('<polygon fill="currentColor" points="7 4 20 12 7 20 7 4"/>'),
  pause: svg('<rect fill="currentColor" x="6" y="4" width="4" height="16" rx="1"/><rect fill="currentColor" x="14" y="4" width="4" height="16" rx="1"/>'),
  retry: svg('<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></g>'),
};

function button(document: Document, label: string, testId: string): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "lh-listening-button";
  element.textContent = label;
  element.dataset.testid = testId;
  return element;
}

/** The small Play and Slower buttons of a dialogue line row or a compact player. `name` is what they play, for a
 * screen reader ("Line 1 · Waiter"); `start` plays at the chosen speed. */
function smallPlayButtons(document: Document, start: (rate: PlaybackRate) => void, name?: string): { play: HTMLButtonElement; slow: HTMLButtonElement } {
  const play = button(document, "Play", "listening-line-play");
  if (name !== undefined) play.setAttribute("aria-label", `Play ${name}`);
  const slow = button(document, "Slower", "listening-line-slow");
  slow.title = SLOWER_TITLE;
  slow.setAttribute("aria-label", name !== undefined ? `Play ${name} at 0.75 times normal speed` : "Play at 0.75 times normal speed");
  play.addEventListener("click", () => start(1));
  slow.addEventListener("click", () => start(0.75));
  return { play, slow };
}

function renderSmallButtons(buttons: { play: HTMLButtonElement; slow: HTMLButtonElement }, control: ControlState, line: number | undefined) {
  const disabled = smallButtonsDisabled(control, line);
  buttons.play.disabled = disabled.play;
  buttons.slow.disabled = disabled.slow;
}

/** Transport shared by the listening and dictogloss players. Only the former offers speed or seeking. */
export function waveformTransport(document: Document) {
  const element = document.createElement("div");
  element.className = "lh-player__main";
  const play = document.createElement("button");
  play.type = "button";
  play.className = "lh-player__play";
  const wave = document.createElement("div");
  wave.className = "lh-player__wave";
  wave.setAttribute("aria-hidden", "true");
  const row = document.createElement("div");
  row.className = "lh-player__row";
  const time = document.createElement("span");
  time.className = "lh-player__time";
  row.append(time);
  element.append(play, wave, row);
  return { element, play, wave, row, time };
}

export function drawPlayButton(play: HTMLButtonElement, state: ControlState["player"]["phase"], view: ReturnType<typeof playButtonView>, label: string = view.label) {
  play.dataset.state = state;
  play.classList.toggle("lh-player__play--loading", view.waiting);
  play.setAttribute("aria-label", label);
  if (play.dataset.icon !== view.icon) { play.dataset.icon = view.icon; play.innerHTML = ICONS[view.icon]; }
  // Kept focusable while busy, so a keyboard learner's focus never drops to the page.
  if (view.busy) play.setAttribute("aria-disabled", "true"); else play.removeAttribute("aria-disabled");
  if (view.waiting) play.setAttribute("aria-busy", "true"); else play.removeAttribute("aria-busy");
}

/** The large Play, the waveform, the time and the "1× | Slower" switch. */
export function fullPlayer(document: Document, status: HTMLElement, on: { play(): void; choose(rate: PlaybackRate): void }, name?: string) {
  const { element, play, wave, row, time } = waveformTransport(document);
  play.dataset.testid = "listening-play";
  const speed = document.createElement("div");
  speed.className = "lh-player__speed";
  speed.setAttribute("role", "group");
  speed.setAttribute("aria-label", "Speed");
  const normal = document.createElement("button");
  normal.type = "button";
  normal.textContent = "1×";
  normal.dataset.testid = "listening-rate-normal";
  const slow = document.createElement("button");
  slow.type = "button";
  slow.textContent = "Slower";
  slow.title = SLOWER_TITLE;
  slow.dataset.testid = "listening-slow";
  speed.append(normal, slow);
  // Keep the tab order (Play, 1×, Slower, Regenerate). CSS places the status slot visually before speed.
  row.append(speed, status);
  play.addEventListener("click", () => on.play());
  normal.addEventListener("click", () => on.choose(1));
  slow.addEventListener("click", () => on.choose(0.75));
  return {
    element, wave, time,
    render(control: ControlState) {
      const view = playButtonView(control);
      drawPlayButton(play, control.player.phase, view, name ? `${view.label} ${name}` : view.label);
      normal.setAttribute("aria-pressed", String(control.chosen === 1));
      slow.setAttribute("aria-pressed", String(control.chosen === 0.75));
    },
  };
}

/** In place of the full player: the small Play and Slower of a dialogue's line rows, playing the whole clip. */
export function compactButtons(document: Document, start: (rate: PlaybackRate) => void) {
  const element = document.createElement("div");
  element.className = "lh-player__compact";
  const buttons = smallPlayButtons(document, start);
  element.append(buttons.play, buttons.slow);
  return { element, render: (control: ControlState) => renderSmallButtons(buttons, control, undefined) };
}

function regenerateButton(document: Document, run: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "lh-listening-regenerate lh-listening-regenerate__link";
  button.textContent = "Regenerate audio";
  button.dataset.testid = "listening-regenerate";
  button.title = REGENERATE_NOTE;
  button.addEventListener("click", () => { if (!button.hidden && button.getAttribute("aria-disabled") !== "true") run(); });
  const note = document.createElement("p");
  note.className = "lh-listening-regenerate__note";
  note.id = `lh-listening-regenerate-${Math.random().toString(36).slice(2)}`;
  note.textContent = REGENERATE_NOTE;
  note.hidden = true;
  button.setAttribute("aria-describedby", note.id);
  return { button, note };
}

/** A live status and retry fallback. In the full player a busy message takes the action's slot without moving focus. */
export function statusLine(document: Document, on: { continueAnotherWay(): void; regenerate?: () => void }, compact = false) {
  const line = document.createElement("div");
  line.className = "lh-player__status";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const continueButton = document.createElement("button");
  continueButton.type = "button";
  continueButton.className = "lh-listening-regenerate__link lh-player__continue";
  continueButton.textContent = "Continue another way";
  continueButton.dataset.testid = "listening-continue";
  continueButton.addEventListener("click", () => on.continueAnotherWay());
  const regenerate = on.regenerate && regenerateButton(document, on.regenerate);
  if (regenerate) line.append(regenerate.button, regenerate.note);
  line.append(status, continueButton);
  return {
    element: line,
    render(view: StatusView) {
      if (status.textContent !== view.text) status.textContent = view.text;
      status.toggleAttribute("data-announce-only", !!view.announceOnly);
      if (view.error) status.dataset.tone = "error"; else delete status.dataset.tone;
      continueButton.hidden = !view.offerContinue;
      if (regenerate) {
        regenerate.button.hidden = !view.offerRegenerate;
        if (view.blockRegenerate) regenerate.button.setAttribute("aria-disabled", "true");
        else regenerate.button.removeAttribute("aria-disabled");
        line.toggleAttribute("data-replacing", !!view.replaceRegenerate);
      }
      if (compact) line.hidden = !view.text && !view.offerContinue && !view.offerRegenerate;
    },
  };
}

/** A dialogue's line rows: each names its line and speaker (never the words) and has its own Play and Slower. With
 * `speaking`, the row being heard is marked, and every change of that line or of Pause is passed on. */
export function lineRows(document: Document, lines: Pick<LineControls, "labels" | "speakers" | "speaking">, start: (rate: PlaybackRate, line: number) => void) {
  const list = document.createElement("ul");
  list.className = "lh-listening-lines";
  list.dataset.testid = "listening-lines";
  list.setAttribute("aria-label", "Replay single lines");
  const items: HTMLElement[] = [];
  const buttons: { play: HTMLButtonElement; slow: HTMLButtonElement }[] = [];
  lines.labels.forEach((text, index) => {
    const item = document.createElement("li");
    item.className = "lh-listening-lines__item";
    const speaker = lines.speaking?.speakers[index];
    if (speaker !== undefined) item.dataset.speaker = String(speaker);
    const name = document.createElement("span");
    name.className = "lh-listening-lines__label";
    const who = lines.speakers?.[index];
    if (who && who.name && text.endsWith(who.name)) {
      const speakerName = document.createElement("span");
      speakerName.className = "lh-listening-lines__speaker";
      speakerName.textContent = who.name;
      if (who.lang) speakerName.lang = who.lang;
      name.append(text.slice(0, text.length - who.name.length), speakerName);
    } else name.textContent = text;
    const controls = smallPlayButtons(document, rate => start(rate, index + 1), text);
    item.append(name, controls.play, controls.slow);
    list.append(item);
    items.push(item);
    buttons.push(controls);
  });
  let marked: { line: number | undefined; paused: boolean } = { line: undefined, paused: false };
  return {
    element: list,
    render(control: ControlState, available: boolean) {
      list.hidden = !available;
      for (const [index, controls] of buttons.entries()) renderSmallButtons(controls, control, index + 1);
    },
    /** `line` is being heard (undefined: none), paused or not. */
    markSpeaking(line: number | undefined, paused: boolean) {
      if (!lines.speaking) return;
      const next = { line, paused: line !== undefined && paused };
      if (next.line === marked.line && next.paused === marked.paused) return;
      marked = next;
      for (const [index, item] of items.entries()) {
        if (index + 1 === next.line) item.dataset.speaking = "true";
        else delete item.dataset.speaking;
      }
      lines.speaking.changed(next.line, next.paused);
    },
  };
}
