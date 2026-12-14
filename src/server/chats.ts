import {
	abortExtraction,
	clearExtractionError,
	extractionError,
	extractionStatuses,
	isChatExtractionRunning,
} from "../agent/subagents/extraction.ts";
import { isJobLive } from "../agent/subagents/aborts.ts";
import { coverageOf } from "../core/coverage.ts";
import { deleteChatTraces, type ChatDeleteMode, type ChatDeletionStats } from "../core/graph-deletion.ts";
import { titleFromPrompt } from "../core/contracts.ts";
import { graphRevision } from "./graph.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { clearTurnFailure } from "./turn-runs.ts";
import { discardChatDeliveries } from "./jobs.ts";
import { sideChats } from "./side-chat.ts";
import { closeLiveAcpSession } from "../agent/antigravity/acp-agent.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { pluginSessionCleanup } from "./plugins.ts";

/**
 * Server-side chat entries for the transport layer (app/api/chats*,
 * app/chat/[id]). Today these delegate straight to the ChatStore port; the
 * services stage carves the real orchestration behind this same surface.
 *
 * deleteChatSession (wave 6, session deletion — the FIRST destructive
 * operation on the graph ledgers) is the one real orchestration here:
 * gates → extraction wind-down → one synchronous deletion block. See
 * core/graph-deletion.ts for the ledger semantics and the atomicity
 * argument.
 */

export const { createChat, getChat } = stores.chatStore;
export const listChats = () => stores.chatStore.listChats(record => projectNativePoseMessages(record));
export { titleFromPrompt };
export type { ChatDeleteMode, ChatDeletionStats } from "../core/graph-deletion.ts";

/** How long the wind-down wait may take before the caller gets a retryable
 *  503 (an aborted extraction ends at its next model-call boundary —
 *  provider cancellation is normally sub-second, but a wedged provider
 *  must never wedge deletion). */
const WIND_DOWN_TIMEOUT_MS = 10_000;
const WIND_DOWN_POLL_MS = 50;

/** What deleteChatSession did — the route maps it straight to HTTP. */
export type ChatDeleteOutcome =
	| { ok: false; status: 404; code: "not_found"; error: string }
	| { ok: false; status: 409; code: "turn_in_flight" | "jobs_running" | "session_cleanup_conflict"; error: string; jobIds: string[] }
	| { ok: false; status: 503; code: "extraction_winding_down"; error: string }
	| { ok: false; status: 500; code: "session_delete_failed" | "plugin_session_data_cleanup_failed"; error: string }
	| {
			ok: true;
			mode: ChatDeleteMode;
			stats: ChatDeletionStats;
			jobsRemoved: number;
			graphRevision: number;
	  };

/**
 * Delete a session (owner rulings 2026-09-22/23): gates first, then the
 * purge. The owner-locked choreography:
 *
 *   1. GATES — a turn in flight or a running background job refuses with
 *      409 (they write the chat record and steer into it; deleting
 *      mid-flight would corrupt the write-ahead flow). The UI retries once
 *      work drains.
 *   2. EXTRACTION WIND-DOWN — the chat's own pipeline run is TRUE-
 *      CANCELLED (abortExtraction: spend stops, nothing merges), then
 *      awaited off the registry. A timeout is a retryable 503, never a
 *      forced race.
 *   3. THE SYNC BLOCK — everything below runs without a single await:
 *      no extraction append can interleave (the event loop never yields
 *      mid-block), so the read-filter-write of the ledger rewrites is
 *      atomic against the pipeline. Ledgers first, jobs next, the chat
 *      record LAST (a crash mid-block leaves a deletable chat with a
 *      purged graph — re-running DELETE fixes it — never a deleted chat
 *      with live traces). The pipeline's per-batch liveness guard
 *      (extraction.ts) closes the last window: a run that slipped past
 *      the wind-down finds the chat gone at its merge and aborts with
 *      nothing merged.
 */
export function runningWorkBlocker(chatId: string): Extract<ChatDeleteOutcome, { status: 409 }> | null {
	if (isTurnRunning(chatId)) {
		return {
			ok: false,
			status: 409,
			code: "turn_in_flight",
			error: "A turn is running in this session — try again when it finishes",
			jobIds: [],
		};
	}
	// Legacy records kept completed workers running until delivery. A saved
	// result without a live loop is pending session data, not computing work;
	// deletion must not depend on a prior recovery poll to recognize it.
	const runningJobs = stores.jobStore.listJobs(chatId).filter((job) =>
		job.status === "running" && (!job.result || isJobLive(job.id)));
	if (runningJobs.length > 0) {
		return {
			ok: false,
			status: 409,
			code: "jobs_running",
			error: "Background jobs are still running in this session — try again when they finish",
			jobIds: runningJobs.map((job) => job.id),
		};
	}
	return null;
}

