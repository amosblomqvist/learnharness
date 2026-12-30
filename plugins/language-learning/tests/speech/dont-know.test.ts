import assert from "node:assert/strict";
import { test } from "node:test";
import { Compile } from "typebox/compile";
import { answerProblems, answerSchema, definition, gradeListening, listeningInstructions, type ListeningPayload } from "../../src/speech/contract.ts";
import { dialogueAnswerProblems, dialogueAnswerSchema, dialogueDefinition, dialogueInstructions, gradeDialogue, type DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { dialogueAnswerState, readDrafts } from "../../src/speech/dialogue-editor.ts";
import { adoptDraft, answerState, mountAnswerEditor } from "../../src/speech/editor.ts";
import { optionWidgets } from "../option-widgets.ts";
import { newDocument } from "../repository/words-dom.ts";
import { createPlaybackStore, finished, startedAt } from "../../src/speech/playback-state.ts";
import { renderAll, type LhMessage } from "../../src/repository/extraction/transcript.ts";

// The "I don't know" press on typed listening answers and on each recall question of a dialogue question: the cards no
// longer have the button, and answers saved with it stay valid.
const audio = { text: "Quiero un café.", language: "es" };
const recall: ListeningPayload = { target: [{ id: 7 }], audio, format: "recall", correctAnswer: "I want a coffee." };
const choice: ListeningPayload = { target: [], audio, format: "choice", options: [{ label: "Coffee", value: "coffee" }, { label: "Tea" }], correctAnswer: "coffee" };
const listened = () => { const store = createPlaybackStore(); store.update("q", r => finished(startedAt(r, 1))); return store.get("q"); };

test("a recall listening answer saved as the I don't know press stays valid; a choice answer cannot be one", () => {
  const answer = Compile(answerSchema);
  assert.ok(answer.Check({ status: "answered", dontKnow: true, playbackRates: [1] }));
  assert.equal(answer.Check({ status: "answered", dontKnow: false, playbackRates: [1] }), false);
  assert.equal(answer.Check({ status: "answered", dontKnow: true, text: "x", playbackRates: [1] }), false);
  assert.deepEqual(answerProblems(recall, { status: "answered", dontKnow: true, playbackRates: [1] }), []);
  assert.deepEqual(answerProblems(choice, { status: "answered", dontKnow: true, playbackRates: [1] }), ["Choose one of the options."]);
  assert.deepEqual(gradeListening(recall, { status: "answered", dontKnow: true, playbackRates: [1] }),
    { modality: "listening", format: "recall", dontKnow: true, playbackRates: [1], slowPlaybackUsed: false });
  assert.deepEqual(answerState("recall", { text: "I don't know" }, listened()), { status: "ready", value: { status: "answered", text: "I don't know", playbackRates: [1] } }, "typed, it is sent as typed");
  assert.deepEqual(adoptDraft({ text: "x" }, { status: "ready", value: { status: "answered", dontKnow: true, playbackRates: [1] } }), { text: "I don't know" }, "a draft from then comes back as the words");
});

test("listening recall has no I don't know button, and a draft saved with the press can be edited", () => {
  const doc = newDocument(), editor = doc.createElement("div"), abort = new AbortController();
  const store = createPlaybackStore(), states: unknown[] = [];
  const handle = mountAnswerEditor(editor, { chatId: "c", questionId: "q", contractVersion: 1, signal: abort.signal, variant: "teach",
    input: { question: "Listen.", payload: recall }, active: true, answer: { status: "ready", value: { status: "answered", dontKnow: true, playbackRates: [1] } }, onChange: state => states.push(state) }, store,
  { ...optionWidgets, mountConfidencePicker() { throw new Error("recall has no Confidence picker"); } });
  assert.equal(editor.querySelector("button"), null);
  const box = editor.querySelector("textarea")!;
  assert.deepEqual([box.value, box.disabled], ["I don't know", false]);
  store.update("q", record => finished(startedAt(record, 1)));
  box.value = "A coffee"; box.dispatchEvent(new doc.defaultView!.Event("input"));
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", text: "A coffee", playbackRates: [1] } });
  abort.abort();
  handle.dispose();
});

test("a dialogue answer saved with the I don't know press stays valid, and a draft with it comes back as the words", () => {
  const payload = { target: [], language: "es", speakers: [], lines: [], questions: [
    { format: "choice", prompt: "What does she order?", options: [{ label: "Water", value: "agua" }, { label: "Juice" }], correctAnswer: "agua" },
    { format: "recall", prompt: "Is he coming?", correctAnswer: "No." },
    { format: "recall", prompt: "Why?", correctAnswer: "He is ill." },
  ] } as unknown as DialoguePayload;
  const playback = { playbackRates: [1], lineReplays: [] };
  const answers = [{ choice: "agua", confidence: 50 as const }, { dontKnow: true }, { text: "sick" }];
  assert.ok(Compile(dialogueAnswerSchema).Check({ status: "answered", answers, playback }));
  assert.deepEqual(dialogueAnswerProblems(payload, { status: "answered", answers, playback } as never), []);
  assert.deepEqual(dialogueAnswerProblems(payload, { status: "answered", answers: [{ dontKnow: true }, { dontKnow: true }, { text: "x" }], playback } as never), ["Question 1: choose one of the options."]);
  const graded = gradeDialogue(payload, { status: "answered", answers, playback } as never) as { questions: unknown[] };
  assert.deepEqual(graded.questions, [{ index: 1, format: "choice", correct: true }, { index: 2, format: "recall", dontKnow: true }, { index: 3, format: "recall" }]);
  const drafts = readDrafts({ status: "ready", value: { status: "answered", answers, playback } as never }, 3);
  assert.deepEqual(drafts, [{ choice: "agua", confidence: 50 }, { text: "I don't know" }, { text: "sick" }]);
  assert.equal(dialogueAnswerState(payload.questions, drafts, listened()).status, "ready");
});

test("the tool descriptions and instructions say how a learner may answer that they don't know, and what the tutor receives", () => {
  assert.match(definition.teach.description, /In format "recall" the learner may type that they don't know, or only a placeholder such as "\?" that clearly isn't an attempt: that is a gap, not a wrong answer\. You receive the answer plus playbackRates\/slowPlaybackUsed, the correct flag for choice, or outcome "audio_unavailable"\. When single-select options are lettered, `grading\.result\.optionOrder` maps each displayed letter to its one-based position in your original `payload\.options` array\.$/);
  assert.match(dialogueDefinition.teach.description, /On a recall question the learner may type that they don't know, or only a placeholder such as "\?" that clearly isn't an attempt: that is a gap, not a wrong answer\. You receive the answers, a result per choice question/);
  const model = { id: "m", label: "M", maxTextLength: 100, languages: ["es"] };
  assert.ok(listeningInstructions(model).includes("- In \"recall\" format the learner may type that they don't know, or only a placeholder such as \"?\" that clearly isn't an attempt: that is a gap, not a wrong answer."));
  assert.ok(dialogueInstructions(model, []).includes("On a recall question the learner may type that they don't know, or only a placeholder such as \"?\" that clearly isn't an attempt: that is a gap, not a wrong answer."));
});

test("the extractor reads I don't know on a listening or dialogue answer as the dont_know marker, for the declared target", () => {
  const pose = (id: string, typeId: string, payload: unknown) => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: 1,
    content: [{ type: "toolCall", id, name: "listening_probe", arguments: {} }],
    lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId, label: "Listening", input: { question: "?", payload } } } });
  const reply = (id: string, typeId: string, value: unknown) => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: "listening_probe", content: [], isError: false, timestamp: 2,
    details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId, contractVersion: 1, answer: value } });
  const dialogue = { target: [{ id: 9 }], language: "es", speakers: [], lines: [], questions: [
    { format: "choice", prompt: "?", options: [{ label: "Water", value: "agua" }, { label: "Juice" }], correctAnswer: "agua" }, { format: "recall", prompt: "?", correctAnswer: "No." }] };
  const r = renderAll([
    pose("c1", "listening", recall), reply("c1", "listening", { status: "answered", dontKnow: true, playbackRates: [1] }),
    pose("c2", "listening-dialogue", dialogue), reply("c2", "listening-dialogue", { status: "answered", answers: [{ choice: "agua", confidence: 50 }, { dontKnow: true }], playback: { playbackRates: [1], lineReplays: [] } }),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(byId.get("a-c1")!.declared, [{ callId: "c1", entries: [{ id: 7 }] }]);
  assert.equal(byId.get("r-c1")!.evidenceText, '(pressed "I don\'t know")');
  assert.equal(byId.get("r-c2")!.evidenceText, 'Water\n(pressed "I don\'t know")');
});
