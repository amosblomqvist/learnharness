/**
 * Teaching-session phases derived sequentially from transcript events,
 * not from plan-tree occupancy or an explicit plan-acceptance flag:
 *
 * - probe: until probe_done has a successful tool result.
 * - plan: after probe completion, until a node-tagged teaching question call.
 * - teach: from that first call onward, without waiting for its answer.
 *
 * Native quiz/explain calls and supported plugin teaching-question annotations
 * supply the teaching boundary. Native-record summaries and projected-view
 * dividers use the same event boundaries; presenting a plan alone does not
 * advance the displayed phase to teach.
 */

import { posedPluginQuestionOfPart } from "./tool-parts.ts";
import { readPluginQuestionMessageAnnotation } from "./plugin-questions.ts";

/** The three phases of a session, as the picker / header / dividers see them. */
export type Phase3 = "probe" | "plan" | "teach";

/**
 * Minimal structural slice of a UI message for the phase scan: parts with
 * a state, an input (a tool call's parsed arguments), and (for concluded
 * calls) an output.
 */
export interface PhaseMessage {
	parts: ReadonlyArray<{ type: string; state?: string; input?: unknown; output?: unknown; pluginQuestion?: unknown }>;
}

/** A quiz call's part input carries `nodeId` iff it is tagged (teach-only —
 *  the probe quiz schema has no nodeId field). */
function taggedNodeId(input: unknown): boolean {
	return (
		typeof input === "object" &&
		input !== null &&
		typeof (input as { nodeId?: unknown }).nodeId === "string" &&
		(input as { nodeId: string }).nodeId.length > 0
	);
}

function isTeachQuestionPart(part: PhaseMessage["parts"][number]): boolean {
	if (part.pluginQuestion !== undefined) {
		const snapshot = posedPluginQuestionOfPart(part);
		return snapshot?.variant === "teach" && taggedNodeId(snapshot.input);
	}
	return (part.type === "tool-quiz" || part.type === "tool-explain") && taggedNodeId(part.input);
}

/** The phase at `upToIndex` (inclusive; default: the last message). */
export function phaseAt3(messages: readonly PhaseMessage[], upToIndex?: number): Phase3 {
	let phase: Phase3 = "probe";
	const last = Math.min(upToIndex ?? messages.length - 1, messages.length - 1);
	for (let i = 0; i <= last; i++) {
		phase = advance(phase, messages[i]?.parts);
	}
	return phase;
}

/** One message's advance of the phase (pure fold step). */
function advance(
	phase: Phase3,
	parts: PhaseMessage["parts"] | undefined,
): Phase3 {
	if (!parts) return phase;
	for (const part of parts) {
		// STRICTLY SEQUENTIAL: probe → plan only via a concluded probe_done,
		// plan → teach only via the first nodeId-tagged quiz CALL (the call,
		// not its answer — an errored-and-retried call still proves teaching
		// began, and the retry lands in the same group anyway).
		if (
			phase === "probe" && part.type === "tool-probe_done" && part.state === "output-available" &&
			(part.output as { ok?: unknown } | null | undefined)?.ok !== false
		) {
			phase = "plan";
		}
		// plan → teach via the first nodeId-tagged quizzing CALL — quiz OR
		// explain, whichever mechanic the settings armed (both carry nodeId).
		if (
			phase === "plan" && isTeachQuestionPart(part)
		) {
			phase = "teach";
		}
	}
	return phase;
}

/**
 * WHERE inside the flipping message teaching begins (owner round 8,
 * 2026-10-05 — the stacked-dividers bug): plan→teach flips at the first
 * tagged quiz/explain CALL, but the plan PRESENTATION often lives in the
 * same assistant message — an earlier provider STEP than the quiz call.
 * A message-level seam therefore drew the Teaching divider before the
 * plan presentation too (Planning and Teaching stacked back-to-back).
 * This returns the part index of the STEP BOUNDARY governing the flip
 * call: -1 when the call sits in the message's FIRST step (the divider
 * belongs before the whole message), else the index of the step-start
 * part whose generation contains the call — the divider renders there,
 * between the plan presentation and the teaching block.
 */
export function teachStepIndex(
	parts: PhaseMessage["parts"],
): number {
	let stepStarts = 0; // how many step-start parts seen so far
	let latest = -1; // index of the latest step-start
	for (let i = 0; i < parts.length; i++) {
		const part = parts[i]!;
		if (part.type === "step-start") {
			stepStarts++;
			latest = i;
			continue;
		}
		if (isTeachQuestionPart(part)) {
			// The call's governing step: 0–1 step-starts seen = the message's
			// FIRST step → -1 (the divider belongs before the whole message);
			// a later step → that step-start's index (the divider renders at
			// the boundary, replacing the plain hairline there).
			return stepStarts <= 1 ? -1 : latest;
		}
	}
	return -1;
}

