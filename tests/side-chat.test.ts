/**
 * Side questions (inline clarification threads, owner design 2026-11-02):
 * the pure lesson view (spoiler rule, compaction cut), input validation,
 * the store seam, and the server service end to end on pi's faux provider.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ─────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-side-chat-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { createSideChatService } = await import("../src/server/side-chat.ts");
const { composeSideChatInstructions } = await import("../src/agent/side-chat.ts");
const { detectSupportedImageMimeType } = await import("../src/agent/image-processing/index.ts");
const { subscribe } = await import("../src/core/events.ts");
const core = await import("../src/core/index.ts");
import { createFauxCore, fauxAssistantMessage, type AssistantMessage, type ImageContent, type ToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import type { ImageSnapshot, LhMessage, SideChatAnchor, SideChatThread, QuestionAnswerData } from "../src/core/index.ts";
import type { PiEngine } from "../src/agent/models.ts";

const {
	parseSideAskInput,
	parseSideOpenInput,
	SideChatInputError,
	sideChatLessonDocument,
	sideChatModelTurns,
	sideSegmentImageRefs,
	SIDE_SEGMENT_IMAGES_MAX,
	anchorPointsAtProse,
	newCompactionMarker,
	newNextMessage,
	newProblemDismissedMarker,
	newUserMessage,
	newThinkingMessage,
} = core;

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

// ── fixtures ────────────────────────────────────────────────────────────────

let seq = 0;
function assistant(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): LhMessage {
	const base = fauxAssistantMessage("x");
	return { ...base, content, stopReason, id: `msg_a${seq++}` } as LhMessage;
}
const text = (t: string) => ({ type: "text" as const, text: t });
const call = (id: string, name: string, args: Record<string, unknown>): ToolCall => ({ type: "toolCall", id, name, arguments: args as ToolCall["arguments"] });
function result(toolCallId: string, toolName: string, details: unknown, isError = false): LhMessage {
	return { role: "toolResult", toolCallId, toolName, content: [text("ok")], details, isError, timestamp: Date.now(), id: `msg_r${seq++}` } as LhMessage;
}

const QUIZ_ARGS = {
	type: "check",
	nodeId: "limits",
	question: "Which limit defines the derivative?",
	options: [
		{ label: "Difference quotient as h→0", value: "dq" },
		{ label: "Area under the curve", value: "area" },
	],
	explanation: "SECRET-EXPLANATION the slope is the limit of secants",
	correctAnswer: "dq",
};

function answeredQuiz(): QuestionAnswerData {
	return {
		kind: "quiz",
		tool: "quiz",
		questionText: "What is 2+2?",
		options: [
			{ index: 1, label: "3" },
			{ index: 2, label: "4" },
		],
		dontKnow: false,
		answers: [{ index: 1, label: "3", value: "3" }],
		correct: false,
		correctIndices: [2],
		explanation: "Two pairs make four.",
		confidence: 70,
		thinking: "I counted wrong",
		answeredAt: new Date().toISOString(),
	};
}

// ── input validation ────────────────────────────────────────────────────────

describe("side ask input", () => {
	const anchor: SideChatAnchor = { messageId: "msg_1", partId: "msg_1-t0", blockIndex: 2, blockText: "A paragraph." };

	it("accepts a first question with an anchor and trims/clips", () => {
		const input = parseSideAskInput({ anchor, text: "  why?  ", quotes: ["  q1 ", ""] });
		assert.equal(input.text, "why?");
		assert.deepEqual(input.quotes, ["q1"]);
		assert.equal(input.anchor?.blockIndex, 2);
	});

	it("accepts a follow-up and a retry by thread id", () => {
		assert.equal(parseSideAskInput({ threadId: "side_x", text: "more" }).threadId, "side_x");
		const retry = parseSideAskInput({ threadId: "side_x", retry: true });
		assert.equal(retry.retry, true);
		assert.equal(retry.text, "");
	});

	it("refuses bad shapes", () => {
		for (const bad of [
			null,
			{ text: "" , anchor },
			{ text: "q" },
			{ text: "q", anchor: { ...anchor, partId: "other-t0" } },
			{ text: "q", anchor: { ...anchor, blockIndex: -1 } },
			{ text: "q", anchor, quotes: "nope" },
			{ text: "q", anchor, quotes: ["1", "2", "3", "4", "5", "6"] },
			{ retry: true },
			{ text: "x".repeat(8_001), anchor },
		]) {
			assert.throws(() => parseSideAskInput(bad), SideChatInputError, JSON.stringify(bad)?.slice(0, 60));
		}
		assert.throws(() => parseSideOpenInput({}), SideChatInputError);
		assert.equal(parseSideOpenInput({ open: false }), false);
	});
});

// ── the lesson document ─────────────────────────────────────────────────────

describe("side lesson document", () => {
	it("renders prose, learner text and answered checks in full", () => {
		const doc = sideChatLessonDocument([
			newUserMessage("I want to learn arithmetic"),
			assistant([text("Addition combines counts."), call("q1", "quiz", {
				...QUIZ_ARGS, question: "What is 2+2?", correctAnswer: "4",
				options: [{ label: "4", value: "4" }, { label: "3", value: "3" }],
			})]),
			result("q1", "quiz", answeredQuiz()),
		]);
		assert.match(doc, /### Learner\n\nI want to learn arithmetic/);
		assert.match(doc, /### Teacher\n\nAddition combines counts\./);
		assert.match(doc, /Check question \(answered\)/);
		assert.match(doc, /- A\. 3 \*\(chosen by the learner\)\*/);
		assert.match(doc, /- B\. 4 \*\(correct\)\*/);
		assert.match(doc, /Verdict: incorrect/);
		assert.match(doc, /Two pairs make four/);
		assert.match(doc, /confidence: 70%/);
		assert.match(doc, /I counted wrong/);
	});

	it("attributes current and legacy written notes to the learner", () => {
		const posed = assistant([text("Addition combines counts."), call("q1", "quiz", {
			...QUIZ_ARGS, question: "What is 2+2?", correctAnswer: "4",
			options: [{ label: "4", value: "4" }, { label: "3", value: "3" }],
		})]);
		const current = answeredQuiz();
		const legacy = { ...current, thinking: undefined, note: current.thinking };
		for (const answer of [current, legacy]) {
			const doc = sideChatLessonDocument([posed, result("q1", "quiz", answer)]);
			assert.match(doc, /^\*The learner's notes:\* I counted wrong$/m);
		}
	});

	it("shows the OPEN check without its key, explanation or committed answer", () => {
		const doc = sideChatLessonDocument([
			assistant([text("Derivatives measure change."), call("q2", "quiz", QUIZ_ARGS), call("q3", "explain", { type: "check", nodeId: "n", question: "Explain the slope.", correctAnswer: "SECRET-COMMITTED" })]),
		]);
		assert.match(doc, /OPEN question/);
		assert.match(doc, /Which limit defines the derivative\?/);
		assert.match(doc, /- [AB]\. Difference quotient as h→0/);
		assert.match(doc, /Explain the slope\./);
		assert.doesNotMatch(doc, /SECRET-EXPLANATION/);
		assert.doesNotMatch(doc, /SECRET-COMMITTED/);
		assert.doesNotMatch(doc, /correctAnswer|"dq"/);
	});

	it("uses the same letters before and after answering a probe, without spoiling the open answer", () => {
		const id = "lettered-probe";
		const posed = assistant([call(id, "probe", QUIZ_ARGS)]);
		const displayed = core.questionDisplayOptions(QUIZ_ARGS.options, "quiz", false, id);
		const open = sideChatLessonDocument([posed]);
		assert.doesNotMatch(open, /SECRET-EXPLANATION|chosen by the learner|\*\(correct\)\*/);
		const qd = {
			id, kind: "quiz", question: QUIZ_ARGS.question, mode: "single-select", ...displayed,
			correctIndices: core.resolveCorrect(QUIZ_ARGS.correctAnswer, displayed.options).indices,
			createdAt: new Date().toISOString(),
		} as const;
		const answer = core.buildAnswer(qd, { values: [displayed.options[1]!.value] }, "probe");
		const answered = sideChatLessonDocument([posed, core.newAnswerResult(id, "probe", answer)]);
		for (const [i, o] of displayed.options.entries()) {
			const line = `- ${String.fromCharCode(65 + i)}. ${o.label}`;
			assert.ok(open.includes(line));
			assert.ok(answered.includes(line));
		}
		assert.match(answered, /- B\..*chosen by the learner/);
	});

	for (const tool of ["quiz", "probe", "ask_user_question"]) {
		it(`keeps ${tool} options unlettered when the saved multiSelect flag is encoded`, () => {
			const id = `encoded-multi-${tool}`;
			const raw = { ...QUIZ_ARGS, multiSelect: "true" };
			const posed = assistant([call(id, tool, raw)]);
			const parsed = core.parseQuestionInput(tool, raw);
			assert.ok(parsed && "options" in parsed);
			assert.equal(parsed.multiSelect, true, "the dock sees a multi-select question");
			const kind = tool === "ask_user_question" ? "ask" : "quiz";
			const displayed = core.questionDisplayOptions(parsed.options, kind, parsed.multiSelect, id);
			const open = sideChatLessonDocument([posed]);
			assert.doesNotMatch(open, /^- [A-Z]\. |SECRET-EXPLANATION|\*\(correct\)\*/m);
			for (const [i, option] of displayed.options.entries()) assert.ok(open.includes(`${i + 1}. ${option.label}`));

			const answer = core.buildAnswer({
				id, kind, question: parsed.question, mode: "multi-select", ...displayed,
				createdAt: "2026-01-01",
			}, { values: [displayed.options[0]!.value] }, tool);
			const answered = sideChatLessonDocument([posed, core.newAnswerResult(id, tool, answer)]);
			assert.doesNotMatch(answered, /^- [A-Z]\. /m);
			assert.ok(answered.includes(`- ${displayed.options[0]!.label} *(chosen by the learner)*`));
		});
	}

	for (const olderMulti of [true, false]) {
		it(`uses each reused call ID's preceding occurrence (older ${olderMulti ? "multi" : "single"}-select)`, () => {
			const id = "call_0";
			const posed = (when: string, multi: boolean) => assistant([call(id, "ask_user_question", {
				question: `${when} question`,
				options: ["one", "two", "three"].map((option) => ({ label: `${when} ${option}` })),
				...(multi ? { multiSelect: "true" } : {}),
			})]);
			const answered = (when: string) => result(id, "ask_user_question", {
				kind: "ask", questionText: `${when} question`, dontKnow: false, answers: [],
				options: ["one", "two", "three"].map((option, i) => ({ index: i + 1, label: `${when} ${option}` })),
			});
			const older = answered("Older");
			const history = [posed("Older", olderMulti), older, posed("Later", !olderMulti), answered("Later")];
			const cut = newCompactionMarker("PRIVATE SUMMARY", { firstKeptMessageId: older.id, tokensBefore: 1, at: "2026-01-01" });
			for (const record of [history, [...history, cut]]) {
				const doc = sideChatLessonDocument(record);
				assert.match(doc, olderMulti ? /^- Older one$/m : /^- A\. Older one$/m);
				assert.match(doc, olderMulti ? /^- A\. Later one$/m : /^- Later one$/m);
			}
		});
	}

	it("does not infer letters from a call that only appears after the answer", () => {
		const answer = result("call_0", "quiz", answeredQuiz());
		const doc = sideChatLessonDocument([answer, assistant([call("call_0", "quiz", QUIZ_ARGS)])]);
		assert.match(doc, /^- 3 \*\(chosen by the learner\)\*$/m);
		assert.doesNotMatch(doc, /^- A\. 3/m);
	});

	it("hides the ACTIVE problem's solution, reveals concluded ones", () => {
		const active = sideChatLessonDocument([
			assistant([text("Try this."), call("p1", "problem", { statement: "Integrate x dx.", modelSolution: "SECRET-SOLUTION x^2/2" })]),
			result("p1", "problem", null),
			newThinkingMessage("p1", "maybe power rule?"),
		]);
		assert.match(active, /OPEN problem/);
		assert.match(active, /Integrate x dx\./);
		assert.match(active, /^### Learner \(notes on the problem\)\n\nmaybe power rule\?$/m);
		assert.doesNotMatch(active, /SECRET-SOLUTION/);

		const concluded = sideChatLessonDocument([
			assistant([call("p2", "problem", { statement: "Integrate x dx.", modelSolution: "REVEALED x^2/2" })]),
			result("p2", "problem", null),
			assistant([call("c2", "conclude", { outcome: "solved", verdict: "Clean." })]),
			result("c2", "conclude", null),
		]);
		assert.doesNotMatch(concluded, /OPEN problem/);
		assert.match(concluded, /REVEALED x\^2\/2/);
	});

	it("honors the active compaction cut without disclosing a model-private summary", () => {
		const old = newUserMessage("OLD-CONTENT");
		const kept = newUserMessage("KEPT-CONTENT");
		const marker = newCompactionMarker("SUMMARY-TEXT", { firstKeptMessageId: kept.id, tokensBefore: 1, at: new Date().toISOString() });
		const doc = sideChatLessonDocument([old, kept, marker]);
		assert.match(doc, /private summary is not supplied/);
		assert.doesNotMatch(doc, /SUMMARY-TEXT/);
		assert.match(doc, /KEPT-CONTENT/);
		assert.doesNotMatch(doc, /OLD-CONTENT/);
	});

	it("validates anchors against the record's projectView numbering", () => {
		const msg = assistant([text(""), text("Second part."), call("s1", "send_to_user", { message: "Delivered prose." })]);
		const messages = [msg, result("s1", "send_to_user", null)];
		const at = (n: number) => ({ messageId: msg.id, partId: `${msg.id}-t${n}`, blockIndex: 0, blockText: "x" });
		assert.equal(anchorPointsAtProse(messages, at(0)), true, "empty text blocks still count (view.ts numbering)");
		assert.equal(anchorPointsAtProse(messages, at(2)), true, "delivered send_to_user prose is a text part");
		assert.equal(anchorPointsAtProse(messages, at(3)), false);
		assert.equal(anchorPointsAtProse(messages, { ...at(0), messageId: "msg_nope", partId: "msg_nope-t0" }), false);
		const streaming = assistant([text("live")], "pending");
		assert.equal(anchorPointsAtProse([streaming], { messageId: streaming.id, partId: `${streaming.id}-t0`, blockIndex: 0, blockText: "x" }), false);
	});

	it("puts the lesson + passage in the first turn and replays answers with notes", () => {
		const thread: SideChatThread = {
			id: "side_t",
			anchor: { messageId: "m", partId: "m-t0", blockIndex: 0, blockText: "THE-PASSAGE" },
			open: true,
			createdAt: "",
			messages: [
				{ id: "1", role: "user", text: "first?", quotes: ["HIGHLIGHT"], at: "" },
				{ id: "2", role: "assistant", text: "partial", stopped: true, at: "" },
				{ id: "3", role: "user", text: "second?", at: "" },
			],
		};
		const turns = sideChatModelTurns(thread, "LESSON-DOC");
		assert.deepEqual(turns.map((t) => t.role), ["user", "assistant", "user"]);
		assert.match(turns[0]!.text, /<lesson>\nLESSON-DOC\n<\/lesson>/);
		assert.match(turns[0]!.text, /<passage>\nTHE-PASSAGE\n<\/passage>/);
		assert.match(turns[0]!.text, /<quote>\nHIGHLIGHT\n<\/quote>/);
		assert.match(turns[1]!.text, /stopped this answer/);
		assert.doesNotMatch(turns[2]!.text, /<lesson>/);
	});
});

