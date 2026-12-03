/**
 * Pausing an open question to ask the teacher (the `question-aside` input),
 * hint stamping and the pure hint helpers. No server, no model.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ChatInputError, inputAppends, dismissAppends, parseChatInput } from "../src/core/input-events.ts";
import {
	buildHintPrompt, hintLeakProblem, hintSnapshots, hintTarget, parseQuestionAssistInput, questionAsideAppends,
	questionFingerprint, remapDraftByValue, withHints,
} from "../src/core/question-assist.ts";
import { asideAnswer, buildAnswer, compactAnswerForModel, dismissedAnswer, normalizeOptions, questionDisplayOptions, resolveCorrect, type QuestionData } from "../src/core/question-core.ts";
import {
	danglingQuestionOf, INTERRUPTED_TEXT, newAnswerResult, newUserMessage, nativeInputCause, pendingQuestionOf, reconstructRequestCause, toLlmMessages,
	type LhMessage,
} from "../src/core/native-messages.ts";
import { sessionMarkdown } from "../src/core/session-markdown.ts";
import type { QuestionAssistEntry } from "../src/core/contracts/chat.ts";

const QUIZ = {
	type: "check", nodeId: "n1",
	question: "Which is continuous?",
	options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }, { label: "Gamma", value: "c" }],
	correctAnswer: "b", explanation: "SECRET-EXPLANATION",
};
const EXPLAIN = { type: "check", nodeId: "n1", question: "Why does it settle?", correctAnswer: "Because damping removes energy each cycle." };
const ASK = { question: "Which topic next?", options: [{ label: "X", value: "x" }, { label: "Y", value: "y" }] };

const assistant = (id: string, calls: Array<[string, unknown, string]>, extra: Record<string, unknown> = {}): LhMessage =>
	({ ...fauxAssistantMessage(calls.map(([name, args, callId]) => fauxToolCall(name, args as never, { id: callId })), { stopReason: "toolUse" }), id, ...extra }) as LhMessage;
const user = (text = "teach me") => newUserMessage(text);
const aside = (toolCallId: string, extra: Record<string, unknown> = {}) =>
	({ type: "question-aside" as const, toolCallId, text: "Why is B even a candidate?", ...extra });
const probeDone: LhMessage[] = [
	assistant("pd", [["probe_done", { assessment: { strands: [{ strand: "s", assessment: "a" }] } }, "probe-done"]]),
	{ id: "pd-result", role: "toolResult", toolCallId: "probe-done", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 1 } as LhMessage,
];
const roleOf = (m: LhMessage) => m.role;

describe("parseChatInput — question-aside", () => {
	it("accepts the text, the target and the optional context", () => {
		const parsed = parseChatInput({ type: "question-aside", toolCallId: "c1", text: "hi", opened: false, working: " draft ", readingThinking: "notes" });
		assert.deepEqual(parsed, { type: "question-aside", toolCallId: "c1", text: "hi", opened: false, working: " draft ", readingThinking: "notes" });
		assert.deepEqual(parseChatInput({ type: "question-aside", toolCallId: "c1", text: "hi", working: "  " }), { type: "question-aside", toolCallId: "c1", text: "hi" });
	});
	// Pasted images may ride the message (tests/paste-images.test.tsx).
	it("rejects empty text with no images, a missing target, malformed images and mistyped fields", () => {
		for (const body of [
			{ toolCallId: "c1", text: "   " }, { text: "hi" }, { toolCallId: "", text: "hi" },
			{ toolCallId: "c1", text: "hi", images: "one" }, { toolCallId: "c1", text: "hi", images: [{ type: "image" }] },
			{ toolCallId: "c1", text: "hi", working: 3 }, { toolCallId: "c1", text: "hi", opened: "yes" },
		]) assert.throws(() => parseChatInput({ type: "question-aside", ...body }), ChatInputError, JSON.stringify(body));
	});
});

describe("questionAsideAppends", () => {
	it("closes the target with a paused result, then adds the learner's message", () => {
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"]])];
		const appends = inputAppends({ messages }, aside("q1", { opened: true, working: "I think B", readingThinking: "reading note" }));
		assert.deepEqual(appends.map(roleOf), ["toolResult", "user"]);
		const result = appends[0] as LhMessage & { role: "toolResult" };
		assert.equal(result.toolCallId, "q1");
		const sent = JSON.parse((result.content[0] as { text: string }).text);
		assert.deepEqual(sent, { kind: "quiz", paused: true, opened: true, workingSoFar: "I think B", thinkingWhileReading: "reading note" });
		const details = result.details as Record<string, unknown>;
		assert.deepEqual(details.aside, { role: "asked", opened: true, working: "I think B" });
		for (const secret of ["options", "correctIndices", "explanation", "committed", "confidence", "correct", "answers"]) {
			assert.ok(secret === "answers" ? (details.answers as unknown[]).length === 0 : !(secret in details), `${secret} never rides a paused result`);
		}
		assert.equal(JSON.stringify(result).includes("SECRET-EXPLANATION"), false);
		assert.equal(danglingQuestionOf([...messages, ...appends]), null, "the question is closed");
	});

	it("closes every answerable sibling in call order, batch-marked, and leaves answered siblings alone", () => {
		const done = newAnswerResult("q1", "quiz", buildAnswer({ id: "q1", kind: "quiz", question: QUIZ.question, mode: "single-select", options: normalizeOptions(QUIZ.options),
			correctIndices: resolveCorrect("b", normalizeOptions(QUIZ.options)).indices, explanation: "e", createdAt: "x" } as QuestionData, { values: ["b"] }));
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"], ["explain", EXPLAIN, "q2"], ["ask_user_question", ASK, "q3"]]), done];
		const appends = questionAsideAppends({ messages }, aside("q3") as never);
		assert.deepEqual(appends.map((m) => (m as { toolCallId?: string }).toolCallId ?? "user"), ["q2", "q3", "user"], "q1 keeps its saved answer");
		const content = (m: LhMessage) => JSON.parse(((m as { content: Array<{ text: string }> }).content[0]!).text);
		assert.deepEqual(content(appends[0]!), { kind: "explain", paused: true, batch: true });
		assert.equal(content(appends[1]!).paused, true);
		assert.equal(content(appends[1]!).batch, undefined);
		assert.deepEqual((appends[0] as { details: { aside: unknown } }).details.aside, { role: "batch" });
	});

	it("refuses a malformed sibling until it is retried or discarded", () => {
		const broken = { question: "no options" };
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"], ["quiz", broken, "q2"]])];
		assert.throws(() => inputAppends({ messages }, aside("q1")), /Retry or discard the broken question first/);
	});

	it("400s for a call that is not pending, failed or answered, and in a practice or an intake session", () => {
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"]])];
		assert.throws(() => inputAppends({ messages }, aside("nope")), /no longer pending/);
		const answered = [...messages, newAnswerResult("q1", "quiz", dismissedAnswer("quiz", "q"))];
		assert.throws(() => inputAppends({ messages: answered }, aside("q1")), /no longer pending/);
		assert.throws(() => inputAppends({ messages, kind: "practice" }, aside("q1")), ChatInputError);
		assert.throws(() => inputAppends({ messages, kind: "intake" }, aside("q1")), ChatInputError);
		const failed = [user(), assistant("a1", [["quiz", QUIZ, "q1"]], { stopReason: "error" })];
		assert.throws(() => inputAppends({ messages: failed }, aside("q1")), /no longer pending/);
	});

	it("keeps every call adjacent to its assistant message on the wire (no interrupted synthesis)", () => {
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"], ["explain", EXPLAIN, "q2"]])];
		const wire = toLlmMessages([...messages, ...inputAppends({ messages }, aside("q1"))]);
		assert.deepEqual(wire.map((m) => m.role), ["user", "assistant", "toolResult", "toolResult", "user"]);
		assert.equal(JSON.stringify(wire).includes(INTERRUPTED_TEXT), false);
	});

	it("is a learner input: foreground cause, never unrecognizable", () => {
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"], ["explain", EXPLAIN, "q2"]])];
		const all = [...messages, ...inputAppends({ messages }, aside("q1"))];
		const history: LhMessage[] = [...messages];
		for (const m of all.slice(messages.length)) {
			if (m.role === "toolResult") assert.equal(nativeInputCause(m as never, history as never), "learner", `${(m as { toolCallId: string }).toolCallId}`);
			history.push(m);
		}
		assert.equal(reconstructRequestCause(all), "foreground");
	});
});

describe("the text guard", () => {
	it("refuses plain text while an answerable builtin question is open", () => {
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"]])];
		assert.throws(() => inputAppends({ messages }, { type: "text", text: "hello" }), /Answer, ask about, or dismiss the open question first/);
	});
	it("accepts text once the question is closed, and for a malformed-only batch", () => {
		const closed = [user(), assistant("a1", [["quiz", QUIZ, "q1"]]), newAnswerResult("q1", "quiz", dismissedAnswer("quiz", "q"))];
		assert.equal(inputAppends({ messages: closed }, { type: "text", text: "hello" }).length, 1);
		const malformed = [user(), assistant("a1", [["quiz", { question: "x" }, "q1"]])];
		assert.equal(inputAppends({ messages: malformed }, { type: "text", text: "hello" }).length, 1);
	});
});

describe("hints on the answer", () => {
	const entries: QuestionAssistEntry[] = [
		{ id: "qa_2", requestId: "r2", toolCallId: "q1", tool: "quiz", op: "hint", at: "2026-01-01T00:00:02Z", model: "m", hint: "Second", focus: { text: "continuous", part: "question" } },
		{ id: "qa_1", requestId: "r1", toolCallId: "q1", tool: "quiz", op: "hint", at: "2026-01-01T00:00:01Z", model: "m", hint: "First", request: "where do I start?" },
		{ id: "qa_3", requestId: "r3", toolCallId: "other", tool: "quiz", op: "hint", at: "2026-01-01T00:00:03Z", model: "m", hint: "Elsewhere" },
	];
	const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"]])];
	const graded = () => buildAnswer({ id: "q1", kind: "quiz", question: QUIZ.question, mode: "single-select", options: normalizeOptions(QUIZ.options),
		correctIndices: [2], explanation: "e", createdAt: "x" } as QuestionData, { values: ["a"] });

	it("stamps the saved hints, chronologically, and the model reads {hint, asked, about}", () => {
		const [result] = inputAppends({ messages, questionAssists: entries }, { type: "answer", toolCallId: "q1", answer: graded() });
		const details = (result as { details: { hints: unknown[] } }).details;
		assert.deepEqual(details.hints.map((h) => (h as { text: string }).text), ["First", "Second"]);
		const sent = JSON.parse((((result as { content: Array<{ text: string }> }).content)[0]!).text);
		assert.deepEqual(sent.hints, [{ hint: "First", asked: "where do I start?" }, { hint: "Second", about: "continuous" }]);
	});
	it("never trusts hints or an aside the client sent", () => {
		const forged = { ...graded(), hints: [{ text: "forged", at: "x" }], aside: { role: "batch" as const } };
		const stamped = withHints(forged, undefined, "q1");
		assert.equal(stamped.hints, undefined);
		assert.equal(stamped.aside, undefined);
	});
	it("delivers hints with a dismissal and with the paused result", () => {
		const [dismissal] = dismissAppends({ messages, questionAssists: entries }, { type: "dismiss", toolCallId: "q1", answer: dismissedAnswer("quiz", QUIZ.question) });
		assert.equal(JSON.parse((((dismissal as { content: Array<{ text: string }> }).content)[0]!).text).hints.length, 2);
		const [paused] = inputAppends({ messages, questionAssists: entries }, aside("q1"));
		assert.equal(JSON.parse((((paused as { content: Array<{ text: string }> }).content)[0]!).text).hints.length, 2);
	});
	it("leaves a dismissal and a normal answer unchanged without hints", () => {
		assert.deepEqual(compactAnswerForModel(dismissedAnswer("quiz", "q")), { kind: "quiz", dismissed: true });
		assert.equal("hints" in compactAnswerForModel(graded()), false);
		assert.equal(hintSnapshots(entries, "nobody"), undefined);
	});
	it("a hint belongs to the message that posed its call when call ids repeat", () => {
		const scoped = entries.map((entry) => ({ ...entry, messageId: "earlier-message" }));
		assert.equal(hintSnapshots(scoped, "q1", "later-message"), undefined);
		assert.equal(hintSnapshots(scoped, "q1", "earlier-message")?.length, 2);
		assert.equal(hintSnapshots(scoped, "q1")?.length, 2, "an unscoped lookup still sees them");
	});
});

describe("asideAnswer / compactAnswerForModel", () => {
	it("a batch result says only paused and batch", () => {
		assert.deepEqual(compactAnswerForModel(asideAnswer("explain", "explain", "q", "batch", { working: "ignored" })), { kind: "explain", paused: true, batch: true });
	});
	it("an asked result carries nothing the learner did not write", () => {
		assert.deepEqual(compactAnswerForModel(asideAnswer("quiz", "quiz", "q", "asked")), { kind: "quiz", paused: true });
	});
});

describe("question identity across a re-pose", () => {
	const fp = (tool: string, input: unknown) => questionFingerprint(tool, input);
	it("ignores the node, the explanation and option order; keeps text, options, answer, role and select mode", () => {
		const base = fp("quiz", QUIZ);
		assert.ok(base);
		assert.equal(fp("quiz", { ...QUIZ, nodeId: "n2", explanation: "different words" }), base);
		assert.equal(fp("quiz", { ...QUIZ, options: [...QUIZ.options].reverse() }), base);
		assert.notEqual(fp("quiz", { ...QUIZ, question: "Which is smooth?" }), base);
		assert.notEqual(fp("quiz", { ...QUIZ, correctAnswer: "c" }), base);
		assert.notEqual(fp("quiz", { ...QUIZ, type: "predict" }), base);
		assert.notEqual(fp("quiz", { ...QUIZ, details: "extra" }), base);
		assert.notEqual(fp("quiz", { ...QUIZ, options: [...QUIZ.options, { label: "Delta", value: "d" }] }), base);
		assert.notEqual(fp("quiz", { ...QUIZ, options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }, { label: "Gamma!", value: "c" }] }), base);
		assert.notEqual(fp("quiz", { ...QUIZ, multiSelect: true, correctAnswer: ["b"] }), base);
		assert.equal(fp("quiz", { question: "x" }), null);
		assert.equal(fp("explain", EXPLAIN), fp("explain", { ...EXPLAIN, nodeId: "n9" }));
		assert.notEqual(fp("explain", EXPLAIN), fp("explain", { ...EXPLAIN, correctAnswer: "Other." }));
	});
	it("maps the stash by option value onto the new call's shuffle", () => {
		const stash = { values: ["c"], dontKnow: false, otherSelected: false, other: "", text: "", thinking: "because", confidence: 72 };
		for (const callId of ["call-one", "call-two", "call-three"]) {
			const draft = remapDraftByValue(stash, "quiz", QUIZ, callId);
			const shown = questionDisplayOptions(QUIZ.options, "quiz", false, callId).options;
			assert.deepEqual([...draft.selection.selected].map((i) => shown[i]!.value), ["c"]);
			assert.equal(draft.thinking, "because");
			assert.equal(draft.confidenceIndex, 3, "72 snaps to the 70 stop");
		}
		assert.equal(remapDraftByValue({ ...stash, confidence: undefined, values: ["gone"] }, "quiz", QUIZ, "x").selection.selected.size, 0);
	});
});

describe("hint target, prompt and leak check", () => {
	const teach = [user(), ...probeDone, assistant("a1", [["quiz", QUIZ, "q1"]])];
	it("allows a check question in the teach phase only", () => {
		const ok = hintTarget({ messages: teach }, "q1");
		assert.equal(ok.ok, true);
		assert.deepEqual(hintTarget({ messages: teach }, "zzz"), { ok: false, code: "question-not-pending", error: hintTarget({ messages: teach }, "zzz").ok ? "" : (hintTarget({ messages: teach }, "zzz") as { error: string }).error });
		const probing = [user(), assistant("a1", [["quiz", { ...QUIZ, nodeId: undefined, type: undefined }, "q1"]])];
		assert.equal((hintTarget({ messages: probing }, "q1") as { code?: string }).code, "hint-unavailable");
		const predict = [user(), ...probeDone, assistant("a1", [["quiz", { ...QUIZ, type: "predict" }, "q1"]])];
		assert.match((hintTarget({ messages: predict }, "q1") as { error: string }).error, /prediction/);
		const ask = [user(), ...probeDone, assistant("a1", [["ask_user_question", ASK, "q1"]])];
		assert.equal((hintTarget({ messages: ask }, "q1") as { code?: string }).code, "hint-unavailable");
		assert.equal((hintTarget({ messages: teach, kind: "practice" }, "q1") as { code?: string }).code, "hint-unavailable");
		const answered = [...teach, newAnswerResult("q1", "quiz", dismissedAnswer("quiz", "q"))];
		assert.equal((hintTarget({ messages: answered }, "q1") as { code?: string }).code, "question-not-pending");
	});
	it("shows the helper the key, the working, the focus, the request and earlier hints", () => {
		const target = hintTarget({ messages: teach }, "q1");
		assert.equal(target.ok, true);
		if (!target.ok) return;
		const prompt = buildHintPrompt({ messages: teach }, target, { working: "I tried B", request: "what is continuity?", focus: { text: "continuous", part: "question" } },
			[{ id: "qa", requestId: "r", toolCallId: "q1", tool: "quiz", op: "hint", at: "t", model: "m", hint: "Look at the definition." }]);
		for (const needle of ["Which is continuous?", "Beta", "SECRET-EXPLANATION", "I tried B", "what is continuity?", "He highlighted (in the question)", "continuous", "1. Look at the definition."]) {
			assert.ok(prompt.includes(needle), needle);
		}
		assert.match(prompt, /Correct answer \(hidden from him\):\n[A-C]\. Beta/);
		assert.match(prompt, /Options as he sees them:/);
		assert.equal(/confidence|selected/i.test(prompt), false, "his selection and confidence are never sent");
	});
	it("rejects explicit references and the committed answer, nothing else", () => {
		const quiz = { tool: "quiz" as const, input: QUIZ as Record<string, unknown> };
		const explain = { tool: "explain" as const, input: EXPLAIN as Record<string, unknown> };
		for (const bad of ["It is option C.", "Choice B is out.", "选项C不对", "答案是什么都行，其实答案是 B", "The answer is C", "Answer A looks right", "Reread option (B).", "Look at option c again", "option (c)", "The answer is c.", "Answer: C", "Answer (b) fits"]) {
			assert.ok(hintLeakProblem(bad, quiz), bad);
		}
		for (const fine of ["Re-check the sign of the feedback term.", "考虑 (C) 点的电位如何变化。", "Think about what an answer to this must satisfy.", "Compare the definition in $x_0$ to the second candidate.", "Think about I/O. Answer I think later", "Answer: I would start from the definition", "The answer is a function of time, so check the units."]) {
			assert.equal(hintLeakProblem(fine, quiz), null, fine);
		}
		assert.ok(hintLeakProblem("It settles because damping removes energy each cycle.", explain), "the full committed answer");
		assert.equal(hintLeakProblem("Think about energy lost per cycle.", explain), null);
		assert.ok(hintLeakProblem("  ", quiz));
	});
	it("parses the request body: limits, focus and the grade op", () => {
		assert.deepEqual(parseQuestionAssistInput({ op: "hint", requestId: "r", toolCallId: "q", working: " w ", request: "", focus: { text: " t ", part: "option" } }),
			{ op: "hint", requestId: "r", toolCallId: "q", working: "w", focus: { text: "t", part: "option" } });
		assert.deepEqual(parseQuestionAssistInput({ op: "grade", requestId: "r", toolCallId: "q", answer: { text: " 3.3 V " }, thinking: " why " }),
			{ op: "grade", requestId: "r", toolCallId: "q", answer: { text: "3.3 V" }, thinking: "why" });
		assert.deepEqual(parseQuestionAssistInput({ op: "grade", requestId: "r", toolCallId: "q", answer: { values: ["b"], confidence: 70.4 } }),
			{ op: "grade", requestId: "r", toolCallId: "q", answer: { values: ["b"], confidence: 70 } });
		assert.throws(() => parseQuestionAssistInput({ op: "grade", requestId: "r", toolCallId: "q" }), ChatInputError);
		assert.throws(() => parseQuestionAssistInput({ op: "grade", requestId: "r", toolCallId: "q", answer: { text: "  " } }), /empty/);
		assert.throws(() => parseQuestionAssistInput({ op: "grade", requestId: "r", toolCallId: "q", answer: { values: "b" } }), ChatInputError);
		assert.throws(() => parseQuestionAssistInput({ op: "grade", requestId: "r", toolCallId: "q", answer: { text: "x".repeat(8001) } }), /too long/);
		assert.throws(() => parseQuestionAssistInput({ op: "review", requestId: "r", toolCallId: "q" }), /Unknown question-assist op/);
		assert.throws(() => parseQuestionAssistInput({ op: "hint", requestId: "r", toolCallId: "q", working: "x".repeat(8001) }), /too long/);
		assert.throws(() => parseQuestionAssistInput({ op: "hint", requestId: "", toolCallId: "q" }), ChatInputError);
		assert.throws(() => parseQuestionAssistInput({ op: "hint", requestId: "r", toolCallId: "q", focus: { text: "t", part: "elsewhere" } }), ChatInputError);
	});
});

describe("the client view of an aside", () => {
	it("pendingQuestionOf is null once the aside appends are in", () => {
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"]])];
		assert.ok(pendingQuestionOf(messages));
		assert.equal(pendingQuestionOf([...messages, ...inputAppends({ messages }, aside("q1"))]), null);
	});
});

describe("session markdown", () => {
	it("says a question was paused, and lists the hints used on answered ones", () => {
		const entries: QuestionAssistEntry[] = [{ id: "qa", requestId: "r", toolCallId: "q1", tool: "quiz", op: "hint", at: "2026-01-01T00:00:00Z", model: "m", hint: "Look at the definition." }];
		const messages = [user(), assistant("a1", [["quiz", QUIZ, "q1"], ["explain", EXPLAIN, "q2"]])];
		const paused = [...messages, ...inputAppends({ messages, questionAssists: entries }, aside("q1"))];
		const doc = sessionMarkdown(paused, { anchors: false });
		assert.match(doc, /The learner paused this question to ask the teacher\./);
		assert.match(doc, /Hints used \(1\):\n1\. Look at the definition\./);
		assert.doesNotMatch(doc, /answered (in)?correctly|did not know|SECRET/);
		const answered = [...messages, ...inputAppends({ messages, questionAssists: entries }, { type: "answer", toolCallId: "q1", answer: dismissedAnswer("quiz", QUIZ.question) })];
		assert.match(sessionMarkdown(answered, { anchors: false }), /skipped[^]*Hints used \(1\)/);
	});
});
