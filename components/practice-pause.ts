/**
 * THE PRACTICE PAUSE (owner round 16): between problems — a practice-shaped
 * session (native practice or a practice-shaped plugin kind), nothing active,
 * nothing in flight, and at least one problem has ever been posed (the fresh
 * session's opening turn is owed, not the move-on). Enter-on-empty and the
 * Next chip both key on it.
 */

import { practiceProblemForCall, type LhMessage, type PluginSessionShape } from "@/src/core";

export function nextProblemReady({ shape, idle, messages }: {
	shape: PluginSessionShape;
	/** No pending question, no dock owner, no active problem, not compacting, not busy. */
	idle: boolean;
	messages: readonly LhMessage[];
}): boolean {
	return shape === "practice" && idle && messages.some(
		(m) => m.role === "assistant" && m.content.some(
			(b, contentIndex) => b.type === "toolCall" && !!practiceProblemForCall(messages, { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name }),
		),
	);
}
