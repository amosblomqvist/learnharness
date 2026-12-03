import type { LhViewMessage } from "@/src/core";

export function isSubagentSteer(message: LhViewMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

/** Keep the latest learner turn and any live tail fully laid out. Background
 * deliveries and aborts carry teacher-facing text, not a new learner turn. */
export function newestLearnerTurnFrom(messages: readonly LhViewMessage[]): number {
	return messages.findLastIndex((message) => message.role === "user" && !isSubagentSteer(message)
		&& message.parts.some((part) => part.type === "text" || part.type === "image"));
}

/** Index of the oldest row to keep exempt from content-visibility: auto.
 *  Keeps the last `turns` learner turns laid out so sending/steering never
 *  flips the just-finished turn (or an aborted reasoning row) into an
 *  unmeasured content-visibility estimate mid-viewport. */
export function recentTurnsFrom(messages: readonly LhViewMessage[], turns = 2): number {
	let remaining = turns;
	let index = -1;
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "user" && !isSubagentSteer(message) && message.parts.some((part) => part.type === "text" || part.type === "image")) {
			index = i;
			if (--remaining <= 0) return index;
		}
	}
	return index;
}
