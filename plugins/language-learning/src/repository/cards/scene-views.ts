/** The correction scene's card: the scene's place as its title,
 * the setting under it, the audio row, then one bubble per line in order, the learner's own bubble where learnerLineAt puts it. The learner's bubble is tagged "You
 * wrote" or "Written for you"; the awkward part of their line and the natural part of the native's line are marked as a
 * pair, with the why line under the native's line, all visible on open. The reply box sits under "Your turn" and the
 * tutor's turn. Answered, the whole scene stays, with the reply as a bubble tagged "Your reply", then the committed
 * answer as on a typed task. */
import type { PluginQuestionEditorHandle, PluginQuestionEditorProps, PluginQuestionMountContext } from "learnharness-plugin-api";
import { element } from "../../speech/dom.ts";
import { DONT_KNOW_LABEL } from "../../speech/dont-know.ts";
import { combine, markdown, type AnsweredContext, type Ui } from "../../speech/views.ts";
import { baseLanguage } from "../../speech/engine/provider.ts";
import { isDontKnow } from "../questions/typed-task.ts";
import { answeredParts, appendCommitted, mountTypedEditor } from "./typed-views.ts";
import { learnerPlace, type SceneAnswer, type ScenePayload } from "../questions/correction-scene.ts";
import type { SpeedMemory } from "../../speech/playback-state.ts";
import { mountSceneAudio, sceneVoicing, type SceneAudioOptions, type SceneBubble, type SceneSetup } from "./scene-audio.ts";
import { inLanguage } from "../page/words-nodes.ts";

/** The host widgets the card mounts: Markdown, and buttons for the audio. */
type SceneUi = Ui & Pick<SceneAudioOptions["ui"], "mountButton">;

const YOU_WROTE = "You wrote";
const WRITTEN_FOR_YOU = "Written for you";
const YOUR_REPLY = "Your reply";
const YOUR_TURN = "Your turn";

/** What the card needs to play the scene. `setup` reads the speech settings when the card mounts. */
export type SceneAudioDeps = Omit<SceneAudioOptions, "signal" | "ui" | "speed"> & {
  setup(): Promise<SceneSetup>;
  /** Where a scene's speed switch is kept. */
  speedFor?(questionId: string, chatId: string): SpeedMemory;
};

/** The line's words, with `part` (its first place) in a mark. */
function words(document: Document, text: string, language: string, part: string | undefined, markClass: string): { node: HTMLElement; mark?: HTMLElement } {
  // The line in the app's reading font, as content on its own cards.
  const node = element(document, "span", "lh-scene-bubble__text lh-prose");
  inLanguage(node, language);
  const at = part ? text.indexOf(part) : -1;
  if (!part || at < 0) { node.textContent = text; return { node }; }
  const mark = element(document, "mark", `lh-scene-mark ${markClass}`, part);
  node.append(text.slice(0, at), mark, text.slice(at + part.length));
  return { node, mark };
}

function bubble(document: Document, who: string, mine: boolean): HTMLElement {
  const node = element(document, "li", `lh-scene-bubble ${mine ? "lh-scene-bubble--me" : "lh-scene-bubble--other"}`);
  node.append(element(document, "div", "lh-scene-bubble__who", who));
  return node;
}

