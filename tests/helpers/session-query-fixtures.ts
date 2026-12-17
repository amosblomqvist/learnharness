/** Entirely synthetic native records for session-evidence tests. Nothing was copied from learning data. */
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { ChatRecord } from "../../src/core/contracts/chat.ts";
import type { LhMessage } from "../../src/core/native-messages.ts";
import type { PluginProblemSnapshot } from "../../src/core/plugin-problems.ts";
import type { PluginQuestionSnapshot } from "../../src/core/plugin-questions.ts";

const legacyStart = Date.parse("2025-01-03T10:00:00Z");
const checkStart = Date.parse("2025-02-14T10:00:00Z");
const practiceStart = Date.parse("2025-02-17T10:00:00Z");
const currentStart = Date.parse("2025-03-01T10:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const time = (start: number, minute: number) => start + minute * 60_000;

function record(id: string, title: string, createdAt: number, messages: LhMessage[], version: number): ChatRecord {
	return { id, title, createdAt: iso(createdAt), updatedAt: iso(messages.at(-1)?.timestamp ?? createdAt), messages, version };
}
function user(id: string, timestamp: number, content: string): LhMessage {
	return { id, timestamp, role: "user", content };
}
function assistant(id: string, timestamp: number, ...content: AssistantMessage["content"]): LhMessage {
	return {
		id, timestamp, role: "assistant", content, api: "openai-completions", provider: "openai", model: "fixture-model",
		usage: { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: content.some(block => block.type === "toolCall") ? "toolUse" : "stop",
	};
}
function call<T extends ToolCall["arguments"]>(id: string, name: string, args: T): ToolCall & { arguments: T } {
	return { type: "toolCall", id, name, arguments: args };
}
function result(id: string, timestamp: number, toolCallId: string, toolName: string, details: ToolResultMessage["details"]): LhMessage {
	return { id, timestamp, role: "toolResult", toolCallId, toolName, content: [], details, isError: false };
}

const question = "Why does the chain rule multiply derivatives?";
const cues = "A change of 2 in the inner quantity per unit of input combines with a change of 3 in the output per unit of inner quantity: 2 × 3, not 2 + 3.";
const posed = call("call_rates", "explain", {
	question,
	correctAnswer: "Each derivative converts a small change from one variable’s units into the next variable’s units.",
});

/** Legacy uncued recall, including the historic question `note` field. A later
 * explanation is deliberately present so a search hit alone cannot imply it cued the attempt. */
export const legacyRecall = record("chat_fixture_recall", "Recall: rates of change", legacyStart, [
	user("msg_recall_open", legacyStart, "Check what I remember about derivatives from school."),
	assistant("msg_recall_pose", time(legacyStart, 1), posed),
	result("msg_recall_answer", time(legacyStart, 2), posed.id, posed.name, {
		kind: "explain", questionText: question, dontKnow: false, answers: [],
		text: "I remember multiplying but I can’t justify it. Maybe both rates contribute independently?",
		note: "Adding seems more natural to me if two things are changing.",
		committed: posed.arguments.correctAnswer, answeredAt: iso(time(legacyStart, 2)),
	}),
	assistant("msg_recall_explanation", time(legacyStart, 3), { type: "text", text: cues }),
], 1);

const send = call("call_teach_prose", "send_to_user", { message: cues });
// Reuse a tool-call ID from another source session: it is not a global ID.
const check = call("call_rates", "quiz", {
	type: "check", nodeId: "compose-rates", question,
	details: "For this question, assume both derivatives are nonzero at the point of interest.",
	options: [{ label: "The units convert in sequence", value: "product" }, { label: "The rates are independent", value: "sum" }],
	correctAnswer: "product", explanation: "The intermediate units cancel when the two ratios multiply.",
});
const teachAt = (minute: number) => time(checkStart, minute);

/** A strong-looking answer that follows explicit cues. A later compaction
 * changes the model's replay but not the original durable pose or answer. */
export const cuedCheck: ChatRecord = {
	...record("chat_fixture_check", "Lesson: composing rates", checkStart, [
		user("msg_teach_open", checkStart, "Can you explain composite rates?"),
		assistant("msg_teach_prose", teachAt(1), { type: "thinking", thinking: "Private model scratchpad.", thinkingSignature: "opaque-fixture-signature" }, send),
		result("msg_teach_prose_ack", teachAt(1), send.id, send.name, null),
		assistant("msg_teach_pose", teachAt(2), check),
		result("msg_teach_answer", teachAt(4), check.id, check.name, {
			kind: "quiz", tool: "quiz", questionType: "check", questionText: question, dontKnow: false,
			options: [{ index: 1, label: "The rates are independent" }, { index: 2, label: "The units convert in sequence" }],
			answers: [{ index: 2, label: "The units convert in sequence", letter: "B", value: "product" }],
			optionOrder: { A: 2, B: 1 }, correctIndices: [2], correct: true, confidence: 90,
			readingThinking: "In the example, both rates are ratios with one unit in common.",
			thinking: "For my own example, seconds cancel after I multiply meters per second by seconds per minute.",
			explanation: check.arguments.explanation, answeredAt: iso(teachAt(4)),
		}),
		user("msg_teach_next", teachAt(5), "What if one of the rates is zero?"),
		{ role: "custom", customType: "side-question", id: "msg_teach_side_delivery", timestamp: teachAt(5), display: false,
			content: "The units of the output of the inner function.", details: { threadId: "thread_rate_units", updates: [{ id: "side_rate_answer", role: "assistant", text: "The units of the output of the inner function.", at: iso(teachAt(3) + 1_000) }] } },
		{ role: "custom", customType: "compaction", id: "msg_teach_compaction", timestamp: teachAt(6), display: true,
			content: "Synthetic summary: the learner chose the correct answer.", details: { firstKeptMessageId: "msg_teach_next", tokensBefore: 20_000, at: iso(teachAt(6)) } },
	], 2),
	sideChats: [{
		id: "thread_rate_units", createdAt: iso(teachAt(3)), open: false,
		anchor: { messageId: "msg_teach_prose", partId: "msg_teach_prose-t1", blockIndex: 0, blockText: cues },
		messages: [
			{ id: "side_rate_question", role: "user", text: "Which units cancel?", at: iso(teachAt(3)) },
			{ id: "side_rate_answer", role: "assistant", text: "The units of the output of the inner function.", at: iso(teachAt(3) + 1_000) },
		],
	}],
};

const problem = call("call_practice_rates", "problem", {
	statement: "For $y=(3x+2)^2$, compute the rate of change at $x=1$.", mode: "composition",
	modelSolution: "The outer rate at 5 is 10 and the inner rate is 3, so the rate is 30.",
});
const conclusion = call("call_practice_conclude", "conclude", {
	outcome: "solvedWithHints", verdict: "Combined the two rates correctly after a cue.", rung: "R1", missClass: "cue",
});
const work = (id: string, minute: number, text: string): LhMessage => ({
	id, timestamp: time(practiceStart, minute), role: "custom", customType: "practice-thinking", content: `Your thinking:\n${text}`,
	display: true, details: { problemCallId: problem.id, text },
});
export const assistedPractice: ChatRecord = {
	...record("chat_fixture_practice", "Practice: composite rate", practiceStart, [
		assistant("msg_problem", practiceStart, problem),
		result("msg_problem_ack", practiceStart, problem.id, problem.name, null),
		work("msg_work_before_hint", 1, "I get 10 from squaring. What do I do with the three?"),
		assistant("msg_practice_hint", time(practiceStart, 2), { type: "text", text: "What is the rate of change of the inner expression by itself?" }),
		work("msg_work_after_hint", 3, "The inner rate is 3, so the composite rate is 30."),
		assistant("msg_conclude", time(practiceStart, 4), conclusion),
		result("msg_conclude_ack", time(practiceStart, 4), conclusion.id, conclusion.name, null),
	], 2),
	kind: "practice",
};

export const newSession = record("chat_fixture_new", "New session: comparing rates", currentStart, [
	user("msg_new_open", currentStart, "I want to understand implicit differentiation."),
], 2);

const skipped = call("call_skipped", "recall", { question: "Why is the sign negative?", correctAnswer: "This reference answer was never revealed." });
const partial = call("call_partial", "recall", { question: "What stays fixed?", correctAnswer: "The parameter is fixed." });
const pending = call("call_pending", "recall", { question: "What changes with the input?", correctAnswer: "This pending commitment was never revealed." });
export const incompleteChecks = record("chat_fixture_incomplete", "Checks with missing evidence", currentStart, [
	user("msg_incomplete_open", currentStart, "Let's check the signs and variables."),
	assistant("msg_skipped_pose", time(currentStart, 1), skipped),
	result("msg_skipped_result", time(currentStart, 2), skipped.id, skipped.name, {
		kind: "explain", questionText: skipped.arguments.question, dontKnow: false, answers: [], dismissed: true,
		answeredAt: iso(time(currentStart, 2)),
	}),
	assistant("msg_partial_pose", time(currentStart, 3), partial),
	result("msg_partial_result", time(currentStart, 4), partial.id, partial.name, null),
	assistant("msg_pending_pose", time(currentStart, 5), pending),
], 2);

export const longThinking = "I differentiate the outer square while keeping its input as a placeholder. ".repeat(80) + "At the end, I replace that placeholder with the inner expression.";
const skippedProblem = call("call_problem_skipped", "problem", {
	statement: "Find the derivative of a triple composition.", mode: "composition", modelSolution: "The unshown solution to the skipped problem.",
});
export const dismissedPractice: ChatRecord = {
	...record("chat_fixture_dismissed", "Skipped practice problem", practiceStart, [
		assistant("msg_skipped_problem", practiceStart, skippedProblem),
		result("msg_skipped_problem_ack", practiceStart, skippedProblem.id, skippedProblem.name, null),
		{ role: "custom", customType: "practice-thinking", id: "msg_long_thinking", timestamp: time(practiceStart, 1),
			content: `Your thinking:\n${longThinking}`, display: true, details: { problemCallId: skippedProblem.id, text: longThinking } },
		{ role: "custom", customType: "problem-dismissed", id: "msg_dismissed_problem", timestamp: time(practiceStart, 2),
			content: "", display: true, details: { problemCallId: skippedProblem.id } },
	], 2),
	kind: "practice",
};

const pluginPayload = Type.Object({ opaque: Type.String() });
const pluginQuestion = {
	protocolVersion: 2, pluginId: "fixture", typeId: "diagram", label: "Diagram", variant: "teach", questionId: "diagram-question", contractVersion: 1,
	occurrence: { messageId: "msg_plugin_question", contentIndex: 0, toolCallId: "call_diagram", toolName: "diagram_question" },
	input: { type: "check", nodeId: "compose-rates", question: "Which arrow in this diagram is the inner rate?", payload: { opaque: "Internal diagram specification" } },
	questionSchema: pluginPayload, answerSchema: pluginPayload, showThinking: true, requiresGrading: true, requiresAnswerRefinement: false,
} satisfies PluginQuestionSnapshot;
const pluginQuestionAt = time(checkStart, 4);
export const pluginCheck = record("chat_fixture_plugin_check", "Diagram check", checkStart, [
	{ ...assistant(pluginQuestion.occurrence.messageId, checkStart, call(pluginQuestion.occurrence.toolCallId, pluginQuestion.occurrence.toolName, pluginQuestion.input)), lhQuestions: { 0: pluginQuestion } },
	{
		id: "msg_plugin_answer", role: "toolResult", timestamp: pluginQuestionAt, toolCallId: pluginQuestion.occurrence.toolCallId, toolName: pluginQuestion.occurrence.toolName,
		isError: false, content: [{ type: "text", text: "Internal plugin answer serialization" }], lhQuestionOccurrence: pluginQuestion.occurrence,
		details: { kind: "plugin-question", questionId: pluginQuestion.questionId, pluginId: pluginQuestion.pluginId, typeId: pluginQuestion.typeId, contractVersion: pluginQuestion.contractVersion,
			answer: { opaque: "Internal diagram selection coordinates" }, grading: { result: { opaque: "Internal plugin grading" } },
			thinking: "I followed the arrow from the first input to the intermediate value.", answeredAt: iso(pluginQuestionAt) },
	},
], 2);

const pluginProblem = {
	protocolVersion: 1, problemId: "diagram-problem", pluginId: "fixture", typeId: "diagram", label: "Diagram", contractVersion: 1,
	input: { statement: "Draw two rates that compose to give meters per minute.", mode: "composition", modelSolution: "The unrevealed plugin problem solution.",
		payload: { opaque: "Internal practice diagram specification" } },
	problemSchema: pluginPayload, submissionSchema: pluginPayload, requiresSubmissionRefinement: false, requiresProcessing: false,
} satisfies PluginProblemSnapshot;
export const pluginPractice: ChatRecord = {
	...record("chat_fixture_plugin_practice", "Diagram practice", practiceStart, [
		assistant("msg_plugin_problem", practiceStart, call("call_draw", "diagram_problem", pluginProblem.input)),
		result("msg_plugin_problem_ack", practiceStart, "call_draw", "diagram_problem", JSON.parse(JSON.stringify({ pluginProblem }))),
		{ id: "msg_plugin_work", role: "custom", timestamp: time(practiceStart, 1), customType: "plugin-problem-submission", display: true,
			content: "Internal plugin submission serialization", details: { kind: "plugin-problem-submission", problemId: pluginProblem.problemId,
				pluginId: pluginProblem.pluginId, typeId: pluginProblem.typeId, contractVersion: pluginProblem.contractVersion,
				submission: { opaque: "Internal diagram drawing bytes" }, thinking: "The middle unit is seconds.", submittedAt: iso(time(practiceStart, 1)) } },
	], 2),
	kind: "practice",
};
