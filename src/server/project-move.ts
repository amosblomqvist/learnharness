/**
 * Moving a session to another project (POST /api/chats/:id/move).
 *
 * The old project loses the session's contributions; the new project
 * learns them again from the transcript. The choreography mirrors session
 * deletion (server/chats.ts):
 *
 *   1. GATES — a turn, a running background job or the session's own
 *      extraction refuses with 409 (they write the record or the old graph);
 *      the UI retries once the work drains.
 *   2. WIND-DOWN — the session's memory update and title call are cancelled
 *      and the memory update is awaited, so no late batch writes for the
 *      old project. The gates are checked again afterwards.
 *   3. THE SYNC BLOCK — no awaits: the session's traces leave the old
 *      project's graph as in "delete-nodes" deletion (propositions another
 *      source also supports stay; its coverage rows go, so it reads as
 *      uncovered), its placement leaves the old project's folders (it
 *      arrives at the new project's top level), and LAST the record takes
 *      the new projectId with both frozen snapshots re-stamped from the new
 *      project. A crash part-way leaves the session in the old project with
 *      its traces purged; moving again finishes the job.
 *   4. RE-EXTRACTION — a teaching session, while graph extraction is on,
 *      starts extracting into the new project's graph right away (the
 *      trigger's gates; practice and intake sessions are never extracted).
 *      A refusal (no model, no key) leaves it uncovered; the move stands.
 */

import { abortMemoryUpdate, memoryUpdateSettled } from "../agent/subagents/memory-worker.ts";
import { abortSessionTitle } from "../agent/subagents/session-title.ts";
import { abortAssistantCheck } from "../agent/subagents/assistant-checker.ts";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { projectIdOf } from "../core/contracts/projects.ts";
import { deleteSourcesTraces, type ChatDeletionStats } from "../core/graph-deletion.ts";
import { projectInstructionsSnapshot } from "../core/projects.ts";
import { extractionEnabled } from "../core/settings-resolution.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";
import { emit } from "../core/events.ts";
import { extractionFor } from "./chat-handler.ts";
import { runningWorkBlocker } from "./chats.ts";
import { graphRevision } from "./graph.ts";
import { restampMemorySnapshot } from "./project-memory.ts";
import { getProject } from "./projects.ts";
import { effectiveSettings, graphStoreFor, sourceOrganizationStoreFor, stores } from "./stores.ts";

/** How long the memory update may take to wind down before the caller gets
 *  a retryable 503 (an aborted run ends at its next model-call boundary). */
const WIND_DOWN_TIMEOUT_MS = 10_000;

export type ChatMoveOutcome =
	| { ok: false; status: 400; code: "bad_request"; error: string }
	| { ok: false; status: 404; code: "not_found" | "project_not_found"; error: string }
	| { ok: false; status: 409; code: "turn_in_flight" | "jobs_running" | "extraction_running"; error: string; jobIds: string[] }
	| { ok: false; status: 503; code: "memory_update_winding_down"; error: string }
	| {
			ok: true;
			/** False when the session already belonged to the project: nothing changed. */
			moved: boolean;
			from: string;
			to: string;
			/** What left the old project's graph. */
			stats: ChatDeletionStats;
			/** Whether a re-extraction into the new project started. */
			extractionStarted: boolean;
			/** The old project's graph revision after the purge. */
			graphRevision: number;
	  };

const NOTHING_REMOVED: ChatDeletionStats = { nodesRemoved: 0, chainsRemoved: 0, coverageRemoved: 0, checkpointsRemoved: 0 };

function busy(chatId: string): Extract<ChatMoveOutcome, { status: 409 }> | null {
	const blocker = runningWorkBlocker(chatId);
	if (blocker) return blocker;
	if (extractionStatuses().some((run) => run.chatId === chatId)) {
		return { ok: false, status: 409, code: "extraction_running", error: "The session's extraction is running — try again when it finishes", jobIds: [] };
	}
	return null;
}

