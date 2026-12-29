/**
 * THE PRACTICE PAUSE (owner round 16): between problems — a practice-shaped
 * session (native practice or a practice-shaped plugin kind), nothing active,
 * nothing in flight, and at least one problem has ever been posed (the fresh
 * session's opening turn is owed, not the move-on). Enter-on-empty and the
 * Next chip both key on it.
 */

import { nativeInputCause, practiceProblemForCall, type LhMessage, type PluginSessionShape, type PluginSubmissionOccurrence } from "@/src/core";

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

/** The explicit host Next is a request to pose a new problem, not to open
 * its input. Use the actual occurrence and learner input rather than prose
 * or a temporary send flag: saved/streamed calls can be adopted at different
 * times, and a failed send or subsequent learner input must not leak intent. */
export function practiceFollowsNext(messages: readonly LhMessage[], occurrence: PluginSubmissionOccurrence): boolean {
	const pose = messages.findLastIndex(message => {
		if (message.id !== occurrence.messageId || message.role !== "assistant") return false;
		const call = message.content[occurrence.contentIndex];
		return call?.type === "toolCall" && call.id === occurrence.toolCallId && call.name === occurrence.toolName;
	});
	for (let index = pose - 1; index >= 0; index--) {
		const message = messages[index]!;
		if (message.role === "custom" && message.customType === "practice-next") return true;
		const cause = nativeInputCause(message, message.role === "toolResult" ? messages.slice(0, index) : []);
		if (cause === "learner" || cause === "unrecognizable") return false;
	}
	return false;
}
