import {
	hasProbeDone,
	malformedQuestionsOf,
	pendingQuestionOf,
	skipProbingAnchorId,
	type LhMessage,
} from "@/src/core";

export type SkipProbingOpenQuestionKind = "answerable" | "malformed";

/** Immutable confirmation identity captured when the skip-probing dialog opens. */
export interface SkipProbingTarget {
	readonly anchorId: string;
	readonly openQuestionKind: SkipProbingOpenQuestionKind;
}

export interface SkipProbingEligibility {
	readonly kind: string;
	readonly canonicalMessages: readonly LhMessage[];
	readonly busy: boolean;
	readonly compacting: boolean;
	readonly pluginOwnsDock: boolean;
	readonly reconciliation: "ready" | "syncing" | "failed";
	readonly submissionOccupied: boolean;
}

/** Read open native probe-question state from canonical messages (same view as
 *  the anchor) so optimistic local dismissals cannot split-brain the confirm
 *  dialog gate from the anchor sent to the server. */
export function canonicalOpenProbeQuestionKind(
	messages: readonly LhMessage[],
): SkipProbingOpenQuestionKind | null {
	if (pendingQuestionOf(messages) !== null) return "answerable";
	if (malformedQuestionsOf(messages).length > 0) return "malformed";
	return null;
}

export function isSkipProbingEligible(state: SkipProbingEligibility): boolean {
	return (
		state.kind !== "practice" &&
		!hasProbeDone(state.canonicalMessages) &&
		!state.busy &&
		!state.compacting &&
		!state.pluginOwnsDock &&
		state.reconciliation === "ready" &&
		!state.submissionOccupied &&
		skipProbingAnchorId(state.canonicalMessages) !== null
	);
}

/** Capture the canonical anchor and open-question kind when opening the
 *  skip-probing confirmation dialog. Returns null when no confirmation dialog
 *  should open (ineligible or no canonical open question). */
export function captureSkipProbingTarget(state: SkipProbingEligibility): SkipProbingTarget | null {
	if (!isSkipProbingEligible(state)) return null;
	const anchorId = skipProbingAnchorId(state.canonicalMessages);
	const openQuestionKind = canonicalOpenProbeQuestionKind(state.canonicalMessages);
	if (!anchorId || !openQuestionKind) return null;
	return Object.freeze({ anchorId, openQuestionKind });
}

/** Render-time validity gate for the open confirmation dialog. Any canonical
 *  advance (another window answering A → B, completing probing, starting a
 *  turn, or posing a plugin question) flips this false on the same render.
 *  Background compaction and side-chat markers are ignored by the anchor. */
export function isSkipProbingTargetCurrent(
	target: SkipProbingTarget | null,
	state: SkipProbingEligibility,
): boolean {
	if (!target || !isSkipProbingEligible(state)) return false;
	return (
		skipProbingAnchorId(state.canonicalMessages) === target.anchorId &&
		canonicalOpenProbeQuestionKind(state.canonicalMessages) === target.openQuestionKind
	);
}

/** Confirm only against the captured anchor, never re-reading a newer tail. */
export function confirmSkipProbing(
	target: SkipProbingTarget,
	current: SkipProbingEligibility & {
		send(input: { type: "skip-probing"; lastMessageId: string }): void;
	},
): boolean {
	if (!isSkipProbingTargetCurrent(target, current)) return false;
	current.send({ type: "skip-probing", lastMessageId: target.anchorId });
	return true;
}
