import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import { renderAll, type LhMessage } from "../../../src/repository/extraction/transcript.ts";
import { typedAnswerSchema, typedDefinition, typedQuestionSchema } from "../../../src/repository/questions/typed-task.ts";
import { answeredParts, mountTypedAnswered, mountTypedQuestion, readTypedDraft, typedAnswerState, TYPED_PLACEHOLDER } from "../../../src/repository/cards/typed-views.ts";
import type { Ui } from "../../../src/speech/views.ts";
import { newDocument } from "../words-dom.ts";

const question = Compile(typedQuestionSchema);
const answer = Compile(typedAnswerSchema);
const payload = { kind: "recall", target: [{ id: 7 }], correctAnswer: "I want a bowl of rice.", alsoAccepted: ["I'd like a bowl of rice."], explanation: "一碗 = one bowl." };

it("the typed task's payload: kind, 1–3 targets, a committed answer and a reason; optional other answers", () => {
  assert.ok(question.Check(payload));
  assert.ok(question.Check({ ...payload, kind: "construction", alsoAccepted: undefined }));
  for (const bad of [
    { ...payload, kind: "free" }, { ...payload, target: [] }, { ...payload, target: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] },
    { ...payload, correctAnswer: " " }, { ...payload, explanation: undefined }, { ...payload, alsoAccepted: [""] }, { ...payload, extra: 1 },
  ]) assert.equal(question.Check(bad), false, JSON.stringify(bad));
  assert.ok(answer.Check({ text: "我要一碗米饭" }));
  assert.ok(answer.Check({ dontKnow: true }));
  for (const bad of [{ text: " " }, { dontKnow: false }, { text: "x", dontKnow: true }, {}]) assert.equal(answer.Check(bad), false, JSON.stringify(bad));
});

it("names its tools typed_probe and typed_question with the approved description, and asks for no thinking", () => {
  assert.equal(typedDefinition.probe.toolName, "typed_probe");
  assert.equal(typedDefinition.teach.toolName, "typed_question");
  assert.match(typedDefinition.probe.description, /^Pose one typed task while probing the learner: the learner answers by typing\./);
  assert.match(typedDefinition.teach.description, /^Pose one typed task while teaching: /);
  assert.match(typedDefinition.teach.description, /The call ends your turn\.$/);
  assert.equal(typedDefinition.showThinking, false);
});

it("the editor is ready with typed words or the I don't know press", () => {
  assert.equal(TYPED_PLACEHOLDER, "Type your answer…");
  assert.deepEqual(typedAnswerState({}), { status: "empty" });
  assert.deepEqual(typedAnswerState({ text: "  " }), { status: "unready", value: { text: "  " } });
  assert.deepEqual(typedAnswerState({ text: "我要" }), { status: "ready", value: { text: "我要" } });
  assert.deepEqual(typedAnswerState({ text: "我要", dontKnow: true }), { status: "ready", value: { dontKnow: true } });
  assert.deepEqual(readTypedDraft({ status: "ready", value: { dontKnow: true } }), { dontKnow: true });
  assert.deepEqual(readTypedDraft({ status: "unready", value: { text: "a" } }), { text: "a" });
  assert.deepEqual(readTypedDraft({ status: "empty" }), {});
});

it("open and answered typed tasks keep only the host's heading, for either task kind", () => {
  const doc = newDocument();
  const ui: Ui = {
    mountMarkdown(slot, props) {
      slot.textContent = props.text;
      return { update() {}, dispose() { slot.textContent = ""; } };
    },
    mountBadge() { throw new Error("typed tasks have no badge"); },
    mountConfidenceReadout() { throw new Error("typed tasks have no confidence"); },
  };
  for (const kind of ["recall", "construction"] as const) {
    const props = { input: { question: "Translate this.", payload: { ...payload, kind } }, chatId: "c", questionId: "q", contractVersion: 1, variant: "teach" as const, signal: new AbortController().signal };
    const opened = doc.createElement("div"), answered = doc.createElement("div");
    const disposeOpen = mountTypedQuestion(opened, props, ui);
    const disposeAnswered = mountTypedAnswered(answered, { ...props, answer: { text: "An answer" } }, ui);
    assert.equal(opened.textContent, "Translate this.");
    assert.match(answered.textContent!, /^Translate this\./);
    assert.doesNotMatch(answered.textContent!, /Recall|Sentence construction|Typed task/);
    disposeOpen();
    disposeAnswered();
  }
});

it("the answered card shows the learner's text, the answer, the other answers only when given, and why", () => {
  assert.deepEqual(answeredParts(payload as never, { text: "I want rice" }),
    { given: "I want rice", dontKnow: false, answer: "I want a bowl of rice.", alsoAccepted: "I'd like a bowl of rice.", why: "一碗 = one bowl." });
  assert.deepEqual(answeredParts({ ...payload, alsoAccepted: [] } as never, { dontKnow: true }),
    { given: "I don't know", dontKnow: true, answer: "I want a bowl of rice.", alsoAccepted: null, why: "一碗 = one bowl." });
});

it("renders a typed task for the extractor as a question with its target and the learner's answer; I don't know is the marker", () => {
  const pose = (id: string) => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: 1,
    content: [{ type: "toolCall", id, name: "typed_question", arguments: {} }],
    lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach", input: { question: "What does 我要一碗米饭 mean?", type: "check", nodeId: "n1", payload } } } });
  const reply = (id: string, value: unknown) => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: "typed_question", content: [], isError: false, timestamp: 2,
    details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer: value, answeredAt: "2026-11-23T00:00:00Z" } });
  const r = renderAll([pose("c1"), reply("c1", { text: "I want a bowl of rice" }), pose("c2"), reply("c2", { dontKnow: true })] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(byId.get("a-c1")!.declared, [{ callId: "c1", entries: [{ id: 7 }] }]);
  assert.match(byId.get("a-c1")!.lines[0]!, /^QUESTION \[c1\] \(Typed task\) \{"question":"What does 我要一碗米饭 mean\?","payload":/);
  assert.deepEqual(byId.get("r-c1")!.lines, ["ANSWER [r-c1] to [c1] I want a bowl of rice"]);
  assert.deepEqual(byId.get("r-c2")!.lines, ['ANSWER [r-c2] to [c2] (pressed "I don\'t know")']);
});
