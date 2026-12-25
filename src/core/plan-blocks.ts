/**
 * Plan-block emission (docs/archive/probe-teach-split.md §6): the INTERIM plan
 * presentation seam. The plan renders IN FLOW once, at authoring — a
 * frozen snapshot attached right after the assistant group carrying the
 * successful plan_init call. It is the presentation moment for the plan
 * (and the popup's entry point) — statuses on it are accurate at that
 * instant (current = null, everything upcoming — unless the authoring is
 * a mid-lesson rewrite, in which case the snapshot shows what was true
 * then).
 *
 * Wave B (owner-approved 2026-09-26): the block is a native plan-block
 * MARKER appended at the turn's persist (idempotent per plan_init call);
 * the projection splices its data part into the assistant group IN FLOW,
 * exactly where the UIMessage-era attach put it. The neighborhood-block
 * machinery stays retired: position derives live from the transcript.
 */

import type { PlanBlockData, PlanTree } from "./contracts.ts";
import { derivePlanStatusesLh } from "./contracts.ts";
import type { LhMessage } from "./native-messages.ts";
import { newPlanBlockMessage } from "./native-messages.ts";
import type { ToolResultMessage } from "@earendil-works/pi-ai";

/** The message part the chat renderer consumes (TeacherUIDataParts key
 *  "plan-block" — the SDK strips the `data-` prefix). Kept for the client
 *  renderers; the projection emits this shape. */
export interface PlanBlockPart {
	type: "data-plan-block";
	id: string;
	data: PlanBlockData;
}

/** The snapshot payload (unchanged since wave 4): statuses derived AT
 *  EMISSION time from the transcript — the block never re-derives. Wave D:
 *  the derivation reads the NATIVE transcript (quiz CALLS only — results
 *  feed nothing, contracts/plan.ts derivePlanStatusesLh). */
function snapshot(tree: PlanTree, messages: readonly LhMessage[]): PlanBlockData {
	const statuses = derivePlanStatusesLh(tree, messages);
	return {
		kind: "full",
		at: new Date().toISOString(),
		current: statuses.current,
		nodes: tree.nodes.map((n) => ({
			id: n.id,
			title: n.title,
			status: statuses.current === n.id ? "current" : statuses.visited.has(n.id) ? "visited" : "upcoming",
		})),
		edges: tree.edges.map((e) => ({ from: e.from, to: e.to })),
	};
}

/** The record's plan-block markers, keyed by the plan_init call they
 *  present — the legacy idempotency set for emission. */
export function emittedPlanBlockCalls(messages: readonly LhMessage[]): Set<string> {
	const out = new Set<string>();
	for (const m of messages) {
		if ((m as { role?: string }).role !== "custom") continue;
		const marker = m as { customType?: string; details?: { planCallId?: unknown } };
		if (marker.customType === "plan-block" && typeof marker.details?.planCallId === "string") {
			out.add(marker.details.planCallId);
		}
	}
	return out;
}

/** A successful plan_init result's identity within the append-only record:
 *  provider call ids can repeat (e.g. `call_0` per response), so the call id
 *  alone cannot key idempotency. */
function occurrenceKey(toolCallId: string, occurrence: number): string {
	return `${toolCallId}\0${occurrence}`;
}

function successfulPlanInit(m: LhMessage): m is LhMessage & ToolResultMessage {
	const result = m as LhMessage & ToolResultMessage;
	return (
		(m as { role?: string }).role === "toolResult" &&
		result.toolName === "plan_init" &&
		(result.details as { ok?: unknown } | undefined)?.ok === true
	);
}

/** The ordinal of `target` among successful plan_init results carrying its
 *  toolCallId, in the canonical transcript order. Matched by identity first
 *  (all callers pass the same message objects), then by record message id. */
function occurrenceIn(
	transcript: readonly LhMessage[],
	target: LhMessage,
	toolCallId: string,
): number | undefined {
	let count = 0;
	let byId: number | undefined;
	const targetId = (target as { id?: unknown }).id;
	for (const m of transcript) {
		if (!successfulPlanInit(m) || m.toolCallId !== toolCallId) continue;
		count++;
		if (m === target) return count;
		if (byId === undefined && typeof targetId === "string" && m.id === targetId) byId = count;
	}
	return byId;
}

