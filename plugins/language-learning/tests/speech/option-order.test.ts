/** Answered cards use saved letter maps; legacy cards keep the old shuffle without letters. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OptionOrder } from "../../src/option-order.ts";
import { mountHingeEditor, mountHingeSubmitted } from "../../src/repository/cards/hinge-card.ts";
import { mountLessonChoiceEditor, mountLessonChoiceAnswered } from "../../src/repository/cards/lesson-choice-view.ts";
import type { DrillPayload } from "../../src/repository/questions/drill.ts";
import type { ListeningPayload } from "../../src/speech/contract.ts";
import type { DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { mountAnswerEditor } from "../../src/speech/editor.ts";
import { mountDialogueEditor, type DisplaySettings } from "../../src/speech/dialogue-editor.ts";
import { mountDrillEditor, mountDrillSubmitted } from "../../src/speech/drill-editor.ts";
import { mountAnswered } from "../../src/speech/views.ts";
import { mountDialogueAnswered } from "../../src/speech/dialogue-views.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import { harness } from "../harness.ts";
import { answeredRows, answerWidgets, optionButtons, optionWidgets } from "../option-widgets.ts";
import { hingePayload } from "../repository/questions/hinge-fixtures.ts";
import { mountDisclosure, newDocument } from "../repository/words-dom.ts";

const document = newDocument();
const ui = { ...optionWidgets, ...answerWidgets, mountMarkdown: () => ({ update() {}, dispose() {} }), mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }), mountConfidencePicker: () => ({ update() {}, focus() {}, dispose() {} }) };
const display: DisplaySettings = { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} };
const load = async () => { throw new Error("no audio in tests"); };
const options = ["eins", "zwei", "drei", "vier", "fünf"].map((label, index) => ({ label, value: `key-${index + 1}` }));
const listening: ListeningPayload = { target: [], audio: { text: "Drei.", language: "de" }, format: "choice", options, correctAnswer: "key-3" };
const dialogue: DialoguePayload = { target: [], language: "de", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "Hallo" }, { speaker: "B", text: "Hallo" }],
  questions: [{ format: "choice", prompt: "Eins?", options, correctAnswer: "key-1" }, { format: "choice", prompt: "Zwei?", options, correctAnswer: "key-2" }] };
const quiz = { target: [], options, correctAnswer: "key-3", explanation: "Why." };
const drill: DrillPayload = { form: "read_pick", target: [{ form: "drei" }], options, correctAnswer: "drei" };
const hinge = hingePayload([{ form: "博物馆" }, { form: "菜单" }, { form: "卖完" }, { form: "羊肉面" }, { form: "香菜" }]);
const seeds = ["q1", "q2", "q-7f3a", ...Array.from({ length: 9 }, (_, i) => `tool-call-${i + 1}`)];
const base = <Q>(payload: Q, questionId: string) => ({ input: { question: "Hör zu.", payload }, chatId: "c", questionId, contractVersion: 1, variant: "teach" as const, signal: new AbortController().signal });
const editor = <Q>(payload: Q, questionId: string) => ({ ...base(payload, questionId), active: true, answer: { status: "empty" as const }, onChange() {} });
const problem = <Q>(payload: Q, problemId: string) => ({ input: { statement: "Read.", payload: { ...payload, modelSolution: "The solution." } }, chatId: "c", problemId, contractVersion: 1, signal: new AbortController().signal });
const openProblem = { active: true, submission: { status: "empty" as const }, onChange() {} };
const readoutUi = { ui, load };
const root = () => document.createElement("div");
const labels = (nodes: HTMLElement[]) => nodes.map(node => node.textContent);
const letters = (nodes: HTMLElement[]) => nodes.map(node => node.getAttribute("data-letter"));

type Result = { optionOrder?: OptionOrder; questions?: Result[] };
function assertPickedLetter(result: Result, original: readonly { label: string }[], open: HTMLElement[], saved: HTMLElement[], pickedLabel: string, context: string) {
  assert.ok(!Object.hasOwn(result, "letter"), `${context}: no saved picked letter`);
  const choices = open.filter(row => !row.hasAttribute("data-test-dont-know"));
  assert.deepEqual(labels(saved), labels(choices), context);
  assert.deepEqual(letters(saved), letters(choices), context);
  const selected = saved.filter(row => row.getAttribute("data-selected") === "true");
  assert.deepEqual(labels(selected), [pickedLabel], context);
  const letter = selected[0]!.getAttribute("data-letter");
  assert.ok(letter, `${context}: the picked row displays a letter`);
  const position = result.optionOrder?.[letter];
  assert.ok(position, `${context}: the displayed letter exists in optionOrder`);
  assert.equal(original[position - 1]?.label, pickedLabel, `${context}: the map identifies the picked option`);
}

async function grading(t: Parameters<typeof harness>[0]) {
  const h = await harness(t);
  return {
    async grade(typeId: string, context: unknown): Promise<Result> {
      const type = h.questionTypes.get(typeId);
      assert.ok(type && "gradeAnswer" in type && typeof type.gradeAnswer === "function", typeId);
      return await type.gradeAnswer(context);
    },
    async process(typeId: string, context: unknown): Promise<Result> {
      const type = h.problemTypes.get(typeId);
      assert.ok(type && "processSubmission" in type && typeof type.processSubmission === "function", typeId);
      return await type.processSubmission(context);
    },
  };
}

test("legacy listening and dialogue answers keep the original shuffle without adding letters", () => {
  const playback = { playbackRates: [1], lineReplays: [] };
  for (const id of seeds) {
    const pending = root(), done = root();
    const open = mountAnswerEditor(pending, editor(listening, id), createPlaybackStore(), ui);
    const saved = { ...base(listening, id), answer: { status: "answered" as const, choice: "key-3", confidence: 50 as const, playbackRates: [1 as const] } };
    const dispose = mountAnswered(done, saved, { ...readoutUi, store: createPlaybackStore() });
    assert.deepEqual(labels(answeredRows(done)), labels(optionButtons(pending)), id);
    assert.ok(letters(answeredRows(done)).every(letter => letter === null));
    dispose();
    open.dispose();
    // Use a saved map different from the question's seeded shuffle.
    const savedOrder = mountAnswered(done, { ...saved, grading: { result: { correct: true, optionOrder: { A: 5, B: 4, C: 3, D: 2, E: 1 } } } }, { ...readoutUi, store: createPlaybackStore() });
    assert.deepEqual(labels(answeredRows(done)), options.map(option => option.label).reverse());
    assert.deepEqual(letters(answeredRows(done)), [..."ABCDE"]);
    savedOrder();
    const dialogueOpen = mountDialogueEditor(pending, editor(dialogue, id), createPlaybackStore(), display, ui);
    const dialogueDone = mountDialogueAnswered(done, { ...base(dialogue, id), answer: { status: "answered", answers: [{ choice: "key-1", confidence: 50 }, { choice: "key-2", confidence: 50 }], playback } } as never, { ...readoutUi, store: createPlaybackStore() });
    assert.deepEqual(labels(answeredRows(done)), labels(optionButtons(pending)), id);
    assert.ok(letters(answeredRows(done)).every(letter => letter === null));
    dialogueDone();
    dialogueOpen.dispose();
  }
});

test("quiz, listening and each dialogue question identify the picked option with the card's letter and the saved map", async t => {
  const { grade } = await grading(t);
  for (const [i, id] of seeds.entries()) {
    const picked = options[i % options.length]!, second = options[(i + 1) % options.length]!;
    const pending = root(), done = root();

    const quizOpen = mountLessonChoiceEditor(pending, editor(quiz, id), ui);
    const quizAnswer = { ...base(quiz, id), answer: { choices: [picked.value], confidence: 50 as const } };
    const quizResult = await grade("choice", quizAnswer);
    const quizDone = mountLessonChoiceAnswered(done, { ...quizAnswer, grading: { result: quizResult } } as never, ui);
    assertPickedLetter(quizResult, options, optionButtons(pending).filter(row => row.hasAttribute("data-letter")), answeredRows(done), picked.label, `quiz ${id}`);
    quizDone();
    quizOpen.dispose();

    const listenOpen = mountAnswerEditor(pending, editor(listening, id), createPlaybackStore(), ui);
    const listenAnswer = { ...base(listening, id), answer: { status: "answered", choice: picked.value, confidence: 50, playbackRates: [1] } };
    const listenResult = await grade("listening", listenAnswer);
    const listenDone = mountAnswered(done, { ...listenAnswer, grading: { result: listenResult } } as never, { ...readoutUi, store: createPlaybackStore() });
    assertPickedLetter(listenResult, options, optionButtons(pending), answeredRows(done), picked.label, `listening ${id}`);
    listenDone();
    listenOpen.dispose();

    const dialogueOpen = mountDialogueEditor(pending, editor(dialogue, id), createPlaybackStore(), display, ui);
    const dialogueAnswer = { ...base(dialogue, id), answer: { status: "answered", answers: [picked, second].map(({ value }) => ({ choice: value, confidence: 50 })), playback: { playbackRates: [1], lineReplays: [] } } };
    const dialogueResult = await grade("listening-dialogue", dialogueAnswer);
    assert.ok(!Object.hasOwn(dialogueResult, "letter"));
    assert.equal(dialogueResult.questions?.length, 2);
    const dialogueDone = mountDialogueAnswered(done, { ...dialogueAnswer, grading: { result: dialogueResult } } as never, { ...readoutUi, store: createPlaybackStore() });
    const openQuestions = [...pending.querySelectorAll<HTMLElement>(".lh-listening-dialogue-question")];
    const doneQuestions = [...done.querySelectorAll<HTMLElement>(".lh-listening-dialogue-question")];
    for (const [index, choice] of [picked, second].entries()) {
      assertPickedLetter(dialogueResult.questions![index]!, options, optionButtons(openQuestions[index]!), answeredRows(doneQuestions[index]!), choice.label, `dialogue ${id}:${index}`);
    }
    dialogueDone();
    dialogueOpen.dispose();
  }
});

test("drill and hinge submissions identify the picked option with the card's letter and the saved map", async t => {
  const { process } = await grading(t);
  for (const [i, id] of seeds.entries()) {
    const picked = options[i % options.length]!, pending = root(), done = root();
    const drillProps = problem(drill, id);
    const drillDeps = { ...readoutUi, loadDialogue: load, store: createPlaybackStore() };
    const drillOpen = mountDrillEditor(pending, { ...drillProps, ...openProblem }, drillDeps);
    const drillAnswer = { ...drillProps, submission: { status: "answered", choice: picked.label } };
    const drillResult = await process("drill", drillAnswer);
    const drillDone = mountDrillSubmitted(done, { ...drillAnswer, processing: { result: drillResult } } as never, drillDeps);
    assertPickedLetter(drillResult, options, optionButtons(pending), answeredRows(done), picked.label, `drill ${id}`);
    drillDone();
    drillOpen.dispose();

    const index = i % hinge.questions.length, question = hinge.questions[index]!;
    const choice = question.options[i % question.options.length]!.label;
    const hingeProps = problem(hinge, id);
    const hingeDeps = { ui: { ...ui, mountDisclosure }, call: async (operation: string) => operation === "practice-progress" ? { answered: Array.from({ length: index }, (_, n) => String(n + 1)) } : {} };
    const hingeOpen = mountHingeEditor(pending, { ...hingeProps, ...openProblem }, hingeDeps);
    await new Promise(resolve => setImmediate(resolve));
    const hingeAnswer = { ...hingeProps, submission: { status: "answered", question: index + 1, choice, tapped: [] } };
    const hingeResult = await process("hinge_reading", hingeAnswer);
    const hingeDone = mountHingeSubmitted(done, { ...hingeAnswer, processing: { result: hingeResult } } as never, hingeDeps);
    assertPickedLetter(hingeResult, question.options, optionButtons(pending), answeredRows(done), choice, `hinge ${id}:${index + 1}`);
    hingeDone();
    hingeOpen.dispose();
  }
});
