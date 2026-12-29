/** The correction scene's audio. The scene is one dialogue clip in bubble order, made on the first Play and never played
 * by itself. The learner's line is spoken in the kept last voice with three or more dialogue voices, else in a voice no
 * speaker of the scene uses, else in the main listening voice; only when none is free is it text only, with no Play
 * button, and the rest still plays. One control row: "Play all", which becomes Pause while the scene plays and Resume
 * after, and at its right end a speed switch that stays on for every playback. Each voiced bubble has a small Play
 * button in its top corner; the reply's speaks the reply as written, in the learner's voice, made on the first press.
 * "Play all" marks the line being spoken (its mark pulses) and plays the scene's lines only, never the reply. The
 * chosen speed is kept with the question; slow playback is not recorded for a scene's answer. Without speech, or when
 * the audio fails, the card stays a text card that can be answered. */
import type { PluginFrontendContext, PluginWidgetHandle } from "learnharness-plugin-api";
import { createSpeechPlayer, type LineRange, type LoadedAudio, type PlaybackSlot, type PlayerMedia, type PlayerState } from "../../speech/player.ts";
import { element } from "../../speech/dom.ts";
import type { LoadDialogue } from "../../speech/dialogue-views.ts";
import { roleKey } from "../../speech/dialogue-contract.ts";
import type { PlaybackRate } from "../../speech/engine/limits.ts";
import type { SpeedMemory } from "../../speech/playback-state.ts";
import { learnerPlace, learnerVoice, type ScenePayload } from "../questions/correction-scene.ts";

/** One bubble of the scene: a speaker's line (by its place in lines), the learner's line, or the reply. */
export type SceneBubble = { kind: "line"; line: number; element: HTMLElement; mark?: HTMLElement }
  | { kind: "learner"; element: HTMLElement; mark?: HTMLElement }
  | { kind: "reply"; element: HTMLElement };

/** What the card needs from the speech settings: whether dialogue voices are set up, which, the main listening voice,
 * and whether that voice's model can speak a single clip in a language (the reply). */
export type SceneSetup = { ready: boolean; voices: readonly { voiceId: string }[]; mainVoiceId?: string; single?: { ready: boolean; languages: readonly string[] } };
/** How the scene is voiced. `clipLines` gives each bubble (in display order, the reply left out) its 1-based line in the
 * clip, or undefined for the learner's line while it is text only. `learnerVoiceId` is the learner's voice in this
 * scene, null when none is free. */
type SceneVoicing = { mode: "none" } | { mode: "voiced"; lines: { text: string; voiceId: string }[]; learnerSpoken: boolean; learnerVoiceId: string | null; clipLines: (number | undefined)[] };