interface EmittedPlanBlocks {
	occurrences: Set<string>;
	legacyCallIds: Set<string>;
}

/** Which plan_init result occurrences the record's markers already present.
 *  New markers carry `planCallOccurrence`; legacy markers lack it, so their
 *  occurrence is inferred from the successful result they follow. */
function emittedPlanBlocks(messages: readonly LhMessage[]): EmittedPlanBlocks {
	const occurrences = new Set<string>();
	const legacyCallIds = new Set<string>();
	const counts = new Map<string, number>();
	const resultsByCall = new Map<string, Array<{ key: string; claimed: boolean }>>();
	for (const m of messages) {
		const role = (m as { role?: string }).role;
		if (successfulPlanInit(m)) {
			const occurrence = (counts.get(m.toolCallId) ?? 0) + 1;
			counts.set(m.toolCallId, occurrence);
			const list = resultsByCall.get(m.toolCallId) ?? [];
			list.push({ key: occurrenceKey(m.toolCallId, occurrence), claimed: false });
			resultsByCall.set(m.toolCallId, list);
			continue;
		}
		if (role !== "custom") continue;
		const marker = m as { customType?: string; details?: { planCallId?: unknown; planCallOccurrence?: unknown } };
		if (marker.customType !== "plan-block" || typeof marker.details?.planCallId !== "string") continue;
		const planCallId = marker.details.planCallId;
		const occurrence = marker.details.planCallOccurrence;
		if (typeof occurrence === "number" && Number.isInteger(occurrence) && occurrence > 0) {
			const key = occurrenceKey(planCallId, occurrence);
			occurrences.add(key);
			const matched = resultsByCall.get(planCallId)?.find((entry) => entry.key === key);
			if (matched) matched.claimed = true;
			continue;
		}
		const entry = resultsByCall.get(planCallId)?.findLast((candidate) => !candidate.claimed);
		if (entry) {
			entry.claimed = true;
			occurrences.add(entry.key);
		} else {
			legacyCallIds.add(planCallId);
		}
	}
	return { occurrences, legacyCallIds };
}

/**
 * The native emission seam (pure): ONE plan-block marker per TURN — for
 *  the turn's LAST successful plan_init call (a same-turn rewrite presents
 *  once; a later turn's rewrite gets its own block — the golden-master
 *  rule the UIMessage-era attach had) that the record hasn't already
 *  emitted. `tree` is the record's current tree (the plan tool saved it
 *  during the turn); `transcript` is the full NATIVE transcript the status
 *  derivation reads.
 */
export function planBlocksFor(
	record: readonly LhMessage[],
	newMessages: readonly LhMessage[],
	tree: PlanTree | null | undefined,
	transcript: readonly LhMessage[],
): LhMessage[] {
	if (!tree || tree.nodes.length === 0) return [];
	const emitted = emittedPlanBlocks(record);
	const transcriptCounts = new Map<string, number>();
	for (const m of transcript) {
		if (!successfulPlanInit(m)) continue;
		transcriptCounts.set(m.toolCallId, (transcriptCounts.get(m.toolCallId) ?? 0) + 1);
	}
	const newCounts = new Map<string, number>();
	let last: { toolCallId: string; occurrence: number } | null = null;
	for (const m of newMessages) {
		if (!successfulPlanInit(m)) continue;
		const result = m;
		const ordinal = (newCounts.get(result.toolCallId) ?? 0) + 1;
		newCounts.set(result.toolCallId, ordinal);
		const occurrence =
			occurrenceIn(transcript, result, result.toolCallId) ??
			(transcriptCounts.get(result.toolCallId) ?? 0) + ordinal;
		if (emitted.occurrences.has(occurrenceKey(result.toolCallId, occurrence))) continue;
		if (emitted.legacyCallIds.has(result.toolCallId)) continue;
		last = { toolCallId: result.toolCallId, occurrence };
	}
	if (!last) return [];
	return [newPlanBlockMessage(last.toolCallId, snapshot(tree, transcript), last.occurrence)];
}