/**
 * The phase at EVERY message index, in one forward fold — the transcript
 * dividers render one per boundary, so phaseAt3(m, i) per index would rescan
 * 0..i each time (quadratic); this is the same derivation, linear.
 * out[i] === phaseAt3(messages, i) for every i.
 */
export function phaseTimeline(messages: readonly PhaseMessage[]): Phase3[] {
	const out: Phase3[] = [];
	let phase: Phase3 = "probe";
	for (let i = 0; i < messages.length; i++) {
		phase = advance(phase, messages[i]?.parts);
		out.push(phase);
	}
	return out;
}

// ─── the plan approval card ─────────────────────────────────────────────────

/** What the plan card's Start teaching sends (owner, 2026-12-02): an
 *  ordinary learner message, exactly as if he had typed it. */
export const PLAN_APPROVAL_TEXT = "计划可以，开始吧。";

/** One learner comment on a plan node, written in the plan popup. */
export interface PlanNodeComment {
	nodeId: string;
	/** The node's title when commented (the message quotes it). */
	title: string;
	text: string;
}

/**
 * Is the presented plan waiting for the learner's go-ahead? The transcript
 * half of the plan card's gate (chat.tsx adds the live session state: idle,
 * no question, no failed turn): still in the plan phase, a plan exists, and
 * the teacher spoke last — compaction dividers at the tail don't count as
 * anyone speaking. No model tool is involved: the card only sends ordinary
 * learner messages, and teaching starts the usual way, at the first
 * node-tagged question. Mid-lesson re-plans are in the teach phase, so the
 * card never returns once teaching began.
 */
export function planAwaitsApproval(
	messages: readonly (PhaseMessage & { role?: string })[],
	phase: Phase3,
	hasPlan: boolean,
): boolean {
	if (!hasPlan || phase !== "plan") return false;
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "user" && m.parts.length > 0 && m.parts.every((p) => p.type === "data-compaction" || p.type === "data-compaction-cut")) continue;
		return m.role === "assistant";
	}
	return false;
}

/** The plan card's Revise message (owner, 2026-12-02): text alone goes as
 *  typed; node comments become a quoted list above it. */
export function planRevisionMessage(comments: readonly PlanNodeComment[], text: string): string {
	const note = text.trim();
	const lines = comments
		.filter((c) => c.text.trim().length > 0)
		.map((c) => `- 「${c.title}」：${c.text.trim().replace(/\s*\n\s*/g, "\n  ")}`);
	if (lines.length === 0) return note;
	return ["对计划的修改意见：", "", ...lines, ...(note ? ["", note] : [])].join("\n");
}

// ─── the native fold (Wave D: record-side phase over LhMessage[]) ───────────

import { probeDoneResultIds, type LhMessage } from "./native-messages.ts";

/** The phase at `upToIndex` (inclusive; default: the last message) of a
 *  NATIVE record. probe→plan advances at the probe_done call's clean
 *  toolResult; plan→teach at the assistant message carrying the first
 *  nodeId-tagged quiz CALL (mirrors the view fold — same seam, native
 *  shape). */
export function phaseAt3Lh(messages: readonly LhMessage[], upToIndex?: number): Phase3 {
	let phase: Phase3 = "probe";
	const last = Math.min(upToIndex ?? messages.length - 1, messages.length - 1);
	const concluded = probeDoneResultIds(messages.slice(0, last + 1));
	for (let i = 0; i <= last; i++) {
		const m = messages[i]!;
		const role = (m as { role?: string }).role;
		if (role === "toolResult") {
			if (phase === "probe" && concluded.has(m.id)) phase = "plan";
		} else if (role === "assistant") {
			const content = (m as { content?: ReadonlyArray<{ type?: string; name?: string; arguments?: unknown }> }).content ?? [];
			if (phase === "plan") {
				for (const [contentIndex, block] of content.entries()) {
					const annotation = readPluginQuestionMessageAnnotation(m, contentIndex);
					if (annotation.status !== "absent") {
						if (annotation.status === "posed" && annotation.snapshot.variant === "teach" && taggedNodeId(annotation.snapshot.input)) { phase = "teach"; break; }
						continue;
					}
					if (
						block.type === "toolCall" &&
						(block.name === "quiz" || block.name === "explain") &&
						taggedNodeId(block.arguments)
					) {
						phase = "teach";
						break;
					}
				}
			}
		}
	}
	return phase;
}
