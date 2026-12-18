/**
 * Server-side observability surface — the barrel-approved exports the
 * transport layer (app/api/*) reads for background-process status.
 *
 * THE ACTIVITY FEED (2026-09 observability design): the bottom-right dock is
 * visible in every view, so it needs the complete running-process picture —
 * sub-agent jobs across ALL chats (not just the open one) plus the global
 * extraction runs — in one poll. The dock is BACKGROUND PROCESSES ONLY
 * (user decision, 2026-09-11): teaching sessions already have their own
 * observability, so in-flight teacher turns are deliberately NOT in the
 * feed. /api/jobs stays chat-scoped untouched: it is the transcript
 * machinery's poll and carries turnInFlight for the re-attach seam
 * (chat-transport); the dock is a different consumer with a different
 * shape, served here. Single sources of truth are unchanged: the job
 * store and the pipeline registry — this file only composes them.
 *
 * The extraction side of the dock's controls also surfaces here:
 * abortExtraction (true mid-run cancellation, user-decided) is exported
 * from the pipeline's module for the abort route to call.
 */

import { extractionStatuses, type ExtractionPhase } from "../agent/subagents/extraction.ts";
import { chatStore } from "../store/chats.ts";
import { graphRevision } from "./graph.ts";
import { catalogContextLimits } from "./model-catalog.ts";
import { recoverStaleJobs } from "./jobs.ts";
import { jobCost } from "./pricing.ts";
import { pluginWorkerActivities, type PluginWorkerActivity } from "./plugin-worker-activity.ts";
import { stores } from "./stores.ts";
import type { JobRecord } from "../core/contracts.ts";

export {
	abortExtraction,
	clearExtractionError,
	extractionError,
	ExtractionStageUnavailableError,
	extractionStatuses,
	formatExtractionError,
	isChatExtractionRunning,
	type ExtractionPhase,
	type RunningExtraction,
	type StartChatExtractionResult,
} from "../agent/subagents/extraction.ts";
export { chatStore } from "../store/chats.ts";

/** A running sub-agent job, joined with its chat's title for the dock.
 *  contextLimit (context-meter amendment, owner 2026-09-23): the model's
 *  live catalog limit, resolved SERVER-SIDE from pi's catalog — the dock
 *  reads it off the feed instead of any client-side table. Null when the
 *  model is missing from the catalog (the blob then renders no context
 *  line — never a fake window). */
export interface ActivityJob extends JobRecord {
	costUsd: number | null;
	title: string;
	contextLimit: number | null;
}

/** Standalone plugin task; deliberately has no session identity or result payload. */
export interface ActivityPluginWorker extends PluginWorkerActivity {
	costUsd: number | null;
	contextLimit: number | null;
}

/** One extraction-pipeline JOB (title joined), oldest first. Per-chunk
 *  jobs (owner, 2026-09-28): a multi-chunk source owns SEVERAL rows — id
 *  is the unique job key (source id, or "src#i"), chatId stays the SOURCE
 *  id (abort is source-scoped), and the title carries the
 *  "· i/N" part suffix. */
export interface ActivityExtraction {
	id: string;
	chatId: string;
	/** Present only when the source is an existing chat. */
	sessionId?: string;
	part?: { i: number; n: number };
	title: string;
	phase: ExtractionPhase;
	startedAt: number;
}

/** The dock's whole world in one payload: every running process, every view.
 *  Jobs are RUNNING-ONLY — finished jobs belong to their chat's transcript;
 *  the blob disappears when the process ends. Costs are joined here through
 *  the server-side Pi pricing adapter; clients never reconstruct rates. */
/** The dock's whole world + the graph's version stamp (wave 6 session
 *  deletion): the payload carries graphRevision (max mtime across the
 *  graph data files — see server/graph.ts) so any view can detect "the
 *  graph changed underneath me" (a merge landed, a deletion purged) and
 *  refetch clusters/layout. Reads never move it; the DELETE response
 *  returns the same stamp. */
export function activityFeed(): {
	jobs: ActivityJob[];
	pluginWorkers: ActivityPluginWorker[];
	extractions: ActivityExtraction[];
	graphRevision: number;
} {
	const chats = new Map(chatStore.listChats().map((chat, order) => [chat.id, { chat, order }]));
	let limits: ReturnType<typeof catalogContextLimits> | undefined;
	const contextLimit = (job: Pick<JobRecord, "usage">) => job.usage
		? ((limits ??= catalogContextLimits()).get(job.usage.model) ?? null)
		: null;
	const jobs: ActivityJob[] = [];
	if (process.env.NODE_ENV !== "test") recoverStaleJobs();
	for (const job of chats.size ? stores.jobStore.listJobs() : []) {
		const chat = chats.get(job.chatId)?.chat;
		if (!chat || job.status !== "running") continue;
		jobs.push({ ...job, costUsd: jobCost(job), title: chat.title ?? chat.id, contextLimit: contextLimit(job) });
	}
	const extractions: ActivityExtraction[] = extractionStatuses().map((run) => ({
		id: run.part ? `${run.chatId}#${run.part.i}` : run.chatId,
		chatId: run.chatId,
		...(run.kind === "chat" && chats.has(run.chatId) ? { sessionId: run.chatId } : {}),
		part: run.part,
		// The run's own label never reaches this feed (unlike the graph
		// status route) — the chat store's title, or the bare id for notes
		// sources, plus the chunk suffix when the source fanned out.
		title:
			(run.label ?? chats.get(run.chatId)?.chat.title ?? run.chatId) +
			(run.part ? ` · ${run.part.i}/${run.part.n}` : ""),
		phase: run.phase,
		startedAt: run.startedAt,
	}));
	// A native createBackgroundTool job already owns its worker row and durable END.
	// Acceptance and job linkage are synchronous, so the queued→running bridge
	// cannot briefly expose both representations.
	const linked = new Set(jobs.flatMap(job => job.kind === "plugin" && job.plugin?.taskId
		? [`${job.plugin.pluginId}:${job.plugin.taskId}`] : []));
	const pluginWorkers: ActivityPluginWorker[] = pluginWorkerActivities()
		.filter(task => !linked.has(task.id))
		.map(task => ({ ...task, costUsd: jobCost(task), contextLimit: contextLimit(task) }))
		.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	// A stable time sort used to start from chat order, then that chat's
	// own file order. A global job scan must not change ties across chats.
	jobs.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || chats.get(a.chatId)!.order - chats.get(b.chatId)!.order);
	return {
		jobs,
		pluginWorkers,
		extractions: extractions.sort((a, b) => a.startedAt - b.startedAt),
		graphRevision: graphRevision(),
	};
}