type DeletionFailure = Extract<ChatDeleteOutcome, { ok: false }>;

function cleanupFailure(chatId: string, error: unknown, deleted = false): Extract<ChatDeleteOutcome, { status: 500 }> {
	console.error(`[chat ${chatId}] Plugin session data cleanup failed`, error);
	return { ok: false, status: 500, code: "plugin_session_data_cleanup_failed", error: deleted
		? "The session was deleted, but some plugin data could not be removed. Fix the storage problem and try again."
		: "Could not finish plugin data cleanup. Check the server log, then try again." };
}

/** A matching receipt can authorize only a plugin retry. Never repeat the
 * graph purge, delete a restored chat, or reinterpret a checkbox change. */
export function retryChatCleanup(chatId: string, mode?: ChatDeleteMode): DeletionFailure | "cleaned" | "none" {
	try {
		const result = pluginSessionCleanup.retry(chatId, mode);
		if (result === "restored" || result === "mode_changed") {
			return { ok: false, status: 409, code: "session_cleanup_conflict", jobIds: [], error: result === "restored"
				? "The session exists again. Nothing was deleted. Review it before trying again."
				: "The session was already deleted. Retry with the original graph option to finish plugin cleanup." };
		}
		return result;
	} catch (error) { return cleanupFailure(chatId, error); }
}

export async function deleteChatSession(chatId: string, mode: ChatDeleteMode): Promise<ChatDeleteOutcome> {
	const retry = retryChatCleanup(chatId, mode);
	if (retry === "cleaned") return {
		ok: true, mode, jobsRemoved: 0, graphRevision: graphRevision(),
		stats: { nodesRemoved: 0, chainsRemoved: 0, coverageRemoved: 0, checkpointsRemoved: 0 },
	};
	if (retry !== "none") return retry;
	if (stores.chatStore.getChat(chatId)?.id !== chatId) {
		return { ok: false, status: 404, code: "not_found", error: "No such session" };
	}
	const blocker = runningWorkBlocker(chatId);
	if (blocker) return blocker;
	if (extractionStatuses().some((run) => run.chatId === chatId)) {
		abortExtraction(chatId); // true cancellation — spend stops, nothing merges
		const deadline = Date.now() + WIND_DOWN_TIMEOUT_MS;
		while (extractionStatuses().some((run) => run.chatId === chatId)) {
			if (Date.now() > deadline) {
				return {
					ok: false,
					status: 503,
					code: "extraction_winding_down",
					error: "The session's extraction is still winding down — try again in a moment",
				};
			}
			await new Promise((resolve) => setTimeout(resolve, WIND_DOWN_POLL_MS));
		}
	}

	// A result wake or a worker may have started during extraction wind-down.
	// Recheck immediately before the synchronous purge, with no await gap.
	const lateBlocker = runningWorkBlocker(chatId);
	if (lateBlocker) return lateBlocker;

	return finishChatDeletion(chatId, mode);
}

/** Folder deletion's gates and wind-down for several sessions at once —
 * deleteChatSession's steps 1–2: a running turn or background job refuses
 * (409, nothing is touched); the sessions' own extraction runs are
 * true-cancelled and awaited, a timeout is a retryable 503. The caller
 * re-checks synchronously before its own sync block. */
export async function settleChatsForDeletion(chatIds: readonly string[]):
	Promise<{ chatId: string; failure: Exclude<ChatDeleteOutcome, { ok: true } | { status: 404 }> } | null> {
	for (const chatId of chatIds) {
		const blocker = runningWorkBlocker(chatId);
		if (blocker) return { chatId, failure: blocker };
	}
	const ids = new Set(chatIds);
	const winding = () => extractionStatuses().find((run) => ids.has(run.chatId))?.chatId;
	for (const run of extractionStatuses()) if (ids.has(run.chatId)) abortExtraction(run.chatId);
	const deadline = Date.now() + WIND_DOWN_TIMEOUT_MS;
	for (let chatId = winding(); chatId !== undefined; chatId = winding()) {
		if (Date.now() > deadline) {
			return { chatId, failure: { ok: false, status: 503, code: "extraction_winding_down", error: "The session's extraction is still winding down — try again in a moment" } };
		}
		await new Promise((resolve) => setTimeout(resolve, WIND_DOWN_POLL_MS));
	}
	return null;
}

/** Source deletion has already purged the selected batch's graph traces.
 * Remove the remaining session data with the same gates/cleanup and no await. */