export async function moveChatToProject(chatId: string, raw: unknown): Promise<ChatMoveOutcome> {
	const to = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as { projectId?: unknown }).projectId : undefined;
	if (typeof to !== "string" || to === "") return { ok: false, status: 400, code: "bad_request", error: "Body must be {projectId: string}" };
	const initial = stores.chatStore.getChat(chatId);
	if (!initial) return { ok: false, status: 404, code: "not_found", error: "No such session" };
	if (!getProject(to)) return { ok: false, status: 404, code: "project_not_found", error: "No such project" };
	if (projectIdOf(initial) === to) {
		return { ok: true, moved: false, from: to, to, stats: NOTHING_REMOVED, extractionStarted: false, graphRevision: graphRevision(to) };
	}
	const blocked = busy(chatId);
	if (blocked) return blocked;

	abortMemoryUpdate(chatId);
	abortSessionTitle(chatId);
	abortAssistantCheck(chatId);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const settled = await Promise.race([
		memoryUpdateSettled(chatId).then(() => true),
		new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), WIND_DOWN_TIMEOUT_MS); }),
	]);
	clearTimeout(timer);
	if (!settled) {
		return { ok: false, status: 503, code: "memory_update_winding_down", error: "The session's memory update is still winding down — try again in a moment" };
	}

	// THE SYNC BLOCK — no awaits below. Everything is read again: the
	// session, the target project and the gates may have changed during the
	// wind-down.
	const record = stores.chatStore.getChat(chatId);
	if (!record) return { ok: false, status: 404, code: "not_found", error: "No such session" };
	const project = getProject(to);
	if (!project) return { ok: false, status: 404, code: "project_not_found", error: "No such project" };
	const from = projectIdOf(record);
	if (from === to) {
		return { ok: true, moved: false, from: to, to, stats: NOTHING_REMOVED, extractionStarted: false, graphRevision: graphRevision(to) };
	}
	const lateBlocked = busy(chatId);
	if (lateBlocked) return lateBlocked;

	const stats = deleteSourcesTraces(graphStoreFor(from), new Set([chatId]), "delete-nodes");
	const organizationStore = sourceOrganizationStoreFor(from);
	const organization = organizationStore.read();
	if (Object.hasOwn(organization.placements, chatId)) {
		const { [chatId]: _placement, ...placements } = organization.placements;
		organizationStore.write({ ...organization, placements });
	}
	const now = new Date().toISOString();
	const moved = stores.chatStore.moveChat(chatId, {
		projectId: to,
		projectInstructions: projectInstructionsSnapshot(project, now),
		memorySnapshot: restampMemorySnapshot(record, to),
	});
	if (!moved) return { ok: false, status: 404, code: "not_found", error: "No such session" };
	emit("sources-changed", {});

	return { ok: true, moved: true, from, to, stats, extractionStarted: startReextraction(moved.kind, to, chatId), graphRevision: graphRevision(from) };
}

/** The turn trigger's gates (chat-handler): teaching sessions only, and only
 *  while graph extraction is on. Fire-and-forget; true when the run
 *  registered (it registers before its first await), false when it was not
 *  due or refused before any batch. */
function startReextraction(kind: string | undefined, projectId: string, chatId: string): boolean {
	if (kind === "practice" || kind === "intake" || !extractionEnabled(effectiveSettings().graph)) return false;
	void extractionFor(projectId).runExtraction(chatId).catch((err: unknown) => {
		if (err instanceof ModelsNotConfiguredError || err instanceof ProviderKeyMissingError) {
			console.info(`[chat ${chatId}] re-extraction after move skipped — ${err.message}`);
			return;
		}
		console.error(`[chat ${chatId}] re-extraction after move failed:`, err);
	});
	return extractionStatuses().some((run) => run.kind === "chat" && run.chatId === chatId && run.projectId === projectId);
}
