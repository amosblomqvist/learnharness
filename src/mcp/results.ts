import type { ChatRecord } from "../core/contracts.ts";
import { problemInputForConclude } from "../core/native-messages.ts";

/** Native result details hold grading; practice outcomes live in call arguments. */
export function sessionResults(chat: ChatRecord) {
	const calls = new Map<string, Record<string, unknown>>();
	for (const message of chat.messages) {
		if (message.role !== "assistant") continue;
		for (const part of message.content) {
			if (part.type === "toolCall") calls.set(part.id, part.arguments);
		}
	}
	return chat.messages.flatMap((message) => {
		if (message.role !== "toolResult" || message.isError) return [];
		const { toolName, toolCallId, id } = message;
		if (["quiz", "explain", "probe", "recall", "ask_user_question"].includes(toolName)) {
			const details = (message.details ?? {}) as Record<string, unknown>;
			const fields = [
				"questionText",
				"correct",
				"dontKnow",
				"dismissed",
				"text",
				"note",
				"thinking",
				"readingThinking",
				"confidence",
				"answers",
				"values",
				"other",
				"correctIndices",
				"committed",
				"explanation",
				"answeredAt",
			];
			return [
				{
					id,
					toolName,
					toolCallId,
					...Object.fromEntries(fields.filter((key) => details[key] !== undefined).map((key) => [key, details[key]])),
				},
			];
		}
		if (toolName === "conclude") {
			const args = calls.get(toolCallId);
			const problem = problemInputForConclude(chat.messages, toolCallId);
			return [
				{
					id,
					toolName,
					toolCallId,
					outcome: args?.outcome,
					verdict: args?.verdict,
					statement: problem?.statement,
					modelSolution: problem?.modelSolution,
				},
			];
		}
		return [];
	});
}
