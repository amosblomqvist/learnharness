import type { AssistantMessage } from "@earendil-works/pi-ai";

/**
 * A tool call written as reply text, in the shape the Claude Code replay
 * uses for history (`[tool call quiz] {...}`, see claude-code/transcript.ts).
 * A model reading its own replayed history can copy that shape instead of
 * calling the tool. The learner then sees raw JSON, with its LaTeX
 * backslashes rendered away, where a question card should be.
 */
const TEXT_TOOL_CALL = /^\[tool call [A-Za-z0-9_.:-]+\][ \t]*\{/m;

export const TEXT_TOOL_CALL_ERROR =
	"The tutor wrote its next question as text instead of sending it, so it could not be shown. Press Retry, or send a message such as “please resend that question”.";

/** True when a text block contains a tool call written out as text. */
export function hasTextToolCall(message: AssistantMessage): boolean {
	return message.content.some((block) => block.type === "text" && TEXT_TOOL_CALL.test(block.text));
}

/**
 * Removes a tool call written as text (from its first line to the end of that
 * block) so the learner never sees the raw JSON. When the response made no
 * real tool call, the turn becomes a retryable error: the question it meant
 * to ask was never posed, and ending the turn quietly would leave the lesson
 * stuck on a question the learner cannot answer. Errored and aborted
 * responses pass through unchanged.
 */
export function normalizeTextToolCallResponse(message: AssistantMessage): AssistantMessage {
	if (message.stopReason === "error" || message.stopReason === "aborted") return message;
	if (!hasTextToolCall(message)) return message;

	const content = message.content.flatMap((block): AssistantMessage["content"] => {
		if (block.type !== "text") return [block];
		const match = TEXT_TOOL_CALL.exec(block.text);
		if (!match) return [block];
		const kept = block.text.slice(0, match.index).trimEnd();
		return kept ? [{ ...block, text: kept }] : [];
	});

	if (content.some((block) => block.type === "toolCall")) return { ...message, content };
	return { ...message, content, stopReason: "error", errorMessage: TEXT_TOOL_CALL_ERROR };
}
