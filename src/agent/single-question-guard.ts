import type { ToolCallHooks } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";

export const SINGLE_QUESTION_PER_TURN_REASON =
	"Only one question tool may succeed per turn. Your earlier question in this message is already posed to the learner; wait for their answer before posing another.";

/**
 * Hard 1-question-per-turn guard for adaptive Teacher turns where both `quiz`
 * and `explain` are registered. Blocks any second question tool call in the
 * same AssistantMessage once a first question call has succeeded without error.
 * Failed/invalid first calls do not arm the guard, so the model can still
 * recover or fall back within the same turn, and scoping via WeakSet resets
 * automatically on every new AssistantMessage.
 */
export function makeSingleQuestionGuard(isQuestionTool: (toolName: string) => boolean): ToolCallHooks {
	const posedInMessage = new WeakSet<AssistantMessage>();
	return {
		beforeToolCall: async ({ assistantMessage, toolCall }) => {
			if (!isQuestionTool(toolCall.name)) return undefined;
			if (!posedInMessage.has(assistantMessage)) return undefined;
			return { block: true, reason: SINGLE_QUESTION_PER_TURN_REASON };
		},
		afterToolCall: async ({ assistantMessage, toolCall, result, isError }) => {
			if (!isQuestionTool(toolCall.name)) return undefined;
			if (!isError && !result.isError) posedInMessage.add(assistantMessage);
			return undefined;
		},
	};
}