const NO_SPEECH = "Text-to-speech isn't set up, so this scene is text only.";
const STILL_ANSWERABLE = "You can still read the scene and answer.";
const PLAY_ALL = "Play all";
const PLAY_ALL_LABEL = "Play the whole scene";
const PAUSE = "Pause";
const RESUME = "Resume";
/** The speed switch and its two settings. */
const SPEED_LABEL = "Speed";
const NORMAL_SPEED = "1×";
const NORMAL_SPEED_LABEL = "Normal speed";
const SLOW_SPEED = "Slower";
const SLOW_SPEED_LABEL = "0.75 times normal speed";
/** The player's approved sentence, in place of the server's error. */
const AUDIO_FAILED = "Audio could not be played. Press Play to try again.";
/** The player's line on a line without timings, about a scene. */
const LINE_ALONE = "This line can't be replayed on its own. Play the whole scene instead.";
/** The play triangle and the pause bars, drawn like the host's own icons. */
const svg = (paths: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
export const PLAY_ICON = svg('<polygon points="6 3 20 12 6 21 6 3"/>');
export const PAUSE_ICON = svg('<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>');
const SLOW: PlaybackRate = 0.75;

/** The voiced lines in bubble order. Text only (none) while dialogue voices are not set up, or when the scene was posed
 * without voices. */
export function sceneVoicing(payload: ScenePayload, setup: SceneSetup): SceneVoicing {
  if (!setup.ready || payload.speakers.some(speaker => !speaker.voiceId)) return { mode: "none" };
  const voices = new Map(payload.speakers.map(speaker => [roleKey(speaker.role), speaker.voiceId!]));
  // A voice no speaker of this scene uses; text only when none is free.
  const learner = learnerVoice(payload.speakers.map(speaker => speaker.voiceId!), setup);
  const lines: { text: string; voiceId: string }[] = [];
  const clipLines: (number | undefined)[] = [];
  const place = learnerPlace(payload);
  const addLearner = () => {
    if (learner) { lines.push({ text: payload.learnerLine.text, voiceId: learner }); clipLines.push(lines.length); }
    else clipLines.push(undefined);
  };
  payload.lines.forEach((line, index) => {
    if (index === place) addLearner();
    lines.push({ text: line.text, voiceId: voices.get(roleKey(line.speaker)) ?? "" });
    clipLines.push(lines.length);
  });
  if (place >= payload.lines.length) addLearner();
  return { mode: "voiced", lines, learnerSpoken: learner !== null, learnerVoiceId: learner, clipLines };
}

/** One clip of `text` in the voice `voiceId`, through the single-clip speech path (cached like any clip). */
type LoadReply = (text: string, language: string, voiceId: string) => Promise<LoadedAudio>;

export interface SceneAudioOptions {
  load: LoadDialogue;
  /** The reply's clip; without it the reply has no Play button. */
  loadReply?: LoadReply;
  slot: PlaybackSlot;
  signal: AbortSignal;
  /** Where the speed switch is kept; without it the card starts at 1× each time. */
  speed?: SpeedMemory;
  /** The host's buttons. */
  ui: Pick<PluginFrontendContext["ui"], "mountButton">;
  /** Test seams; the browser's Audio and object URLs by default. */
  media?: () => PlayerMedia;
  createURL?: (blob: Blob) => string;
  revokeURL?: (url: string) => void;
  watch?: (tick: () => void) => () => void;
}

/** The reply to speak: its text, when the main voice's model speaks the scene's language. */
type SceneReply = { text: string } | null;

/** A plugin button of the speed switch: a toggle, so it says whether it is the speed in use. */
function speedButton(document: Document, text: string, label: string): HTMLButtonElement {
  const node = element(document, "button", "lh-listening-button lh-scene-speed__option", text);
  node.type = "button";
  node.setAttribute("aria-label", label);
  node.setAttribute("aria-pressed", "false");
  return node;
}

type ButtonProps = Parameters<SceneAudioOptions["ui"]["mountButton"]>[1];

/** The control row and status line in `slot`, and a Play button in each voiced bubble's corner. Returns its cleanup. */
export function mountSceneAudio(slot: HTMLElement, bubbles: readonly SceneBubble[], payload: ScenePayload, voicing: SceneVoicing, options: SceneAudioOptions, reply: SceneReply = null): () => void {
  const document = slot.ownerDocument;
  if (voicing.mode === "none") {
    const note = element(document, "p", "lh-scene__note", NO_SPEECH);
    slot.append(note);
    return () => note.remove();
  }
  const added: HTMLElement[] = [];
  const handles: PluginWidgetHandle<ButtonProps>[] = [];
  const mount = (container: HTMLElement, props: ButtonProps) => {
    const handle = options.ui.mountButton(container, props, { signal: options.signal });
    handles.push(handle);
    return handle;
  };
  let rate: PlaybackRate = options.speed?.current() ?? 1;
  const row = element(document, "div", "lh-scene-audio");
  const controls = element(document, "div", "lh-scene-audio__row");
  const mainSlot = element(document, "span", "lh-scene-audio__main");
  const speed = element(document, "div", "lh-scene-speed");
  speed.setAttribute("role", "group");
  speed.setAttribute("aria-label", SPEED_LABEL);
  const normal = speedButton(document, NORMAL_SPEED, NORMAL_SPEED_LABEL);
  const slow = speedButton(document, SLOW_SPEED, SLOW_SPEED_LABEL);
  slow.title = SLOW_SPEED_LABEL;
  speed.append(normal, slow);
  controls.append(mainSlot, speed);
  const status = element(document, "p", "lh-scene-audio__status");
  status.setAttribute("role", "status");
  row.append(controls, status);
  slot.append(row);
  added.push(row);
  const media = options.media ?? (() => new Audio());
  const urls = { createURL: options.createURL ?? ((blob: Blob) => URL.createObjectURL(blob)), revokeURL: options.revokeURL ?? ((url: string) => URL.revokeObjectURL(url)) };
  let state: PlayerState = { phase: "idle" };
  let replyState: PlayerState = { phase: "idle" };
  /** The status line shows the player that changed last. */
  let shown: "scene" | "reply" = "scene";
  let render = () => {};
  const speaking = (line: number | undefined) => {
    bubbles.filter(bubble => bubble.kind !== "reply").forEach((bubble, index) => {
      if (line !== undefined && voicing.clipLines[index] === line) bubble.element.dataset.speaking = "true";
      else delete bubble.element.dataset.speaking;
    });
  };
  const player = createSpeechPlayer({
    load: request => options.load(voicing.lines, payload.language, request),
    lineRange: (line: number, clip: LoadedAudio): LineRange | undefined => clip.segments?.[line - 1] ?? undefined,
    lineCount: voicing.lines.length,
    speakingChanged: speaking,
    audio: media,
    ...urls,
    ...(options.watch ? { watch: options.watch } : {}),
    slot: options.slot,
    lineUnavailableMessage: LINE_ALONE,
    loadFailedMessage: AUDIO_FAILED,
    changed: next => { state = next; shown = "scene"; render(); },
  });
  const voice = voicing.learnerVoiceId;
  const loadReply = options.loadReply;
  const replyPlayer = reply && voice && loadReply ? createSpeechPlayer({
    load: () => loadReply(reply.text, payload.language, voice),
    audio: media,
    ...urls,
    slot: options.slot,
    loadFailedMessage: AUDIO_FAILED,
    changed: next => { replyState = next; shown = "reply"; render(); },
  }) : null;
  const playAll = () => { void player.play(rate); };
  const main = mount(mainSlot, { label: PLAY_ALL, title: PLAY_ALL_LABEL, icon: PLAY_ICON, variant: "outline", size: "sm", onClick: playAll });
  const bubblePlays: { handle: PluginWidgetHandle<ButtonProps>; line: number }[] = [];
  const corner = (bubble: SceneBubble, label: string, onClick: () => void) => {
    const place = element(document, "span", "lh-scene-bubble__play");
    bubble.element.classList.add("lh-scene-bubble--playable");
    bubble.element.append(place);
    added.push(place);
    return mount(place, { label, icon: PLAY_ICON, iconOnly: true, variant: "ghost", size: "icon-xs", onClick });
  };
  bubbles.filter(bubble => bubble.kind !== "reply").forEach((bubble, index) => {
    const line = voicing.clipLines[index];
    // A line no voice is free for simply has no Play button.
    if (line === undefined) return;
    bubblePlays.push({ handle: corner(bubble, `Play ${voicing.lines[line - 1]!.text}`, () => { void player.play(rate, line); }), line });
  });
  const replyBubble = bubbles.find(bubble => bubble.kind === "reply");
  const replyPlay = replyPlayer && replyBubble && reply ? corner(replyBubble, `Play ${reply.text}`, () => { void replyPlayer.play(rate); }) : null;
  const setRate = (next: PlaybackRate) => {
    rate = next;
    player.setRate(next);
    replyPlayer?.setRate(next);
    options.speed?.choose(next);
    render();
  };
  normal.addEventListener("click", () => setRate(1));
  slow.addEventListener("click", () => setRate(SLOW));
  render = () => {
    const loading = state.phase === "loading";
    // Pause while the scene plays (a whole playback or one line), Resume once paused.
    if (state.phase === "playing") main.update({ label: PAUSE, title: PAUSE, icon: PAUSE_ICON, disabled: false, onClick: () => player.pause() });
    else if (state.phase === "paused") main.update({ label: RESUME, title: RESUME, icon: PLAY_ICON, disabled: false, onClick: () => { void player.resume(); } });
    else main.update({ label: PLAY_ALL, title: PLAY_ALL_LABEL, icon: PLAY_ICON, disabled: loading && state.line === undefined, onClick: playAll });
    for (const { handle, line } of bubblePlays) handle.update({ disabled: loading && state.line === line });
    replyPlay?.update({ disabled: replyState.phase === "loading" });
    normal.setAttribute("aria-pressed", String(rate === 1));
    slow.setAttribute("aria-pressed", String(rate === SLOW));
    // One status line: the message of the player that changed last; after a failure, that the scene still works.
    const current = shown === "reply" ? replyState : state;
    status.textContent = current.phase === "error" ? `${current.message ?? AUDIO_FAILED} ${STILL_ANSWERABLE}` : current.message ?? "";
  };
  // Space presses these buttons, so it stays with them. Enter follows the host: it presses a button the keyboard
  // focused, and after a click it does what the page's Enter does.
  const keys = (event: Event) => { if ((event as KeyboardEvent).key === " ") event.stopPropagation(); };
  row.addEventListener("keydown", keys);
  for (const bubble of bubbles) bubble.element.addEventListener("keydown", keys);
  render();
  // The saved speed arrives after the card is shown.
  const unsubscribeSpeed = options.speed?.subscribe(() => {
    const next = options.speed!.current();
    if (next !== rate) setRate(next);
  });
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unsubscribeSpeed?.();
    options.signal.removeEventListener("abort", dispose);
    player.dispose();
    replyPlayer?.dispose();
    speaking(undefined);
    for (const handle of handles) handle.dispose();
    for (const bubble of bubbles) { bubble.element.removeEventListener("keydown", keys); bubble.element.classList.remove("lh-scene-bubble--playable"); }
    for (const node of added) node.remove();
  };
  if (options.signal.aborted) dispose();
  else options.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