/** The title and the bubbles, with the reply last when given. */
function renderScene(container: HTMLElement, props: { input: { question: string; payload: ScenePayload }; chatId: string; questionId: string; signal: AbortSignal }, ui: SceneUi, reply?: SceneAnswer, audio?: SceneAudioDeps): { bubbles: SceneBubble[]; root: HTMLElement; dispose(): void } {
  const document = container.ownerDocument;
  const { payload, question } = props.input;
  const cleanups: (() => void)[] = [];
  const dispose = combine(cleanups);
  const root = element(document, "div", "lh-scene");
  container.append(root);
  cleanups.push(() => root.remove());
  const bubbles: SceneBubble[] = [];
  try {
    cleanups.push(markdown(root, ui, "lh-scene__title", question, props.signal));
    // The situation, in the language the tutor explains in, above the conversation and never spoken.
    if (payload.setting) cleanups.push(markdown(root, ui, "lh-scene__setting", payload.setting, props.signal));
    // The audio row goes here, once the speech settings are read; the bubbles never wait for it.
    const audioSlot = element(document, "div", "lh-scene__audio");
    root.append(audioSlot);
    const list = element(document, "ol", "lh-scene__bubbles");
    root.append(list);
    const roles = new Map(payload.speakers.map(speaker => [speaker.role.trim().toLocaleLowerCase(), speaker.role.trim()]));
    const learner = () => {
      const mine = payload.learnerLine;
      const node = bubble(document, mine.kind === "wrote" ? YOU_WROTE : WRITTEN_FOR_YOU, true);
      const { node: text, mark } = words(document, mine.text, payload.language, payload.moment === "unnatural" ? mine.awkwardPart : undefined, "lh-scene-mark--awkward");
      node.append(text);
      list.append(node);
      bubbles.push({ kind: "learner", element: node, ...(mark ? { mark } : {}) });
    };
    const place = learnerPlace(payload);
    payload.lines.forEach((line, index) => {
      if (index === place) learner();
      const node = bubble(document, roles.get(line.speaker.trim().toLocaleLowerCase()) ?? line.speaker.trim(), false);
      const { node: text, mark } = words(document, line.text, payload.language, line.naturalPart, "lh-scene-mark--natural");
      node.append(text);
      list.append(node);
      if (line.naturalPart !== undefined && line.why) cleanups.push(markdown(node, ui, "lh-scene-bubble__why", line.why, props.signal));
      bubbles.push({ kind: "line", line: index, element: node, ...(mark ? { mark } : {}) });
    });
    if (place >= payload.lines.length) learner();
    if (reply) {
      const node = bubble(document, YOUR_REPLY, true);
      const dontKnow = isDontKnow(reply);
      const text = element(document, "span", dontKnow ? "lh-scene-bubble__text lh-typed-dont-know" : "lh-scene-bubble__text lh-prose", dontKnow ? DONT_KNOW_LABEL : (reply as { text: string }).text);
      if (!dontKnow) inLanguage(text, payload.language);
      node.append(text);
      list.append(node);
      bubbles.push({ kind: "reply", element: node });
    }
    if (audio) {
      let stopped = false, release: (() => void) | undefined;
      cleanups.push(() => { stopped = true; release?.(); });
      // A status that cannot be read leaves the card as it is: text, and answerable.
      void audio.setup().then(setup => {
        if (stopped || props.signal.aborted) return;
        // The reply is spoken by the single-clip path, so only while its model speaks the scene's language.
        const single = setup.single;
        const spoken = reply && !isDontKnow(reply) && single?.ready && single.languages.includes(baseLanguage(payload.language)) ? { text: (reply as { text: string }).text } : null;
        release = mountSceneAudio(audioSlot, bubbles, payload, sceneVoicing(payload, setup), { ...audio, ui, signal: props.signal, ...(audio.speedFor ? { speed: audio.speedFor(props.questionId, props.chatId) } : {}) }, spoken);
      }, () => undefined);
    }
  } catch (error) { dispose(); throw error; }
  return { bubbles, root, dispose };
}

/** Open scene: the title and the bubbles. */
export function mountSceneQuestion(container: HTMLElement, props: PluginQuestionMountContext<ScenePayload>, deps: { ui: SceneUi; audio?: SceneAudioDeps }): () => void {
  if (props.signal.aborted) return () => {};
  return renderScene(container, props, deps.ui, undefined, deps.audio).dispose;
}

/** The reply box: "Your turn", the tutor's turn, then the typed task's text box, and "I don't know" at the bottom right,
 * right above the host's "Submit answer" (the host's footer row is not the plugin's to fill). */
export function mountSceneEditor(container: HTMLElement, props: PluginQuestionEditorProps<ScenePayload>): PluginQuestionEditorHandle {
  const document = container.ownerDocument;
  const turn = element(document, "div", "lh-scene-turn");
  turn.append(element(document, "div", "lh-scene-turn__label", YOUR_TURN));
  const text = element(document, "p", "lh-scene-turn__text lh-prose", props.input.payload.turn);
  inLanguage(text, props.input.payload.language);
  turn.append(text);
  container.append(turn);
  const editor = mountTypedEditor(container, props as never);
  container.lastElementChild?.classList.add("lh-scene-editor");
  const dispose = () => { try { editor.dispose(); } finally { turn.remove(); } };
  props.signal.addEventListener("abort", () => turn.remove(), { once: true });
  return { update: next => editor.update(next), focus: () => editor.focus(), dispose };
}

/** Answered scene: every bubble and the reply, then "The answer", "Also accepted" (only when given) and "Why". */
export function mountSceneAnswered(container: HTMLElement, props: AnsweredContext<ScenePayload, SceneAnswer>, deps: { ui: SceneUi; audio?: SceneAudioDeps }): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const { signal } = props;
  const scene = renderScene(container, props, deps.ui, props.answer, deps.audio);
  const cleanups: (() => void)[] = [scene.dispose];
  const dispose = combine(cleanups);
  try {
    const parts = answeredParts(props.input.payload as never, props.answer);
    const body = element(document, "div", "lh-listening-answered lh-scene__committed");
    container.append(body);
    cleanups.push(() => body.remove());
    appendCommitted(body, deps.ui, signal, parts, cleanups);
  } catch (error) { dispose(); throw error; }
  return dispose;
}
