import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import type { ChatRecord } from "../src/core/contracts/chat.ts";
import { inputAppends } from "../src/core/input-events.ts";
import { newThinkingMessage, type LhMessage } from "../src/core/native-messages.ts";
import { prepareMobileAction as prepareRaw, MobileInputError } from "../src/server/mobile-session-input.ts";
import { mobileQuestionData, projectMobileSession } from "../src/server/mobile-session-view.ts";

function call(name: string, args: Parameters<typeof fauxToolCall>[1], id = "call1", messageId = "assistant1"): LhMessage {
	return { ...fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }), id: messageId } as LhMessage;
}
function result(name: string, id = "call1"): LhMessage {
	return { id: `result_${id}`, role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "Done" }], details: null, isError: false, timestamp: 2 };
}
function record(messages: LhMessage[], kind?: "practice"): ChatRecord {
	return { id: "session1", title: "Learning", createdAt: "2026-01-01", updatedAt: "2026-01-01", messages, kind };
}
function prepareMobileAction(saved: ChatRecord, body: Record<string, unknown>) {
	const snapshot = projectMobileSession(saved);
	return prepareRaw(saved, { occurrence: snapshot.pendingQuestion?.occurrence ?? snapshot.pendingProblem?.occurrence, ...body });
}
const quiz = () => record([call("probe", { question: "Closest planet?", options: [{ label: "Venus", value: "venus" }, { label: "Mercury", value: "mercury" }], correctAnswer: "mercury", explanation: "SECRET_EXPLANATION" })]);
const practice = () => record([
	call("problem", { statement: "Add two and three", mode: "recall", modelSolution: "SECRET_SOLUTION" }),
	result("problem"),
], "practice");

