"use client";

import { createContext } from "react";
import type { JobRecord, LhViewMessage, SubagentResultMeta } from "@/src/core";

/**
 * Background-job observability channel (contracts.ts "THE ASYNC PROTOCOL" §4).
 *
 * ONE central fetch (in Chat) reads GET /api/jobs?chatId=… and publishes
 * the list here — on mount, per jobs-changed announcement (the store emits
 * post-write), and on channel resync (push-architecture S4, 2026-10-02);
 * every job surface consumes it — the transcript dispatch cards (the ack
 * box with live status) and the sub-agents sidebar panel. Cards used to
 * each run their own poller on input-available parts; under the
 * ack-protocol the tool part resolves immediately, so the fetch moved
 * to the composition root and the cards became pure renderers of this data.
 */
export const JobsContext = createContext<JobRecord[]>([]);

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
