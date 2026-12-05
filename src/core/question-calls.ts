// Which question calls are open, and which inputs the learner caused. Deciding "malformed" validates the
// call with TypeBox, which is too large for pages that never pose a question, so this stays out of the core index.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { QUESTION_TOOLS, type PendingQuestion } from "./pending.ts";
import type { QuestionAnswerData } from "./question-core.ts";
import { parseQuestionInput } from "./tool-parts.ts";
import { resultIdsFrom, type LhMessage } from "./native-messages.ts";

export function danglingQuestionOf(
	messages: readonly LhMessage[],
): { toolCallId: string; tool: string; input: unknown } | null {
	const question = questionCallsOf(messages).find(call => call.status === "answerable");
	return question ? { toolCallId: question.toolCallId, tool: question.tool, input: question.input } : null;
}

// The key is the call id, which stays stable when a live message's id is replaced by its saved one.
// Only reused call ids get an occurrence-qualified key.
export function pendingQuestionOf(messages: readonly LhMessage[]): PendingQuestion | null {
	// turn_end includes the loop's temporary placeholder result; it is not the learner's answer.
	const question = questionCallsOf(messages.filter(message => !isLiveQuestionPlaceholder(message))).find(call => call.status === "answerable");
	if (!question) return null;
	let occurrences = 0;
	for (const message of messages) {
		// A streamed c_ copy can briefly coexist with its saved copy; only settled history counts as reuse.
		if (message.role !== "assistant" || message.id.startsWith("c_")) continue;
		for (const call of message.content) {
			if (call.type === "toolCall" && call.id === question.toolCallId) occurrences++;
		}
	}
	return {
		toolCallId: question.toolCallId, tool: question.tool, input: question.input,
		messageId: question.messageId, contentIndex: question.contentIndex,
		key: occurrences > 1 ? JSON.stringify([question.messageId, question.contentIndex, question.toolCallId]) : question.toolCallId,
	};
}

// Real answers have details; errors still resolve the call. Saved (non-c_) null results are left alone.
function isLiveQuestionPlaceholder(message: LhMessage): boolean {
	return message.role === "toolResult" && message.id.startsWith("c_") &&
		!message.isError && message.details === null &&
		(QUESTION_TOOLS as readonly string[]).includes(message.toolName);
}

export interface QuestionCall extends Omit<PendingQuestion, "key"> {
	status: "streaming" | "answerable" | "malformed" | "failed";
}

// Newest assistant only. A missing result alone does not prove a posed question: failed generations
// never execute their calls, and older records can hold truncated inputs.
export function questionCallsOf(messages: readonly LhMessage[]): QuestionCall[] {
	for (let mi = messages.length - 1; mi >= 0; mi--) {
		const assistant = messages[mi]!;
		if (assistant.role !== "assistant") continue;
		const answered = resultIdsFrom(messages.slice(mi + 1));
		const calls: QuestionCall[] = [];
		for (const [contentIndex, block] of assistant.content.entries()) {
			if (block.type !== "toolCall" || !(QUESTION_TOOLS as readonly string[]).includes(block.name) || answered.has(block.id)) continue;
			const status = assistant.stopReason === "error" || assistant.stopReason === "aborted" ? "failed"
				: assistant.stopReason === "pending" ? "streaming"
				: assistant.stopReason === "length" || block.argumentsError || !parseQuestionInput(block.name, block.arguments) ? "malformed"
				: "answerable";
			calls.push({ toolCallId: block.id, tool: block.name, input: block.arguments,
				messageId: assistant.id, contentIndex, status });
		}
		return calls; // never revive older calls, even when this message has none
	}
	return [];
}

// Background wakes must wait for the learner even when a question is unusable.
export function hasUnresolvedQuestion(messages: readonly LhMessage[]): boolean {
	return questionCallsOf(messages).length > 0;
}

export function malformedQuestionsOf(messages: readonly LhMessage[]): QuestionCall[] {
	return questionCallsOf(messages.filter(message => !isLiveQuestionPlaceholder(message))).filter(call => call.status === "malformed");
}

export type RequestCause = "foreground" | "background";
export type ReconstructedCause = RequestCause | "ambiguous";
export type NativeInputCause = "learner" | "automatic" | "neutral" | "unrecognizable";
// Only native message shapes decide; id prefixes and prose confer no permission.
export function nativeInputCause(message: AgentMessage, history: readonly AgentMessage[]): NativeInputCause {
	if (message.role === "user") return "learner";
	if (message.role === "system" || message.role === "assistant") return "neutral";
	if (message.role === "custom") {
		if (["probe-handoff", "subagent-steer", "subagent-abort"].includes(message.customType)) return "automatic";
		if (["practice-thinking", "practice-next"].includes(message.customType)) return "learner";
		return ["graph-context", "plan-block", "problem-dismissed", "compaction", "side-question", "side-question-told"].includes(message.customType) ? "neutral" : "unrecognizable";
	}
	if (message.role === "toolResult") {
		if (message.isError && (message.details as { questionRecovery?: unknown } | null)?.questionRecovery === true) {
			return questionCallsOf(history as readonly LhMessage[]).some(call => call.status === "malformed" && call.toolCallId === message.toolCallId && call.tool === message.toolName) ? "learner" : "unrecognizable";
		}
		if (!(QUESTION_TOOLS as readonly string[]).includes(message.toolName) || message.isError || message.details == null || (message.details as { dismissed?: boolean }).dismissed) return "neutral";
		const details = message.details as Partial<QuestionAnswerData>;
		if (!["quiz", "ask", "explain"].includes(details.kind ?? "") || typeof details.questionText !== "string" || typeof details.dontKnow !== "boolean" || !Array.isArray(details.answers) || typeof details.answeredAt !== "string") return "unrecognizable";
		const calls = history.flatMap((m) => m.role === "assistant" ? m.content.filter((b) => b.type === "toolCall" && b.id === message.toolCallId) : []);
		return calls.length === 1 && calls[0]?.type === "toolCall" && calls[0].name === message.toolName ? "learner" : "unrecognizable";
	}
	return "unrecognizable";
}
// Pass the full record, including pre-compaction messages. Never guesses foreground.
export function reconstructRequestCause(messages: readonly LhMessage[]): ReconstructedCause {
	let inherited: ReconstructedCause = "ambiguous";
	let triggers: NativeInputCause[] = [];
	const seen = new Map<string, string>();
	const history: AgentMessage[] = [];
	const resolve = (): ReconstructedCause => {
		if (triggers.includes("unrecognizable")) return "ambiguous";
		const lastLearner = triggers.lastIndexOf("learner"), lastAutomatic = triggers.lastIndexOf("automatic");
		if (lastLearner < 0 && lastAutomatic < 0) return inherited;
		if (lastAutomatic < 0) return "foreground";
		if (lastLearner < lastAutomatic) return "background";
		return "ambiguous";
	};
	for (const message of messages) {
		const cause = nativeInputCause(message, history);
		const id = (message as { id?: string }).id;
		if (id) {
			const value = JSON.stringify(message);
			if (seen.has(id)) { if (seen.get(id) !== value) triggers.push("unrecognizable"); continue; }
			seen.set(id, value);
		} else if (cause !== "neutral") triggers.push("unrecognizable");
		if (message.role === "assistant" && !(message.provider === "synthetic" && message.api === "faux" && message.model === "synthetic-conclude" && message.content.some((b) => b.type === "toolCall" && b.name === "conclude" && b.arguments?.outcome === "dismissed"))) {
			inherited = resolve(); triggers = [];
		} else if (cause !== "neutral") triggers.push(cause);
		history.push(message);
	}
	return resolve();
}