describe("mobile session projection and input authority", () => {
	it("shows completed demo and visual fallbacks without code, private paths or machine-facing steer text", () => {
		const markers: LhMessage[] = (["demo", "visual"] as const).map(kind => ({
			id: kind, role: "custom", customType: "subagent-steer", display: true,
			content: "PRIVATE_STEER_CONTEXT", timestamp: 1,
			details: { kind, jobId: "job1", toolCallId: "tool1", result: kind === "demo"
				? { title: "Spring motion", html: "<script>PRIVATE_CODE</script>", tested: true, notes: "PRIVATE_NOTES" }
				: { svg: "<svg>PRIVATE_SVG</svg>", image: { path: "PRIVATE_PATH", snapshotId: "private" } } },
		}));
		const dto = projectMobileSession(record(markers));
		assert.deepEqual(dto.messages, [
			{ id: "demo", role: "assistant", parts: [{ type: "artifact", title: "Interactive demo · Spring motion" }] },
			{ id: "visual", role: "assistant", parts: [{ type: "artifact", title: "Visual figure · view on your computer" }] },
		]);
		assert.ok(!JSON.stringify(dto).includes("PRIVATE_"));
	});
	it("does not present a failed or aborted visual activity as a completed artifact", () => {
		for (const customType of ["subagent-steer", "subagent-abort"] as const) {
			const saved = record([{ id: "failed", role: "custom", customType, display: true, content: "PRIVATE_FAILURE", timestamp: 1,
				details: { kind: "demo", jobId: "j", toolCallId: "c", result: { title: "Failure", html: "", notes: "PRIVATE_PATH" } } }]);
			const dto = projectMobileSession(saved);
			assert.equal(dto.messages[0]?.parts[0]?.type, "notice");
			assert.ok(!JSON.stringify(dto).includes("PRIVATE_"));
		}
	});
	it("sends shuffled display options but no quiz answer key or reasoning", () => {
		const saved = quiz();
		const dto = projectMobileSession(saved);
		assert.equal(dto.pendingQuestion?.kind, "quiz");
		assert.deepEqual(dto.pendingQuestion?.options, mobileQuestionData(saved.messages)?.data.options);
		assert.ok(!JSON.stringify(dto).includes("SECRET_EXPLANATION"));
		assert.ok(!JSON.stringify(dto).includes("correctAnswer"));
		assert.ok(!JSON.stringify(dto).includes("correctIndices"));
		assert.ok(!JSON.stringify(dto).includes("provider"));
	});
	it("grades on the desktop, ignoring client-supplied correctness", () => {
		const saved = quiz();
		const action = prepareMobileAction(saved, { type: "answer", toolCallId: "call1", values: ["venus"], correct: true });
		assert.equal(action.kind, "turn");
		if (action.kind !== "turn" || action.input.type !== "answer") throw new Error("Wrong action");
		assert.equal(action.input.answer.correct, false);
		assert.deepEqual(action.input.occurrence, projectMobileSession(saved).pendingQuestion?.occurrence);
		const updated = { ...saved, messages: [...saved.messages, ...inputAppends(saved, action.input)] };
		const dto = projectMobileSession(updated);
		assert.equal(dto.pendingQuestion, null);
		const part = dto.messages.flatMap(message => message.parts).find(part => part.type === "question-result");
		assert.equal(part?.type === "question-result" && part.answer, "Venus");
		assert.equal(part?.type === "question-result" && part.explanation, "SECRET_EXPLANATION");
	});
	it("accepts correct answers, don't-know and reasoning channels", () => {
		const action = prepareMobileAction(quiz(), { type: "answer", toolCallId: "call1", values: ["mercury"], thinking: "Because of orbit", readingThinking: "A note", confidence: 70 });
		if (action.kind !== "turn" || action.input.type !== "answer") throw new Error("Wrong action");
		assert.equal(action.input.answer.correct, true);
		assert.equal(action.input.answer.readingThinking, "A note");
		assert.equal(action.input.answer.confidence, 70);
		const unknown = prepareMobileAction(quiz(), { type: "answer", toolCallId: "call1", dontKnow: true });
		assert.ok(unknown.kind === "turn" && unknown.input.type === "answer" && unknown.input.answer.dontKnow);
	});
	it("supports ask Other and explain text without exposing commitment", () => {
		const ask = record([call("ask_user_question", { question: "Which topic?", options: [{ label: "Math", value: "math" }, { label: "Art", value: "art" }] })]);
		const action = prepareMobileAction(ask, { type: "answer", toolCallId: "call1", other: "History" });
		assert.ok(action.kind === "turn" && action.input.type === "answer" && action.input.answer.other === "History");
		const explain = record([call("recall", { question: "Explain gravity", correctAnswer: "SECRET_COMMITMENT" })]);
		assert.equal(projectMobileSession(explain).pendingQuestion?.mode, "text");
		assert.ok(!JSON.stringify(projectMobileSession(explain)).includes("SECRET_COMMITMENT"));
	});
	it("rejects stale targets, stale reused IDs, unknown choices, invalid selection and invalid confidence", () => {
		assert.throws(() => prepareRaw(quiz(), { type: "answer", toolCallId: "call1", values: ["venus"] }), (error: unknown) => error instanceof MobileInputError && error.status === 412);
		assert.throws(() => prepareRaw(practice(), { type: "thinking", problemCallId: "call1", text: "5" }), (error: unknown) => error instanceof MobileInputError && error.status === 412);
		for (const body of [
			{ toolCallId: "old", values: ["venus"] },
			{ toolCallId: "call1", values: ["venus"], occurrence: { ...projectMobileSession(quiz()).pendingQuestion!.occurrence, messageId: "old" } },
			{ toolCallId: "call1", values: ["pluto"] },
			{ toolCallId: "call1", values: ["venus", "mercury"] },
			{ toolCallId: "call1", values: ["venus"], confidence: 101 },
		]) assert.throws(() => prepareMobileAction(quiz(), { type: "answer", ...body }), MobileInputError);
	});
	it("requires structured answers instead of silently bypassing pending questions", () => {
		assert.throws(() => prepareMobileAction(quiz(), { type: "text", text: "Venus" }), /active item/);
		assert.throws(() => prepareMobileAction(quiz(), { type: "settings", key: "secret" }), /Unsupported/);
	});
	it("hides practice solution until a successful conclusion and requires explicit next", () => {
		const saved = practice();
		const dto = projectMobileSession(saved);
		assert.equal(dto.pendingProblem?.statement, "Add two and three");
		assert.equal(dto.canNext, false);
		assert.ok(!JSON.stringify(dto).includes("SECRET_SOLUTION"));
		const action = prepareMobileAction(saved, { type: "thinking", problemCallId: "call1", text: "5" });
		assert.ok(action.kind === "turn" && action.input.type === "thinking");
		assert.throws(() => prepareMobileAction(saved, { type: "next" }), /between/);
		const concluded = { ...saved, messages: [...saved.messages, call("conclude", { outcome: "solved", feedback: "Good" }, "conclusion", "assistant2"), result("conclude", "conclusion")] };
		const after = projectMobileSession(concluded);
		assert.equal(after.pendingProblem, null);
		assert.equal(after.canNext, true);
		assert.ok(JSON.stringify(after).includes("SECRET_SOLUTION"));
		assert.deepEqual(prepareMobileAction(concluded, { type: "next" }), { kind: "turn", input: { type: "next" } });
	});
	it("provides silent dismissal without model calls", () => {
		const action = prepareMobileAction(quiz(), { type: "dismiss", toolCallId: "call1" });
		assert.ok(action.kind === "dismiss" && action.input.type === "dismiss" && action.input.answer.dismissed);
		assert.deepEqual(prepareMobileAction(practice(), { type: "dismiss-problem", problemCallId: "call1" }), { kind: "dismiss", input: { type: "dismiss-problem", problemCallId: "call1" } });
	});
	it("retains each learner's practice reasoning in order before feedback and solution", () => {
		const saved = practice();
		const first = newThinkingMessage("call1", "I start at two and count three more.");
		const second = newThinkingMessage("call1", "My answer is five.");
		const feedback: LhMessage = { ...fauxAssistantMessage([fauxThinking("PRIVATE_ASSISTANT_REASONING"), fauxText("What total do you reach?")]), id: "feedback1" };
		const working = { ...saved, messages: [...saved.messages, first, feedback, second] };
		const before = projectMobileSession(working);
		assert.deepEqual(before.messages.map(message => ({ id: message.id, role: message.role })), [
			{ id: "assistant1", role: "assistant" },
			{ id: first.id, role: "user" },
			{ id: "feedback1", role: "assistant" },
			{ id: second.id, role: "user" },
		]);
		assert.deepEqual(before.messages[1]?.parts, [{ type: "text", text: "I start at two and count three more." }]);
		assert.deepEqual(before.messages[3]?.parts, [{ type: "text", text: "My answer is five." }]);
		assert.ok(!JSON.stringify(before).includes("SECRET_SOLUTION"));
		assert.ok(!JSON.stringify(before).includes("PRIVATE_ASSISTANT_REASONING"));
		const concluded = { ...working, messages: [...working.messages, call("conclude", { outcome: "solved" }, "conclusion", "assistant2"), result("conclude", "conclusion")] };
		const after = projectMobileSession(concluded);
		assert.deepEqual(after.messages.slice(0, 4), before.messages);
		assert.ok(after.messages[4]?.parts.some(part => part.type === "reveal" && part.solution === "SECRET_SOLUTION"));
	});
});
