/**
 * The question helper (hints and grades), driven through createQuestionAssistService with a
 * faux engine: persistence, usage, idempotency, the busy and not-pending
 * refusals, the prompt's contents and the leak guard.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep, type TranscriptContext } from "@earendil-works/pi-ai";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-question-assist-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.OPENROUTER_API_KEY = "offline-test-presence-only";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { chatStore } = await import("../src/store/chats.ts");
const { createQuestionAssistService } = await import("../src/server/question-assist.ts");
const { resolveRoleEngine } = await import("../src/server/role-engine.ts");
const { writeSettings, readSettings } = await import("../src/store/settings.ts");
const { newAnswerResult, newUserMessage } = await import("../src/core/native-messages.ts");
const { dismissedAnswer, questionDisplayOptions } = await import("../src/core/question-core.ts");
const { inputAppends, dismissAppends } = await import("../src/core/input-events.ts");
const { composeGradeInstructions, composeQuestionAssistInstructions } = await import("../src/agent/question-assist.ts");
const { ROLE_SLOT } = await import("../src/core/settings.ts");
const { BACKGROUND_MODEL_ROLES } = await import("../src/core/settings.ts");
const { emit, subscribe } = await import("../src/core/events.ts");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

import type { LhMessage } from "../src/core/native-messages.ts";
import type { PiEngine } from "../src/agent/models.ts";

const QUIZ = {
	type: "check", nodeId: "n1", question: "Which is continuous?",
	options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }, { label: "Gamma", value: "c" }],
	correctAnswer: "b", explanation: "SECRET-EXPLANATION",
};
const ASK = { question: "Which topic next?", options: [{ label: "X", value: "x" }, { label: "Y", value: "y" }] };
const assistant = (id: string, calls: Array<[string, unknown, string]>, prose?: string): LhMessage =>
	({ ...fauxAssistantMessage([...(prose ? [fauxText(prose)] : []), ...calls.map(([name, args, callId]) => fauxToolCall(name, args as never, { id: callId }))], { stopReason: "toolUse" }), id }) as LhMessage;
const probeDone: LhMessage[] = [
	assistant("pd", [["probe_done", { assessment: { strands: [{ strand: "s", assessment: "a" }] } }, "probe-done"]]),
	{ id: "pd-result", role: "toolResult", toolCallId: "probe-done", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 1 } as LhMessage,
];
const teachPrelude = (): LhMessage[] => [newUserMessage("teach me"), ...probeDone];
const POSED = "Continuity means no jumps.";

function chatWith(messages: LhMessage[]) {
	const chat = chatStore.createChat("question assist");
	chatStore.saveMessages(chat.id, messages);
	return chat.id;
}
const submit = (hint: string): FauxResponseStep => () => fauxAssistantMessage([fauxToolCall("submit_hint", { hint }, { id: "s" })], { stopReason: "toolUse" });

interface Harness {
	service: ReturnType<typeof createQuestionAssistService>;
	contexts: TranscriptContext[];
	calls: () => number;
	waited: string[];
}
function harness(steps: FauxResponseStep[], opts: { onCall?: () => void; gate?: Promise<void>; refuse?: { status: 503; body: unknown }; admitted?: boolean } = {}): Harness {
	const faux = createFauxCore({});
	const contexts: TranscriptContext[] = [];
	let calls = 0;
	faux.setResponses(steps.map((step) => async (context: TranscriptContext) => {
		calls++; contexts.push(context);
		opts.onCall?.();
		if (opts.gate) await opts.gate;
		return typeof step === "function" ? (step as (c: TranscriptContext) => never)(context) : step;
	}) as FauxResponseStep[]);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const waited: string[] = [];
	const service = createQuestionAssistService({
		chatStore,
		engineFor: async () => opts.refuse ? { ok: false, status: 503, body: opts.refuse.body as never } : { ok: true, engine, modelId: "faux:model", usageAdmitted: () => opts.admitted !== false },
		instructions: () => "HINT-SYSTEM-PROMPT",
		gradeInstructions: () => "GRADE-SYSTEM-PROMPT",
		beforeCall: async (chatId) => { waited.push(chatId); },
	});
	return { service, contexts, calls: () => calls, waited };
}
const req = (extra: Record<string, unknown> = {}) => ({ op: "hint" as const, requestId: "r1", toolCallId: "q1", ...extra });
const body = async (res: Response) => (await res.json()) as Record<string, any>;

describe("hint: persistence, usage and events", () => {
	it("saves the entry, records usage kind hint keyed by the entry id, and announces the change", async () => {
		const chatId = chatWith([...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)]);
		const h = harness([submit("Re-read what continuity requires at a point.")]);
		const events: unknown[] = [];
		const stop = subscribe((event) => { if (event.type === "question-assist-changed") events.push(event); });
		try {
			const res = await h.service.hint(chatId, req({ working: "maybe Alpha", request: "where to start?", focus: { text: "continuous", part: "question" } }));
			assert.equal(res.status, 200);
			const { entry } = await body(res);
			assert.match(entry.id, /^qa_[0-9a-z]+_[0-9a-f]{8}$/);
			assert.deepEqual({ ...entry, id: undefined, at: undefined }, {
				id: undefined, at: undefined, requestId: "r1", toolCallId: "q1", messageId: "a1", tool: "quiz", op: "hint", model: "faux:model",
				request: "where to start?", focus: { text: "continuous", part: "question" }, hint: "Re-read what continuity requires at a point.",
			});
			const record = chatStore.getChat(chatId)!;
			assert.deepEqual(record.questionAssists, [entry]);
			const usage = record.turns!.find((turn) => turn.id === entry.id)!;
			assert.equal(usage.kind, "hint");
			assert.equal(usage.messageId, entry.id);
			assert.equal(usage.model, "faux:model");
			assert.ok(usage.steps.length >= 1);
			assert.equal(events.length, 1);
			assert.deepEqual(h.waited, [chatId], "the compaction gate ran before the call");
			assert.deepEqual(h.service.list(chatId, "q1"), [entry]);
			assert.deepEqual(h.service.list(chatId, "other"), []);
			assert.equal(h.service.list("missing"), null);
		} finally { stop(); }
	});

	it("a repeated requestId returns the saved entry without another call", async () => {
		const chatId = chatWith([...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)]);
		const h = harness([submit("First hint."), submit("Second hint.")]);
		const first = await body(await h.service.hint(chatId, req()));
		const again = await body(await h.service.hint(chatId, req()));
		assert.equal(again.entry.id, first.entry.id);
		assert.equal(h.calls(), 1);
		assert.equal(chatStore.getChat(chatId)!.questionAssists!.length, 1);
		const other = await body(await h.service.hint(chatId, req({ requestId: "r2" })));
		assert.notEqual(other.entry.id, first.entry.id);
		assert.equal(chatStore.getChat(chatId)!.questionAssists!.length, 2);
	});

	it("does not record usage the provider declined", async () => {
		const chatId = chatWith([...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)]);
		const h = harness([submit("A hint.")], { admitted: false });
		await h.service.hint(chatId, req());
		assert.equal((chatStore.getChat(chatId)!.turns ?? []).length, 0);
	});
});

describe("hint: refusals", () => {
	it("409 assist-busy while one hint for the question is in flight", async () => {
		const chatId = chatWith([...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)]);
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const h = harness([submit("Slow hint.")], { gate });
		const slow = h.service.hint(chatId, req());
		const busy = await h.service.hint(chatId, req({ requestId: "r2" }));
		assert.equal(busy.status, 409);
		assert.equal((await body(busy)).code, "assist-busy");
		release();
		assert.equal((await slow).status, 200);
	});

	it("409 question-not-pending when the question closed mid-call: nothing saved, usage still recorded", async () => {
		const messages = [...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)];
		const chatId = chatWith(messages);
		// He answers while the model is thinking.
		const h = harness([submit("Late hint.")], {
			onCall: () => chatStore.saveMessages(chatId, [...messages, newAnswerResult("q1", "quiz", dismissedAnswer("quiz", QUIZ.question))]),
		});
		const res = await h.service.hint(chatId, req());
		assert.equal(res.status, 409);
		assert.equal((await body(res)).code, "question-not-pending");
		const record = chatStore.getChat(chatId)!;
		assert.equal(record.questionAssists, undefined);
		assert.equal(record.turns?.length, 1, "the spent call is still in Turns");
		assert.equal(record.turns![0]!.kind, "hint");
	});

	it("409 for a question that is not open, 400 for ask_user_question, a prediction and the probe phase", async () => {
		const open = [...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)];
		const h = harness([submit("unused")]);
		assert.equal((await h.service.hint(chatWith(open), req({ toolCallId: "nope" }))).status, 409);
		const askChat = chatWith([...teachPrelude(), assistant("a1", [["ask_user_question", ASK, "q1"]])]);
		const asked = await h.service.hint(askChat, req());
		assert.equal(asked.status, 400);
		const predict = chatWith([...teachPrelude(), assistant("a1", [["quiz", { ...QUIZ, type: "predict" }, "q1"]])]);
		assert.equal((await h.service.hint(predict, req())).status, 400);
		const probing = chatWith([newUserMessage("teach me"), assistant("a1", [["quiz", { ...QUIZ, nodeId: undefined, type: undefined }, "q1"]])]);
		assert.equal((await h.service.hint(probing, req())).status, 400);
		assert.equal((await h.service.hint("no-such-chat", req())).status, 404);
		assert.equal(h.calls(), 0, "no model call for a refused request");
	});

	it("passes the 503 envelope through when the cheap slot has no model", async () => {
		const chatId = chatWith([...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)]);
		const envelope = { error: "No model configured — set up your models first", code: "models_not_configured", missing: ["cheap"] };
		const h = harness([], { refuse: { status: 503, body: envelope } });
		const res = await h.service.hint(chatId, req());
		assert.equal(res.status, 503);
		assert.deepEqual(await res.json(), envelope);
	});
});

describe("hint: the prompt and the leak guard", () => {
	it("shows the model the key, the working, the focus and earlier hints, never the selection or confidence", async () => {
		const chatId = chatWith([...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)]);
		const h = harness([submit("First rung."), submit("Second rung.")]);
		await h.service.hint(chatId, req());
		await h.service.hint(chatId, req({ requestId: "r2", working: "I picked Alpha with 90% confidence", request: "more please", focus: { text: "no jumps", part: "context" } }));
		const first = JSON.stringify(h.contexts[0]);
		for (const needle of ["HINT-SYSTEM-PROMPT", "SECRET-EXPLANATION", "Beta", "Continuity means no jumps."]) assert.ok(first.includes(needle), needle);
		const second = JSON.stringify(h.contexts[1]);
		for (const needle of ["I picked Alpha", "more please", "no jumps", "First rung."]) assert.ok(second.includes(needle), needle);
		assert.equal(first.includes("confidence"), false);
	});

	it("a hint naming an option is turned back once, then the retry's hint is saved", async () => {
		const chatId = chatWith([...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)]);
		const h = harness([submit("It is option B."), submit("Check what happens just either side of the point.")]);
		const res = await h.service.hint(chatId, req());
		assert.equal(res.status, 200);
		assert.equal((await body(res)).entry.hint, "Check what happens just either side of the point.");
		assert.equal(h.calls(), 2);
		assert.equal(chatStore.getChat(chatId)!.questionAssists!.length, 1, "only the accepted hint is saved");
		assert.equal(chatStore.getChat(chatId)!.turns![0]!.steps.length, 2, "both calls are billed on one usage record");
	});

	it("gives 502 and saves nothing when the retry leaks too; the spend is still recorded", async () => {
		const chatId = chatWith([...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)]);
		const h = harness([submit("It is option B."), submit("The answer is C.")]);
		const res = await h.service.hint(chatId, req());
		assert.equal(res.status, 502);
		assert.equal((await body(res)).error, "No hint could be produced.");
		const record = chatStore.getChat(chatId)!;
		assert.equal(record.questionAssists, undefined);
		assert.equal(record.turns![0]!.kind, "hint");
	});

	it("never offers the hint model an editable prompt: the base is the question-assist file plus the formatting guide", () => {
		const text = composeQuestionAssistInstructions();
		assert.match(text, /You give ONE minimal hint/);
		assert.match(text, /Formatting/);
		assert.equal(/EMBEDDED|undefined/.test(text), false);
	});

	it("the grade prompt is the grading rules, then the hint rules verbatim without the hint call's submit line", () => {
		const text = composeGradeInstructions();
		assert.match(text, /^You grade one learner answer against the teacher's committed answer\. `correct` is strict\./);
		assert.match(text, /a missing unit is fine only when the problem states the unit/);
		assert.match(text, /Hint rules:\n\nYou give ONE minimal hint/);
		assert.match(text, /Never repeat an earlier hint/);
		assert.equal(text.includes("submit_hint"), false);
		assert.match(text, /Formatting/);
	});
});

describe("the role and the answer path", () => {
	it("questionAssist draws from the cheap slot and has no per-role override", () => {
		assert.equal(ROLE_SLOT.questionAssist, "cheap");
		assert.equal((BACKGROUND_MODEL_ROLES as readonly string[]).includes("questionAssist"), false);
	});

	it("resolveRoleEngine reports the cheap slot as missing when it is empty", async () => {
		const before = readSettings();
		try {
			writeSettings({ models: {} } as never);
			const result = await resolveRoleEngine("questionAssist", { purpose: "foreground" });
			assert.equal(result.ok, false);
			if (!result.ok) assert.deepEqual((result.body as { missing?: string[] }).missing, ["cheap"]);
		} finally { writeSettings((before ?? {}) as never); }
	});

	it("saved hints ride the learner's answer to the teacher", async () => {
		const messages = [...teachPrelude(), assistant("a1", [["quiz", QUIZ, "q1"]], POSED)];
		const chatId = chatWith(messages);
		const h = harness([submit("Look at the definition.")]);
		await h.service.hint(chatId, req({ request: "stuck" }));
		const record = chatStore.getChat(chatId)!;
		const [result] = inputAppends(record, { type: "answer", toolCallId: "q1", answer: dismissedAnswer("quiz", QUIZ.question) });
		const sent = JSON.parse(((result as { content: Array<{ text: string }> }).content)[0]!.text);
		assert.deepEqual(sent, { kind: "quiz", dismissed: true, hints: [{ hint: "Look at the definition.", asked: "stuck" }] });
	});
});

// ─── the grade op: numeric answers and challenges ──────────────────────────

const NUMERIC = { type: "check", nodeId: "n1", format: "numeric", question: "What is the divider output?", correctAnswer: "V = 5 * 1/3 = 1.67 V", finalAnswer: "1.67 V" };
const NUMERIC_CHALLENGE = { ...NUMERIC, type: "challenge" };
const FREE_CHALLENGE = { type: "challenge", nodeId: "n1", question: "Why does it settle?", correctAnswer: "Because damping removes energy each cycle." };
const MC_CHALLENGE = { ...QUIZ, type: "challenge" };
const graded = (correct: boolean, feedback: string, hint?: string): FauxResponseStep => () =>
	fauxAssistantMessage([fauxToolCall("submit_grade", { correct, feedback, ...(hint ? { hint } : {}) }, { id: "g" })], { stopReason: "toolUse" });
const grade = (answer: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ op: "grade" as const, requestId: `g${Math.random()}`, toolCallId: "q1", answer, ...extra });
const posed = (tool: string, input: unknown) => chatWith([...teachPrelude(), assistant("a1", [[tool, input, "q1"]], POSED)]);
const contextText = (h: Harness, i: number) => JSON.stringify(h.contexts[i]);
const shownOptions = (input: typeof QUIZ) => questionDisplayOptions(input.options, "quiz", false, "q1").options;

describe("grade: a numeric answer", () => {
	it("grades with the committed final value shown to the model, saves the grade and bills kind grade", async () => {
		const chatId = posed("explain", NUMERIC);
		const h = harness([graded(true, "Within 1% of the value.")]);
		const res = await h.service.grade(chatId, grade({ text: "1.7 V" }, { thinking: "5 * 1/3" }));
		assert.equal(res.status, 200);
		const outcome = await body(res);
		assert.equal(outcome.correct, true);
		assert.equal(outcome.final, true);
		assert.equal(outcome.feedback, "Within 1% of the value.");
		assert.equal(outcome.model, "faux:model");
		assert.deepEqual({ ...outcome.entry, id: undefined, at: undefined, requestId: undefined }, {
			id: undefined, at: undefined, requestId: undefined, toolCallId: "q1", messageId: "a1", tool: "explain", op: "grade", model: "faux:model",
			answer: { text: "1.7 V", thinking: "5 * 1/3" }, grade: { correct: true, feedback: "Within 1% of the value." },
		});
		const prompt = contextText(h, 0);
		for (const needle of ["GRADE-SYSTEM-PROMPT", "1.67 V", "V = 5 * 1/3 = 1.67 V", "His answer to grade:\\n1.7 V", "5 * 1/3", "The answer is shown to him with your verdict.", "No hint is requested."]) assert.ok(prompt.includes(needle), needle);
		const record = chatStore.getChat(chatId)!;
		assert.equal(record.questionAssists!.length, 1);
		assert.equal(record.turns![0]!.kind, "grade");
		assert.equal(record.turns![0]!.id, outcome.entry.id);
		// The answer is stamped from the saved grade; the teacher reads the verdict and the sentence.
		const [result] = inputAppends(record, { type: "answer", toolCallId: "q1", answer: { kind: "explain", questionText: NUMERIC.question, dontKnow: false, answers: [], text: "1.7 V", format: "numeric", answeredAt: "t" } });
		const sent = JSON.parse(((result as { content: Array<{ text: string }> }).content)[0]!.text);
		assert.equal(sent.correct, true);
		assert.equal(sent.graderFeedback, "Within 1% of the value.");
	});

	it("502 when the model gives no verdict; nothing saved, the spend recorded", async () => {
		const chatId = posed("explain", NUMERIC);
		const h = harness([() => fauxAssistantMessage([fauxText("I will not grade.")], { stopReason: "stop" })]);
		const res = await h.service.grade(chatId, grade({ text: "1.7 V" }));
		assert.equal(res.status, 502);
		const record = chatStore.getChat(chatId)!;
		assert.equal(record.questionAssists, undefined);
		assert.equal(record.turns![0]!.kind, "grade");
	});

	it("refuses what the helper does not grade: a check, ask_user_question, a closed question, an answer that does not fit", async () => {
		const h = harness([graded(true, "unused")]);
		assert.equal((await h.service.grade(posed("quiz", QUIZ), grade({ values: ["b"] }))).status, 400);
		assert.equal((await h.service.grade(posed("explain", { ...FREE_CHALLENGE, type: "check" }), grade({ text: "x" }))).status, 400);
		assert.equal((await h.service.grade(posed("ask_user_question", ASK), grade({ values: ["x"] }))).status, 400);
		assert.equal((await h.service.grade(posed("explain", NUMERIC), grade({ text: "x" }, { toolCallId: "nope" }))).status, 409);
		assert.equal((await h.service.grade(posed("explain", NUMERIC), grade({ values: ["b"] }))).status, 400);
		assert.equal((await h.service.grade("no-such-chat", grade({ text: "x" }))).status, 404);
		assert.equal(h.calls(), 0);
	});

	it("passes the 503 envelope through and returns a saved outcome for a repeated request", async () => {
		const envelope = { error: "No model configured — set up your models first", code: "models_not_configured", missing: ["cheap"] };
		assert.equal((await harness([], { refuse: { status: 503, body: envelope } }).service.grade(posed("explain", NUMERIC), grade({ text: "1.7 V" }))).status, 503);
		const chatId = posed("explain", NUMERIC);
		const h = harness([graded(false, "The ratio is upside down."), graded(true, "unused")]);
		const once = grade({ text: "3.3 V" });
		const first = await body(await h.service.grade(chatId, once));
		const again = await body(await h.service.grade(chatId, once));
		assert.deepEqual(again, first);
		assert.equal(h.calls(), 1);
	});
});

describe("grade: a free-answer or numeric challenge", () => {
	it("a wrong answer is an attempt with its hint (one call); the third ends it ungated", async () => {
		const chatId = posed("explain", FREE_CHALLENGE);
		const h = harness([
			graded(false, "It names a cause but not the mechanism.", "Ask yourself where the energy goes each swing."),
			graded(false, "Closer, still missing the loss per cycle.", "Compare the amplitude of one swing to the next."),
			graded(false, "The answer is that damping removes energy each cycle."),
		]);
		const first = await body(await h.service.grade(chatId, grade({ text: "Friction." })));
		assert.equal(first.final, false);
		assert.equal(first.entry.attempt, true);
		assert.equal(first.entry.hint, "Ask yourself where the energy goes each swing.");
		for (const needle of ["The answer stays hidden", "A hint is requested."]) assert.ok(contextText(h, 0).includes(needle), needle);
		const second = await body(await h.service.grade(chatId, grade({ text: "Air." })));
		assert.equal(second.final, false);
		assert.ok(contextText(h, 1).includes("Ask yourself where the energy goes each swing."), "the second grade sees the earlier attempt and its hint");
		const third = await body(await h.service.grade(chatId, grade({ text: "Gravity." })));
		assert.equal(third.final, true);
		assert.equal(third.correct, false);
		assert.equal(third.entry.attempt, undefined);
		for (const needle of ["The answer is shown to him with your verdict.", "No hint is requested."]) assert.ok(contextText(h, 2).includes(needle), needle);
		// The final answer carries both attempts and its own grade.
		const record = chatStore.getChat(chatId)!;
		const [result] = inputAppends(record, { type: "answer", toolCallId: "q1", answer: { kind: "explain", questionText: FREE_CHALLENGE.question, dontKnow: false, answers: [], text: "Gravity.", answeredAt: "t" } });
		const sent = JSON.parse(((result as { content: Array<{ text: string }> }).content)[0]!.text);
		assert.equal(sent.correct, false);
		assert.deepEqual(sent.earlierAttempts.map((a: { text: string; hintShown: string }) => [a.text, a.hintShown]), [
			["Friction.", "Ask yourself where the energy goes each swing."],
			["Air.", "Compare the amplitude of one swing to the next."],
		]);
		assert.equal(sent.graderFeedback, "The answer is that damping removes energy each cycle.");
	});

	it("a leaking hint goes back once; the first verdict stands even if the rewrite flips it", async () => {
		const chatId = posed("explain", NUMERIC_CHALLENGE);
		const h = harness([
			graded(false, "The ratio is upside down.", "You should get 1.67 V."),
			graded(true, "Fine.", "Which resistor sits on top of the divider?"),
		]);
		const outcome = await body(await h.service.grade(chatId, grade({ text: "3.3 V" })));
		assert.equal(outcome.correct, false);
		assert.equal(outcome.final, false);
		assert.equal(outcome.entry.hint, "Which resistor sits on top of the divider?");
		assert.equal(h.calls(), 2);
	});

	it("a hint still broken after the rewrite: the verdict returns, nothing is saved, the spend is billed", async () => {
		const chatId = posed("explain", NUMERIC_CHALLENGE);
		const h = harness([graded(false, "The ratio is upside down.", "It is 1.67 V."), graded(false, "The ratio is upside down.")]);
		const res = await h.service.grade(chatId, grade({ text: "3.3 V" }));
		assert.equal(res.status, 200);
		const outcome = await body(res);
		assert.deepEqual({ correct: outcome.correct, final: outcome.final, feedback: outcome.feedback, hintError: outcome.hintError, entry: outcome.entry },
			{ correct: false, final: false, feedback: "The ratio is upside down.", hintError: "No hint could be produced.", entry: undefined });
		const record = chatStore.getChat(chatId)!;
		assert.equal(record.questionAssists, undefined, "the attempt does not count");
		assert.equal(record.turns![0]!.kind, "grade");
	});

	it("a hidden answer's sentence must not give the value: rewritten once, else dropped", async () => {
		const chatId = posed("explain", NUMERIC_CHALLENGE);
		const h = harness([graded(false, "Not quite: it is 1.67 V.", "Which resistor is on top?"), graded(false, "Still 1.67 V, you see.", "Which resistor is on top?")]);
		const outcome = await body(await h.service.grade(chatId, grade({ text: "3.3 V" })));
		assert.equal(outcome.final, false);
		assert.equal(outcome.entry.grade.feedback, "");
		assert.equal(outcome.entry.hint, "Which resistor is on top?");
	});
});

describe("grade: a multiple-choice challenge", () => {
	const wrongValue = () => shownOptions(MC_CHALLENGE).find((o) => o.value !== "b")!.value;
	it("the key decides with no model; a wrong answer gets a hint and is saved as an attempt", async () => {
		const chatId = posed("quiz", MC_CHALLENGE);
		const h = harness([submit("Test each option against the definition at the point.")]);
		const right = await body(await h.service.grade(chatId, grade({ values: ["b"], confidence: 90 })));
		assert.deepEqual(right, { correct: true, final: true });
		assert.equal(h.calls(), 0);
		const wrong = await body(await h.service.grade(chatId, grade({ values: [wrongValue()], confidence: 70 }, { thinking: "jumps?" })));
		assert.equal(wrong.final, false);
		assert.equal(wrong.entry.attempt, true);
		assert.equal(wrong.entry.answer.answers[0].value, wrongValue());
		assert.equal(wrong.entry.answer.confidence, 70);
		assert.equal(wrong.entry.hint, "Test each option against the definition at the point.");
		const prompt = contextText(h, 0);
		assert.ok(prompt.includes("HINT-SYSTEM-PROMPT"));
		assert.ok(prompt.includes("His answer just now, which is wrong"));
		assert.ok(prompt.includes("jumps?"));
	});

	it("\"I don't know\" is a wrong attempt; a failed hint is not counted", async () => {
		const chatId = posed("quiz", MC_CHALLENGE);
		const h = harness([submit("It is option B."), submit("The answer is B.")]);
		const outcome = await body(await h.service.grade(chatId, grade({ dontKnow: true })));
		assert.deepEqual(outcome, { correct: false, final: false, hintError: "No hint could be produced." });
		assert.equal(chatStore.getChat(chatId)!.questionAssists, undefined);
	});

	it("hints asked for count toward the two: after two, a miss is saved with no hint (no model), the third ends it, and Hint is refused", async () => {
		const chatId = posed("quiz", MC_CHALLENGE);
		const h = harness([submit("First nudge."), submit("Second nudge.")]);
		await h.service.hint(chatId, req({ requestId: "h1" }));
		await h.service.hint(chatId, req({ requestId: "h2" }));
		const refused = await h.service.hint(chatId, req({ requestId: "h3" }));
		assert.equal(refused.status, 400);
		assert.equal((await body(refused)).error, "No hints are left on this challenge.");
		const one = await body(await h.service.grade(chatId, grade({ values: [wrongValue()] })));
		assert.equal(one.final, false);
		assert.equal(one.entry.attempt, true);
		assert.equal(one.entry.hint, undefined);
		assert.equal(one.entry.model, undefined);
		await h.service.grade(chatId, grade({ dontKnow: true }));
		const third = await body(await h.service.grade(chatId, grade({ values: [wrongValue()] })));
		assert.deepEqual(third, { correct: false, final: true });
		assert.equal(h.calls(), 2, "only the two asked-for hints called a model");
		// A dismissal now delivers the two attempts and the two hints.
		const record = chatStore.getChat(chatId)!;
		const [dismissal] = dismissAppends(record, { type: "dismiss", toolCallId: "q1", answer: dismissedAnswer("quiz", QUIZ.question) });
		const sent = JSON.parse(((dismissal as { content: Array<{ text: string }> }).content)[0]!.text);
		assert.equal(sent.earlierAttempts.length, 2);
		assert.equal(sent.hints.length, 2);
	});
});

void emit;
