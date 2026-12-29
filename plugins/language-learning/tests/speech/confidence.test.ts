/** Listening and dialogue questions ask for the app's Confidence slider on their option questions only. */
import type { EditorProps } from "../../src/speech/question-props.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { Compile } from "typebox/compile";
import type { PluginConfidencePickerProps, PluginQuestionAnswerState } from "learnharness-plugin-api";
import { answerSchema, type ListeningAnswer, type ListeningPayload } from "../../src/speech/contract.ts";
import { dialogueAnswerSchema, type DialogueAnswer, type DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { mountAnswerEditor } from "../../src/speech/editor.ts";
import { mountDialogueEditor, type DisplaySettings } from "../../src/speech/dialogue-editor.ts";
import { mountAnswered, type AnsweredContext } from "../../src/speech/views.ts";
import { mountDialogueAnswered } from "../../src/speech/dialogue-views.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import { answerWidgets, optionButtons, optionWidgets, pickOption } from "../option-widgets.ts";

// linkedom (the app's DOM for tests) is loaded untyped: its declarations do not check under this plugin's settings.
const { document } = (createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } }).parseHTML("<html><body></body></html>");
const audio = { text: "¿Quieres café?", language: "es" };
const choice: ListeningPayload = { target: [], audio, format: "choice", options: [{ label: "Sí" }, { label: "No" }], correctAnswer: "Sí" };
const recall: ListeningPayload = { target: [], audio, format: "recall", correctAnswer: "Sí, gracias." };
const dialogue: DialoguePayload = { target: [], language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "Hola" }, { speaker: "B", text: "Hola" }],
  questions: [
    { format: "choice", prompt: "One?", options: [{ label: "x" }, { label: "y" }], correctAnswer: "x" },
    { format: "recall", prompt: "Two?", correctAnswer: "z" },
    { format: "choice", prompt: "Three?", options: [{ label: "p" }, { label: "q" }], correctAnswer: "p" },
  ] } as DialoguePayload;
const display: DisplaySettings = { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} };

type Slider = { container: HTMLElement; props: PluginConfidencePickerProps; disposed: boolean };
const pickers = (sliders: Slider[]) => ({
  ...optionWidgets,
  mountConfidencePicker(container: HTMLElement, props: PluginConfidencePickerProps) {
    const slider: Slider = { container, props, disposed: false };
    sliders.push(slider);
    return { update(next: Partial<PluginConfidencePickerProps>) { slider.props = { ...slider.props, ...next }; }, focus() {}, dispose() { slider.disposed = true; } };
  },
});
function editorProps<Q>(payload: Q, states: PluginQuestionAnswerState[] = []): EditorProps<Q> {
  return { input: { question: "Listen.", payload }, chatId: "c", questionId: "q1", contractVersion: 1, variant: "probe", signal: new AbortController().signal,
    active: true, answer: { status: "empty" }, onChange: state => { states.push(state); } };
}
function press(node: HTMLElement, key: string, modifiers: Partial<KeyboardEvent> = {}) {
  const event = Object.assign(new document.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key, ...modifiers });
  node.dispatchEvent(event);
  return event.defaultPrevented;
}
function listened(store: ReturnType<typeof createPlaybackStore>) {
  store.update("q1", record => ({ ...record, completed: true, listenedOnce: true, rates: [1] }));
}

test("a choice listening question saves the slider's value with the picked option; a recall question has no slider", async () => {
  const store = createPlaybackStore();
  const sliders: Slider[] = [], states: PluginQuestionAnswerState[] = [];
  const container = document.createElement("div");
  const handle = mountAnswerEditor(container, editorProps(choice, states), store, pickers(sliders));
  assert.equal(sliders.length, 1);
  assert.equal(sliders[0]!.container.previousElementSibling?.firstElementChild?.getAttribute("role"), "radiogroup", "right under the options, as on a quiz");
  assert.equal(sliders[0]!.props.value, 50);
  listened(store);
  await sliders[0]!.props.onChange(90);
  assert.equal(states.at(-1)!.status, "unready", "nothing picked yet");
  pickOption(container, "Sí");
  const ready = states.at(-1)!;
  assert.deepEqual(ready, { status: "ready", value: { status: "answered", choice: "Sí", confidence: 90, playbackRates: [1] } });
  assert.ok(Compile(answerSchema).Check((ready as { value: unknown }).value));
  await sliders[0]!.props.onChange(0);
  assert.deepEqual((states.at(-1) as unknown as { value: { confidence: number } }).value.confidence, 0);
  const count = states.length;
  assert.equal(press(optionButtons(container)[0]!, "ArrowLeft"), true);
  assert.equal(states.length, count, "Left clamps at 0 without republishing");
  store.update("q1", record => ({ ...record, audioUnavailable: true }));
  assert.equal(sliders[0]!.props.disabled, true);
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "audio_unavailable" } }, "no confidence without audio");
  handle.dispose();
  assert.equal(sliders[0]!.disposed, true);

  const typed: Slider[] = [];
  mountAnswerEditor(document.createElement("div"), editorProps(recall), createPlaybackStore(), pickers(typed)).dispose();
  assert.deepEqual(typed, [], "typed answers have no confidence");
});

