import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import {
  gradeLessonChoice, lessonChoiceAnswerProblems, lessonChoiceAnswerSchema, lessonChoiceProblems, lessonChoiceQuestionSchema,
} from "../../../src/repository/questions/lesson-choice.ts";

const question = Compile(lessonChoiceQuestionSchema);
const answer = Compile(lessonChoiceAnswerSchema);
const payload = {
  target: [{ id: 7 }],
  options: [{ label: "I drink tea", value: "tea" }, { label: "I drink water" }],
  explanation: "茶 means tea.",
  correctAnswer: "tea",
};

it("declares vocabulary separately from the answer key and requires a committed explanation", () => {
  assert.ok(question.Check(payload));
  assert.ok(question.Check({ ...payload, target: [] }), "no particular word is a supported declaration");
  for (const bad of [
    { ...payload, target: undefined }, { ...payload, options: payload.options.slice(0, 1) },
    { ...payload, options: [{ label: " " }, payload.options[1]] },
    { ...payload, options: [{ label: "I drink tea", value: " " }, payload.options[1]] },
    { ...payload, explanation: " " }, { ...payload, correctAnswer: undefined },
    { ...payload, nodeId: "host-owns-this" },
  ]) assert.equal(question.Check(bad), false, JSON.stringify(bad));
});

it("refuses an ambiguous key or a commitment not among the options", () => {
  assert.deepEqual(lessonChoiceProblems(payload), []);
  assert.deepEqual(lessonChoiceProblems({ ...payload, correctAnswer: "I drink water" }), []);
  assert.match(lessonChoiceProblems({ ...payload, options: [payload.options[0]!, { label: " tea " }] })[0]!, /repeats the key/);
  assert.match(lessonChoiceProblems({ ...payload, correctAnswer: "1" })[0]!, /must match the key/);
});

it("requires a learner confidence stop for a pick, and forbids it on I don't know", () => {
  for (const confidence of [0, 30, 50, 70, 90, 100]) assert.ok(answer.Check({ choices: ["tea"], confidence }));
  assert.ok(answer.Check({ dontKnow: true }));
  for (const bad of [{ choices: ["tea"] }, { choices: [], confidence: 50 }, { choices: ["tea"], confidence: 51 }, { dontKnow: true, confidence: 50 }, { choices: ["tea"], dontKnow: true, confidence: 50 }]) {
    assert.equal(answer.Check(bad), false, JSON.stringify(bad));
  }
});

it("validates and grades the option key, independently of display order or learner confidence", () => {
  const reversed = { ...payload, options: [...payload.options].reverse() };
  const pick = { choices: ["tea"], confidence: 0 as const };
  assert.deepEqual(lessonChoiceAnswerProblems(reversed, pick), []);
  assert.deepEqual(gradeLessonChoice(reversed, pick), { correct: true });
  assert.deepEqual(gradeLessonChoice(reversed, { choices: ["I drink water"], confidence: 100 }), { correct: false });
  assert.deepEqual(lessonChoiceAnswerProblems(reversed, { choices: ["1"], confidence: 50 }), ["Choose from this question's options."]);
  assert.deepEqual(lessonChoiceAnswerProblems(reversed, { dontKnow: true }), []);
  assert.deepEqual(gradeLessonChoice(reversed, { dontKnow: true }), { dontKnow: true });
});

it("takes several correct options only with multiSelect, and grades the exact set", () => {
  const both = { ...payload, multiSelect: true, correctAnswer: ["tea", "I drink water"] };
  assert.ok(question.Check(both));
  assert.deepEqual(lessonChoiceProblems(both), []);
  assert.match(lessonChoiceProblems({ ...both, multiSelect: false })[0]!, /needs multiSelect/);
  assert.match(lessonChoiceProblems({ ...both, correctAnswer: ["tea", "tea"] })[0]!, /twice/);
  assert.deepEqual(gradeLessonChoice(both, { choices: ["I drink water", "tea"], confidence: 50 }), { correct: true });
  assert.deepEqual(gradeLessonChoice(both, { choices: ["tea"], confidence: 50 }), { correct: false });
  assert.deepEqual(lessonChoiceAnswerProblems(both, { choices: ["tea", "I drink water"], confidence: 50 }), []);
  assert.deepEqual(lessonChoiceAnswerProblems(payload, { choices: ["tea", "I drink water"], confidence: 50 }), ["Choose one option."]);
  assert.deepEqual(lessonChoiceAnswerProblems(both, { choices: ["tea", "tea"], confidence: 50 }), ["Choose from this question's options."]);
});
