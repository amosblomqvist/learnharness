/**
 * Side questions (inline clarification threads, owner design 2026-11-02):
 * the pure lesson view (spoiler rule, compaction cut), input validation,
 * the store seam, and the server service end to end on pi's faux provider.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// ── the seam, BEFORE any config-loading import ─────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-side-chat-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { createSideChatService } = await import("../src/server/side-chat.ts");
const { composeSideChatInstructions, nativeSideLessonHandoff } = await import("../src/agent/side-chat.ts");
const { subscribe } = await import("../src/core/events.ts");
const core = await import("../src/core/index.ts");
import { createFauxCore, fauxAssistantMessage, type AssistantMessage, type ToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import type { LhMessage, SideChatAnchor, SideChatThread, QuestionAnswerData } from "../src/core/index.ts";
import type { PiEngine } from "../src/agent/models.ts";

const {
	parseSideAskInput,
	parseSideOpenInput,
	SideChatInputError,
	sideChatLessonDocument,
	sideChatModelTurns,
	sideSegmentProse,
	anchorPointsAtProse,
	newCompactionMarker,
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

	it("gathers segment-wide prose across tool-only first steps and multi-message segments", () => {
		const toolOnly = assistant([call("r1", "read", { path: "notes.md" })], "toolUse");
		const readRes = result("r1", "read", { ok: true });
		const preamble = assistant([text("Let's inspect the setup first."), call("img1", "show_image", { path: "fig.png" })], "toolUse");
		const imgRes = result("img1", "show_image", { path: "fig.png" });
		const mainProse = assistant([text("The derivative measures instantaneous rate of change."), call("s_fail", "send_to_user", { message: "FAILED-PROSE" })]);
		const failedSend = result("s_fail", "send_to_user", null, true);
		const nextUser = newUserMessage("Next question");
		const nextSeg = assistant([text("NEXT-SEGMENT-PROSE")]);
		const messages = [newUserMessage("start"), toolOnly, readRes, preamble, imgRes, mainProse, failedSend, nextUser, nextSeg];

		const prose = sideSegmentProse(messages, toolOnly.id);
		assert.equal(prose, "Let's inspect the setup first.\n\nThe derivative measures instantaneous rate of change.");
		assert.doesNotMatch(prose, /FAILED-PROSE|NEXT-SEGMENT-PROSE|This teaching segment/);

		// Empty prose segment falls back to the placeholder.
		const onlyTool = assistant([call("r2", "read", { path: "empty.md" })], "toolUse");
		assert.equal(sideSegmentProse([onlyTool], onlyTool.id), "This teaching segment and its associated question.");

		// Long segment prose caps at 4,000 characters.
		const longMsg = assistant([text("a".repeat(5_000))]);
		assert.equal(sideSegmentProse([longMsg], longMsg.id).length, 4_000);
	});

	it("includes basename-only show_image lines and guards empty basenames and paths", () => {
		const doc = sideChatLessonDocument([
			result("i1", "show_image", { path: "/Users/student/notes/cell_cycle.png", caption: "Mitosis phases" }),
			result("i2", "show_image", { path: "C:\\Users\\student\\Desktop\\slope_graph.jpg" }),
			result("i3", "show_image", { path: "slides/diagram.webp", caption: "  Secant line  " }),
			result("i4", "show_image", { path: "plugin-asset://bio-pack/assets/membrane.png", caption: "Bilayer" }),
			result("i5", "show_image", { path: "   ", caption: "Caption without filename" }),
			result("i6", "show_image", { path: "C:\\", caption: "Windows root caption" }),
			result("i7", "show_image", { path: "plugin-asset://", caption: "Scheme-only caption" }),
			result("i8", "show_image", { path: "   ", caption: "   " }),
			result("i9", "show_image", { path: "/secret/error.png", caption: "Failed image" }, true),
			result("i10", "show_image", null),
		]);
		assert.ok(doc.includes("[Image shown to learner: cell_cycle.png — Mitosis phases]"));
		assert.ok(doc.includes("[Image shown to learner: slope_graph.jpg]"));
		assert.ok(doc.includes("[Image shown to learner: diagram.webp — Secant line]"));
		assert.ok(doc.includes("[Image shown to learner: membrane.png — Bilayer]"));
		assert.ok(doc.includes("[Image shown to learner: Caption without filename]"));
		assert.ok(doc.includes("[Image shown to learner: Windows root caption]"));
		assert.ok(doc.includes("[Image shown to learner: Scheme-only caption]"));
		assert.doesNotMatch(doc, /\[Image shown to learner:\s*—/);
		assert.doesNotMatch(doc, /\/Users\/student|C:\\Users|C:\\|slides\/|plugin-asset:\/\/|Failed image|error\.png/);
	});

	it("includes bounded visual/demo subagent-steer notes and excludes failed, malformed, or non-visual steers", () => {
		const steer = (id: string, details: unknown, customType: "subagent-steer" | "subagent-abort" = "subagent-steer"): LhMessage => ({
			id,
			role: "custom",
			customType,
			content: "Teach with it — NEVER-LEAK-TEACHER-IMPERATIVE",
			details,
			display: true,
			timestamp: Date.now(),
		});
		const longNotes = "N".repeat(2_000);
		const doc = sideChatLessonDocument([
			steer("s_demo", {
				jobId: "j1", kind: "demo", toolCallId: "t1",
				result: { title: "Secant Explorer", html: "<html>RAW-HTML-SECRET</html>", tested: true, notes: "Drag slider h toward 0." },
			}),
			steer("s_fig", {
				jobId: "j2", kind: "visual", toolCallId: "t2",
				result: { svg: "<svg>RAW-SVG-SECRET</svg>", notes: "Shows tangent at x=1." },
			}),
			steer("s_ann", {
				jobId: "j3", kind: "visual", toolCallId: "t3",
				result: {
					svg: "<svg>RAW-ANN-SVG</svg>",
					notes: longNotes,
					image: { path: "/Users/private/secret_photo.png", snapshotId: "snap1" },
				},
			}),
			// Excluded / failed / malformed steers
			steer("s_fail_vis", { jobId: "j4", kind: "visual", toolCallId: "t4", result: { svg: "", notes: "FAILED-VISUAL-NOTES" } }),
			steer("s_fail_demo", { jobId: "j5", kind: "demo", toolCallId: "t5", result: { title: "Bad", html: "", tested: true, notes: "FAILED-DEMO-NOTES" } }),
			steer("s_aborted", { jobId: "j6", kind: "visual", toolCallId: "t6", aborted: true, result: { svg: "<svg/>", notes: "ABORTED-NOTES" } }),
			steer("s_failure", { jobId: "j7", kind: "demo", toolCallId: "t7", failure: "crash", result: { title: "X", html: "<p/>", tested: true, notes: "FAILURE-NOTES" } }),
			steer("s_abort_type", { jobId: "j8", kind: "visual", toolCallId: "t8", aborted: true }, "subagent-abort"),
			steer("s_pdf", { jobId: "j9", kind: "pdf", toolCallId: "t9", result: { path: "a.pdf", question: "q", brief: "PDF-SECRET", pagesRead: [1], pagesConsulted: [1] } }),
			steer("s_res", { jobId: "j10", kind: "research", toolCallId: "t10", result: { brief: "RESEARCH-SECRET", sources: [] } }),
			steer("s_plug", { jobId: "j11", kind: "plugin", toolCallId: "t11", result: { outcome: { status: "succeeded" }, text: "PLUGIN-SECRET" } }),
			steer("s_null", null),
			steer("s_null_res", { jobId: "j12", kind: "visual", toolCallId: "t12", result: null }),
			steer("s_bad_types", { jobId: "j13", kind: "demo", toolCallId: "t13", result: { title: 42, html: "<p>ok</p>", tested: true, notes: 99 } }),
		]);

		assert.match(doc, /### Interactive demo shown to learner: Secant Explorer\n\nDrag slider h toward 0\./);
		assert.match(doc, /### Figure shown to learner\n\nShows tangent at x=1\./);
		assert.match(doc, /### Annotated image shown to learner\n\nN+…/);
		assert.match(doc, /### Interactive demo shown to learner(?:\n\n|$)/);
		// Verify total block cap <= 1,200 chars for the annotated image block.
		const annStart = doc.indexOf("### Annotated image shown to learner");
		const annEnd = doc.indexOf("\n\n### Interactive demo shown to learner", annStart);
		const annBlock = doc.slice(annStart, annEnd >= 0 ? annEnd : undefined);
		assert.ok(annBlock.length <= 1_200, `expected visual block <= 1200 chars, got ${annBlock.length}`);
		assert.ok(annBlock.endsWith("…"));
		assert.doesNotMatch(doc, /NEVER-LEAK-TEACHER-IMPERATIVE|RAW-HTML-SECRET|RAW-SVG-SECRET|RAW-ANN-SVG|secret_photo\.png/);
		assert.doesNotMatch(doc, /FAILED-VISUAL-NOTES|FAILED-DEMO-NOTES|ABORTED-NOTES|FAILURE-NOTES|PDF-SECRET|RESEARCH-SECRET|PLUGIN-SECRET/);
	});

	it("includes bounded contiguous prior side exchanges, escapes closing tags, and preserves Turn 0 cache", () => {
		const current: SideChatThread = {
			id: "side_curr",
			anchor: { messageId: "m_curr", partId: "m_curr-t0", blockIndex: 0, blockText: "CURRENT-PASSAGE" },
			open: true,
			createdAt: "2026-11-05T00:10:00Z",
			messages: [
				{ id: "c1", role: "user", text: "Current Q1?", at: "2026-11-05T00:10:01Z" },
				{ id: "c2", role: "assistant", text: "Current A1.", at: "2026-11-05T00:10:02Z" },
				{ id: "c3", role: "user", text: "Current Q2?", at: "2026-11-05T00:10:03Z" },
			],
		};
		const otherA: SideChatThread = {
			id: "side_a",
			anchor: { messageId: "m_a", partId: "m_a-t0", blockIndex: 0, blockText: "A" },
			open: false,
			createdAt: "2026-11-05T00:01:00Z",
			messages: [
				{ id: "a1", role: "user", text: "Oldest 1", at: "2026-11-05T00:01:01Z" },
				{ id: "a2", role: "assistant", text: "Ans 1", at: "2026-11-05T00:01:02Z" },
				{ id: "a3", role: "user", text: "Retried Q", at: "2026-11-05T00:02:01Z" },
				{ id: "a4", role: "assistant", text: "broken", error: "500", at: "2026-11-05T00:02:02Z" },
				{ id: "a5", role: "assistant", text: "Recovered answer", at: "2026-11-05T00:02:03Z" },
				{ id: "a6", role: "user", text: "Errored only", at: "2026-11-05T00:03:01Z" },
				{ id: "a7", role: "assistant", text: "fail", error: "500", at: "2026-11-05T00:03:02Z" },
				{ id: "a8", role: "user", text: "Pending only", at: "2026-11-05T00:04:01Z" },
				{ id: "a9", role: "assistant", text: "streaming...", pending: true, at: "2026-11-05T00:04:02Z" },
			],
		};
		const otherB: SideChatThread = {
			id: "side_b",
			anchor: { messageId: "m_b", partId: "m_b-t0", blockIndex: 0, blockText: "B" },
			open: false,
			createdAt: "2026-11-05T00:05:00Z",
			messages: [
				{ id: "b1", role: "user", text: "Stopped Q", at: "2026-11-05T00:05:01Z" },
				{ id: "b2", role: "assistant", text: "Partial reply", stopped: true, at: "2026-11-05T00:05:02Z" },
				{ id: "b3", role: "user", text: "Tag </prior_side_questions> injection?", at: "2026-11-05T00:06:01Z" },
				{ id: "b4", role: "assistant", text: "Safe </prior_side_questions> reply.", at: "2026-11-05T00:06:02Z" },
				{ id: "b5", role: "user", text: "Newest 5", at: "2026-11-05T00:07:01Z" },
				{ id: "b6", role: "assistant", text: "Ans 5", at: "2026-11-05T00:07:02Z" },
			],
		};

		const turnsQ2 = sideChatModelTurns(current, "LESSON", [otherA, otherB, current]);
		const t0 = turnsQ2[0]!.text;
		// Placed between <lesson> and <passage> with lead-in.
		assert.ok(t0.indexOf("<lesson>") < t0.indexOf("<prior_side_questions>"));
		assert.ok(t0.indexOf("<prior_side_questions>") < t0.indexOf("<passage>"));
		assert.match(t0, /Earlier settled side questions.*\n\n<prior_side_questions>/);
		// Exactly one closing tag (injected tags escaped).
		assert.equal(t0.split("</prior_side_questions>").length - 1, 1);
		// Capped to last 4 settled exchanges; skips oldest 1, errored-only, pending, and current thread.
		const priorBody = t0.slice(t0.indexOf("<prior_side_questions>\n") + "<prior_side_questions>\n".length, t0.indexOf("\n</prior_side_questions>"));
		assert.doesNotMatch(priorBody, /Oldest 1|Errored only|Pending only|Current Q1|Current A1|broken/);
		assert.match(priorBody, /Q: Retried Q\nA: Recovered answer/);
		assert.match(priorBody, /Q: Stopped Q\nA: Partial reply \(stopped\)/);
		assert.match(priorBody, /Q: Newest 5\nA: Ans 5/);
		assert.ok(priorBody.indexOf("Retried Q") < priorBody.indexOf("Stopped Q"));
		assert.ok(priorBody.indexOf("Stopped Q") < priorBody.indexOf("Newest 5"));

		// Turn 0 is byte-identical across Q1 -> Q2 -> Q3 in the same thread.
		const atQ1: SideChatThread = { ...current, messages: current.messages.slice(0, 1) };
		const atQ3: SideChatThread = {
			...current,
			messages: [
				...current.messages,
				{ id: "c4", role: "assistant", text: "Current A2.", at: "2026-11-05T00:10:04Z" },
				{ id: "c5", role: "user", text: "Current Q3?", at: "2026-11-05T00:10:05Z" },
			],
		};
		assert.equal(sideChatModelTurns(atQ1, "LESSON", [otherA, otherB, atQ1])[0]!.text, t0);
		assert.equal(sideChatModelTurns(atQ3, "LESSON", [otherA, otherB, atQ3])[0]!.text, t0);

		// Budget break (contiguous suffix): older tiny item MUST NOT jump over a mid-sized overflow item.
		const budgetThread: SideChatThread = {
			id: "side_budget",
			anchor: { messageId: "mb", partId: "mb-t0", blockIndex: 0, blockText: "B" },
			open: false,
			createdAt: "2026-11-05T00:01:00Z",
			messages: [
				{ id: "u1", role: "user", text: "TINY-OLD", at: "2026-11-05T00:01:01Z" },
				{ id: "r1", role: "assistant", text: "OK", at: "2026-11-05T00:01:02Z" },
				{ id: "u2", role: "user", text: "BIG-MIDDLE", at: "2026-11-05T00:02:01Z" },
				{ id: "r2", role: "assistant", text: "M".repeat(900), at: "2026-11-05T00:02:02Z" },
				{ id: "u3", role: "user", text: "RECENT-NEW", at: "2026-11-05T00:03:01Z" },
				{ id: "r3", role: "assistant", text: "R".repeat(800), at: "2026-11-05T00:03:02Z" },
			],
		};
		const budgetTurn0 = sideChatModelTurns(atQ1, "LESSON", [budgetThread])[0]!.text;
		const budgetBody = budgetTurn0.slice(
			budgetTurn0.indexOf("<prior_side_questions>\n") + "<prior_side_questions>\n".length,
			budgetTurn0.indexOf("\n</prior_side_questions>"),
		);
		assert.ok(budgetBody.length <= 1_500);
		assert.match(budgetBody, /RECENT-NEW/);
		assert.doesNotMatch(budgetBody, /BIG-MIDDLE|TINY-OLD/, "must break on overflow instead of skipping to older tiny items");

		// Single oversized newest exchange clips strictly to <= 1,500 chars.
		const hugeThread: SideChatThread = {
			...budgetThread,
			id: "side_huge",
			messages: [
				{ id: "h1", role: "user", text: "Huge Q", at: "2026-11-05T00:08:01Z" },
				{ id: "h2", role: "assistant", text: "H".repeat(2_000), at: "2026-11-05T00:08:02Z" },
			],
		};
		const hugeTurn0 = sideChatModelTurns(atQ1, "LESSON", [hugeThread])[0]!.text;
		const hugeBody = hugeTurn0.slice(
			hugeTurn0.indexOf("<prior_side_questions>\n") + "<prior_side_questions>\n".length,
			hugeTurn0.indexOf("\n</prior_side_questions>"),
		);
		assert.equal(hugeBody.length, 1_500);
		assert.ok(hugeBody.endsWith("…"));
	});

	it("native side handoff only recalls settled exchanges from other retained steps", () => {
		const old = assistant([text("Archived lesson")]);
		const kept = assistant([text("Earlier step")]);
		const current = assistant([text("This step")]);
		const at = "2026-11-05T00:00:00Z";
		const cut = newCompactionMarker("Private summary", { firstKeptMessageId: kept.id, tokensBefore: 1, at });
		const thread = (source: LhMessage, answer: string): SideChatThread => ({
			id: source.id, open: true, createdAt: at,
			anchor: { messageId: source.id, partId: `${source.id}-t0`, blockIndex: 0, blockText: "Passage" },
			messages: [
				{ id: "q", role: "user", text: "Why?", at },
				{ id: "a", role: "assistant", text: answer, at },
			],
		});
		const here = thread(current, "Own answer");
		const handoff = nativeSideLessonHandoff(
			[old, kept, newUserMessage("Go on"), current, cut], here, false,
			[thread(old, "Archived answer"), thread(kept, "Retained answer"), here],
		);
		assert.match(handoff.lessonContext ?? "", /<prior_side_questions>[\s\S]*Retained answer/);
		assert.doesNotMatch(JSON.stringify(handoff), /Archived|Own answer|Private summary/);
	});

	it("preserves open-assessment spoiler and compaction redaction alongside visual and prior context", () => {
		const old = newUserMessage("OLD-BEFORE-CUT");
		const kept = assistant([
			text("Consider the limit."),
			call("q_open", "quiz", QUIZ_ARGS),
			call("p_open", "problem", { statement: "Solve y' = y.", modelSolution: "SECRET-MODEL-SOL" }),
		]);
		const pRes = result("p_open", "problem", null);
		const img = result("i_ok", "show_image", { path: "/abs/dir/plot.png", caption: "Slope field" });
		const cut = newCompactionMarker("PRIVATE-COMPACTION-SUMMARY", { firstKeptMessageId: kept.id, tokensBefore: 1, at: "2026-11-05T00:00:00Z" });
		const doc = sideChatLessonDocument([old, kept, pRes, img, cut]);
		const prior: SideChatThread = {
			id: "side_prev",
			anchor: { messageId: "m0", partId: "m0-t0", blockIndex: 0, blockText: "Earlier" },
			open: false,
			createdAt: "2026-11-05T00:01:00Z",
			messages: [
				{ id: "p1", role: "user", text: "What is a secant?", at: "2026-11-05T00:01:01Z" },
				{ id: "p2", role: "assistant", text: "A line through two points on a curve.", at: "2026-11-05T00:01:02Z" },
			],
		};
		const curr: SideChatThread = {
			id: "side_now",
			anchor: { messageId: kept.id, partId: `${kept.id}-t0`, blockIndex: 0, blockText: "Consider the limit." },
			open: true,
			createdAt: "2026-11-05T00:02:00Z",
			messages: [{ id: "n1", role: "user", text: "Hint?", at: "2026-11-05T00:02:01Z" }],
		};
		const turn0 = sideChatModelTurns(curr, doc, [prior, curr])[0]!.text;
		assert.match(turn0, /plot\.png — Slope field/);
		assert.match(turn0, /What is a secant\?/);
		assert.doesNotMatch(turn0, /SECRET-EXPLANATION|SECRET-MODEL-SOL|PRIVATE-COMPACTION-SUMMARY|OLD-BEFORE-CUT|\/abs\/dir/);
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
		assert.match(prompt, /## Side-answer brevity/);
		assert.match(prompt, /narrow side popover/);
		assert.match(prompt, /smallest useful answer/);
		assert.match(prompt, /brief sentence for a quick word meaning, yes\/no, or factual lookup/);
		assert.match(prompt, /short paragraph when an idea genuinely needs unpacking/);
		assert.match(prompt, /without unasked background or extra jargon/);
		assert.match(prompt, /Use `\$\.\.\.\$` for inline math, `\$\$\.\.\.\$\$` on its own lines for display math/);
		assert.match(prompt, /grounded in the lesson and matching any style the learner asks for/);
		assert.doesNotMatch(prompt, /never give a bare literal dictionary definition|usually one short paragraph|1–2 short sentences|2–6 clear sentences/);
		assert.match(prompt, /explain the underlying concept or mechanism clearly without giving away the answer/);
		assert.ok(prompt.indexOf("## Side-answer brevity") > prompt.indexOf("## Formatting"), "side-specific brevity wins over the shared appendix");
		assert.match(prompt, /Use the supplied context; don't claim to have inspected files or images that weren't provided/);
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

	it("uses full segment prose for multi-step anchors and passes prior side context with stable Turn 0 cache", async () => {
		const faux = createFauxCore({});
		const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
		const contexts: TranscriptContext[] = [];
		const service = createSideChatService({
			chatStore,
			engineFor: async () => engine,
			instructions: () => "SIDE-INSTRUCTIONS",
		});
		const chat = chatStore.createChat("multi-step-side");
		const seg1 = assistant([text("Step one explanation.")]);
		const learnerNext = newUserMessage("Got it, continue.");
		const seg2ToolOnly = assistant([call("r_step2", "read", { path: "notes.md" })], "toolUse");
		const seg2ReadRes = result("r_step2", "read", { ok: true });
		const seg2Prose = assistant([text("Step two full explanation.")]);
		chatStore.saveMessages(chat.id, [newUserMessage("start"), seg1, learnerNext, seg2ToolOnly, seg2ReadRes, seg2Prose]);

		const replyWith = (reply: string) =>
			faux.appendResponses([
				(context) => {
					contexts.push(context);
					return fauxAssistantMessage(reply);
				},
			]);

		replyWith("Prior answer on step one.");
		await readAll(await service.ask(chat.id, {
			anchor: { messageId: seg1.id, partId: `${seg1.id}-t0`, blockIndex: 0, blockText: "Step one explanation." },
			text: "Step one question?",
			quotes: [],
		}));

		const seg2Anchor: SideChatAnchor = { messageId: seg2Prose.id, partId: `${seg2Prose.id}-t0`, blockIndex: 0, blockText: "Step two full explanation." };
		replyWith("Answer 1");
		const t1 = (await readAll(await service.ask(chat.id, { anchor: seg2Anchor, text: "Step two Q1?", quotes: [] }))).at(-1)!.thread!;
		assert.equal(t1.anchor.messageId, seg2ToolOnly.id);
		assert.equal(t1.anchor.blockText, "Step two full explanation.");

		replyWith("Answer 2");
		await readAll(await service.ask(chat.id, { threadId: t1.id, text: "Step two Q2?", quotes: [] }));
		replyWith("Answer 3");
		await readAll(await service.ask(chat.id, { threadId: t1.id, text: "Step two Q3?", quotes: [] }));

		const turn0Of = (ctx: TranscriptContext) => {
			const msg = ctx.messages.find((m) => m.role === "user");
			return typeof msg?.content === "string" ? msg.content : JSON.stringify(msg?.content);
		};
		const seg2Q1 = turn0Of(contexts[1]!);
		const seg2Q2 = turn0Of(contexts[2]!);
		const seg2Q3 = turn0Of(contexts[3]!);
		assert.match(seg2Q1, /<prior_side_questions>/);
		assert.match(seg2Q1, /Step one question\?/);
		assert.match(seg2Q1, /Prior answer on step one\./);
		assert.equal(seg2Q2, seg2Q1, "Turn 0 must stay byte-identical across Q1 -> Q2");
		assert.equal(seg2Q3, seg2Q1, "Turn 0 must stay byte-identical across Q1 -> Q3");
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
