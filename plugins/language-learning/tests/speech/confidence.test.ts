/** Listening and dialogue questions ask for the app's Confidence slider on their option questions only. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { PluginQuestionAnsweredContext, PluginQuestionEditorProps } from "learnharness-plugin-api";
import { CONFIDENCE_ID, type ListeningAnswer, type ListeningPayload } from "../../src/speech/contract.ts";
import { dialogueConfidenceId, type DialogueAnswer, type DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { mountAnswerEditor } from "../../src/speech/editor.ts";
import { mountDialogueEditor, type DisplaySettings } from "../../src/speech/dialogue-editor.ts";
import { mountAnswered } from "../../src/speech/views.ts";
import { mountDialogueAnswered } from "../../src/speech/dialogue-views.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";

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

type Slider = { id: string; container: HTMLElement; disabled: boolean; disposed: boolean };
function editorProps<Q>(payload: Q, sliders: Slider[]): PluginQuestionEditorProps<Q> {
  return { input: { question: "Listen.", payload }, chatId: "c", questionId: "q1", contractVersion: 1, variant: "probe", signal: new AbortController().signal,
    active: true, answer: { status: "empty" }, onChange() {},
    mountConfidence(container, id) {
      const slider: Slider = { id, container, disabled: false, disposed: false };
      sliders.push(slider);
      return { setDisabled(disabled) { slider.disabled = disabled; }, dispose() { slider.disposed = true; } };
    } } as PluginQuestionEditorProps<Q>;
}

test("a choice listening question mounts one slider below its options; a recall question none; audio unavailable grays it out", () => {
  const store = createPlaybackStore();
  const sliders: Slider[] = [];
  const container = document.createElement("div");
  const handle = mountAnswerEditor(container, editorProps(choice, sliders), store);
  assert.deepEqual(sliders.map(slider => slider.id), [CONFIDENCE_ID]);
  assert.equal(sliders[0]!.container.previousElementSibling?.getAttribute("role"), "radiogroup", "right under the options, as on a quiz");
  assert.equal(sliders[0]!.disabled, false);
  store.update("q1", record => ({ ...record, audioUnavailable: true }));
  assert.equal(sliders[0]!.disabled, true, "nothing can be picked, so no confidence is sent");
  handle.dispose();
  assert.equal(sliders[0]!.disposed, true);

  const typed: Slider[] = [];
  mountAnswerEditor(document.createElement("div"), editorProps(recall, typed), createPlaybackStore()).dispose();
  assert.deepEqual(typed, [], "typed answers have no confidence");
});

test("a dialogue mounts one slider per choice question, numbered like its grading; typed questions get none", () => {
  const store = createPlaybackStore();
  const sliders: Slider[] = [];
  const handle = mountDialogueEditor(document.createElement("div"), editorProps(dialogue, sliders), store, display);
  assert.deepEqual(sliders.map(slider => slider.id), ["1", "3"]);
  assert.deepEqual([0, 2].map(dialogueConfidenceId), ["1", "3"]);
  for (const slider of sliders) assert.ok(slider.container.closest(".lh-listening-dialogue-question"), "inside its own question");
  store.update("q1", record => ({ ...record, audioUnavailable: true }));
  assert.ok(sliders.every(slider => slider.disabled));
  handle.dispose();
  assert.ok(sliders.every(slider => slider.disposed));
});

function answeredProps<Q, A>(payload: Q, answer: A, mounted: string[]): PluginQuestionAnsweredContext<Q, A> {
  return { input: { question: "Listen.", payload }, chatId: "c", questionId: "q1", contractVersion: 1, variant: "probe", signal: new AbortController().signal, answer,
    mountConfidence(container: HTMLElement, id: string) { mounted.push(id); container.textContent = `confidence ${id}`; return () => {}; } } as PluginQuestionAnsweredContext<Q, A>;
}
const ui = { mountMarkdown: () => ({ update() {}, dispose() {} }), mountBadge: () => ({ update() {}, dispose() {} }) } as never;
const load = async () => { throw new Error("no audio in tests"); };

test("answered views place the app's confidence record under each picked answer only", () => {
  const listened: string[] = [];
  const container = document.createElement("div");
  mountAnswered(container, answeredProps<ListeningPayload, ListeningAnswer>(choice, { status: "answered", choice: "Sí", playbackRates: [1] }, listened), { ui, load, store: createPlaybackStore() });
  assert.deepEqual(listened, [CONFIDENCE_ID]);
  assert.match(container.innerHTML, /lh-listening-options--answered[\s\S]*confidence answer/);
  const typed: string[] = [];
  mountAnswered(document.createElement("div"), answeredProps<ListeningPayload, ListeningAnswer>(recall, { status: "answered", text: "sí", playbackRates: [1] }, typed), { ui, load, store: createPlaybackStore() });
  assert.deepEqual(typed, []);
  const unavailable: string[] = [];
  mountAnswered(document.createElement("div"), answeredProps<ListeningPayload, ListeningAnswer>(choice, { status: "audio_unavailable" }, unavailable), { ui, load, store: createPlaybackStore() });
  assert.deepEqual(unavailable, []);
  const dialogueIds: string[] = [];
  mountDialogueAnswered(document.createElement("div"), answeredProps<DialoguePayload, DialogueAnswer>(dialogue, { status: "answered", answers: [{ choice: "x" }, { text: "z" }, { choice: "q" }], playback: { playbackRates: [1], lineReplays: [] } }, dialogueIds), { ui, load: load as never, store: createPlaybackStore() });
  assert.deepEqual(dialogueIds, ["1", "3"]);
});
