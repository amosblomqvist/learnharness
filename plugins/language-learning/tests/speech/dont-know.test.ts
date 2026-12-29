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

// "I don't know" on typed listening answers and on each recall question of a dialogue question.
const audio = { text: "Quiero un café.", language: "es" };
const recall: ListeningPayload = { target: [{ id: 7 }], audio, format: "recall", correctAnswer: "I want a coffee." };
const choice: ListeningPayload = { target: [], audio, format: "choice", options: [{ label: "Coffee", value: "coffee" }, { label: "Tea" }], correctAnswer: "coffee" };
const listened = () => { const store = createPlaybackStore(); store.update("q", r => finished(startedAt(r, 1))); return store.get("q"); };

test("a recall listening answer can be the I don't know press, after one full playback; a choice answer cannot", () => {
  const answer = Compile(answerSchema);
  assert.ok(answer.Check({ status: "answered", dontKnow: true, playbackRates: [1] }));
  assert.equal(answer.Check({ status: "answered", dontKnow: false, playbackRates: [1] }), false);
  assert.equal(answer.Check({ status: "answered", dontKnow: true, text: "x", playbackRates: [1] }), false);
  assert.deepEqual(answerProblems(recall, { status: "answered", dontKnow: true, playbackRates: [1] }), []);
  assert.deepEqual(answerProblems(choice, { status: "answered", dontKnow: true, playbackRates: [1] }), ["Choose one of the options."]);
  assert.deepEqual(gradeListening(recall, { status: "answered", dontKnow: true, playbackRates: [1] }),
    { modality: "listening", format: "recall", dontKnow: true, playbackRates: [1], slowPlaybackUsed: false });
  assert.deepEqual(answerState("recall", { dontKnow: true }, listened()), { status: "ready", value: { status: "answered", dontKnow: true, playbackRates: [1] } });
  assert.equal(answerState("recall", { dontKnow: true }, createPlaybackStore().get("q")).status, "unready", "waits for one full playback");
  assert.deepEqual(adoptDraft({ text: "x" }, { status: "ready", value: { status: "answered", dontKnow: true, playbackRates: [1] } }), { dontKnow: true });
});

test("the listening recall toggle sits beside Submit and still publishes the same gated answer", () => {
  const doc = newDocument(), editor = doc.createElement("div"), row = doc.createElement("div"), abort = new AbortController();
  const store = createPlaybackStore(), states: unknown[] = [];
  const handle = mountAnswerEditor(editor, { chatId: "c", questionId: "q", contractVersion: 1, signal: abort.signal, variant: "teach",
    submitRowContainer: row, input: { question: "Listen.", payload: recall }, active: true, answer: { status: "empty" }, onChange: state => states.push(state) }, store,
  { ...optionWidgets, mountConfidencePicker() { throw new Error("recall has no Confidence picker"); } });
  const skip = row.querySelector("button")!;
  assert.equal(editor.querySelector("button"), null);
  skip.click();
  assert.deepEqual(states.at(-1), { status: "unready", value: { status: "answered", dontKnow: true, playbackRates: [] } });
  store.update("q", record => finished(startedAt(record, 1)));
  assert.deepEqual(states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true, playbackRates: [1] } });
  abort.abort();
  assert.equal(row.childElementCount, 0);
  handle.dispose();
});

test("each recall question of a dialogue takes its own I don't know", () => {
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
  const state = dialogueAnswerState(payload.questions, [{ choice: "agua", confidence: 50 as const }, { dontKnow: true }, { text: "sick" }], listened());
  assert.equal(state.status, "ready");
  assert.deepEqual((state as unknown as { value: { answers: unknown } }).value.answers, answers);
  assert.deepEqual(readDrafts(state, 3), [{ choice: "agua", confidence: 50 as const }, { dontKnow: true }, { text: "sick" }]);
});

test("the tool descriptions and instructions say what the learner can press and what the tutor receives", () => {
  assert.match(definition.teach.description, /In format "recall" the learner can press "I don't know" instead of typing\. You receive the answer plus playbackRates\/slowPlaybackUsed, the correct flag for choice, dontKnow, or outcome "audio_unavailable"\. When single-select options are lettered, `grading\.result\.optionOrder` maps each displayed letter to its one-based position in your original `payload\.options` array\.$/);
  assert.match(dialogueDefinition.teach.description, /On a recall question the learner can press "I don't know" instead of typing\. You receive the answers \(dontKnow for a recall question the learner did not know\)/);
  const model = { id: "m", label: "M", maxTextLength: 100, languages: ["es"] };
  assert.ok(listeningInstructions(model).includes("- In \"recall\" format the learner can press \"I don't know\" instead of typing. The result then carries dontKnow: a genuine gap, never a wrong answer. It is saved as \"does not know\" for the words in payload.target."));
  assert.ok(dialogueInstructions(model, []).includes("On a recall question the learner can press \"I don't know\"; that answer then carries dontKnow, a genuine gap."));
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
