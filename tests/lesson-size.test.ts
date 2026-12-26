import test from "node:test";
import assert from "node:assert/strict";
import { isLessonSize, lessonSizeInstructions, LESSON_LEVELS } from "../src/core/lesson-size.ts";
import { parseSettingsBody, parseGeneralSettingsBody } from "../src/server/settings-body.ts";
import { prepareLessonChecksTool } from "../src/agent/tools.ts";

test("lesson size accepts only the five integer levels in both settings routes", () => {
 for (const parser of [parseSettingsBody, parseGeneralSettingsBody]) {
  for (let size = 1; size <= 5; size++) assert.deepEqual(parser({ lessonSize: size }), { ok: true, settings: { lessonSize: size } });
  for (const size of [0, 6, 1.5, "2", null, NaN]) { assert.equal(isLessonSize(size), false); assert.equal(parser({ lessonSize: size }).ok, false); }
 }
});
test("pacing preserves probing, sequential checks and repair at every level", () => {
 for (const [index, level] of LESSON_LEVELS.entries()) {
  const text = lessonSizeInstructions(index + 1);
  assert.ok(text.includes(`Target ${level.steps} reasoning steps`));
  assert.match(text, /Initial probing remains adaptive, one question at a time/);
  assert.match(text, /pause the remaining checks, repair and recheck/);
  assert.match(text, /next teaching batch/);
 }
 assert.equal(lessonSizeInstructions(undefined), lessonSizeInstructions(1));
});
test("prepared checks validate plan nodes and support both question mechanics", async () => {
 const ctx = { chatId: "test", chatStore: { getChat: () => ({ tree: { nodes: [{ id: "step" }] } }) } } as any;
 for (const free of [false, true]) {
  const tool = prepareLessonChecksTool(ctx, free);
  const check = { type: "check", nodeId: "step", question: "What is two plus two?", correctAnswer: free ? "Four, by addition." : "a", explanation: "Two plus two equals four.", options: [{ label: "Four", value: "a" }, { label: "Five", value: "b" }] };
  const result = await tool.execute("prepare", { checks: [check, check] });
  assert.notEqual(result.isError, true);
  assert.equal(JSON.parse((result.content[0] as any).text).checks.length, 2);
  const invalid = await tool.execute("prepare", { checks: [{ ...check, nodeId: "missing" }] });
  assert.equal(invalid.isError, true);
 }
});

import { PROBLEM_LIMITS, problemComplexityInstructions } from "../src/core/lesson-size.ts";
import { buildAnswer } from "../src/core/question-core.ts";
test("complexity and open answer preferences validate and preserve explicit false", () => {
 for (const parser of [parseSettingsBody, parseGeneralSettingsBody]) {
  assert.deepEqual(parser({ problemComplexity: 5, openEndedAnswers: false }), { ok: true, settings: { problemComplexity: 5, openEndedAnswers: false } });
  for (const value of [0, 6, 2.5, "3", null]) assert.equal(parser({ problemComplexity: value }).ok, false);
  assert.equal(parser({ openEndedAnswers: "true" }).ok, false);
 }
});
test("problem ceilings encourage varied lengths and cumulative application", () => {
 for (const [i, limit] of PROBLEM_LIMITS.entries()) {
  const text = problemComplexityInstructions(i + 1);
  assert.match(text, new RegExp(`${limit} meaningful solution steps`));
  assert.match(text, /ceiling, never a required length/);
  assert.match(text, /earlier lesson material/);
  assert.match(text, /focused check/);
 }
});
test("open-ended ignorance answer survives submission without choices", () => {
 const answer = buildAnswer({ kind: "explain", mode: "text", question: "Derive the result", options: [], committedAnswer: "The derivation" } as any, { text: "I don't know" }, "explain");
 assert.equal(answer.text, "I don't know");
 assert.deepEqual(answer.answers, []);
});

import { createFauxCore } from "@earendil-works/pi-ai";
import { createTeacherAgent } from "../src/agent/teacher-agent.ts";
test("teacher applies requested pacing without changing agents with no size preferences", () => {
 const faux = createFauxCore({ provider: "fixture", models: [{ id: "lesson-size" }] });
 const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
 const original = createTeacherAgent(undefined, { engine, tools: {} });
 const sized = createTeacherAgent(undefined, { engine, tools: {}, lessonSize: 4, problemComplexity: 3 });
 assert.ok(sized.state.systemPrompt.startsWith(original.state.systemPrompt));
 assert.match(sized.state.systemPrompt, /Target 5 reasoning steps/);
 assert.match(sized.state.systemPrompt, /Maximum problem complexity: 5 meaningful solution steps/);
});
