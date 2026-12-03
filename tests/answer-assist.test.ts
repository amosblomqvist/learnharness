/**
 * Numeric answers and challenge problems, the pure half: the ladder's rules
 * (challengeStep), the dock's state machine (assistDockNext), how the
 * helper's part folds into an answer (applyAssist, the server's withAssist
 * stamping from saved entries), what the teacher reads
 * (compactAnswerForModel), the hint budget, the grade target, and the
 * helper's prompts and leak checks. No server, no model.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
	applyAssist, assistDockNext, assistMode, challengeStep, CHALLENGE_MAX_ATTEMPTS, CHALLENGE_MAX_HINTS, normalizeTypedAnswer, unchangedSinceAttempt,
	type AssistDockState, type GradeOutcome,
} from "../src/core/answer-assist.ts";
import {
	buildGradePrompt, buildHintPrompt, challengeAttempts, feedbackLeakProblem, finalGradeEntry, gradeAnswerOf, gradeTarget, hintLeakProblem, hintsGiven,
	hintTarget, NO_HINTS_LEFT, withAssist,
} from "../src/core/question-assist.ts";
import { dismissAppends, inputAppends } from "../src/core/input-events.ts";
import { buildAnswer, compactAnswerForModel, dismissedAnswer, questionDisplayOptions, resolveCorrect, type QuestionAnswerData, type QuestionData } from "../src/core/question-core.ts";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import type { QuestionAssistEntry } from "../src/core/contracts/chat.ts";

const QUIZ = {
	type: "challenge", nodeId: "n1", question: "Which is continuous?",
	options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }, { label: "Gamma", value: "c" }],
	correctAnswer: "b", explanation: "SECRET-EXPLANATION",
};
const FREE = { type: "challenge", nodeId: "n1", question: "Why does it settle?", correctAnswer: "Because damping removes energy each cycle." };
const NUMERIC = { type: "check", nodeId: "n1", format: "numeric", question: "What is the divider output?", correctAnswer: "V = 5 * 1/3 = 1.67 V", finalAnswer: "1.67 V" };
const NUMERIC_CHALLENGE = { ...NUMERIC, type: "challenge" };

const assistant = (id: string, calls: Array<[string, unknown, string]>, prose?: string): LhMessage =>
	({ ...fauxAssistantMessage([...(prose ? [{ type: "text" as const, text: prose }] : []), ...calls.map(([name, args, callId]) => fauxToolCall(name, args as never, { id: callId }))], { stopReason: "toolUse" }), id }) as LhMessage;
const probeDone: LhMessage[] = [
	assistant("pd", [["probe_done", { assessment: { strands: [{ strand: "s", assessment: "a" }] } }, "probe-done"]]),
	{ id: "pd-result", role: "toolResult", toolCallId: "probe-done", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 1 } as LhMessage,
];
const teach = (tool: string, input: unknown): LhMessage[] => [newUserMessage("teach me"), ...probeDone, assistant("a1", [[tool, input, "q1"]], "The teaching prose.")];

let clock = 0;
const entry = (fields: Partial<QuestionAssistEntry>): QuestionAssistEntry => ({
	id: `qa_${clock}`, requestId: `r${clock}`, toolCallId: "q1", messageId: "a1", tool: "quiz", op: "grade", at: `2026-01-01T00:00:${String(clock++).padStart(2, "0")}Z`, ...fields,
});
const shown = questionDisplayOptions(QUIZ.options, "quiz", false, "q1").options;
const at = (value: string) => shown.findIndex((o) => o.value === value) + 1;
const pick = (value: string) => ({ index: at(value), label: shown[at(value) - 1]!.label, value });
const quizData = (): QuestionData => {
	const { options, optionOrder } = questionDisplayOptions(QUIZ.options, "quiz", false, "q1");
	return { id: "q1", kind: "quiz", questionType: "challenge", question: QUIZ.question, mode: "single-select", options, optionOrder,
		correctIndices: resolveCorrect("b", options).indices, explanation: QUIZ.explanation, createdAt: "x" };
};
const explainData = (input: Record<string, unknown>): QuestionData => ({
	id: "q1", kind: "explain", questionType: input.type as never, ...(input.format ? { format: "numeric" as const } : {}),
	question: String(input.question), mode: "text", options: [], committedAnswer: String(input.correctAnswer), createdAt: "x",
});
const sent = (message: LhMessage) => JSON.parse(((message as { content: Array<{ text: string }> }).content[0]!).text) as Record<string, unknown>;
const details = (message: LhMessage) => (message as { details: QuestionAnswerData }).details;

describe("the ladder's rules", () => {
	it("at most two hints, the third wrong answer ends it", () => {
		assert.equal(CHALLENGE_MAX_HINTS, 2);
		assert.equal(CHALLENGE_MAX_ATTEMPTS, 3);
	});
	it("assistMode: challenge (quiz or explain) is a ladder, numeric explain is graded, the rest is plain", () => {
		assert.equal(assistMode("quiz", QUIZ, "teach"), "ladder");
		assert.equal(assistMode("explain", FREE, "teach"), "ladder");
		assert.equal(assistMode("explain", NUMERIC_CHALLENGE, "teach"), "ladder");
		assert.equal(assistMode("explain", NUMERIC, "teach"), "grade");
		assert.equal(assistMode("quiz", { ...QUIZ, type: "check" }, "teach"), "none");
		assert.equal(assistMode("explain", { ...FREE, type: "check" }, "teach"), "none");
		assert.equal(assistMode("quiz", QUIZ, "probe"), "none");
		assert.equal(assistMode("probe", QUIZ, "teach"), "none");
		assert.equal(assistMode("ask_user_question", QUIZ, "teach"), "none");
	});
	it("challengeStep: a wrong answer gets a hint and stays hidden until the third, which ends it", () => {
		assert.deepEqual(challengeStep("grade", 0, 0), { finalIfWrong: true, hintIfWrong: false, hidden: false });
		assert.deepEqual(challengeStep("ladder", 0, 0), { finalIfWrong: false, hintIfWrong: true, hidden: true });
		assert.deepEqual(challengeStep("ladder", 1, 1), { finalIfWrong: false, hintIfWrong: true, hidden: true });
		assert.deepEqual(challengeStep("ladder", 2, 2), { finalIfWrong: true, hintIfWrong: false, hidden: false });
	});
	it("hints asked for with Hint count toward the two; the third wrong answer still ends it", () => {
		assert.deepEqual(challengeStep("ladder", 0, 2), { finalIfWrong: false, hintIfWrong: false, hidden: true });
		assert.deepEqual(challengeStep("ladder", 1, 1), { finalIfWrong: false, hintIfWrong: true, hidden: true });
		assert.deepEqual(challengeStep("ladder", 2, 0), { finalIfWrong: true, hintIfWrong: false, hidden: false });
	});
	it("an unchanged typed answer cannot be sent again after a wrong attempt", () => {
		assert.equal(unchangedSinceAttempt("  1.5   V ", "1.5 V"), true);
		assert.equal(unchangedSinceAttempt("1.6 V", "1.5 V"), false);
		assert.equal(unchangedSinceAttempt("1.5 V", undefined), false);
		assert.equal(normalizeTypedAnswer(" a \n b "), "a b");
	});
});

describe("the dock's state machine", () => {
	const idle: AssistDockState = { status: "idle" };
	const checking: AssistDockState = { status: "checking" };
	const outcome = (fields: Partial<GradeOutcome>): GradeOutcome => ({ correct: false, final: false, ...fields });
	it("check → checking", () => {
		assert.deepEqual(assistDockNext("ladder", idle, { type: "check" }), { state: checking });
	});
	it("a final verdict submits: a typed answer with its grade, a choice with nothing more", () => {
		assert.deepEqual(assistDockNext("grade", checking, { type: "checked", typed: true, outcome: outcome({ correct: true, final: true, feedback: "Right.", model: "m" }) }),
			{ state: idle, effect: { submit: { grade: { correct: true, feedback: "Right.", model: "m" } } } });
		assert.deepEqual(assistDockNext("ladder", checking, { type: "checked", typed: false, outcome: outcome({ correct: false, final: true }) }),
			{ state: idle, effect: { submit: {} } });
	});
	it("a recorded wrong attempt clears for the next try", () => {
		const recorded = outcome({ entry: { id: "e", requestId: "r", toolCallId: "q1", tool: "quiz", op: "grade", at: "t", attempt: true } });
		assert.deepEqual(assistDockNext("ladder", checking, { type: "checked", typed: false, outcome: recorded }), { state: idle, effect: { attempted: true } });
	});
	it("a wrong answer whose hint failed waits for Retry (not counted), the grader's sentence kept", () => {
		assert.deepEqual(assistDockNext("ladder", checking, { type: "checked", typed: true, outcome: outcome({ feedback: "Off by a factor.", hintError: "No hint." }) }),
			{ state: { status: "failed", reason: "hint", message: "No hint.", feedback: "Off by a factor." } });
	});
	it("a failed check: a numeric answer goes ungraded, a challenge waits for Retry", () => {
		assert.deepEqual(assistDockNext("grade", checking, { type: "error", message: "down" }), { state: idle, effect: { submit: { grade: { error: "down" } } } });
		assert.deepEqual(assistDockNext("ladder", checking, { type: "error", message: "down" }), { state: { status: "failed", reason: "grade", message: "down" } });
	});
	it("Show answer from any state gives up", () => {
		for (const state of [idle, { status: "failed", reason: "grade", message: "x" } as AssistDockState]) {
			assert.deepEqual(assistDockNext("ladder", state, { type: "give-up" }), { state: idle, effect: { submit: { gaveUp: true } } });
		}
	});
});

describe("applyAssist", () => {
	const typed = (): QuestionAnswerData => buildAnswer(explainData(NUMERIC), { text: "1.7 V", thinking: "divider" }, "explain");
	it("a grade sets the verdict of a typed answer", () => {
		const out = applyAssist(typed(), { grade: { correct: true, feedback: "Within 1%.", model: "m" } });
		assert.equal(out.correct, true);
		assert.deepEqual(out.assist, { grade: { correct: true, feedback: "Within 1%.", model: "m" } });
	});
	it("an ungraded typed answer carries no verdict", () => {
		const out = applyAssist({ ...typed(), correct: true }, { grade: { error: "down" } });
		assert.equal("correct" in out, false);
	});
	it("a give-up is an answer with nothing chosen, graded wrong", () => {
		const answer = buildAnswer(quizData(), { values: ["b"], confidence: 90, thinking: "kept" }, "quiz");
		const out = applyAssist(answer, { gaveUp: true });
		assert.equal(out.correct, false);
		assert.deepEqual(out.answers, []);
		assert.equal(out.confidence, undefined);
		assert.equal(out.thinking, "kept");
		assert.equal(out.dontKnow, false);
	});
	it("nothing to add drops a claimed part", () => {
		assert.equal("assist" in applyAssist({ ...typed(), assist: { gaveUp: true } }, {}), false);
	});
});

describe("withAssist: the record's version of an answer", () => {
	const messages = teach("quiz", QUIZ);
	const attempts = [
		entry({ answer: { answers: [pick("a")], confidence: 70, thinking: "first try" }, grade: { correct: false, feedback: "" }, attempt: true, hint: "Re-read the definition.", model: "m" }),
		entry({ answer: { dontKnow: true }, grade: { correct: false, feedback: "" }, attempt: true }),
	];
	it("stamps a challenge's attempts from the saved entries, oldest first, never the client's", () => {
		const forged = { ...buildAnswer(quizData(), { values: ["b"], confidence: 90 }, "quiz"), assist: { attempts: [{ answer: { text: "forged" }, at: "x" }] } };
		const out = withAssist(forged, { messages, questionAssists: attempts }, { toolCallId: "q1", messageId: "a1", tool: "quiz", input: QUIZ });
		assert.equal(out.correct, true, "the multiple-choice verdict stays the client's");
		assert.deepEqual(out.assist?.attempts?.map((a) => a.hint), ["Re-read the definition.", undefined]);
		assert.deepEqual(out.assist?.attempts?.[1]?.answer, { dontKnow: true });
		assert.equal(challengeAttempts(attempts, "q1", "other-message").length, 0, "another posing message's call");
	});
	it("keeps a give-up (the learner's own claim) and the attempts before it", () => {
		const answer = { ...buildAnswer(quizData(), { thinking: "lost" }, "quiz"), assist: { gaveUp: true as const } };
		const out = withAssist(answer, { messages, questionAssists: attempts }, { toolCallId: "q1", messageId: "a1", tool: "quiz", input: QUIZ });
		assert.equal(out.assist?.gaveUp, true);
		assert.equal(out.correct, false);
		assert.equal(out.assist?.attempts?.length, 2);
	});
	it("delivers a challenge's attempts with a dismissal", () => {
		const [dismissal] = dismissAppends({ messages, questionAssists: attempts }, { type: "dismiss", toolCallId: "q1", answer: dismissedAnswer("quiz", QUIZ.question) });
		const model = sent(dismissal!);
		assert.equal(model.dismissed, true);
		assert.equal((model.earlierAttempts as unknown[]).length, 2);
		assert.equal(details(dismissal!).assist?.attempts?.length, 2);
	});
	it("a typed answer carries the saved grade of exactly its text; a changed text goes ungraded", () => {
		const free = teach("explain", FREE);
		const saved = [
			entry({ tool: "explain", answer: { text: "Friction." }, grade: { correct: false, feedback: "Name what friction does." }, attempt: true, hint: "Where does the energy go?", model: "m" }),
			entry({ tool: "explain", answer: { text: "Damping takes energy every cycle." }, grade: { correct: true, feedback: "Right: energy leaves each cycle." }, model: "m" }),
		];
		const call = { toolCallId: "q1", messageId: "a1", tool: "explain", input: FREE };
		const good = withAssist({ ...buildAnswer(explainData(FREE), { text: " Damping takes energy  every cycle. " }, "explain"), correct: false }, { messages: free, questionAssists: saved }, call);
		assert.equal(good.correct, true);
		assert.deepEqual(good.assist?.grade, { correct: true, feedback: "Right: energy leaves each cycle.", model: "m" });
		assert.equal(good.assist?.attempts?.length, 1);
		const changed = withAssist({ ...buildAnswer(explainData(FREE), { text: "Something else." }, "explain"), correct: true }, { messages: free, questionAssists: saved }, call);
		assert.equal("correct" in changed, false, "a forged verdict is dropped");
		assert.ok(changed.assist?.grade && "error" in changed.assist.grade);
		assert.equal(finalGradeEntry(saved, "q1", "a1", "Friction."), undefined, "an attempt is never the final grade");
	});
	it("a numeric answer whose check failed stays ungraded with the client's reason", () => {
		const numeric = teach("explain", NUMERIC);
		const answer = { ...buildAnswer(explainData(NUMERIC), { text: "1.7 V" }, "explain"), assist: { grade: { error: "Couldn't check." } } };
		const out = withAssist(answer, { messages: numeric }, { toolCallId: "q1", messageId: "a1", tool: "explain", input: NUMERIC });
		assert.deepEqual(out.assist, { grade: { error: "Couldn't check." } });
		assert.equal(sent(inputAppends({ messages: numeric }, { type: "answer", toolCallId: "q1", answer })[0]!).graderUnavailable, true);
	});
	it("a plain question is left as it was (no part, no forged verdict on explain)", () => {
		const check = teach("explain", { ...FREE, type: "check" });
		const out = withAssist({ ...buildAnswer(explainData({ ...FREE, type: "check" }), { text: "x" }, "explain"), correct: true, assist: { gaveUp: true } }, { messages: check }, { toolCallId: "q1", messageId: "a1", tool: "explain", input: { ...FREE, type: "check" } });
		assert.equal(out.assist, undefined);
		assert.equal(out.correct, undefined);
	});
});

describe("what the teacher reads", () => {
	it("earlierAttempts with letters, hints and the grader's sentence; gaveUp; graderFeedback", () => {
		const answer: QuestionAnswerData = {
			...buildAnswer(quizData(), { values: ["b"], confidence: 90 }, "quiz"),
			assist: { attempts: [
				{ answer: { answers: [pick("a")], confidence: 70, thinking: "first" }, hint: "Re-read it.", at: "t1" },
				{ answer: { dontKnow: true }, at: "t2" },
			] },
		};
		const model = compactAnswerForModel(answer);
		const letter = Object.entries(answer.optionOrder ?? {}).find(([, position]) => position === 1)?.[0];
		assert.deepEqual(model.earlierAttempts, [
			{ answers: [{ index: at("a"), label: "Alpha", ...(letter ? { letter } : {}) }], confidence: 70, thinking: "first", hintShown: "Re-read it." },
			{ dontKnow: true },
		]);
		assert.equal(model.correct, true);
		assert.equal(compactAnswerForModel(applyAssist(answer, { ...answer.assist, gaveUp: true })).gaveUp, true);
		const graded = compactAnswerForModel(applyAssist(buildAnswer(explainData(NUMERIC), { text: "1.7 V" }, "explain"), { grade: { correct: true, feedback: "Within 1%." } }));
		assert.equal(graded.correct, true, "a graded explain answer carries its verdict");
		assert.equal(graded.graderFeedback, "Within 1%.");
		assert.equal(graded.text, "1.7 V");
	});
	it("a plain explain answer and a plain dismissal are unchanged", () => {
		const plain = compactAnswerForModel(buildAnswer(explainData({ ...FREE, type: "check" }), { text: "x" }, "explain"));
		for (const key of ["correct", "graderFeedback", "graderUnavailable", "earlierAttempts", "gaveUp"]) assert.equal(key in plain, false, key);
		assert.deepEqual(compactAnswerForModel(dismissedAnswer("quiz", "q")), { kind: "quiz", dismissed: true });
	});
});

describe("targets and budgets", () => {
	it("Hint on a challenge stops once two hints were shown, asked for or after misses", () => {
		const messages = teach("quiz", QUIZ);
		const one = [entry({ op: "hint", hint: "First." })];
		const two = [...one, entry({ answer: { answers: [pick("a")] }, grade: { correct: false, feedback: "" }, attempt: true, hint: "Second." })];
		assert.equal(hintsGiven(two, "q1", "a1"), 2);
		assert.equal(hintTarget({ messages, questionAssists: one }, "q1").ok, true);
		assert.deepEqual(hintTarget({ messages, questionAssists: two }, "q1"), { ok: false, code: "hint-unavailable", error: NO_HINTS_LEFT });
		assert.equal(hintTarget({ messages: teach("quiz", { ...QUIZ, type: "check" }), questionAssists: two }, "q1").ok, true, "a check has no budget");
	});
	it("the grade op serves numeric questions and challenges in a teaching session only", () => {
		assert.equal((gradeTarget({ messages: teach("explain", NUMERIC) }, "q1") as { mode?: string }).mode, "grade");
		assert.equal((gradeTarget({ messages: teach("quiz", QUIZ) }, "q1") as { mode?: string }).mode, "ladder");
		assert.equal((gradeTarget({ messages: teach("quiz", { ...QUIZ, type: "check" }) }, "q1") as { code?: string }).code, "grade-unavailable");
		assert.equal((gradeTarget({ messages: teach("ask_user_question", { question: "?", options: [{ label: "x" }, { label: "y" }] }) }, "q1") as { code?: string }).code, "grade-unavailable");
		assert.equal((gradeTarget({ messages: teach("quiz", QUIZ), kind: "practice" }, "q1") as { code?: string }).code, "grade-unavailable");
		assert.equal((gradeTarget({ messages: teach("quiz", QUIZ) }, "nope") as { code?: string }).code, "question-not-pending");
	});
	it("the submitted answer must fit the question", () => {
		const quiz = gradeTarget({ messages: teach("quiz", QUIZ) }, "q1");
		const free = gradeTarget({ messages: teach("explain", FREE) }, "q1");
		assert.ok(quiz.ok && free.ok);
		if (!quiz.ok || !free.ok) return;
		assert.deepEqual(gradeAnswerOf(quiz, { values: ["a"], confidence: 70 }, " why "), { answers: [pick("a")], confidence: 70, thinking: "why" });
		assert.deepEqual(gradeAnswerOf(quiz, { dontKnow: true }), { dontKnow: true });
		assert.equal(gradeAnswerOf(quiz, { values: ["zzz"] }), null);
		assert.equal(gradeAnswerOf(quiz, { values: ["a", "b"] }), null, "two picks on a single-select");
		assert.equal(gradeAnswerOf(quiz, { text: "B" }), null);
		assert.deepEqual(gradeAnswerOf(free, { text: "Friction." }), { text: "Friction." });
		assert.equal(gradeAnswerOf(free, { values: ["a"] }), null);
	});
});

describe("the helper's prompts and leak checks", () => {
	it("the grade prompt shows the commitment, the final value, his answer, earlier attempts and the request", () => {
		const messages = teach("explain", NUMERIC_CHALLENGE);
		const target = gradeTarget({ messages }, "q1");
		assert.ok(target.ok);
		if (!target.ok) return;
		const earlier = [entry({ tool: "explain", answer: { text: "2 V" }, grade: { correct: false, feedback: "Check the ratio." }, attempt: true, hint: "Which resistor is on top?" })];
		const hidden = buildGradePrompt({ messages }, target, { text: "1.5 V", thinking: "ratio 3/10" }, earlier, { hidden: true, hintIfWrong: true });
		for (const needle of ["numeric answer", "V = 5 * 1/3 = 1.67 V", "Committed final value (hidden from him):\n1.67 V", "The teaching prose.", "ratio 3/10", "His answer to grade:\n1.5 V", "\"2 V\"", "Check the ratio.", "Which resistor is on top?", "The answer stays hidden", "A hint is requested."]) {
			assert.ok(hidden.includes(needle), needle);
		}
		const shownPrompt = buildGradePrompt({ messages }, target, { text: "1.5 V" }, [], { hidden: false, hintIfWrong: false });
		assert.ok(shownPrompt.includes("The answer is shown to him with your verdict."));
		assert.ok(shownPrompt.includes("No hint is requested."));
	});
	it("the hint after a miss sees the wrong answer and the earlier attempts, never the confidence", () => {
		const messages = teach("quiz", QUIZ);
		const target = hintTarget({ messages }, "q1");
		assert.ok(target.ok);
		if (!target.ok) return;
		const prompt = buildHintPrompt({ messages }, target, { working: "my reasoning", attempt: { answers: [pick("c")], confidence: 90 } },
			[entry({ answer: { answers: [pick("a")] }, grade: { correct: false, feedback: "" }, attempt: true, hint: "Earlier nudge." })]);
		assert.match(prompt, /His answer just now, which is wrong[^\n]*\n[A-C]\. Gamma/);
		assert.match(prompt, /His earlier attempts \(all wrong\):\n1\. [A-C]\. Alpha\n {3}Hint shown after it: Earlier nudge\./);
		assert.equal(/confidence|90/.test(prompt), false);
	});
	it("a numeric final value leaks as a standalone token; a value too short to tell is not checked", () => {
		const numeric = { tool: "explain" as const, input: NUMERIC as Record<string, unknown> };
		assert.ok(hintLeakProblem("You should get 1.67 V here.", numeric));
		assert.ok(hintLeakProblem("you should get $1.67 v$", numeric));
		assert.equal(hintLeakProblem("Compare 11.67 V with the supply.", numeric), null);
		assert.equal(hintLeakProblem("Check which resistor is on top.", numeric), null);
		const short = { tool: "explain" as const, input: { ...NUMERIC, finalAnswer: "3" } as Record<string, unknown> };
		assert.equal(hintLeakProblem("Step 3: apply the divider rule.", short), null);
	});
	it("the grader's sentence is checked against the commitment only (his answer may be named)", () => {
		const numeric = { tool: "explain" as const, input: NUMERIC as Record<string, unknown> };
		assert.ok(feedbackLeakProblem("Close, but the output is 1.67 V.", numeric));
		assert.equal(feedbackLeakProblem("你的答案是 1.5 V，比例取反了。", numeric), null);
		assert.equal(feedbackLeakProblem("The answer is off by a factor of two.", numeric), null);
	});
});
