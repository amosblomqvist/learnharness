import { teachStepIndex, type LhViewMessage, type Phase3 } from "@/src/core";

/** Match the transcript's exact Teaching cut, including inside a group
 * whose earlier provider step is still presenting the Plan. */
export function transcriptTeachingCut(message: LhViewMessage, index: number, phases: readonly Phase3[]): number | null {
	return message.role === "assistant" && index > 0 && phases[index] === "teach" && phases[index - 1] !== "teach"
		? teachStepIndex(message.parts) : null;
}

export { transcriptRows, estimateTranscriptRow, type TranscriptRow } from "@/src/core";

export function isSubagentSteer(message: LhViewMessage): boolean {
	return (message.metadata as { subagentResult?: unknown } | undefined)?.subagentResult != null;
}

/** Keep the latest learner turn and any live tail fully laid out. Background
 * deliveries and aborts carry teacher-facing text, not a new learner turn. */
export function newestLearnerTurnFrom(messages: readonly LhViewMessage[]): number {
	return messages.findLastIndex((message) => message.role === "user" && !isSubagentSteer(message)
		&& message.parts.some((part) => part.type === "text" || part.type === "image"));
}