test("a dialogue saves one confidence on each picked answer; typed answers get none", async () => {
  const store = createPlaybackStore();
  const sliders: Slider[] = [], states: PluginQuestionAnswerState[] = [];
  const container = document.createElement("div");
  const handle = mountDialogueEditor(container, editorProps(dialogue, states), store, display, pickers(sliders));
  assert.deepEqual(sliders.map(slider => slider.props.label), ["Confidence for question 1", "Confidence for question 3"]);
  for (const slider of sliders) assert.ok(slider.container.closest(".lh-listening-dialogue-question"), "inside its own question");
  listened(store);
  pickOption(container, "x");
  const row = optionButtons(container).find(button => button.getAttribute("data-label") === "q")!;
  assert.equal(press(row, "ArrowUp"), false, "the plugin leaves Up/Down to the native list");
  assert.equal(press(row, "ArrowLeft", { altKey: true }), false);
  assert.equal(press(row, "ArrowRight", { isComposing: true }), false);
  assert.deepEqual(sliders.map(slider => slider.props.value), [50, 50]);
  assert.equal(press(row, "ArrowLeft"), true);
  assert.deepEqual(sliders.map(slider => slider.props.value), [50, 30], "only the choice list's own confidence changes");
  pickOption(container, "q");
  const textarea = container.querySelector("textarea")!;
  textarea.value = "z";
  textarea.dispatchEvent(new document.defaultView!.Event("input"));
  const ready = states.at(-1) as { status: string; value: { answers: unknown[] } };
  assert.equal(ready.status, "ready");
  assert.deepEqual(ready.value.answers, [{ choice: "x", confidence: 50 }, { text: "z" }, { choice: "q", confidence: 30 }]);
  assert.ok(Compile(dialogueAnswerSchema).Check(ready.value));
  store.update("q1", record => ({ ...record, audioUnavailable: true }));
  assert.ok(sliders.every(slider => slider.props.disabled));
  const count = states.length;
  assert.equal(press(row, "ArrowRight"), false);
  assert.equal(states.length, count);
  handle.dispose();
  assert.ok(sliders.every(slider => slider.disposed));
});

const answeredProps = <Q, A>(payload: Q, answer: A): AnsweredContext<Q, A> =>
  ({ input: { question: "Listen.", payload }, chatId: "c", questionId: "q1", contractVersion: 1, variant: "probe", signal: new AbortController().signal, answer });
const readouts = (values: number[]) => ({
  ...optionWidgets,
  ...answerWidgets, mountMarkdown: () => ({ update() {}, dispose() {} }), mountBadge: () => ({ update() {}, dispose() {} }),
  mountConfidenceReadout(container: HTMLElement, props: { value: number }) {
    values.push(props.value);
    container.textContent = `confidence ${props.value}`;
    return { update() {}, dispose() {} };
  },
}) as never;
const load = async () => { throw new Error("no audio in tests"); };

test("answered views show the saved confidence under each picked answer only", () => {
  const listening: number[] = [];
  const container = document.createElement("div");
  mountAnswered(container, answeredProps<ListeningPayload, ListeningAnswer>(choice, { status: "answered", choice: "Sí", confidence: 0, playbackRates: [1] }), { ui: readouts(listening), load, store: createPlaybackStore() });
  assert.deepEqual(listening, [0]);
  const confidence = container.querySelector(".lh-listening-confidence-readout");
  const transcript = confidence?.previousElementSibling;
  assert.ok(transcript?.classList.contains("lh-listening-transcript"));
  assert.equal(transcript?.previousElementSibling?.firstElementChild?.getAttribute("role"), "list");
  assert.equal(confidence?.textContent, "confidence 0");
  const none: number[] = [];
  mountAnswered(document.createElement("div"), answeredProps<ListeningPayload, ListeningAnswer>(recall, { status: "answered", text: "sí", playbackRates: [1] }), { ui: readouts(none), load, store: createPlaybackStore() });
  mountAnswered(document.createElement("div"), answeredProps<ListeningPayload, ListeningAnswer>(choice, { status: "audio_unavailable" }), { ui: readouts(none), load, store: createPlaybackStore() });
  assert.deepEqual(none, []);
  const heard: number[] = [];
  mountDialogueAnswered(document.createElement("div"), answeredProps<DialoguePayload, DialogueAnswer>(dialogue, { status: "answered", answers: [{ choice: "x", confidence: 70 }, { text: "z" }, { choice: "q", confidence: 30 }], playback: { playbackRates: [1], lineReplays: [] } }), { ui: readouts(heard), load: load as never, store: createPlaybackStore() });
  assert.deepEqual(heard, [70, 30]);
});
