"use client";

import { createContext } from "react";
import { isSubagentFailure, type DispatchJobStatus, type JobKind, type JobResult, type LhMessage, type SteerDetails } from "@/src/core";

/**
 * Background-job observability channel (contracts.ts "THE ASYNC PROTOCOL" §4).
 *
 * The session page seeds Chat from disk so the first paint knows each
 * dispatch's status. ONE central GET /api/jobs?chatId=… feed replaces that
 * snapshot on mount, jobs-changed announcements and channel resync. The
 * transcript cards render this data rather than polling per tool call.
 */
export const JobsContext = createContext<DispatchJobStatus[]>([]);

export type DispatchOutcome = Exclude<DispatchJobStatus["status"], "running">;
type SavedDispatchReturn = { kind: JobKind; outcome: DispatchOutcome };
export type SavedDispatchReturns = ReadonlyMap<string, SavedDispatchReturn>;
export const SavedDispatchReturnsContext = createContext<SavedDispatchReturns>(new Map());

/** Index only the canonical history, never a streamed return that hasn't been saved yet. */
export function savedDispatchReturns(messages: readonly LhMessage[]): SavedDispatchReturns {
	const returns = new Map<string, SavedDispatchReturn>();
	for (const message of messages) {
		if (message.role !== "custom" || (message.customType !== "subagent-steer" && message.customType !== "subagent-abort")) continue;
		const details = message.details as Partial<SteerDetails> | null | undefined;
		const kind = details?.kind;
		const toolCallId = details?.toolCallId;
		if (!kind || typeof toolCallId !== "string" || !toolCallId) continue;
		if (message.customType === "subagent-abort") {
			// These notices settle dispatch status, not the worker's result.
			if (details?.aborted === true || typeof details?.failure === "string") returns.set(toolCallId, { kind, outcome: "error" });
		} else if (isResultFor(kind, details?.result)) {
			returns.set(toolCallId, { kind, outcome: isSubagentFailure(kind, details.result) ? "error" : "done" });
		}
	}
	// Modern IDs are unique. A legacy reused ID doesn't identify an exact call.
	if (returns.size) {
		const seen = new Set<string>();
		for (const message of messages) {
			if (message.role !== "assistant") continue;
			for (const part of message.content) {
				if (part.type !== "toolCall" || !returns.has(part.id)) continue;
				if (seen.has(part.id)) returns.delete(part.id);
				else seen.add(part.id);
			}
		}
	}
	return returns;
}

/** Check the fields needed to infer an outcome; an unreadable marker isn't evidence. */
function isResultFor(kind: JobKind, result: unknown): result is JobResult {
	if (!result || typeof result !== "object") return false;
	switch (kind) {
		case "research": return "brief" in result && typeof result.brief === "string" && "sources" in result && Array.isArray(result.sources);
		case "pdf": return "brief" in result && typeof result.brief === "string";
		case "demo": return "html" in result && typeof result.html === "string";
		case "visual": return "svg" in result && typeof result.svg === "string";
		case "plugin": {
			const outcome = "outcome" in result ? result.outcome : undefined;
			const status = outcome && typeof outcome === "object" && "status" in outcome ? outcome.status : undefined;
			return status === "succeeded" || status === "failed" || status === "cancelled" || status === "interrupted";
		}
	}
	return false;
}

const pluginCallsBySnapshot = new WeakMap<readonly DispatchJobStatus[], ReadonlySet<string>>();

/** Chat and its tool renderers read the same immutable jobs snapshot. Index
 * it lazily once, so an ACK never has to scan the feed to draw its card. */
export function pluginJobCallIds(jobs: readonly DispatchJobStatus[]): ReadonlySet<string> {
	const cached = pluginCallsBySnapshot.get(jobs);
	if (cached) return cached;
	const callIds = new Set<string>();
	for (const job of jobs) if (job.kind === "plugin") callIds.add(job.toolCallId);
	pluginCallsBySnapshot.set(jobs, callIds);
	return callIds;
}
