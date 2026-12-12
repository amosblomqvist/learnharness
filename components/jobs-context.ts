"use client";

import { createContext } from "react";
import {
	isSubagentFailure,
	type DispatchJobStatus,
	type JobKind,
	type JobRecord,
	type JobResult,
	type LhMessage,
	type LhViewMessage,
	type SteerDetails,
	type SubagentResultMeta,
} from "@/src/core";

/**
 * Background-job observability channel (contracts.ts "THE ASYNC PROTOCOL" §4).
 *
 * The session page seeds Chat from disk so the first paint knows each
 * dispatch's status. ONE central GET /api/jobs?chatId=… feed replaces that
 * snapshot on mount, jobs-changed announcements and channel resync. The
 * transcript cards render this data rather than polling per tool call.
 */
export type ChatJobSnapshot = DispatchJobStatus & Partial<Pick<JobRecord, "delivery" | "result">>;

export const JobsContext = createContext<ChatJobSnapshot[]>([]);

export type DispatchOutcome = Exclude<DispatchJobStatus["status"], "running">;
type SavedDispatchReturn = { kind: JobKind; outcome: DispatchOutcome };
export type SavedDispatchReturns = ReadonlyMap<string, SavedDispatchReturn>;
export const SavedDispatchReturnsContext = createContext<SavedDispatchReturns>(new Map());

/** Index only the canonical history, never a streamed return that hasn't been saved yet. */
export function savedDispatchReturns(messages: readonly LhMessage[]): SavedDispatchReturns {
	const candidates = new Map<string, (SavedDispatchReturn & { index: number; jobId: string })[]>();
	for (const [index, message] of messages.entries()) {
		if (message.role !== "custom" || (message.customType !== "subagent-steer" && message.customType !== "subagent-abort")) continue;
		const details = message.details as Partial<SteerDetails> | null | undefined;
		const { kind, toolCallId, jobId } = details ?? {};
		if (!kind || typeof toolCallId !== "string" || !toolCallId || typeof jobId !== "string" || !jobId) continue;
		let outcome: DispatchOutcome;
		if (message.customType === "subagent-abort") {
			// These notices settle dispatch status, not the worker's result.
			if (details?.aborted !== true && typeof details?.failure !== "string") continue;
			outcome = "error";
		} else {
			if (!isResultFor(kind, details?.result)) continue;
			outcome = isSubagentFailure(kind, details.result) ? "error" : "done";
		}
		const candidate = { index, jobId, kind, outcome };
		const list = candidates.get(toolCallId);
		if (list) list.push(candidate);
		else candidates.set(toolCallId, [candidate]);
	}

	const returns = new Map<string, SavedDispatchReturn>();
	if (!candidates.size) return returns;
	const calls = new Map<string, { index: number; toolName: string; jobId?: string } | null>();
	for (const [index, message] of messages.entries()) {
		if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type !== "toolCall" || !candidates.has(part.id)) continue;
				// A legacy reused ID doesn't identify an exact call.
				calls.set(part.id, calls.has(part.id) ? null : { index, toolName: part.name });
			}
		} else if (message.role === "toolResult" && !message.isError) {
			const call = calls.get(message.toolCallId);
			if (call?.toolName === message.toolName) call.jobId = dispatchAckJobId(message) ?? call.jobId;
		}
	}
	for (const [id, notices] of candidates) {
		const call = calls.get(id);
		if (!call) continue;
		// Delivery can outlive a dispatch turn that never saved. An orphan
		// notice can't settle a later call, or a call that names a different job.
		const match = notices.findLast(notice => notice.index > call.index &&
			(notice.kind === "plugin" || notice.kind === call.toolName) &&
			(call.jobId === undefined || call.jobId === notice.jobId));
		if (match) returns.set(id, { kind: match.kind, outcome: match.outcome });
	}
	return returns;
}

function dispatchAckJobId(message: Extract<LhMessage, { role: "toolResult" }>): string | undefined {
	const details = message.details;
	// The plugin host writes structured ACKs; built-ins write a fixed leading
	// `Dispatched (job <id>).` in both details and the model-facing text.
	if (details && typeof details === "object" && "dispatched" in details && details.dispatched === true &&
		"jobId" in details && typeof details.jobId === "string") return details.jobId;
	if (message.toolName !== "research" && message.toolName !== "pdf" && message.toolName !== "demo" && message.toolName !== "visual") return;
	const text = typeof details === "string" ? details : message.content.find(block => block.type === "text")?.text;
	return text?.match(/^Dispatched \(job ([^)]+)\)\./)?.[1];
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

/**
 * Job IDs whose steer artifact message is already present in the rendered
 * chat transcript. Used by VisualCard / DemoCard to show a finished job's
 * artifact immediately while its steer delivery is held behind an unanswered
 * question — and disappear on the exact render frame the steer lands so the
 * figure/demo is never duplicated.
 */
export const DeliveredJobIdsContext = createContext<ReadonlySet<string>>(new Set());

export function collectDeliveredJobIds(messages: readonly LhViewMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const message of messages) {
		const meta = (message.metadata as { subagentResult?: SubagentResultMeta } | undefined)?.subagentResult;
		if (meta?.jobId) ids.add(meta.jobId);
	}
	return ids;
}
