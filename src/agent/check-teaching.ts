import type { AgentMessage, BeforeToolCallContext, ToolCallHooks } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { QUIZ_TOOL_NAMES } from "../core/question-core.ts";
import { readPluginQuestionAnswer, readPluginQuestionCancellation } from "../core/plugin-questions.ts";
import { SEND_TO_USER_TOOL, sendToUserText } from "../core/native-messages.ts";

export const CHECK_TEACHING_BLOCK_REASON =
	"This check has no visible teaching before it. Thinking is not visible teaching. " +
	"Write the explanation for this step first, then issue the check again. " +
	"If send_to_user is available, deliver the explanation through that tool before the check.";

function failedGeneration(message: AssistantMessage): boolean {
	return message.stopReason === "error" || message.stopReason === "aborted" || message.stopReason === "length";
}

/** A learner answer to any question closes the previous teaching step. */
function isLearnerBoundary(message: AgentMessage): boolean {
	if (message.role === "user") return true;
	if (message.role !== "toolResult" || message.isError) return false;
	if ((QUESTION_TOOLS as readonly string[]).includes(message.toolName)) return true;
	const kind = (message.details as { kind?: unknown } | null | undefined)?.kind;
	if (kind === "plugin-question") return readPluginQuestionAnswer(message.details) !== null;
	if (kind === "plugin-question-cancelled") return readPluginQuestionCancellation(message.details) !== null;
	return false;
}

/** A check must follow delivered teaching in the current learner step.
 * Thinking and question arguments are not delivered teaching. */
export function teachingCheckGuard(): ToolCallHooks {
	// Pi appends a batch's results to context only after the batch ends.
	// Track successful output in the same batch without accepting future calls.
	const delivered = new WeakMap<AssistantMessage, Set<string>>();
	function hasTeaching({ assistantMessage, toolCall, context }: BeforeToolCallContext): boolean {
		const messages = context.messages;
		let start = 0;
		for (let i = messages.length - 1; i >= 0; i--) {
			if (isLearnerBoundary(messages[i]!)) {
				start = i + 1;
				break;
			}
		}
		for (let i = start; i < messages.length; i++) {
			const message = messages[i]!;
			if (message.role !== "assistant" || failedGeneration(message)) continue;
			for (const block of message.content) {
				if (message === assistantMessage && block.type === "toolCall" && block.id === toolCall.id) return false;
				if (block.type === "text" && block.text.trim().length > 0) return true;
				if (block.type !== "toolCall" || sendToUserText(block) === undefined) continue;
				const success = delivered.get(message)?.has(block.id) || messages.slice(i + 1).some((result) =>
					result.role === "toolResult" && result.toolCallId === block.id &&
					result.toolName === SEND_TO_USER_TOOL && !result.isError);
				if (success) return true;
			}
		}
		// Defensive fallback for callers whose context omits the current message.
		if (!messages.includes(assistantMessage) && !failedGeneration(assistantMessage)) {
			for (const block of assistantMessage.content) {
				if (block.type === "toolCall" && block.id === toolCall.id) return false;
				if (block.type === "text" && block.text.trim().length > 0) return true;
				if (block.type !== "toolCall" || sendToUserText(block) === undefined) continue;
				if (delivered.get(assistantMessage)?.has(block.id)) return true;
			}
		}
		return false;
	}
	return {
		beforeToolCall: async (call) => {
			if (!(QUIZ_TOOL_NAMES as readonly string[]).includes(call.toolCall.name) ||
				(call.args as { type?: unknown } | null | undefined)?.type !== "check" || hasTeaching(call)) return undefined;
			return { block: true, reason: CHECK_TEACHING_BLOCK_REASON };
		},
		afterToolCall: async ({ assistantMessage, toolCall, result, isError }) => {
			if (toolCall.name === SEND_TO_USER_TOOL && !isError && !result.isError &&
				sendToUserText(toolCall) !== undefined && !failedGeneration(assistantMessage)) {
				let calls = delivered.get(assistantMessage);
				if (!calls) delivered.set(assistantMessage, calls = new Set());
				calls.add(toolCall.id);
			}
			return undefined;
		},
	};
}
