"use client";

import { createContext } from "react";
import type { DispatchJobStatus } from "@/src/core";

/**
 * Background-job observability channel (contracts.ts "THE ASYNC PROTOCOL" §4).
 *
 * The session page seeds Chat from disk so the first paint knows each
 * dispatch's status. ONE central GET /api/jobs?chatId=… feed replaces that
 * snapshot on mount, jobs-changed announcements and channel resync. The
 * transcript cards render this data rather than polling per tool call.
 */
export const JobsContext = createContext<DispatchJobStatus[]>([]);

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