// ── instructions ────────────────────────────────────────────────────────────

describe("side instructions", () => {
	it("compose the side base with the shared voice/accuracy/formatting appendix", () => {
		const prompt = composeSideChatInstructions();
		assert.match(prompt, /## Side questions/);
		assert.match(prompt, /OPEN question/);
		assert.match(prompt, /## Voice/);
		assert.match(prompt, /## Accuracy/);
		assert.match(prompt, /## Formatting/);
		assert.match(prompt, /normally one or two short sentences in plain prose/);
		assert.ok(prompt.indexOf("## Side-answer brevity") > prompt.indexOf("## Formatting"), "side-specific brevity wins over the shared appendix");
		assert.match(prompt, /Use the supplied context\. When images from this passage are attached, inspect them directly to answer visual questions\. When no image is attached, never guess visual details—state clearly that you only see the text\/caption and cannot inspect the image pixels\. Don't claim to have inspected files or images that weren't provided\./);
		assert.doesNotMatch(prompt, /one to three|You have no tools/);
		assert.doesNotMatch(prompt, /probe_done|plan_init/, "no teaching base or tool doctrine");
	});
	it("keeps side brevity last while still honoring enabled shared overrides", async () => {
		const { PROMPTS_OVERRIDE_DIR } = await import("../config.ts");
		assert.ok(PROMPTS_OVERRIDE_DIR.startsWith(TMP_DATA + path.sep));
		const file = path.join(PROMPTS_OVERRIDE_DIR, "shared", "10-voice.md");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "OVERRIDE VOICE: a deliberately lengthy style.");
		try {
			const prompt = composeSideChatInstructions({ "shared/10-voice.md": true });
			assert.match(prompt, /OVERRIDE VOICE/);
			assert.ok(prompt.indexOf("## Side-answer brevity") > prompt.indexOf("OVERRIDE VOICE"));
			assert.doesNotMatch(composeSideChatInstructions(), /OVERRIDE VOICE/);
		} finally { fs.rmSync(file); }
	});
});

// ── store ───────────────────────────────────────────────────────────────────

describe("side store seam", () => {
	it("updates threads without touching messages, and the list omits them", () => {
		const chat = chatStore.createChat("store");
		chatStore.saveMessages(chat.id, [newUserMessage("hello")]);
		const thread: SideChatThread = { id: "side_a", anchor: { messageId: "m", partId: "m-t0", blockIndex: 0, blockText: "b" }, open: true, createdAt: "", messages: [] };
		assert.equal(chatStore.updateSideChats(chat.id, (t) => [...t, thread])?.length, 1);
		// A concurrent turn persist re-reads the record: the thread survives.
		chatStore.saveMessages(chat.id, [newUserMessage("hello"), newUserMessage("again")]);
		const record = chatStore.getChat(chat.id)!;
		assert.equal(record.sideChats?.length, 1);
		assert.equal(record.messages.length, 2);
		const summary = chatStore.listChats().find((c) => c.id === chat.id) as unknown as Record<string, unknown>;
		assert.equal(summary.sideChats, undefined);
		// Emptying drops the field; unknown chats answer null.
		chatStore.updateSideChats(chat.id, () => []);
		assert.equal(chatStore.getChat(chat.id)!.sideChats, undefined);
		assert.equal(chatStore.updateSideChats("chat_missing", (t) => t), null);
	});
});

// ── the service, end to end on the faux provider ────────────────────────────

interface Ndjson {
	type: string;
	text?: string;
	error?: string;
	thread?: SideChatThread;
}

async function readAll(res: Response): Promise<Ndjson[]> {
	const body = await res.text();
	return body
		.split("\n")
		.filter((l) => l.trim())
		.map((l) => JSON.parse(l) as Ndjson);
}

function setup(opts: { tokensPerSecond?: number } = {}) {
	const faux = createFauxCore({ tokensPerSecond: opts.tokensPerSecond });
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const contexts: TranscriptContext[] = [];
	let refusal: Response | null = null;
	const service = createSideChatService({
		chatStore,
		engineFor: async () => refusal ?? engine,
		instructions: () => "SIDE-INSTRUCTIONS",
	});
	const chat = chatStore.createChat("side");
	const prose = assistant([text("First paragraph.\n\nSecond paragraph."), call("q9", "quiz", QUIZ_ARGS)]);
	chatStore.saveMessages(chat.id, [newUserMessage("teach me"), prose]);
	const anchor: SideChatAnchor = { messageId: prose.id, partId: `${prose.id}-t0`, blockIndex: 1, blockText: "Second paragraph." };
	const answer = (reply: string | AssistantMessage) =>
		faux.appendResponses([
			(context) => {
				contexts.push(context);
				return typeof reply === "string" ? fauxAssistantMessage(reply) : reply;
			},
		]);
	return { faux, service, chatId: chat.id, anchor, answer, contexts, refuse: (r: Response | null) => (refusal = r) };
}

describe("side chat service", () => {
	it("answers a first question: NDJSON wire, saved thread, usage, events, untouched messages", async () => {
		const { service, chatId, anchor, answer, contexts } = setup();
		const events: string[] = [];
		const off = subscribe((e) => {
			if ("chatId" in e && e.chatId === chatId) events.push(e.type);
		});
		answer("Because the limit never evaluates at zero.");
		const before = chatStore.getChat(chatId)!.messages;
		const lines = await readAll(await service.ask(chatId, { anchor, text: "why h→0?", quotes: ["the limit"] }));
		off();
		assert.equal(lines[0]!.type, "thread");
		assert.equal(lines[0]!.thread!.messages.length, 1);
		assert.ok(lines.some((l) => l.type === "text"));
		const done = lines.at(-1)!;
		assert.equal(done.type, "done");
		assert.equal(done.thread!.messages[1]!.text, "Because the limit never evaluates at zero.");

		const record = chatStore.getChat(chatId)!;
		assert.deepEqual(record.messages, before, "the teaching record never changes");
		const thread = record.sideChats![0]!;
		assert.equal(thread.open, true);
		assert.equal(thread.anchor.messageId, anchor.messageId);
		assert.equal(thread.anchor.blockIndex, 0);
		assert.equal(thread.anchor.blockText, "First paragraph.\n\nSecond paragraph.");
		assert.deepEqual(thread.messages.map((m) => m.role), ["user", "assistant"]);
		assert.deepEqual(thread.messages[0]!.quotes, ["the limit"]);
		assert.ok(record.turns?.some((t) => t.messageId === thread.messages[1]!.id), "usage keyed to the side answer");
		assert.ok(events.includes("side-chats-changed"));
		assert.ok(events.includes("record-changed"));

		// What the model saw: the side instructions, the lesson as a quoted
		// document, the passage, the hidden key of the open check.
		const context = contexts[0]!;
		assert.match(JSON.stringify(context), /SIDE-INSTRUCTIONS/);
		const firstUser = JSON.stringify(context.messages.find((m) => m.role === "user"));
		assert.match(firstUser, /<lesson>/);
		assert.match(firstUser, /Second paragraph\./);
		assert.match(firstUser, /OPEN question/);
		assert.doesNotMatch(firstUser, /SECRET-EXPLANATION/);
		assert.equal(service.list(chatId)!.threads.length, 1);
	});

	it("two selections and follow-ups in the same teaching segment share one conversation", async () => {
		const { service, chatId, anchor, answer, contexts } = setup();
		answer("one");
		const first = (await readAll(await service.ask(chatId, { anchor, text: "q1", quotes: ["first selection"] }))).at(-1)!.thread!;
		answer("two");
		const second = (await readAll(await service.ask(chatId, { anchor, text: "q2", quotes: ["second selection"] }))).at(-1)!.thread!;
		assert.equal(second.id, first.id, "same segment, same conversation");
		answer("three");
		await readAll(await service.ask(chatId, { threadId: first.id, text: "q3", quotes: [] }));
		const threads = chatStore.getChat(chatId)!.sideChats!;
		assert.deepEqual(threads.map((t) => t.id), [first.id]);
		assert.deepEqual(threads[0]!.messages.map((m) => m.text), ["q1", "one", "q2", "two", "q3", "three"]);
		assert.deepEqual(contexts.at(-1)!.messages.map((m) => m.role), ["system", "user", "assistant", "user", "assistant", "user"]);
		assert.match(JSON.stringify(contexts.at(-1)!.messages), /first selection/);
		assert.match(JSON.stringify(contexts.at(-1)!.messages), /second selection/);
	});

	it("refuses bad anchors, unknown threads and a busy thread; refusals save nothing", async () => {
		const { service, chatId, anchor, answer, refuse, faux } = setup();
		assert.equal((await service.ask(chatId, { anchor: { ...anchor, messageId: "msg_missing", partId: "msg_missing-t0" }, text: "q", quotes: [] })).status, 400);
		assert.equal((await service.ask(chatId, { threadId: "side_nope", text: "q", quotes: [] })).status, 404);
		assert.equal((await service.ask("chat_nope", { anchor, text: "q", quotes: [] })).status, 404);

		refuse(Response.json({ error: "No model configured" }, { status: 503 }));
		assert.equal((await service.ask(chatId, { anchor, text: "q", quotes: [] })).status, 503);
		assert.equal(chatStore.getChat(chatId)!.sideChats, undefined, "no orphan question");
		refuse(null);

		// Hold the answer open, then ask again on the same thread.
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		faux.appendResponses([async () => (await gate, fauxAssistantMessage("held"))]);
		const res = await service.ask(chatId, { anchor, text: "q", quotes: [] });
		const threadId = chatStore.getChat(chatId)!.sideChats![0]!.id;
		assert.equal(service.list(chatId)!.answering[threadId], "");
		assert.equal((await service.ask(chatId, { threadId, text: "again", quotes: [] })).status, 409);
		release();
		await readAll(res);
		assert.deepEqual(service.list(chatId)!.answering, {});
		answer("unused");
	});

	it("stop keeps the partial answer as stopped", async () => {
		const { service, chatId, anchor, faux } = setup({ tokensPerSecond: 40 });
		faux.appendResponses([fauxAssistantMessage("word ".repeat(400))]);
		const res = await service.ask(chatId, { anchor, text: "long?", quotes: [] });
		const threadId = chatStore.getChat(chatId)!.sideChats![0]!.id;
		const reader = res.body!.getReader();
		const decoder = new TextDecoder();
		let seen = "";
		while (!seen.includes('word')) seen += decoder.decode((await reader.read()).value);
		assert.equal(service.stop(chatId, threadId), true);
		await service.settled(chatId, threadId);
		const last = chatStore.getChat(chatId)!.sideChats![0]!.messages.at(-1)!;
		assert.equal(last.role, "assistant");
		assert.equal(last.stopped, true);
		assert.ok(last.text.length > 0 && last.text.length < "word ".repeat(400).length);
		assert.equal(service.stop(chatId, threadId), false, "nothing left to stop");
		await reader.cancel();
	});

	it("saves a failed answer and retry re-answers the same question", async () => {
		const { service, chatId, anchor, answer } = setup();
		answer(fauxAssistantMessage("", { stopReason: "error", errorMessage: "upstream 500" }));
		await readAll(await service.ask(chatId, { anchor, text: "q", quotes: [] }));
		let thread = chatStore.getChat(chatId)!.sideChats![0]!;
		assert.equal(thread.messages.at(-1)!.error, "upstream 500");

		answer("recovered");
		await readAll(await service.ask(chatId, { threadId: thread.id, text: "", quotes: [], retry: true }));
		thread = chatStore.getChat(chatId)!.sideChats![0]!;
		assert.deepEqual(thread.messages.map((m) => [m.role, m.text, m.error]), [["user", "q", undefined], ["assistant", "", "upstream 500"], ["assistant", "recovered", undefined]]);
		assert.equal((await service.ask(chatId, { threadId: thread.id, text: "", quotes: [], retry: true })).status, 409, "nothing to retry");
	});

	it("closing keeps messages and generation; deleting the whole session never resurrects it", async () => {
		const { service, chatId, anchor, answer, faux } = setup();
		answer("a");
		const thread = (await readAll(await service.ask(chatId, { anchor, text: "q", quotes: [] }))).at(-1)!.thread!;
		const closed = service.setOpen(chatId, thread.id, false);
		assert.equal(typeof closed === "object" && closed.open, false);
		assert.equal(chatStore.getChat(chatId)!.sideChats![0]!.open, false);
		assert.equal(service.setOpen(chatId, "side_nope", true), "unknown-thread");

		// A follow-up reopens the window.
		answer("b");
		await readAll(await service.ask(chatId, { threadId: thread.id, text: "q2", quotes: [] }));
		assert.equal(chatStore.getChat(chatId)!.sideChats![0]!.open, true);

		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		faux.appendResponses([async () => (await gate, fauxAssistantMessage("late"))]);
		const res = await service.ask(chatId, { threadId: thread.id, text: "q3", quotes: [] });
		service.setOpen(chatId, thread.id, false);
		release();
		await readAll(res);
		await service.settled(chatId, thread.id);
		assert.equal(chatStore.getChat(chatId)!.sideChats![0]!.messages.at(-1)!.text, "late");
		assert.equal(chatStore.getChat(chatId)!.sideChats![0]!.open, false);

		// Session deleted while answering: the settle has nowhere to land.
		answer("x");
		const other = setup();
		let release2!: () => void;
		const gate2 = new Promise<void>((r) => (release2 = r));
		other.faux.appendResponses([async () => (await gate2, fauxAssistantMessage("orphan"))]);
		const res2 = await other.service.ask(other.chatId, { anchor: other.anchor, text: "q", quotes: [] });
		chatStore.deleteChat(other.chatId);
		other.service.stopAll(other.chatId);
		release2();
		const lines = await readAll(res2);
		assert.equal(lines.at(-1)!.type, "error");
		assert.equal(chatStore.getChat(other.chatId), null);
	});
});

describe("side chat provider routing", () => {
	it("carries the chat id as the provider session so OpenCode Go can route the answer", async () => {
		const faux = createFauxCore({});
		faux.appendResponses([() => fauxAssistantMessage("Short answer.")]);
		let seen: string | undefined;
		const engine: PiEngine = {
			model: { ...faux.getModel(), provider: "opencode-go", id: "claude-haiku-5-5" },
			streamFn: (model, context, options) => { seen = options?.sessionId; return faux.streamSimple(model, context, options); },
		};
		const service = createSideChatService({ chatStore, engineFor: async () => engine, instructions: () => "SIDE-INSTRUCTIONS" });
		const chat = chatStore.createChat("side routing");
		const prose = assistant([text("A paragraph the learner selects."), call("q-routing", "quiz", QUIZ_ARGS)]);
		chatStore.saveMessages(chat.id, [newUserMessage("teach me"), prose]);
		const anchor: SideChatAnchor = { messageId: prose.id, partId: `${prose.id}-t0`, blockIndex: 0, blockText: "A paragraph the learner selects." };
		const lines = await readAll(await service.ask(chat.id, { anchor, text: "why?", quotes: [] }));
		assert.equal(lines.at(-1)!.type, "done");
		assert.equal(seen, chat.id);
	});
});

// ── segment image attachment ────────────────────────────────────────────────

// Valid 1x1 red PNG (IHDR + IDAT + IEND) for real image-processing & resvg E2E tests.
const VALID_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const VALID_PNG_SNAPSHOT: ImageSnapshot = { mimeType: "image/png", data: VALID_PNG_BASE64, width: 1, height: 1 };
const snapshotIdFor = (base64: string) => createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");
const VALID_PNG_ID = snapshotIdFor(VALID_PNG_BASE64);
const SIMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="40" viewBox="0 0 60 40"><rect width="60" height="40" fill="#fff"/><circle cx="30" cy="20" r="10" fill="#2563eb"/></svg>';
const ANNOTATED_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"><image href="learner-image" width="1" height="1"/><circle cx="0.5" cy="0.5" r="0.3" stroke="#ef4444" fill="none"/></svg>';

function visualSteer(
	id: string,
	details: unknown,
	customType: "subagent-steer" | "subagent-abort" = "subagent-steer",
): LhMessage {
	return {
		id,
		role: "custom",
		customType,
		content: "Visual steer",
		details,
		display: true,
		timestamp: Date.now(),
	};
}

describe("side segment image attachment", () => {
	it("S1: scopes image refs to segment + wake-gap, excludes resets/compaction/errors, deduplicates, and caps at 2", () => {
		assert.equal(SIDE_SEGMENT_IMAGES_MAX, 2);

		const oldBeforeCut = assistant([text("Pre-compaction step.")]);
		const preCutImg = result("i_old", "show_image", { path: "/no/old.png", snapshotId: "snap_old" });
		const preTurnVisual = visualSteer("sv_before_user", {
			jobId: "j0", kind: "visual", toolCallId: "t0", result: { svg: "<svg>BEFORE-USER</svg>" },
		});
		const startUser = newUserMessage("Start topic");
		const seg1 = assistant([text("Segment one.")]);
		const seg1Img = result("i_seg1", "show_image", { path: "/no/seg1.png", snapshotId: "snap_seg1" });
		const seg1Vis = visualSteer("sv_seg1", {
			jobId: "j1", kind: "visual", toolCallId: "t1", result: { svg: "<svg>SEG1-VIS</svg>" },
		});
		const seg1Quiz = result("q_seg1", "quiz", answeredQuiz());
		// Wake-gap visual arrives right after the quiz reset, before seg2's first assistant message.
		const wakeGapVis = visualSteer("sv_wake", {
			jobId: "j2", kind: "visual", toolCallId: "t2", result: { svg: "  <svg>WAKE-VIS</svg>  " },
		});
		const seg2 = assistant([text("Segment two.")]);
		const seg2ImgA = result("i_a", "show_image", { path: "/no/a.png", snapshotId: "snap_a" });
		const seg2ImgErr = result("i_err", "show_image", { path: "/no/err.png", snapshotId: "snap_err" }, true);
		const seg2ImgBlank = result("i_blank", "show_image", { path: "/no/blank.png", snapshotId: "   " });
		const seg2Aborted = visualSteer("sv_abort", {
			jobId: "j3", kind: "visual", toolCallId: "t3", aborted: true, result: { svg: "<svg>ABORT</svg>" },
		});
		const seg2Failure = visualSteer("sv_fail", {
			jobId: "j4", kind: "visual", toolCallId: "t4", failure: "boom", result: { svg: "<svg>FAIL</svg>" },
		});
		const seg2EmptySvg = visualSteer("sv_empty", {
			jobId: "j5", kind: "visual", toolCallId: "t5", result: { svg: "   " },
		});
		const seg2AbortType = visualSteer("sv_atype", {
			jobId: "j6", kind: "visual", toolCallId: "t6", result: { svg: "<svg>ATYPE</svg>" },
		}, "subagent-abort");
		const seg2Demo = visualSteer("sv_demo", {
			jobId: "j7", kind: "demo", toolCallId: "t7", result: { title: "D", html: "<p>x</p>", tested: true },
		});
		const seg2Malformed = visualSteer("sv_bad", { jobId: "j8", kind: "visual", toolCallId: "t8", result: null });
		const seg2NullDetails = visualSteer("sv_null", null);
		const seg2VisAnn = visualSteer("sv_ann", {
			jobId: "j9", kind: "visual", toolCallId: "t9",
			result: { svg: "<svg>ANN</svg>", image: { path: "/no/p.png", snapshotId: "snap_ann" } },
		});
		// Duplicate snap_a later moves it to the latest chronological slot.
		const seg2ImgADup = result("i_a2", "show_image", { path: "/no/a.png", snapshotId: "snap_a" });
		const nextUser = newUserMessage("Next");
		const seg3 = assistant([text("Segment three.")]);
		const seg3Img = result("i_seg3", "show_image", { path: "/no/seg3.png", snapshotId: "snap_seg3" });

		const messages: LhMessage[] = [
			oldBeforeCut, preCutImg, preTurnVisual, startUser, seg1, seg1Img, seg1Vis, seg1Quiz,
			wakeGapVis, seg2, seg2ImgA, seg2ImgErr, seg2ImgBlank, seg2Aborted, seg2Failure,
			seg2EmptySvg, seg2AbortType, seg2Demo, seg2Malformed, seg2NullDetails, seg2VisAnn,
			seg2ImgADup, nextUser, seg3, seg3Img,
		];

		// Default max=2 returns the 2 most recent chronologically after dedup: [seg2VisAnn, snap_a].
		assert.deepEqual(sideSegmentImageRefs(messages, seg2.id), [
			{ kind: "visual", svg: "<svg>ANN</svg>", snapshotId: "snap_ann" },
			{ kind: "snapshot", snapshotId: "snap_a" },
		]);

		// With max=5 we see the wake-gap visual too, in exact chronological order, without any excluded items.
		assert.deepEqual(sideSegmentImageRefs(messages, seg2.id, 5), [
			{ kind: "visual", svg: "<svg>WAKE-VIS</svg>" },
			{ kind: "visual", svg: "<svg>ANN</svg>", snapshotId: "snap_ann" },
			{ kind: "snapshot", snapshotId: "snap_a" },
		]);

		// Pre-turn visual before startUser must NOT leak into seg1.
		assert.deepEqual(sideSegmentImageRefs(messages, seg1.id, 5), [
			{ kind: "snapshot", snapshotId: "snap_seg1" },
			{ kind: "visual", svg: "<svg>SEG1-VIS</svg>" },
		]);

		// Compaction cut at seg2 excludes the pre-cut wake-gap visual.
		const cut = newCompactionMarker("PRIVATE", { firstKeptMessageId: seg2.id, tokensBefore: 1, at: "2026-11-05T00:00:00Z" });
		assert.deepEqual(sideSegmentImageRefs([...messages, cut], seg2.id, 5), [
			{ kind: "visual", svg: "<svg>ANN</svg>", snapshotId: "snap_ann" },
			{ kind: "snapshot", snapshotId: "snap_a" },
		]);

		// Collision-free dedup: same SVG with different snapshotId stays distinct.
		const sameSvgA = visualSteer("sv_same_a", {
			jobId: "ja", kind: "visual", toolCallId: "ta",
			result: { svg: "<svg>SAME</svg>", image: { path: "/x", snapshotId: "s1" } },
		});
		const sameSvgB = visualSteer("sv_same_b", {
			jobId: "jb", kind: "visual", toolCallId: "tb",
			result: { svg: "<svg>SAME</svg>", image: { path: "/y", snapshotId: "s2" } },
		});
		const segCol = assistant([text("Collision check.")]);
		assert.deepEqual(sideSegmentImageRefs([segCol, sameSvgA, sameSvgB], segCol.id, 5), [
			{ kind: "visual", svg: "<svg>SAME</svg>", snapshotId: "s1" },
			{ kind: "visual", svg: "<svg>SAME</svg>", snapshotId: "s2" },
		]);

		// max=0 returns empty array cleanly.
		assert.deepEqual(sideSegmentImageRefs(messages, seg2.id, 0), []);
	});

	it("sends the segment image only on fresh ACP sessions and isolates continuation by thread", { timeout: 15_000 }, async () => {
		const { spawn } = await import("node:child_process");
		const { modelFromAntigravityOffer } = await import("../src/agent/antigravity/catalog.ts");
		const engine: PiEngine = {
			model: modelFromAntigravityOffer({ id: "side-fixture", name: "Side fixture" }),
			streamFn: () => { throw new Error("Side questions must use ACP"); },
		};
		const log = path.join(TMP_DATA, "side-acp.ndjson");
		const service = createSideChatService({
			chatStore, engineFor: async () => engine, cachedEngineFor: () => engine, instructions: () => "SIDE-INSTRUCTIONS",
			runAcp: (_args, options) => spawn(process.execPath, ["-e", `
				const send = obj => process.stdout.write(JSON.stringify(obj) + "\\n");
				let sessionId;
				require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
					const { id, method, params } = JSON.parse(line);
					const reply = result => send({ jsonrpc: "2.0", id, result });
					if (method === "initialize") reply({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.28" }, agentCapabilities: { promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } } });
					else if (method === "session/new" || method === "session/resume") {
						sessionId = params.sessionId ?? require("node:crypto").randomUUID();
						reply({ sessionId, configOptions: [{ id: "model", type: "select", currentValue: "side-fixture", options: [{ value: "side-fixture", name: "Side fixture" }] }] });
					} else if (method === "session/prompt") {
						require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(params) + "\\n");
						send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Side answer" } } } });
						reply({ stopReason: "end_turn" });
					} else if (method === "session/close") reply({});
				});
			`], { cwd: options.cwd, env: options.env, stdio: "pipe", windowsHide: true }),
		});
		const chat = chatStore.createChat("ACP figure");
		const prose = assistant([text("Inspect the figure.")]);
		const anchor = { messageId: prose.id, partId: `${prose.id}-t0`, blockIndex: 0, blockText: "Inspect the figure." };
		chatStore.saveMessages(chat.id, [newUserMessage("Teach"), prose, result("i_acp", "show_image", { path: "figure.png", snapshotId: VALID_PNG_ID })]);
		chatStore.saveImageSnapshot(chat.id, VALID_PNG_ID, VALID_PNG_SNAPSHOT);
		const ask = async (id: string, input: Parameters<typeof service.ask>[1]) => {
			const events = await readAll(await service.ask(id, input));
			const thread = events.at(-1)?.thread;
			assert.equal(events.at(-1)?.type, "done");
			assert.equal(thread?.messages.at(-1)?.error, undefined);
			assert.equal(thread?.messages.at(-1)?.text, "Side answer");
			return thread!;
		};
		const first = await ask(chat.id, { anchor, text: "First question?", quotes: [] });
		await ask(chat.id, { threadId: first.id, text: "Second question?", quotes: [] });
		const other = chatStore.createChat("Different lesson");
		chatStore.saveMessages(other.id, [newUserMessage("Teach"), prose]);
		await ask(other.id, { anchor, text: "Other question?", quotes: [] });
		const requests = fs.readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
		assert.equal(requests.length, 3);
		assert.equal(requests[0].sessionId, requests[1].sessionId);
		assert.notEqual(requests[0].sessionId, requests[2].sessionId);
		assert.deepEqual(requests.map(r => r.prompt.filter((b: ImageContent) => b.type === "image").length), [1, 0, 0]);
		assert.doesNotMatch(JSON.stringify(requests.slice(1)), /First question/);
		assert.doesNotMatch(JSON.stringify(chatStore.getChat(chat.id)?.sideChats), /image\/png/);
	});

	it("S2: gates image resolution and attachment on model vision capability", async () => {
		const faux = createFauxCore({});
		const contexts: TranscriptContext[] = [];
		let modelInput: ("text" | "image")[] = ["text"];
		let resolveCalls = 0;
		const stubImage: ImageContent = { type: "image", data: VALID_PNG_BASE64, mimeType: "image/png" };

		const service = createSideChatService({
			chatStore,
			engineFor: async () => ({
				model: { ...faux.getModel(), input: modelInput },
				streamFn: faux.streamSimple,
			}),
			instructions: () => "SIDE-INSTRUCTIONS",
			resolveSegmentImages: async () => {
				resolveCalls++;
				return [stubImage];
			},
		});

		const chat = chatStore.createChat("vision-gating");
		const seg = assistant([text("Inspect the graph.")]);
		const imgRes = result("i_vis", "show_image", { path: "/nonexistent/graph.png", snapshotId: VALID_PNG_ID });
		chatStore.saveMessages(chat.id, [newUserMessage("start"), seg, imgRes]);
		chatStore.saveImageSnapshot(chat.id, VALID_PNG_ID, VALID_PNG_SNAPSHOT);
		const anchor: SideChatAnchor = { messageId: seg.id, partId: `${seg.id}-t0`, blockIndex: 0, blockText: "Inspect the graph." };

		// Text-only model: resolver must NOT run and Turn 0 content is a plain string.
		faux.appendResponses([(ctx) => { contexts.push(ctx); return fauxAssistantMessage("Text-only reply."); }]);
		const textThread = (await readAll(await service.ask(chat.id, { anchor, text: "What color is the line?", quotes: [] }))).at(-1)!.thread!;
		assert.equal(resolveCalls, 0);
		const textTurn0 = contexts[0]!.messages.find((m) => m.role === "user")!;
		assert.equal(typeof textTurn0.content, "string");

		// Vision-capable model: resolver runs and Turn 0 content is [text, image].
		modelInput = ["text", "image"];
		faux.appendResponses([(ctx) => { contexts.push(ctx); return fauxAssistantMessage("Vision reply."); }]);
		await readAll(await service.ask(chat.id, { threadId: textThread.id, text: "Look again?", quotes: [] }));
		assert.equal(resolveCalls, 1);
		// The first user turn alone carries the figure, including on a follow-up.
		const turns = contexts[1]!.messages.filter(m => m.role !== "system");
		assert.deepEqual(turns.map(turn => turn.role), ["user", "assistant", "user"]);
		const visionTurn0 = turns[0]!;
		assert.ok(Array.isArray(visionTurn0.content));
		assert.equal(visionTurn0.content[0]!.type, "text");
		assert.deepEqual(visionTurn0.content[1], stubImage);
		assert.equal(typeof turns[2]!.content, "string");
		assert.doesNotMatch(JSON.stringify(chatStore.getChat(chat.id)?.sideChats), /image\/png/);
	});

	it("S3: drops corrupt snapshots, bad SVGs, and missing/placeholder annotation snapshots without failing the ask", async () => {
		const faux = createFauxCore({});
		const contexts: TranscriptContext[] = [];
		const service = createSideChatService({
			chatStore,
			engineFor: async () => ({
				model: { ...faux.getModel(), input: ["text", "image"] },
				streamFn: faux.streamSimple,
			}),
			instructions: () => "SIDE-INSTRUCTIONS",
		});

		const runCase = async (name: string, segmentMessages: LhMessage[], snapshots: Record<string, ImageSnapshot>) => {
			const chat = chatStore.createChat(name);
			const seg = assistant([text(`Segment ${name}.`)]);
			chatStore.saveMessages(chat.id, [newUserMessage("start"), seg, ...segmentMessages]);
			for (const [sid, snap] of Object.entries(snapshots)) chatStore.saveImageSnapshot(chat.id, sid, snap);
			faux.appendResponses([(ctx) => { contexts.push(ctx); return fauxAssistantMessage("ok"); }]);
			const lines = await readAll(await service.ask(chat.id, {
				anchor: { messageId: seg.id, partId: `${seg.id}-t0`, blockIndex: 0, blockText: `Segment ${name}.` },
				text: "Explain?",
				quotes: [],
			}));
			assert.equal(lines.at(-1)!.type, "done");
			return contexts.at(-1)!.messages.find((m) => m.role === "user")!;
		};

		// 1) Corrupt show_image bytes + valid PNG -> only valid image attaches.
		const badSnap: ImageSnapshot = { mimeType: "image/png", data: Buffer.from("corrupt-not-png").toString("base64"), width: 1, height: 1 };
		const badSnapId = snapshotIdFor(badSnap.data);
		const turnCorruptSnap = await runCase("corrupt-snap", [
			result("i1", "show_image", { path: "/missing/bad.png", snapshotId: badSnapId }),
			result("i2", "show_image", { path: "/missing/good.png", snapshotId: VALID_PNG_ID }),
		], { [badSnapId]: badSnap, [VALID_PNG_ID]: VALID_PNG_SNAPSHOT });
		assert.ok(Array.isArray(turnCorruptSnap.content));
		assert.equal(turnCorruptSnap.content.filter((b) => b.type === "image").length, 1);

		// 2) Corrupt annotated-visual snapshot bytes (non-PNG/JPEG) + valid SVG -> only valid SVG attaches.
		const gifSnap: ImageSnapshot = { mimeType: "image/png", data: Buffer.from("GIF89a1234567890").toString("base64"), width: 1, height: 1 };
		const gifSnapId = snapshotIdFor(gifSnap.data);
		const turnCorruptAnn = await runCase("corrupt-ann", [
			visualSteer("sv_bad_ann", {
				jobId: "j1", kind: "visual", toolCallId: "t1",
				result: { svg: ANNOTATED_SVG, image: { path: "/missing/gif.png", snapshotId: gifSnapId } },
			}),
			visualSteer("sv_ok", {
				jobId: "j2", kind: "visual", toolCallId: "t2",
				result: { svg: SIMPLE_SVG },
			}),
		], { [gifSnapId]: gifSnap });
		assert.ok(Array.isArray(turnCorruptAnn.content));
		assert.equal(turnCorruptAnn.content.filter((b) => b.type === "image").length, 1);

		// 3) Unrenderable SVG + valid show_image -> only valid show_image attaches.
		const turnBadSvg = await runCase("bad-svg", [
			visualSteer("sv_broken", {
				jobId: "j3", kind: "visual", toolCallId: "t3",
				result: { svg: "<svg><unclosed" },
			}),
			result("i3", "show_image", { path: "/missing/good2.png", snapshotId: VALID_PNG_ID }),
		], { [VALID_PNG_ID]: VALID_PNG_SNAPSHOT });
		assert.ok(Array.isArray(turnBadSvg.content));
		assert.equal(turnBadSvg.content.filter((b) => b.type === "image").length, 1);

		// 4) Annotated visual whose snapshotId is missing from record.imageSnapshots -> dropped (plain string Turn 0).
		const turnMissingSnap = await runCase("missing-snap", [
			visualSteer("sv_missing", {
				jobId: "j4", kind: "visual", toolCallId: "t4",
				result: { svg: ANNOTATED_SVG, image: { path: "/missing/gone.png", snapshotId: "snap_absent" } },
			}),
		], {});
		assert.equal(typeof turnMissingSnap.content, "string");

		// 5) Visual referencing href="learner-image" WITHOUT image.snapshotId -> dropped (plain string Turn 0).
		const turnUnboundPlaceholder = await runCase("unbound-placeholder", [
			visualSteer("sv_placeholder", {
				jobId: "j5", kind: "visual", toolCallId: "t5",
				result: { svg: ANNOTATED_SVG },
			}),
		], {});
		assert.equal(typeof turnUnboundPlaceholder.content, "string");
	});

	it("S4: aborting during image resolution skips model call and settles cleanly as stopped (even if resolver throws)", async () => {
		const faux = createFauxCore({});
		let modelCalls = 0;

		const runAbortCase = async (rejectOnAbort: boolean) => {
			let resolveStarted!: () => void;
			const started = new Promise<void>((r) => { resolveStarted = r; });
			let release!: () => void;
			const gate = new Promise<void>((r) => { release = r; });

			const service = createSideChatService({
				chatStore,
				engineFor: async () => ({
					model: { ...faux.getModel(), input: ["text", "image"] },
					streamFn: (model, context, options) => {
						modelCalls++;
						return faux.streamSimple(model, context, options);
					},
				}),
				instructions: () => "SIDE-INSTRUCTIONS",
				resolveSegmentImages: async () => {
					resolveStarted();
					await gate;
					if (rejectOnAbort) throw new Error("resolver aborted");
					return [{ type: "image", data: VALID_PNG_BASE64, mimeType: "image/png" }];
				},
			});

			const chat = chatStore.createChat(rejectOnAbort ? "abort-reject" : "abort-resolve");
			const seg = assistant([text("Abort test.")]);
			const imgRes = result("i_ab", "show_image", { path: "/missing/a.png", snapshotId: VALID_PNG_ID });
			chatStore.saveMessages(chat.id, [newUserMessage("start"), seg, imgRes]);
			chatStore.saveImageSnapshot(chat.id, VALID_PNG_ID, VALID_PNG_SNAPSHOT);

			const res = await service.ask(chat.id, {
				anchor: { messageId: seg.id, partId: `${seg.id}-t0`, blockIndex: 0, blockText: "Abort test." },
				text: "Why?",
				quotes: [],
			});
			await started;
			const threadId = chatStore.getChat(chat.id)!.sideChats![0]!.id;
			assert.equal(service.stop(chat.id, threadId), true);
			release();
			const lines = await readAll(res);
			await service.settled(chat.id, threadId);

			assert.equal(lines.at(-1)!.type, "done", "must not hit persistence error fallback");
			const last = chatStore.getChat(chat.id)!.sideChats![0]!.messages.at(-1)!;
			assert.equal(last.role, "assistant");
			assert.equal(last.stopped, true);
			assert.equal(last.error, undefined);
		};

		await runAbortCase(false);
		await runAbortCase(true);
		assert.equal(modelCalls, 0, "provider must never be called when aborted during image resolution");

		// Non-aborted resolver throw degrades gracefully to text-only answer.
		const degradedService = createSideChatService({
			chatStore,
			engineFor: async () => ({
				model: { ...faux.getModel(), input: ["text", "image"] },
				streamFn: faux.streamSimple,
			}),
			instructions: () => "SIDE-INSTRUCTIONS",
			resolveSegmentImages: async () => { throw new Error("transient failure"); },
		});
		const chat = chatStore.createChat("resolver-throw");
		const seg = assistant([text("Degrade test.")]);
		chatStore.saveMessages(chat.id, [newUserMessage("start"), seg, result("i_deg", "show_image", { path: "/missing/d.png", snapshotId: VALID_PNG_ID })]);
		chatStore.saveImageSnapshot(chat.id, VALID_PNG_ID, VALID_PNG_SNAPSHOT);
		faux.appendResponses([fauxAssistantMessage("Degraded ok.")]);
		const lines = await readAll(await degradedService.ask(chat.id, {
			anchor: { messageId: seg.id, partId: `${seg.id}-t0`, blockIndex: 0, blockText: "Degrade test." },
			text: "Still works?",
			quotes: [],
		}));
		assert.equal(lines.at(-1)!.type, "done");
		assert.equal(lines.at(-1)!.thread!.messages.at(-1)!.text, "Degraded ok.");
	});

	it("S5: keeps Turn 0 byte-identical across Q1 -> Q2 -> Q3 with attached images and never duplicates images on follow-ups", async () => {
		const faux = createFauxCore({});
		const contexts: TranscriptContext[] = [];
		const service = createSideChatService({
			chatStore,
			engineFor: async () => ({
				model: { ...faux.getModel(), input: ["text", "image"] },
				streamFn: faux.streamSimple,
			}),
			instructions: () => "SIDE-INSTRUCTIONS",
		});

		const chat = chatStore.createChat("cache-stability");
		const seg = assistant([text("Look at the diagram.")]);
		const imgRes = result("i_cache", "show_image", { path: "/nonexistent/cache.png", snapshotId: VALID_PNG_ID });
		chatStore.saveMessages(chat.id, [newUserMessage("start"), seg, imgRes]);
		chatStore.saveImageSnapshot(chat.id, VALID_PNG_ID, VALID_PNG_SNAPSHOT);
		const anchor: SideChatAnchor = { messageId: seg.id, partId: `${seg.id}-t0`, blockIndex: 0, blockText: "Look at the diagram." };

		const replyWith = (reply: string) =>
			faux.appendResponses([(ctx) => { contexts.push(ctx); return fauxAssistantMessage(reply); }]);

		replyWith("A1");
		const t1 = (await readAll(await service.ask(chat.id, { anchor, text: "Q1?", quotes: [] }))).at(-1)!.thread!;
		replyWith("A2");
		await readAll(await service.ask(chat.id, { threadId: t1.id, text: "Q2?", quotes: [] }));
		replyWith("A3");
		await readAll(await service.ask(chat.id, { threadId: t1.id, text: "Q3?", quotes: [] }));

		const userMsgs = (ctx: TranscriptContext) => ctx.messages.filter((m) => m.role === "user");
		const q1Turn0 = JSON.stringify(userMsgs(contexts[0]!)[0]!.content);
		const q2Turn0 = JSON.stringify(userMsgs(contexts[1]!)[0]!.content);
		const q3Turn0 = JSON.stringify(userMsgs(contexts[2]!)[0]!.content);
		assert.equal(q2Turn0, q1Turn0, "Turn 0 must stay byte-identical on Q2");
		assert.equal(q3Turn0, q1Turn0, "Turn 0 must stay byte-identical on Q3");

		// Turn 0 has the image block; follow-up user turns (index 1 and 2 in userMsgs) are plain strings without images.
		const q3Users = userMsgs(contexts[2]!);
		assert.equal(q3Users.length, 3);
		assert.ok(Array.isArray(q3Users[0]!.content));
		assert.equal(q3Users[0]!.content.filter((b) => b.type === "image").length, 1);
		assert.equal(typeof q3Users[1]!.content, "string");
		assert.equal(typeof q3Users[2]!.content, "string");
	});

	it("S6: real E2E attaches show_image snapshot + real resvg-rasterized annotated visual without reading disk paths", async () => {
		const faux = createFauxCore({});
		const contexts: TranscriptContext[] = [];
		const service = createSideChatService({
			chatStore,
			engineFor: async () => ({
				model: { ...faux.getModel(), input: ["text", "image"] },
				streamFn: faux.streamSimple,
			}),
			instructions: () => "SIDE-INSTRUCTIONS",
		});

		const chat = chatStore.createChat("real-e2e-images");
		const seg = assistant([text("Compare the original photo and the annotated figure.")]);
		const showImg = result("i_real", "show_image", {
			path: "/nonexistent/must-never-be-read/photo.png",
			caption: "Original photo",
			snapshotId: VALID_PNG_ID,
		});
		const annVis = visualSteer("sv_real_ann", {
			jobId: "j_real",
			kind: "visual",
			toolCallId: "t_real",
			result: {
				svg: ANNOTATED_SVG,
				notes: "Red circle marks the region.",
				image: { path: "/nonexistent/must-never-be-read/photo.png", snapshotId: VALID_PNG_ID },
			},
		});
		chatStore.saveMessages(chat.id, [newUserMessage("start"), seg, showImg, annVis]);
		chatStore.saveImageSnapshot(chat.id, VALID_PNG_ID, VALID_PNG_SNAPSHOT);

		faux.appendResponses([(ctx) => { contexts.push(ctx); return fauxAssistantMessage("I see both images."); }]);
		const lines = await readAll(await service.ask(chat.id, {
			anchor: { messageId: seg.id, partId: `${seg.id}-t0`, blockIndex: 0, blockText: "Compare the original photo and the annotated figure." },
			text: "What does the red circle highlight?",
			quotes: [],
		}));
		assert.equal(lines.at(-1)!.type, "done");

		const turn0 = contexts[0]!.messages.find((m) => m.role === "user")!;
		assert.ok(Array.isArray(turn0.content), "Turn 0 must be a multimodal content array");
		const imageBlocks = turn0.content.filter((b): b is ImageContent => b.type === "image");
		assert.equal(imageBlocks.length, 2, "must attach both show_image snapshot and rasterized annotated visual");
		for (const block of imageBlocks) {
			const bytes = Buffer.from(block.data, "base64");
			const detected = detectSupportedImageMimeType(bytes);
			assert.ok(detected === "image/png" || detected === "image/jpeg" || detected === "image/webp" || detected === "image/gif");
			assert.equal(block.mimeType, detected);
		}
	});

	it("S7: preserves active Practice problem show_image across practice-thinking/conclude turns with cache invariance and zero bleed", async () => {
		// 1) Problem #1 multi-step pose: show_image(fig03) in step 1 -> problem(p1) in step 2 -> practice-thinking -> hint (m2): side-chat on m2 sees fig03.
		const start = newUserMessage("Start practice");
		const m1ImgStep = assistant([
			call("img_fig03", "show_image", { path: "figures/fig-03.png" }),
		], "toolUse");
		const rFig03 = result("img_fig03", "show_image", { path: "figures/fig-03.png", snapshotId: "snap_fig03" });
		const m1Pose = assistant([
			call("p1", "problem", { statement: "Identify the structure in Figure 3.", modelSolution: "SECRET-P1" }),
		]);
		const rP1 = result("p1", "problem", null);
		const think1 = newThinkingMessage("p1", "Looks like a bilayer?");
		const m2Hint = assistant([text("Look closer at the outer boundary.")]);

		const afterHint1: LhMessage[] = [start, m1ImgStep, rFig03, m1Pose, rP1, think1, m2Hint];
		assert.deepEqual(sideSegmentImageRefs(afterHint1, m2Hint.id), [
			{ kind: "snapshot", snapshotId: "snap_fig03" },
		]);

		// 2) Hint adds a second show_image(fig04) between two practice-thinking turns: side-chat sees both (capped to latest 2).
		const m2HintImg = assistant([
			text("Compare with this second view."),
			call("img_fig04", "show_image", { path: "figures/fig-04.png" }),
		]);
		const rFig04 = result("img_fig04", "show_image", { path: "figures/fig-04.png", snapshotId: "snap_fig04" });
		const think2 = newThinkingMessage("p1", "Got it, comparing both now.");
		const m2bHint = assistant([text("Now compare the two layers.")]);
		const twoImageTrace: LhMessage[] = [start, m1ImgStep, rFig03, m1Pose, rP1, think1, m2HintImg, rFig04, think2, m2bHint];
		assert.deepEqual(sideSegmentImageRefs(twoImageTrace, m2HintImg.id), [
			{ kind: "snapshot", snapshotId: "snap_fig03" },
			{ kind: "snapshot", snapshotId: "snap_fig04" },
		]);
		assert.deepEqual(sideSegmentImageRefs(twoImageTrace, m2bHint.id), [
			{ kind: "snapshot", snapshotId: "snap_fig03" },
			{ kind: "snapshot", snapshotId: "snap_fig04" },
		]);

		// Adding a 3rd image later caps the later turn at latest 2 without mutating the earlier hint segment's Turn-0 images.
		const think3 = newThinkingMessage("p1", "Still unsure.");
		const m2cHint = assistant([
			text("One more view."),
			call("img_fig05", "show_image", { path: "figures/fig-05.png" }),
		]);
		const rFig05 = result("img_fig05", "show_image", { path: "figures/fig-05.png", snapshotId: "snap_fig05" });
		const threeImageTrace: LhMessage[] = [...twoImageTrace, think3, m2cHint, rFig05];
		assert.deepEqual(sideSegmentImageRefs(threeImageTrace, m2cHint.id), [
			{ kind: "snapshot", snapshotId: "snap_fig04" },
			{ kind: "snapshot", snapshotId: "snap_fig05" },
		]);
		assert.deepEqual(sideSegmentImageRefs(threeImageTrace, m2HintImg.id), [
			{ kind: "snapshot", snapshotId: "snap_fig03" },
			{ kind: "snapshot", snapshotId: "snap_fig04" },
		], "earlier segment must stop at its segmentEnd so later turns never mutate its images");

		// 3) conclude turn (m3): side-chat on m3 STILL sees fig03, and Q1->Q2 follow-up after conclude keeps identical Turn-0 images.
		const thinkSolve = newThinkingMessage("p1", "It is the plasma membrane.");
		const m3Conclude = assistant([
			call("c1", "conclude", { outcome: "solved", verdict: "Correct.", rung: "R0", missClass: null, retest: false }),
			text("Well done — you spotted the boundary feature."),
		]);
		const rC1 = result("c1", "conclude", null);
		const concludedTrace: LhMessage[] = [start, m1ImgStep, rFig03, m1Pose, rP1, think1, m2Hint, thinkSolve, m3Conclude, rC1];
		assert.deepEqual(sideSegmentImageRefs(concludedTrace, m3Conclude.id), [
			{ kind: "snapshot", snapshotId: "snap_fig03" },
		]);

		// 4a) Problem #1 concluded -> practice-next -> Problem #2 (text-only, m5): side-chat on m5 returns [] (ZERO bleed).
		const nextMsg = newNextMessage();
		const m5Problem2 = assistant([
			text("Next problem, text only."),
			call("p2", "problem", { statement: "Define osmosis.", modelSolution: "SECRET-P2" }),
		]);
		const rP2 = result("p2", "problem", null);
		const afterProblem2: LhMessage[] = [...concludedTrace, nextMsg, m5Problem2, rP2];
		assert.deepEqual(sideSegmentImageRefs(afterProblem2, m5Problem2.id), []);

		// 4b) Problem #1 dismissed -> practice-next -> Problem #2 (text-only, m5Dismissed): also returns [] (ZERO bleed).
		const dismissed = newProblemDismissedMarker("p1");
		const m5AfterDismiss = assistant([
			text("Fresh problem after dismiss."),
			call("p2d", "problem", { statement: "Define diffusion.", modelSolution: "SECRET-P2D" }),
		]);
		const rP2d = result("p2d", "problem", null);
		const dismissedTrace: LhMessage[] = [start, m1ImgStep, rFig03, m1Pose, rP1, dismissed, newNextMessage(), m5AfterDismiss, rP2d];
		assert.deepEqual(sideSegmentImageRefs(dismissedTrace, m5AfterDismiss.id), []);

		// Compaction cut after pose honors the cut and never recovers pre-cut pose images.
		const cutAtHint = newCompactionMarker("PRIVATE", { firstKeptMessageId: m2Hint.id, tokensBefore: 1, at: "2026-11-05T00:00:00Z" });
		assert.deepEqual(sideSegmentImageRefs([...afterHint1, cutAtHint], m2Hint.id), []);

		// E2E Turn-0 cache invariance on conclude turn across Q1 -> Q2.
		const faux = createFauxCore({});
		const contexts: TranscriptContext[] = [];
		const service = createSideChatService({
			chatStore,
			engineFor: async () => ({
				model: { ...faux.getModel(), input: ["text", "image"] },
				streamFn: faux.streamSimple,
			}),
			instructions: () => "SIDE-INSTRUCTIONS",
		});
		const chat = chatStore.createChat("practice-conclude-cache");
		const rFig03Real = result("img_fig03", "show_image", { path: "figures/fig-03.png", snapshotId: VALID_PNG_ID });
		const baseConcluded: LhMessage[] = [start, m1ImgStep, rFig03Real, m1Pose, rP1, think1, m2Hint, thinkSolve, m3Conclude, rC1];
		chatStore.saveMessages(chat.id, baseConcluded);
		chatStore.saveImageSnapshot(chat.id, VALID_PNG_ID, VALID_PNG_SNAPSHOT);
		const m3Anchor: SideChatAnchor = {
			messageId: m3Conclude.id,
			partId: `${m3Conclude.id}-t0`,
			blockIndex: 0,
			blockText: "Well done — you spotted the boundary feature.",
		};
		const replyWith = (reply: string) =>
			faux.appendResponses([(ctx) => { contexts.push(ctx); return fauxAssistantMessage(reply); }]);

		replyWith("Clarification 1");
		const t1 = (await readAll(await service.ask(chat.id, { anchor: m3Anchor, text: "Why that boundary?", quotes: [] }))).at(-1)!.thread!;

		// Q2 follow-up on m3 after conclude: Turn-0 image attachment must stay byte-identical.
		replyWith("Clarification 2");
		await readAll(await service.ask(chat.id, { threadId: t1.id, text: "And the inner layer?", quotes: [] }));

		const turn0Of = (ctx: TranscriptContext) => ctx.messages.find((m) => m.role === "user")!;
		const q1Turn0 = turn0Of(contexts[0]!);
		const q2Turn0 = turn0Of(contexts[1]!);
		assert.ok(Array.isArray(q1Turn0.content), "conclude turn side-chat Q1 must carry Figure 3 image");
		assert.equal(q1Turn0.content.filter((b) => b.type === "image").length, 1);
		assert.equal(JSON.stringify(q2Turn0.content), JSON.stringify(q1Turn0.content), "conclude turn side-chat Q2 must keep identical Turn-0 content & image");
	});
});