export function deleteIdleChatRecord(chatId: string): Extract<ChatDeleteOutcome, { ok: false }> | { ok: true } {
	if (stores.chatStore.getChat(chatId)?.id !== chatId) return { ok: false, status: 404, code: "not_found", error: "No such session" };
	const blocker = runningWorkBlocker(chatId);
	if (blocker) return blocker;
	if (extractionStatuses().some((run) => run.chatId === chatId)) return { ok: false, status: 503, code: "extraction_winding_down", error: "The session's extraction is still winding down — try again in a moment" };
	const result = finishChatRecordDeletion(chatId, "delete-nodes");
	if (result.ok) return { ok: true };
	// Preserve the source/folder boundary's partial-failure handling.
	if (result.code === "session_delete_failed") throw new Error(result.error);
	return result;
}

function finishChatDeletion(chatId: string, mode: ChatDeleteMode): ChatDeleteOutcome {
	// THE SYNC BLOCK — no awaits below (see the doc comment). Order:
	// ledgers → jobs → the chat record → its plugin data.
	const stats = deleteChatTraces(stores.graphStore, chatId, mode);
	const result = finishChatRecordDeletion(chatId, mode);
	if (!result.ok) return result;
	return { ok: true, mode, stats, jobsRemoved: result.jobsRemoved, graphRevision: graphRevision() };
}

function finishChatRecordDeletion(chatId: string, mode: ChatDeleteMode):
	Extract<ChatDeleteOutcome, { status: 500 }> | { ok: true; jobsRemoved: number } {
	const jobsRemoved = stores.jobStore.deleteJobsForChat(chatId);
	let removed = false;
	try {
		const finish = pluginSessionCleanup.removeAndConfirm(chatId, mode, () => {
			removed = stores.chatStore.deleteChat(chatId);
			return removed;
		});
		if (!finish) return { ok: false, status: 500, code: "session_delete_failed", error: "Could not remove the selected session record." };
		finish();
	} catch (error) {
		if (removed) return cleanupFailure(chatId, error, true);
		console.error(`[chat ${chatId}] Could not prepare plugin cleanup`, error);
		return { ok: false, status: 500, code: "session_delete_failed", error: "Could not prepare plugin cleanup. The session record was not removed." };
	} finally {
		if (removed) {
			// Retire only our local runtime/cache. Never delete native CLI history.
			void closeLiveAcpSession(chatId);
			discardChatDeliveries(chatId);
			clearTurnFailure(chatId);
			clearExtractionError(chatId);
			sideChats.stopAll(chatId);
		}
	}
	return { ok: true, jobsRemoved };
}

/** One session's coverage read (extraction-UX redesign, owner dispatch
 *  2026-09-24): the chat view's ring meter + popover data, scoped to one
 *  chat (the all-sessions GET died with this redesign — nothing consumed
 *  it once the sidebar and ring read here; the Extract POST stays).
 *  Uncovered stays DERIVED per request (fingerprint the transcript,
 *  diff the coverage ledger — never dual-tracked).
 *
 *  lastFoldedAt: the newest coverage row's fold timestamp — a cheap single
 *  pass over the chat's ledger rows (the ring popover's "last extraction"
 *  line); null before the session's first fold. */
export interface SessionCoverage {
	totalMessages: number;
	coveredCount: number;
	uncoveredCount: number;
	coveredTokens: number;
	uncoveredTokens: number;
	/** True while a chat-kind extraction run is registered or starting for this session. */
	running: boolean;
	/** ISO of the newest fold in this session's coverage rows; null before any. */
	lastFoldedAt: string | null;
	/** Last sanitized extraction failure for this session; null when clear. */
	lastError: string | null;
}

/** The per-session coverage block (see SessionCoverage). Null when the
 *  chat doesn't exist — callers own the 404. */
export function sessionCoverage(chatId: string): SessionCoverage | null {
	const record = stores.chatStore.getChat(chatId);
	if (!record) return null;
	const entries = stores.graphStore.readCoverage();
	// Wave B: the record is native history — coverage reads through the
	// projection (same view the extraction pipeline folds).
	const cov = coverageOf(record.messages, entries, chatId);
	let lastFoldedAt: string | null = null;
	for (const entry of entries) {
		if (entry.chatId !== chatId) continue;
		if (lastFoldedAt === null || entry.foldedAt > lastFoldedAt) lastFoldedAt = entry.foldedAt;
	}
	return {
		totalMessages: cov.slots.length,
		coveredCount: cov.coveredCount,
		uncoveredCount: cov.uncoveredCount,
		coveredTokens: cov.coveredTokens,
		uncoveredTokens: cov.uncoveredTokens,
		running: isChatExtractionRunning(chatId),
		lastFoldedAt,
		lastError: extractionError(chatId),
	};
}
