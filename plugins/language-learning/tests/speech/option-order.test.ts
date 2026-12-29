/** Answered cards use saved letter maps; legacy cards keep the old shuffle without letters. */
import type { EditorProps } from "../../src/speech/question-props.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import type { ListeningPayload } from "../../src/speech/contract.ts";
import type { DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { mountAnswerEditor } from "../../src/speech/editor.ts";
import { mountDialogueEditor, type DisplaySettings } from "../../src/speech/dialogue-editor.ts";
import { mountAnswered } from "../../src/speech/views.ts";
import { mountDialogueAnswered } from "../../src/speech/dialogue-views.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import { answeredRows, optionButtons, optionWidgets } from "../option-widgets.ts";
import { dialogueOptionSeed, optionResult } from "../../src/option-order.ts";

// linkedom (the app's DOM for tests) is loaded untyped: its declarations do not check under this plugin's settings.
const { document } = (createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } }).parseHTML("<html><body></body></html>");
const ui = { ...optionWidgets, mountMarkdown: () => ({ update() {}, dispose() {} }), mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) } as never;
const pickers = { ...optionWidgets, mountConfidencePicker: () => ({ update() {}, focus() {}, dispose() {} }) };
const display: DisplaySettings = { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} };
const load = async () => { throw new Error("no audio in tests"); };
const LABELS = ["eins", "zwei", "drei", "vier", "fünf"];
const options = LABELS.map(label => ({ label }));
const base = (payload: unknown, questionId: string) => ({ input: { question: "Hör zu.", payload }, chatId: "c", questionId, contractVersion: 1, variant: "teach", signal: new AbortController().signal });
const editor = (payload: unknown, questionId: string) => ({ ...base(payload, questionId), active: true, answer: { status: "empty" }, onChange() {} }) as unknown as EditorProps<never>;
const pendingOrder = (root: HTMLElement) => optionButtons(root).map(node => node.textContent);
const answeredOrder = (root: HTMLElement) => answeredRows(root).map(node => node.textContent);
const letters = (nodes: HTMLElement[]) => nodes.map(node => node.getAttribute("data-letter"));

test("an answered listening question keeps the order the learner saw, for every question id", () => {
  const payload: ListeningPayload = { target: [], audio: { text: "Drei.", language: "de" }, format: "choice", options, correctAnswer: "drei" };
  let shuffled = 0;
  for (const id of ["q1", "q2", "q3", "q4", "q-7f3a"]) {
    const pending = document.createElement("div");
    mountAnswerEditor(pending, editor(payload, id), createPlaybackStore(), pickers);
    const answered = document.createElement("div");
    const saved = { ...base(payload, id), answer: { status: "answered", choice: "drei", confidence: 50, playbackRates: [1] } };
    mountAnswered(answered, saved as never, { ui, load, store: createPlaybackStore() });
    assert.deepEqual(answeredOrder(answered), pendingOrder(pending), id);
    assert.deepEqual(letters(answeredRows(answered)), LABELS.map(() => null));
    const newer = document.createElement("div");
    // Use a saved map different from the question's seeded shuffle.
    const optionOrder = { A: 5, B: 4, C: 3, D: 2, E: 1 };
    mountAnswered(newer, { ...saved, grading: { result: { correct: true, optionOrder, letter: "C" } } } as never, { ui, load, store: createPlaybackStore() });
    assert.deepEqual(answeredOrder(newer), [...LABELS].reverse());
    assert.deepEqual(letters(answeredRows(newer)), ["A", "B", "C", "D", "E"]);
    assert.deepEqual(letters(optionButtons(pending)), ["A", "B", "C", "D", "E"]);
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
    const saved = { ...base(payload, id), answer: { status: "answered", answers: [{ choice: "eins", confidence: 50 }, { choice: "zwei", confidence: 50 }], playback: { playbackRates: [1], lineReplays: [] } } };
    mountDialogueAnswered(answered, saved as never, { ui, load, store: createPlaybackStore() });
    assert.deepEqual(answeredOrder(answered), pendingOrder(pending), id);
    assert.ok(letters(answeredRows(answered)).every(letter => letter === null));
    const newer = document.createElement("div");
    const questions = [0, 1].map(index => ({ index: index + 1, correct: true, ...optionResult(options, dialogueOptionSeed(id, index), option => option.label, LABELS[index]) }));
    mountDialogueAnswered(newer, { ...saved, grading: { result: { questions } } } as never, { ui, load, store: createPlaybackStore() });
    assert.deepEqual(answeredOrder(newer), pendingOrder(pending));
    assert.deepEqual(letters(answeredRows(newer)), [..."ABCDEABCDE"]);
  }
});
