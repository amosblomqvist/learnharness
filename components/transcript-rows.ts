import type { LhViewMessage } from "@/src/core";

export function isSubagentSteer(message: LhViewMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

/** The probe→teach handoff wake (custom-message scheme): its planning divider
 * IS the seam and it never renders as a user bubble (chat.tsx transcript row). */
export function isProbeHandoff(message: LhViewMessage): boolean {
	return message.parts.some((part) => part.type === "data-probe-handoff");
}

/** Keep the latest learner turn and any live tail fully laid out. Background
 * deliveries and aborts carry teacher-facing text, not a new learner turn. */
export function newestLearnerTurnFrom(messages: readonly LhViewMessage[]): number {
	return messages.findLastIndex((message) => message.role === "user" && !isSubagentSteer(message)
		&& message.parts.some((part) => part.type === "text" || part.type === "image"));
}
