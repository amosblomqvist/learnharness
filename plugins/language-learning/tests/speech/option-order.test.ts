/** An answered listening or dialogue question shows its options in the order the learner saw them while it was
 * pending, rebuilt from the question id. Nothing about the order is saved. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { PluginQuestionEditorProps } from "learnharness-plugin-api";
import type { ListeningPayload } from "../../src/speech/contract.ts";
import type { DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { mountAnswerEditor } from "../../src/speech/editor.ts";
import { mountDialogueEditor, type DisplaySettings } from "../../src/speech/dialogue-editor.ts";
import { mountAnswered } from "../../src/speech/views.ts";
import { mountDialogueAnswered } from "../../src/speech/dialogue-views.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";

// linkedom (the app's DOM for tests) is loaded untyped: its declarations do not check under this plugin's settings.
const { document } = (createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } }).parseHTML("<html><body></body></html>");
const ui = { mountMarkdown: () => ({ update() {}, dispose() {} }), mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) } as never;
const pickers = { mountConfidencePicker: () => ({ update() {}, focus() {}, dispose() {} }) };
const display: DisplaySettings = { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} };
const load = async () => { throw new Error("no audio in tests"); };
const LABELS = ["eins", "zwei", "drei", "vier", "fünf"];
const options = LABELS.map(label => ({ label }));
const base = (payload: unknown, questionId: string) => ({ input: { question: "Hör zu.", payload }, chatId: "c", questionId, contractVersion: 1, variant: "teach", signal: new AbortController().signal });
const editor = (payload: unknown, questionId: string) => ({ ...base(payload, questionId), active: true, answer: { status: "empty" }, onChange() {} }) as unknown as PluginQuestionEditorProps<never>;
const pendingOrder = (root: HTMLElement) => [...root.querySelectorAll(".lh-listening-option > span")].map(node => node.textContent);
const answeredOrder = (root: HTMLElement) => [...root.querySelectorAll(".lh-listening-option__label")].map(node => node.textContent);

test("an answered listening question keeps the order the learner saw, for every question id", () => {
  const payload: ListeningPayload = { target: [], audio: { text: "Drei.", language: "de" }, format: "choice", options, correctAnswer: "drei" };
  let shuffled = 0;
  for (const id of ["q1", "q2", "q3", "q4", "q-7f3a"]) {
    const pending = document.createElement("div");
    mountAnswerEditor(pending, editor(payload, id), createPlaybackStore(), pickers);
    const answered = document.createElement("div");
    mountAnswered(answered, { ...base(payload, id), answer: { status: "answered", choice: "drei", playbackRates: [1] } } as never, { ui, load, store: createPlaybackStore() });
    assert.deepEqual(answeredOrder(answered), pendingOrder(pending), id);
    if (pendingOrder(pending).join() !== LABELS.join()) shuffled++;
  }
  assert.ok(shuffled > 0, "the pending order is shuffled, so the test sees a real order");
});

test("an answered dialogue question keeps each question's order the learner saw", () => {
  const payload = { target: [], language: "de", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "Hallo" }, { speaker: "B", text: "Hallo" }],
    questions: [{ format: "choice", prompt: "Eins?", options, correctAnswer: "eins" }, { format: "choice", prompt: "Zwei?", options, correctAnswer: "zwei" }] } as DialoguePayload;
  for (const id of ["q1", "q2", "q3"]) {
    const pending = document.createElement("div");
    mountDialogueEditor(pending, editor(payload, id), createPlaybackStore(), display, pickers);
    const answered = document.createElement("div");
    mountDialogueAnswered(answered, { ...base(payload, id), answer: { status: "answered", answers: [{ choice: "eins", confidence: 50 }, { choice: "zwei", confidence: 50 }], playback: { playbackRates: [1], lineReplays: [] } } } as never, { ui, load, store: createPlaybackStore() });
    assert.deepEqual(answeredOrder(answered), pendingOrder(pending), id);
  }
});
