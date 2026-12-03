/**
 * Which demo or diagram is pinned beside the chat: the target of the latest
 * active pin_visual call (read from the record, so it survives reloads),
 * automatically unpinned once a subsequent teacher turn moves on without
 * re-pinning or when the tutor calls unpin_visual. Learner manual pins stay
 * sticky until unpinned or superseded by a newer explicit tutor pin.
 */

import { forEachToolSuccess, SEND_TO_USER_TOOL, type LhMessage } from "./native-messages.ts";
import { QUESTION_TOOLS } from "./pending.ts";
import type { LhViewMessage } from "./view.ts";
import { isSubagentFailure, type DemoResult, type SubagentArtifactData, type SubagentResultMeta, type VisualResult } from "./contracts/jobs.ts";

export const PIN_VISUAL_TOOL = "pin_visual";
export const UNPIN_VISUAL_TOOL = "unpin_visual";

/** Whether `name` is one of the visual-pinning tools (hidden from transcript unless errored). */
export function isPinVisualTool(name: string): boolean {
	return name === PIN_VISUAL_TOOL || name === UNPIN_VISUAL_TOOL;
}

/** A successful pin_visual result's `details`. */
export interface PinVisualDetails {
	ok: true;
	jobId: string;
}

/** A successful unpin_visual result's `details`. */
export interface UnpinVisualDetails {
	ok: true;
	unpinned: true;
}

/** The active tutor pin: its call id and target job. */
export interface TutorPin {
	callId: string;
	jobId: string;
}

/** The learner's latest pin or unpin click. `afterCall` is the tutor pin
 *  that was active at the click (null before any), so a newer explicit tutor
 *  pin takes over again while auto-unpin never clears a manual pin. */
export interface ManualPin {
	afterCall: string | null;
	/** null = unpinned. */
	jobId: string | null;
}

function pinJobOf(details: unknown): string | null {
	const d = details as { ok?: unknown; jobId?: unknown } | null | undefined;
	return d && d.ok === true && typeof d.jobId === "string" ? d.jobId : null;
}

function isUnpinAck(details: unknown): boolean {
	const d = details as { ok?: unknown; unpinned?: unknown } | null | undefined;
	return Boolean(d && d.ok === true && d.unpinned === true);
}

/** Whether an assistant message delivered visible teacher output (prose,
 *  send_to_user, or a question/problem call) rather than pure thinking or
 *  silent bookkeeping. */
function assistantSpoke(message: LhMessage): boolean {
	if (message.role !== "assistant") return false;
	if (message.stopReason === "aborted" || message.stopReason === "error") return false;
	for (const block of message.content) {
		if (block.type === "text" && block.text.trim().length > 0) return true;
		if (block.type === "toolCall") {
			if (block.name === SEND_TO_USER_TOOL) return true;
			if ((QUESTION_TOOLS as readonly string[]).includes(block.name)) return true;
			if (block.name === "problem" || block.name === "conclude") return true;
		}
	}
	return false;
}

/** Whether a message marks the learner advancing to a new conversational turn
 *  (plain prompt, question answer, or practice move-on — not async subagent delivery). */
function isLearnerTurnBoundary(message: LhMessage): boolean {
	if (message.role === "user") return true;
	if (message.role === "toolResult" && !message.isError && (QUESTION_TOOLS as readonly string[]).includes(message.toolName)) return true;
	if (message.role === "custom" && (message.customType === "practice-thinking" || message.customType === "practice-next")) return true;
	return false;
}

/** The record's currently active tutor pin (with the client's live executions
 *  mid-turn). Returns null when never pinned, explicitly unpinned by
 *  unpin_visual, or auto-unpinned because a subsequent teacher turn spoke
 *  without calling pin_visual. */
export function latestTutorPin(
	messages: readonly LhMessage[],
	live?: ReadonlyMap<string, { isError: boolean; output?: unknown }>,
): TutorPin | null {
	// Resolve every successful pin_visual / unpin_visual call id first (handles
	// both settled toolResults and mid-turn live executions consistently).
	const outcomes = new Map<string, { kind: "pin"; jobId: string } | { kind: "unpin" }>();
	forEachToolSuccess(messages, isPinVisualTool, live, (name, callId, details) => {
		if (name === PIN_VISUAL_TOOL) {
			const jobId = pinJobOf(details);
			if (jobId) outcomes.set(callId, { kind: "pin", jobId });
		} else if (name === UNPIN_VISUAL_TOOL && isUnpinAck(details)) {
			outcomes.set(callId, { kind: "unpin" });
		}
	});

	let active: TutorPin | null = null;
	let learnerMovedOn = false;
	for (const m of messages) {
		if (isLearnerTurnBoundary(m)) {
			if (active) learnerMovedOn = true;
			continue;
		}
		if (m.role !== "assistant") continue;
		let touchedInMessage = false;
		for (const block of m.content) {
			if (block.type !== "toolCall") continue;
			const outcome = outcomes.get(block.id);
			if (!outcome) continue;
			touchedInMessage = true;
			if (outcome.kind === "pin") {
				active = { callId: block.id, jobId: outcome.jobId };
				learnerMovedOn = false;
			} else {
				active = null;
				learnerMovedOn = false;
			}
		}
		// Auto-unpin when a subsequent teacher turn speaks without re-pinning.
		if (!touchedInMessage && active && learnerMovedOn && assistantSpoke(m)) {
			active = null;
			learnerMovedOn = false;
		}
	}
	return active;
}

/** The pinned job id: a newer explicit tutor pin takes over; otherwise the
 *  learner's manual pin/unpin stands (so auto-unpin or tutor unpin never drops
 *  a visual the learner pinned manually). */
export function pinnedJobId(tutor: TutorPin | null, manual: ManualPin | null): string | null {
	if (manual) {
		if (tutor && tutor.callId !== manual.afterCall) return tutor.jobId;
		return manual.jobId;
	}
	return tutor?.jobId ?? null;
}

/** A demo or diagram card in the transcript that can be pinned. */
export interface PinTarget {
	jobId: string;
	kind: "demo" | "visual";
	/** The demo's title; diagrams have none ("Figure"). */
	title: string;
}

/** A delivered demo or figure that rendered as a card (not a failure note). */
export function isPinnableResult(kind: "demo" | "visual", result: unknown): boolean {
	return result != null && !isSubagentFailure(kind, result as DemoResult | VisualResult);
}

/** The transcript card for `jobId`, or null when it is not (yet) shown. */
export function pinTargetOf(messages: readonly LhViewMessage[], jobId: string | null): PinTarget | null {
	if (!jobId) return null;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		const meta = (m.metadata as { subagentResult?: SubagentResultMeta } | undefined)?.subagentResult;
		if (meta?.jobId !== jobId) continue;
		const data = m.parts.find((p) => p.type === "data-subagent-artifact")?.data as SubagentArtifactData | undefined;
		if (!data || (data.kind !== "demo" && data.kind !== "visual") || !isPinnableResult(data.kind, data.result)) return null;
		return { jobId, kind: data.kind, title: data.kind === "demo" ? (data.result as DemoResult).title : "Figure" };
	}
	return null;
}
