import assert from "node:assert/strict";
import { test } from "node:test";
import type { ListeningPayload, ListeningAnswer } from "../../src/speech/contract.ts";
import type { DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { mountDialogueAnswered } from "../../src/speech/dialogue-views.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import { mountAnswered } from "../../src/speech/views.ts";
import { answerParts, answerWidgets, optionWidgets } from "../option-widgets.ts";
import { newDocument } from "../repository/words-dom.ts";

const widget = () => ({ update() {}, dispose() {} });
const ui = { ...answerWidgets, ...optionWidgets, mountMarkdown: widget, mountBadge: widget, mountConfidenceReadout: widget };
const load = async () => { throw new Error("no audio loaded on mount"); };
const deps = () => ({ ui, load, store: createPlaybackStore() });
function view<Q>(payload: Q) {
  const doc = newDocument(), root = doc.createElement("div"), thinking = doc.createElement("div"), footer = doc.createElement("div");
  thinking.textContent = "Your thinking";
  doc.body.append(root, thinking, footer);
  return { root, thinking, footer, props: { chatId: "c", questionId: "q", contractVersion: 1, signal: new AbortController().signal,
    variant: "teach" as const, input: { question: "Listen.", payload }, footerContainer: footer } };
}
const choice: ListeningPayload = { audio: { text: "قهوة", language: "ar" }, target: [], format: "choice", options: [{ label: "Coffee" }, { label: "Tea" }], correctAnswer: "Coffee", explanation: "She says قهوة." };
const pick: ListeningAnswer = { status: "answered", choice: "Coffee", confidence: 50, playbackRates: [1] };
const recall: ListeningPayload = { audio: choice.audio, target: [], format: "recall", correctAnswer: "Coffee" };

test("listening choice has an optional host Why containing only its explanation, after thinking and before replay", () => {
  const { root, thinking, footer, props } = view(choice);
  const dispose = mountAnswered(root, { ...props, answer: pick }, deps());
  assert.equal(footer.previousElementSibling, thinking);
  assert.equal(root.querySelector("[data-test-disclosure]"), null);
  assert.equal(footer.firstElementChild?.firstElementChild?.getAttribute("data-test-disclosure"), "Why");
  assert.deepEqual(answerParts(footer), [["", "She says قهوة."]]);
  assert.equal(footer.lastElementChild?.className, "lh-listening-transcript");
  dispose();
  assert.equal(footer.childElementCount, 0);
  mountAnswered(root, { ...props, input: { ...props.input, payload: { ...choice, explanation: " " } }, answer: pick }, deps());
  assert.equal(footer.querySelector("[data-test-disclosure]"), null);
});

test("listening recall shows unquoted learner text or a skip line, with the Answer in the footer above replay", () => {
  for (const answer of [{ text: "قهوة" }, { dontKnow: true }] as const) {
    const { root, footer, props } = view(recall);
    mountAnswered(root, { ...props, answer: { status: "answered", ...answer, playbackRates: [1] } }, deps());
    const learner = root.querySelector("[data-test-learner-answer]");
    assert.equal(learner?.textContent, "text" in answer ? answer.text : undefined);
    assert.equal(learner?.getAttribute("lang"), "text" in answer ? "ar" : undefined);
    assert.equal(root.querySelector(".lh-skipped-answer")?.textContent, "dontKnow" in answer ? "Answered “I don't know”." : undefined);
    assert.equal(footer.firstElementChild?.firstElementChild?.getAttribute("data-test-disclosure"), "Answer");
    assert.deepEqual(answerParts(footer), [["", "Coffee"]]);
    assert.equal(footer.lastElementChild?.className, "lh-listening-transcript");
  }
});

const dialogue: DialoguePayload = {
  language: "ar", target: [], speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }],
  lines: [{ speaker: "A", text: "قهوة" }, { speaker: "B", text: "نعم" }],
  questions: [
    { format: "choice", prompt: "First?", options: choice.options!, correctAnswer: "Coffee", explanation: "قهوة means coffee." },
    { format: "recall", prompt: "Second?", correctAnswer: "Yes." },
    { format: "recall", prompt: "Third?", correctAnswer: "نعم" },
    { format: "choice", prompt: "Fourth?", options: choice.options!, correctAnswer: "Coffee" },
  ],
};

test("a dialogue keeps each Why or Answer with its own question, before the thinking and transcript", () => {
  const { root, thinking, footer, props } = view(dialogue);
  mountDialogueAnswered(root, { ...props, answer: { status: "answered", answers: [{ choice: "Coffee", confidence: 50 }, { text: "yes" }, { dontKnow: true }, { choice: "Tea", confidence: 70 }], playback: { playbackRates: [1], lineReplays: [] } } }, deps());
  const [picked, typed, skipped, noWhy] = [...root.querySelectorAll<HTMLElement>(".lh-listening-dialogue-question")];
  assert.equal(picked!.lastElementChild?.firstElementChild?.getAttribute("data-test-disclosure"), "Why");
  assert.ok(picked!.lastElementChild?.previousElementSibling?.classList.contains("lh-listening-confidence-readout"));
  assert.deepEqual(answerParts(picked!), [["", "قهوة means coffee."]]);
  assert.equal(typed!.lastElementChild?.firstElementChild?.getAttribute("data-test-disclosure"), "Answer");
  assert.equal(typed!.lastElementChild?.previousElementSibling?.querySelector("[data-test-learner-answer]")?.textContent, "yes");
  assert.deepEqual(answerParts(typed!), [["", "Yes."]]);
  assert.equal(skipped!.lastElementChild?.firstElementChild?.getAttribute("data-test-disclosure"), "Answer");
  assert.equal(skipped!.lastElementChild?.previousElementSibling?.textContent, "Answered “I don't know”.");
  assert.deepEqual(answerParts(skipped!), [["", "نعم"]]);
  assert.equal(noWhy!.querySelector("[data-test-disclosure]"), null);
  assert.equal(root.nextElementSibling, thinking);
  assert.equal(footer.previousElementSibling, thinking);
  assert.equal(footer.firstElementChild?.className, "lh-listening-transcript");
  assert.equal(footer.querySelector("[data-test-disclosure]"), null);
});

test("audio-unavailable listening and dialogue cards disclose no answer", () => {
  const listen = view(recall), talk = view(dialogue);
  const answer = { status: "audio_unavailable" as const };
  mountAnswered(listen.root, { ...listen.props, answer }, deps());
  mountDialogueAnswered(talk.root, { ...talk.props, answer }, deps());
  for (const { root, footer } of [listen, talk]) {
    assert.match(root.querySelector(".lh-listening-note")?.textContent ?? "", /not assessed/);
    assert.equal(root.querySelector("[data-test-learner-answer], [data-test-disclosure]"), null);
    assert.equal(footer.querySelector("[data-test-disclosure]"), null);
  }
});
