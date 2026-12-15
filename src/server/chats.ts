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
import { PATHS } from "../../config.ts";
import { prepareSessionNoteCleanup, sessionNoteCleanupWarning, type SessionNoteCleanup } from "../store/session-notes-cleanup.ts";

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
	| { ok: false; status: 409; code: "turn_in_flight" | "jobs_running"; error: string; jobIds: string[] }
	| { ok: false; status: 503; code: "extraction_winding_down"; error: string }
	| { ok: false; status: 500; code: "session_delete_failed"; error: string }
	| {
			ok: true;
			mode: ChatDeleteMode;
			stats: ChatDeletionStats;
			jobsRemoved: number;
			graphRevision: number;
			notesCleanupWarning?: string;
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
 *      record before its notes (a crash before the chat unlink leaves a
 *      deletable chat with a purged graph, never a deleted chat with live
 *      traces). The pipeline's per-batch liveness guard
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

export async function deleteChatSession(chatId: string, mode: ChatDeleteMode): Promise<ChatDeleteOutcome> {
	let saved = /^[A-Za-z0-9_-]+$/.test(chatId) ? stores.chatStore.getChat(chatId) : null;
	if (saved?.id !== chatId) return { ok: false, status: 404, code: "not_found", error: "No such session" };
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
		saved = stores.chatStore.getChat(chatId);
		if (saved?.id !== chatId) return { ok: false, status: 404, code: "not_found", error: "No such session" };
	}

	// A result wake or a worker may have started during extraction wind-down.
	// Recheck immediately before the synchronous purge, with no await gap.
	const lateBlocker = runningWorkBlocker(chatId);
	if (lateBlocker) return lateBlocker;

	return finishChatDeletion(saved, mode);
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
export function deleteIdleChatRecord(chatId: string): Extract<ChatDeleteOutcome, { ok: false }> | { ok: true; noteCleanup?: SessionNoteCleanup } {
	const saved = stores.chatStore.getChat(chatId);
	if (saved?.id !== chatId) return { ok: false, status: 404, code: "not_found", error: "No such session" };
	const blocker = runningWorkBlocker(chatId);
	if (blocker) return blocker;
	if (extractionStatuses().some((run) => run.chatId === chatId)) return { ok: false, status: 503, code: "extraction_winding_down", error: "The session's extraction is still winding down — try again in a moment" };
	const result = finishChatRecordDeletion(saved);
	// Preserve source/folder placement if the saved record wasn't removed.
	if (!result) throw new Error("Could not remove the selected session record.");
	return { ok: true, noteCleanup: result.noteCleanup };
}

type SavedLesson = NonNullable<ReturnType<typeof getChat>>;

function finishChatDeletion(saved: SavedLesson, mode: ChatDeleteMode): ChatDeleteOutcome {
	// THE SYNC BLOCK — no awaits below (see the doc comment). Order:
	// ledgers → jobs → the chat record → its exact Session Notes file.
	const stats = deleteChatTraces(stores.graphStore, saved.id, mode);
	const result = finishChatRecordDeletion(saved);
	if (!result) return { ok: false, status: 500, code: "session_delete_failed", error: "Could not remove the session. Its Session Notes were kept. The graph or background jobs may already have changed." };
	return { ok: true, mode, stats, jobsRemoved: result.jobsRemoved, graphRevision: graphRevision(),
		notesCleanupWarning: sessionNoteCleanupWarning(result.noteCleanup ? [result.noteCleanup] : []) };
}

function finishChatRecordDeletion({ id: chatId, kind }: SavedLesson) {
	// Only sessions supported by the native Notes backend own a note.
	const removeNote = kind === undefined || kind === "practice" || (kind as string) === "teach"
		? prepareSessionNoteCleanup(PATHS, chatId) : undefined;
	const jobsRemoved = stores.jobStore.deleteJobsForChat(chatId);
	if (!stores.chatStore.deleteChat(chatId)) return null;
	const noteCleanup = removeNote?.();
	// Retire only our local runtime/cache. The native CLI history belongs
	// to the user's account and is never deleted with a LearnHarness chat.
	void closeLiveAcpSession(chatId);
	discardChatDeliveries(chatId);
	clearTurnFailure(chatId);
	clearExtractionError(chatId);
	sideChats.stopAll(chatId); // a running side answer has nowhere left to land
	return { jobsRemoved, noteCleanup };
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
