/**
 * The teaching assistant's check, pure half (src/core/assistant-check.ts):
 * what a turn showed the learner, which reported render failures belong to
 * it, the repair count, the assistant's input, the note to the teacher, and
 * where a card sits. Plus how the rest of the core treats the new
 * `assistant-check` marker.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	ASSISTANT_REPAIR_LIMIT,
	ASSISTANT_STEER_INTRO,
	ASSISTANT_STEER_PRACTICE_RULE,
	assistantCheckAnchors,
	assistantCheckPrompt,
	assistantRepairCount,
	assistantRepairDelivered,
	assistantSendText,
	assistantSteerId,
	assistantSteerText,
	buildAssistantCheckSteer,
	checkAnchorOf,
	hasLearnerVisibleOutput,
	learnerVisibleTexts,
	locateRenderFailures,
	matchRenderFailures,
	messagesSinceLearner,
	parseRenderFailures,
	renderFailureKey,
	serializeForAssistant,
	splitFindings,
	turnEndedBadly,
	type RenderFailure,
} from "../src/core/assistant-check.ts";
import { nativeInputCause, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import type { AssistantFinding } from "../src/core/contracts/chat.ts";

let seq = 0;
const learner = (content: unknown): LhMessage => ({ id: `u${seq++}`, role: "user", content, timestamp: 1 } as never);
const assistant = (content: unknown[], extra: Record<string, unknown> = {}): LhMessage => ({
	id: `a${seq++}`, role: "assistant", content,
	api: "faux", provider: "faux", model: "faux", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "stop", timestamp: 1, ...extra,
} as never);
const prose = (text: string) => assistant([{ type: "text", text }]);
const call = (name: string, args: unknown, id = `c${seq++}`) => ({ type: "toolCall", id, name, arguments: args });
const result = (toolName: string, toolCallId: string, text: string, extra: Record<string, unknown> = {}): LhMessage => ({
	id: `r${seq++}`, role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError: false, timestamp: 1, ...extra,
} as never);

const TIKZ = "\\usepackage{circuitikz}\n\\begin{document}\n\\begin{circuitikz}\n\\draw (0,0) to[V, l=$u_O=\\pm U_Z$] (0,3);\n\\end{circuitikz}\n\\end{document}";
const tikzFailure: RenderFailure = { kind: "code-block", language: "tikz", source: TIKZ, error: "TeX compilation failed: Extra }, or forgotten $." };
const lesson = (source = TIKZ) => `用二极管分路：\n\n\`\`\`tikz\n${source}\n\`\`\`\n\n$D_1$ 阳极朝 $u_O$。`;

describe("render failures", () => {
	it("a report's shape is validated: kinds, sizes, a plain language tag", () => {
		assert.deepEqual(parseRenderFailures([tikzFailure]), [tikzFailure]);
		assert.deepEqual(parseRenderFailures([{ kind: "math", source: "\\frac{a}{", error: "ParseError", extra: 1 }]), [{ kind: "math", source: "\\frac{a}{", error: "ParseError" }]);
		assert.deepEqual(parseRenderFailures([{ ...tikzFailure, messageId: "msg_1" }]), [{ ...tikzFailure, messageId: "msg_1" }]);
		assert.equal(parseRenderFailures([{ ...tikzFailure, messageId: 7 }]), null);
		assert.equal(parseRenderFailures([{ ...tikzFailure, messageId: "m".repeat(201) }]), null);
		for (const bad of [
			null, [], "x", [null], [{ kind: "video", source: "s", error: "e" }], [{ kind: "math", source: " ", error: "e" }],
			[{ kind: "math", source: "s", error: "" }], [{ kind: "code-block", language: "ti kz", source: "s", error: "e" }],
			[{ kind: "math", source: "x".repeat(20_001), error: "e" }], [{ kind: "math", source: "s", error: "e".repeat(2001) }],
			Array.from({ length: 21 }, () => tikzFailure),
		]) assert.equal(parseRenderFailures(bad), null, JSON.stringify(bad)?.slice(0, 60));
	});

	it("the fingerprint ignores whitespace and the error text, but not the block", () => {
		const reindented = { ...tikzFailure, source: `  ${TIKZ.replace(/\n/g, "\n   ")}\n\n`, error: "a different message" };
		assert.equal(renderFailureKey(reindented), renderFailureKey(tikzFailure));
		assert.notEqual(renderFailureKey({ ...tikzFailure, source: TIKZ.replace("u_O", "u_I") }), renderFailureKey(tikzFailure));
		assert.notEqual(renderFailureKey({ ...tikzFailure, language: "abc" }), renderFailureKey(tikzFailure));
	});

	it("matches a failure to the turn whose prose, send_to_user text or question arguments hold its source", () => {
		const inProse = [prose(lesson())];
		const inOutput = [assistant([call("send_to_user", { message: lesson() }, "s1")]), result("send_to_user", "s1", "Delivered.")];
		const inQuestion = [assistant([call("quiz", { questions: [{ question: `看图回答：\n\`\`\`tikz\n${TIKZ}\n\`\`\`` }] })])];
		for (const turn of [inProse, inOutput, inQuestion]) assert.deepEqual(matchRenderFailures([tikzFailure], turn), [tikzFailure]);
		// The renderer was handed the block re-indented and with a trailing newline.
		assert.equal(matchRenderFailures([{ ...tikzFailure, source: `${TIKZ}\n` }], inProse).length, 1);
		assert.deepEqual(matchRenderFailures([{ ...tikzFailure, source: "\\draw (9,9);" }], inProse), [], "another block (a side answer's) is not this turn's");
	});

	it("places a failure on the message that shows it: the reported one when it does, else the latest; one occurrence per message", () => {
		const first = prose(lesson()), second = prose(`重画：\n\n${lesson()}`), other = prose("没有图");
		const history = [first, other, second];
		const key = renderFailureKey(tikzFailure);
		// No hint, or a hint the record does not know (a view still streaming): the latest message that shows it.
		assert.deepEqual(locateRenderFailures([tikzFailure], history).map((entry) => entry.key), [`${key}@${second.id}`]);
		assert.deepEqual(locateRenderFailures([{ ...tikzFailure, messageId: "live-1" }], history).map((entry) => entry.messageId), [second.id]);
		// A hint naming a message that does not show the block is not believed.
		assert.deepEqual(locateRenderFailures([{ ...tikzFailure, messageId: other.id }], history).map((entry) => entry.messageId), [second.id]);
		// The hint picks between two messages that both show it; each is its own occurrence.
		assert.deepEqual(locateRenderFailures([{ ...tikzFailure, messageId: first.id }, { ...tikzFailure, messageId: second.id }], history).map((entry) => entry.key), [`${key}@${first.id}`, `${key}@${second.id}`]);
		// Two reports of one occurrence collapse; a block nobody shows is dropped.
		assert.equal(locateRenderFailures([tikzFailure, { ...tikzFailure, error: "again" }, { ...tikzFailure, messageId: "live-1" }], history).length, 1);
		assert.deepEqual(locateRenderFailures([{ ...tikzFailure, source: "\\draw (9,9);" }], history), []);
	});

	it("text the learner was never shown does not count: thinking, a failed output call, a failed generation, a tool result", () => {
		const hidden = [
			assistant([{ type: "thinking", thinking: lesson() }, { type: "text", text: "好的。" }]),
			assistant([call("send_to_user", { message: lesson() }, "bad")]),
			result("send_to_user", "bad", "invalid", { isError: true }),
			assistant([{ type: "text", text: lesson() }], { stopReason: "error" }),
			assistant([call("read", { path: "a.md" }, "rd")]),
			result("read", "rd", lesson()),
		];
		assert.deepEqual(matchRenderFailures([tikzFailure], hidden), []);
		assert.deepEqual(learnerVisibleTexts(hidden), ["好的。", "a.md"]);
	});

	it("a turn with only thinking or silent tool calls showed nothing; one with prose or a posed question did", () => {
		assert.equal(hasLearnerVisibleOutput([assistant([{ type: "thinking", thinking: "hm" }, call("plan_init", {})])]), false);
		assert.equal(hasLearnerVisibleOutput([prose("讲解")]), true);
		assert.equal(hasLearnerVisibleOutput([assistant([call("quiz", { questions: [{ question: "1+1?" }] })])]), true);
	});
});

describe("the checked turn", () => {
	it("a turn that ended in a provider error or an abort is not checked; the anchor is its last assistant message", () => {
		const good = [prose("a"), assistant([call("read", { path: "x" }, "k1")]), result("read", "k1", "body"), prose("b")];
		assert.equal(turnEndedBadly(good), false);
		assert.equal(checkAnchorOf(good), good[3]!.id);
		assert.equal(turnEndedBadly([prose("a"), assistant([{ type: "text", text: "cut" }], { stopReason: "aborted" })]), true);
		assert.equal(turnEndedBadly([prose("a"), assistant([], { stopReason: "error" })]), true);
		assert.equal(turnEndedBadly([result("read", "k", "only a result")]), true);
		assert.equal(checkAnchorOf([result("read", "k", "only a result")]), null);
	});

	it("everything since the learner last spoke: a message, an answered question and a practice submission all count as speaking", () => {
		const quiz = call("quiz", { questions: [{ question: "q" }] }, "q1");
		const answered = result("quiz", "q1", "answered", { details: { kind: "quiz", questionText: "q", dontKnow: false, answers: [], answeredAt: "2026-12-04T00:00:00Z" } });
		const afterMessage = [learner("hi"), prose("one"), prose("two")];
		assert.deepEqual(messagesSinceLearner(afterMessage).map((m) => m.id), afterMessage.slice(1).map((m) => m.id));
		const afterAnswer = [learner("hi"), assistant([quiz]), answered, prose("feedback")];
		assert.deepEqual(messagesSinceLearner(afterAnswer).map((m) => m.id), [afterAnswer[3]!.id]);
		const thinking = { id: "pt1", role: "custom", customType: "practice-thinking", content: "my try", display: true, details: {}, timestamp: 1 } as never as LhMessage;
		assert.deepEqual(messagesSinceLearner([prose("problem"), thinking, prose("hint")]).length, 1);
		assert.equal(messagesSinceLearner([prose("opening")]).length, 1, "no learner input yet: the whole record");
	});

	it("the repair count is the notes delivered since the learner last spoke, and his next input resets it", () => {
		const note = (id: string) => buildAssistantCheckSteer("chat", id, "fix it");
		const base = [learner("teach me"), prose(lesson())];
		assert.equal(assistantRepairCount(base), 0);
		const once = [...base, note("ac_1"), prose(lesson())];
		assert.equal(assistantRepairCount(once), 1);
		const twice = [...once, note("ac_2"), prose(lesson())];
		assert.equal(assistantRepairCount(twice), ASSISTANT_REPAIR_LIMIT);
		assert.equal(assistantRepairCount([...twice, learner("never mind, go on"), prose("ok")]), 0);
		// A job's result between them is automatic too: it resets nothing.
		const steer = { id: "steer_job", role: "custom", customType: "subagent-steer", content: "done", display: true, details: { jobId: "j" }, timestamp: 1 } as never as LhMessage;
		assert.equal(assistantRepairCount([...once, steer, prose("more")]), 1);
	});
});

describe("the assistant's input", () => {
	it("gives the checked turn whole, with its tool arguments and results, and the earlier conversation without later messages", () => {
		const quiz = call("quiz", { questions: [{ question: "符号？", answer: "B" }] }, "q9");
		const read = call("read", { path: "D:\\books\\analog.pdf" }, "rd9");
		const earlier = [learner("讲第33课"), prose("先看迟滞比较器。")];
		const turn = [assistant([{ type: "thinking", thinking: "PRIVATE" }, read]), result("read", "rd9", "教材第344页：T1≈(Rw1+R3)C ln(1+2R1/R2)"), assistant([{ type: "text", text: lesson() }, quiz])];
		const later = [learner("LATER MESSAGE")];
		const out = serializeForAssistant([...earlier, ...turn, ...later], new Set(turn.map((m) => m.id)));
		assert.match(out.earlier, /^\[LEARNER\] 讲第33课\n\n\[TEACHER\] 先看迟滞比较器。$/);
		assert.ok(out.turn.includes("(tool call read: {\"path\":\"D:\\\\books\\\\analog.pdf\"})"));
		assert.ok(out.turn.includes("(result of read: 教材第344页"));
		assert.ok(out.turn.includes(TIKZ) && out.turn.includes("\"answer\":\"B\""));
		for (const absent of ["PRIVATE", "LATER MESSAGE"]) assert.equal(`${out.earlier}${out.turn}`.includes(absent), false, absent);
	});

	it("keeps only the end of a long earlier conversation, and says it cut", () => {
		const long = Array.from({ length: 40 }, (_, i) => prose(`第${i}段 ${"内容".repeat(200)}`));
		const turn = [prose("本轮")];
		const out = serializeForAssistant([...long, ...turn], new Set(turn.map((m) => m.id)), { budgetTokens: 600 });
		assert.ok(out.earlier.startsWith("[… earlier conversation omitted …]"));
		assert.ok(out.earlier.includes("第39段") && !out.earlier.includes("第0段 "));
		assert.equal(out.turn, "[TEACHER] 本轮");
	});

	it("the prompt lists the render failures numbered, and a late report limits the scope to them", () => {
		const prompt = assistantCheckPrompt({ kind: "teach", earlier: "E", turn: "T", failures: [tikzFailure, { kind: "math", source: "\\frac{a}{", error: "ParseError: KaTeX parse error" }] });
		assert.ok(prompt.includes("Session kind: teaching session"));
		assert.ok(prompt.includes("1. The `tikz` block failed to render.\n   Error shown to the learner: TeX compilation failed: Extra }, or forgotten $."));
		assert.ok(prompt.includes("2. A formula failed to render."));
		assert.equal(prompt.includes("Scope of this check"), false);
		assert.ok(assistantCheckPrompt({ kind: "practice", earlier: "", turn: "T", failures: [], renderOnly: true }).includes("Scope of this check: the render failures listed above only."));
		assert.ok(assistantCheckPrompt({ kind: undefined, earlier: "", turn: "T", failures: [] }).includes("Render failures recorded for this turn:\n\nNone recorded."));
	});
});

describe("findings and the note to the teacher", () => {
	const diagnosis: AssistantFinding = { category: "render", summary: "电路图没有显示。", detail: "标签里的 = 需要用花括号包起来：l={$u_O=\\pm U_Z$}。" };
	const presentation: AssistantFinding = { category: "presentation", summary: "提到了“上图”，但这一轮没有图。", detail: "“见上图”前面没有任何图。" };
	const content: AssistantFinding = { category: "content", summary: "T2 的公式写错了电阻。", detail: "应为 (R_{w2}+R_3)C，而不是 (R_{w1}+R_3)C。" };

	it("render and presentation findings are the teacher's to redo; content findings are the learner's call", () => {
		const split = splitFindings([tikzFailure], [diagnosis, presentation, content]);
		assert.deepEqual(split.repairable, [diagnosis, presentation]);
		assert.deepEqual(split.content, [content]);
		assert.deepEqual(split.diagnoses, [diagnosis]);
		assert.deepEqual(split.extra, [presentation]);
	});

	it("a reported failure the assistant said nothing about is still a finding, in the app's own words", () => {
		const split = splitFindings([tikzFailure], [content]);
		assert.deepEqual(split.repairable, [{ category: "render", summary: "The `tikz` block failed to render.", detail: tikzFailure.error }]);
		assert.deepEqual(split.diagnoses, [undefined]);
	});

	it("the note carries the error, the assistant's diagnosis and the failing source", () => {
		const { diagnoses, extra } = splitFindings([tikzFailure], [diagnosis, presentation]);
		const text = assistantSteerText({ kind: "teach", failures: [tikzFailure], diagnoses, extra });
		assert.ok(text.startsWith(`${ASSISTANT_STEER_INTRO}\n\n1. The \`tikz\` block failed to render. The learner saw this error and the raw source instead of the figure:`));
		assert.ok(text.includes("   TeX compilation failed: Extra }, or forgotten $."));
		assert.ok(text.includes("   Likely cause and fix (from the teaching assistant): 标签里的 = 需要用花括号包起来"));
		assert.ok(text.includes("   Source that failed:\n   \\usepackage{circuitikz}"));
		assert.ok(text.includes("\n\n2. (presentation) 提到了“上图”，但这一轮没有图。\n   “见上图”前面没有任何图。"));
		assert.equal(text.includes(ASSISTANT_STEER_PRACTICE_RULE), false);
	});

	it("without a diagnosis the note still carries the raw error and source; in a practice session it forbids concluding", () => {
		const text = assistantSteerText({ kind: "practice", failures: [{ kind: "math", source: "\\frac{a}{", error: "ParseError: Unexpected end of input" }], diagnoses: [undefined], extra: [] });
		assert.ok(text.startsWith(`${ASSISTANT_STEER_INTRO} ${ASSISTANT_STEER_PRACTICE_RULE}\n\n1. A formula failed to render.`));
		assert.ok(text.includes("instead of the formula:\n   ParseError: Unexpected end of input\n   Source that failed:\n   \\frac{a}{"));
		assert.equal(text.includes("Likely cause"), false);
	});

	it("Send to teacher lists the findings under the fixed introduction", () => {
		assert.equal(assistantSendText([content]), "The teaching assistant flagged the following in your earlier message. Check each point and correct it if it is right:\n\n1. T2 的公式写错了电阻。\n应为 (R_{w2}+R_3)C，而不是 (R_{w1}+R_3)C。");
	});
});

describe("the assistant-check marker", () => {
	const note = buildAssistantCheckSteer("chat_1", "ac_x", "Teaching assistant check: fix the figure.", ["k1"]);

	it("is not a job: its details name the chat and the check, never a jobId", () => {
		assert.equal(note.id, assistantSteerId("ac_x"));
		assert.equal(note.customType, "assistant-check");
		assert.deepEqual(note.details, { chatId: "chat_1", checkId: "ac_x", failureKeys: ["k1"] });
		assert.equal(assistantRepairDelivered({ repair: { steerId: note.id, content: note.content } }, [prose("x")]), false);
		assert.equal(assistantRepairDelivered({ repair: { steerId: note.id, content: note.content } }, [prose("x"), note]), true);
		assert.equal(assistantRepairDelivered({}, [note]), false);
	});

	it("reaches the model as a user message, counts as automatic input, and is not drawn in the transcript", () => {
		const history = [learner("teach"), prose(lesson()), note];
		const wire = toLlmMessages(history as never);
		assert.deepEqual(wire.at(-1), { role: "user", content: [{ type: "text", text: note.content }], timestamp: note.timestamp });
		assert.equal(nativeInputCause(note as never, history.slice(0, 2) as never), "automatic");
		const view = projectView([...history, prose("重画如下")]);
		assert.equal(view.some((m) => m.id === note.id), false);
		assert.equal(JSON.stringify(view).includes("Teaching assistant check"), false);
		// Hidden, so the redo joins the same assistant group as the turn it repairs.
		assert.equal(view.filter((m) => m.role === "assistant").length, 1);
	});
});

describe("where a card shows", () => {
	it("after the step its anchor message produced: before the next step, or at the group's end", () => {
		const first = prose("第一步");
		const quiz = call("quiz", { questions: [{ question: "q" }] }, "qa");
		const second = assistant([{ type: "text", text: "第二步" }, quiz]);
		const answered = result("quiz", "qa", "answered", { details: { kind: "quiz", questionText: "q", dontKnow: false, answers: [], answeredAt: "2026-12-04T00:00:00Z" } });
		const third = prose("第三步");
		const view = projectView([learner("go"), first, second, answered, third]);
		const group = view.find((m) => m.role === "assistant")!;
		const steps = group.parts.map((part, index) => part.type === "step-start" ? index : -1).filter((index) => index !== -1);
		assert.equal(steps.length, 3, "one continuous group of three steps");
		const places = assistantCheckAnchors(view, [
			{ id: "ac_a", messageId: second.id }, { id: "ac_b", messageId: third.id },
			{ id: "ac_c", messageId: third.id, dismissedAt: "2026-12-04T00:00:00Z" }, { id: "ac_d", messageId: "gone" },
		]);
		assert.deepEqual([...places.keys()], [group.id]);
		assert.deepEqual([...places.get(group.id)!.entries()].map(([index, checks]) => [index, checks.map((check) => check.id)]), [[steps[2], ["ac_a"]], [group.parts.length, ["ac_b"]]]);
		assert.equal(assistantCheckAnchors(view, []).size, 0);
	});
});
