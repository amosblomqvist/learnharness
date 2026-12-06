import { deleteSourcesTraces, type ChatDeleteMode } from "../core/graph-deletion.ts";
import { folderIsEmpty, type SourceDirectory } from "../core/source-organization.ts";
import { folderDeletionScope, type FolderDeletionScope } from "../core/session-folders.ts";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { stores } from "./stores.ts";
import { sourceDirectory } from "./source-organization.ts";
import { deleteIdleChatRecord, deletionBlocker, runningWorkBlocker, settleChatsForDeletion } from "./chats.ts";
import { graphRevision } from "./graph.ts";
import { resolveChatRecord, type ChatRecordTarget } from "./record-kinds.ts";
import { runRecordHook, withRecordLock } from "./record-lock.ts";

export class SourceDeletionError extends Error {
	constructor(message: string, public status = 400, public code = "invalid_source_deletion") { super(message); }
}
export interface SourceDeletionRequest { sourceIds: string[]; folderIds: string[]; deleteSessions: boolean }
export function parseSourceDeletion(raw: unknown): SourceDeletionRequest {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SourceDeletionError("Invalid source deletion request.");
	const r = raw as Record<string, unknown>;
	const ids = (value: unknown) => {
		if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && id.length > 0)) throw new SourceDeletionError("Source and folder IDs must be arrays of non-empty strings.");
		return [...new Set(value)] as string[];
	};
	if (typeof r.deleteSessions !== "boolean") throw new SourceDeletionError("Session deletion must be explicitly selected or declined.");
	const result = { sourceIds: ids(r.sourceIds), folderIds: ids(r.folderIds), deleteSessions: r.deleteSessions };
	if (!result.sourceIds.length && !result.folderIds.length) throw new SourceDeletionError("Select at least one source or folder.");
	return result;
}

/** A single synchronous deletion stretch, after the same global extraction
 * refusal as the old chains-view deletion. No imports or turns are cancelled.
 * Missing entries are harmless on retry after a partially completed I/O failure. */
export function deleteSources(raw: unknown): SourceDirectory & { graphRevision: number } {
	const request = parseSourceDeletion(raw);
	const directory = sourceDirectory.read(); // validate organization before any destructive write
	const targets = directory.sources.filter((s) => request.sourceIds.includes(s.id));
	if (targets.length && extractionStatuses().length) throw new SourceDeletionError("An extraction is running — try again when the activity dock drains.", 409, "extraction_running");
	if (request.deleteSessions) for (const entry of targets) if (entry.kind === "chat") {
		const blocker = runningWorkBlocker(entry.id);
		if (blocker) throw new SourceDeletionError(blocker.error, blocker.status, blocker.code);
	}
	// Clear the whole selected batch in one graph rewrite. Kept chats lose
	// coverage/checkpoints too, so their unchanged messages can be re-extracted.
	deleteSourcesTraces(stores, new Set(targets.map((s) => s.id)), "purge");
	stores.graphStore.deleteSources(new Set(targets.filter((s) => s.kind === "notes").map((s) => s.id)));
	const removed = new Set(request.sourceIds.filter((id) => !directory.sources.some((s) => s.id === id)));
	for (const entry of targets) {
		if (entry.kind === "chat" && request.deleteSessions) {
			const outcome = deleteIdleChatRecord(entry.id);
			if (!outcome.ok) throw new SourceDeletionError(outcome.error, outcome.status, outcome.code);
			removed.add(entry.id);
		} else if (entry.kind !== "chat") removed.add(entry.id);
	}
	const state = structuredClone(directory.organization);
	state.placements = Object.fromEntries(Object.entries(state.placements).filter(([id]) => !removed.has(id)));
	const remainingSources = new Set(sourceDirectory.read().sources.map((s) => s.id));
	// Bottom-up fixed point: remove selected empty descendants, then their
	// emptied ancestors. Kept conversations and unselected entries block removal.
	let changed = true;
	while (changed) {
		changed = false;
		for (const id of request.folderIds) {
			if (state.folders.some((f) => f.id === id) && folderIsEmpty(state, id, remainingSources)) {
				state.folders = state.folders.filter((f) => f.id !== id);
				state.placements = Object.fromEntries(Object.entries(state.placements).filter(([, p]) => p.folderId !== id));
				changed = true;
			}
		}
	}
	if (JSON.stringify(state) !== JSON.stringify(directory.organization)) stores.sourceOrganizationStore.write(state);
	return { ...sourceDirectory.read(), graphRevision: graphRevision() };
}

function parseFolderDeletionScope(raw: unknown): FolderDeletionScope {
	const invalid = () => new SourceDeletionError("A folder deletion must include the reviewed scope.", 400, "bad_folder_scope");
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
	const r = raw as Record<string, unknown>;
	const ids = (value: unknown): string[] => {
		if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && id.length > 0)) throw invalid();
		return [...value].sort();
	};
	if (r.parentId !== null && (typeof r.parentId !== "string" || !r.parentId)) throw invalid();
	return { parentId: r.parentId, folderIds: ids(r.folderIds), chatIds: ids(r.chatIds), noteIds: ids(r.noteIds) };
}

function requireFolderDeletionScope(directory: SourceDirectory, folderId: string, expected: FolderDeletionScope) {
	const actual = folderDeletionScope(directory, folderId);
	if (!actual) throw new SourceDeletionError("This folder no longer exists.", 404, "not_found");
	const equalIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
	if (actual.parentId !== expected.parentId || !equalIds(actual.folderIds, expected.folderIds)
		|| !equalIds(actual.chatIds, expected.chatIds) || !equalIds(actual.noteIds, expected.noteIds)) {
		throw new SourceDeletionError("The folder changed. Nothing was deleted. Open Delete again to review its current contents.", 409, "folder_scope_changed");
	}
	return actual;
}

function blockedIn(title: string | null, code: string, error: string): SourceDeletionError {
	const name = `“${title ?? "Untitled"}”`;
	const message = code === "turn_in_flight" ? `A turn is running in ${name} — try again when it finishes`
		: code === "jobs_running" ? `Background jobs are still running in ${name} — try again when they finish`
		: code === "extraction_winding_down" ? `The extraction of ${name} is still winding down — try again in a moment`
		: error;
	return new SourceDeletionError(message, code === "extraction_winding_down" ? 503 : 409, code);
}

type PluginPurgeTarget = Extract<ChatRecordTarget, { status: "plugin" }>;

/** Purge asked for a folder: all or nothing, as for one session. Every
 *  session's record must be the graph or an available plugin record that
 *  declares purge; sessions with no record (practice) never block. Any
 *  other record refuses with 409 before anything is touched. */
async function folderPurgeTargets(directory: SourceDirectory, chatIds: readonly string[]): Promise<Array<{ chatId: string; title: string | null; record: PluginPurgeTarget }>> {
	const labels = new Map(directory.sources.map((source) => [source.id, source.label]));
	const targets: Array<{ chatId: string; title: string | null; record: PluginPurgeTarget }> = [];
	for (const chatId of chatIds) {
		const chat = stores.chatStore.getChat(chatId);
		if (!chat) continue; // the scope re-check reports a vanished session
		const record = await resolveChatRecord(chat.kind);
		const name = `“${labels.get(chatId) ?? "Untitled"}”`;
		if (record.status === "unavailable") {
			throw new SourceDeletionError(`The record of ${name} belongs to a plugin that is disabled or not installed — delete the folder without removing its traces, or enable the plugin first`, 409, "record-kind-unavailable");
		}
		if (record.status !== "plugin") continue;
		if (!record.definition.purge) throw new SourceDeletionError(`${record.label} cannot remove the traces of ${name}`, 409, "purge-unsupported");
		targets.push({ chatId, title: labels.get(chatId) ?? null, record });
	}
	return targets;
}

/** Holds every distinct record kind's lock (in id order, one at a time —
 *  nothing else holds two) around `body`, like the single-session delete
 *  holds its record's lock around the purge and the deletion. */
async function withRecordLocks<T>(records: readonly PluginPurgeTarget[], body: () => Promise<T>): Promise<T> {
	const byKind = new Map<string, PluginPurgeTarget>();
	for (const record of records) if (!byKind.has(record.recordKindId)) byKind.set(record.recordKindId, record);
	const kinds = [...byKind.values()].sort((a, b) => a.recordKindId.localeCompare(b.recordKindId));
	const enter = (index: number): Promise<T> => {
		const record = kinds[index];
		return record ? withRecordLock(record.recordKindId, record.signal, () => enter(index + 1)) : body();
	};
	return enter(0);
}

/**
 * The sidebar's folder Delete (owner, 2026-11-18): the folder, every
 * subfolder, and every session inside (practice included) go; imported
 * notes and other non-session placements inside move out to the deleted
 * folder's parent (top level for a top-level folder), keeping their graph
 * contribution. `mode` is the session dialog's choice, applied to every
 * session: preserve keeps their graph contributions, purge
 * removes their traces. The single-session choreography, batched: gates
 * (409, nothing touched) → the sessions' extraction runs cancelled and
 * awaited (503 on timeout) → the plugin records' purges → one synchronous
 * block (one ledger rewrite, the session records, then the organization).
 * Chains' source deletion is unchanged.
 *
 * Plugin records: a purge is all or nothing. If any session's record is
 * unavailable or declares no purge, the request is refused (409) before
 * anything is touched. Otherwise every plugin-record session's purge runs
 * first, under its record's lock, and the sync block runs while those
 * locks are still held. If a purge fails (500 purge_failed), nothing of
 * the host's is deleted: the folder, every session, the graph traces and
 * the coverage rows stay. Sessions whose purge already finished have lost
 * their plugin record data; purge is idempotent, so a retry finishes the
 * deletion.
 */
export async function deleteFolderWithSessions(folderId: string, mode: ChatDeleteMode, rawScope: unknown): Promise<SourceDirectory & { graphRevision: number; deletedChatIds: string[] }> {
	if (mode !== "preserve" && mode !== "purge") throw new SourceDeletionError('mode must be "preserve" or "purge"', 400, "bad_mode");
	const expected = parseFolderDeletionScope(rawScope);
	const initial = sourceDirectory.read();
	const before = requireFolderDeletionScope(initial, folderId, expected);
	// Only a requested purge resolves the plugin records. Plain deletion can
	// still run with a plugin unavailable.
	const purges = mode === "purge" ? await folderPurgeTargets(initial, before.chatIds) : [];
	const settled = await settleChatsForDeletion(before.chatIds);
	if (settled) {
		const title = initial.sources.find((c) => c.id === settled.chatId)?.label ?? null;
		throw blockedIn(title, settled.failure.code, settled.failure.error);
	}
	if (!purges.length) return finishFolderDeletion(folderId, mode, expected);

	let hooksCompleted = false;
	let current = purges[0]!;
	try {
		return await withRecordLocks(purges.map((target) => target.record), async () => {
			// Other chats' extracts may have kept these purges queued. Check
			// again after admission, as the single-session delete does.
			const directory = sourceDirectory.read();
			const targets = requireFolderDeletionScope(directory, folderId, expected);
			const labels = new Map(directory.sources.map((source) => [source.id, source.label]));
			for (const id of targets.chatIds) {
				const blocker = deletionBlocker(id);
				if (blocker) throw blockedIn(labels.get(id) ?? null, blocker.code, blocker.error);
			}
			for (const target of purges) {
				current = target;
				const { record } = target;
				const purge = record.definition.purge!;
				record.requireActive();
				await runRecordHook(() => purge(target.chatId, record.signal));
				record.signal.throwIfAborted();
				record.requireActive();
			}
			hooksCompleted = true;
			return finishFolderDeletion(folderId, mode, expected);
		});
	} catch (error) {
		if (hooksCompleted || error instanceof SourceDeletionError) throw error; // Don't misreport a host deletion failure as a purge failure.
		console.error(`[folder ${folderId}] ${current.record.recordKindId} purge of ${current.chatId} failed:`, error);
		throw new SourceDeletionError(`${current.record.label} could not remove the traces of “${current.title ?? "Untitled"}” — the folder was kept; try again`, 500, "purge_failed");
	}
}

/** THE SYNC BLOCK — no awaits. Re-read: the folder's contents may have
 *  changed during the wind-down or the purges; every target is checked
 *  before any write, so a refusal still touches nothing. */
function finishFolderDeletion(folderId: string, mode: ChatDeleteMode, expected: FolderDeletionScope): SourceDirectory & { graphRevision: number; deletedChatIds: string[] } {
	const directory = sourceDirectory.read();
	const targets = requireFolderDeletionScope(directory, folderId, expected);
	const running = new Set(extractionStatuses().map((run) => run.chatId));
	const labels = new Map(directory.sources.map((source) => [source.id, source.label]));
	for (const id of targets.chatIds) {
		const title = labels.get(id) ?? null;
		const blocker = runningWorkBlocker(id);
		if (blocker) throw blockedIn(title, blocker.code, blocker.error);
		if (running.has(id)) throw blockedIn(title, "extraction_winding_down", "");
	}
	const chatIds = new Set(targets.chatIds);
	deleteSourcesTraces(stores, chatIds, mode);
	for (const id of chatIds) {
		const outcome = deleteIdleChatRecord(id);
		if (!outcome.ok) throw new SourceDeletionError(outcome.error, outcome.status, outcome.code);
	}
	const state = structuredClone(directory.organization);
	const folderIds = new Set(targets.folderIds);
	const parentId = targets.parentId;
	state.folders = state.folders.filter((f) => !folderIds.has(f.id));
	state.placements = Object.fromEntries(Object.entries(state.placements).flatMap(([id, placement]) => {
		if (chatIds.has(id)) return [];
		if (placement.folderId !== null && folderIds.has(placement.folderId)) return [[id, { ...placement, folderId: parentId }]];
		return [[id, placement]];
	}));
	stores.sourceOrganizationStore.write(state);
	return { ...sourceDirectory.read(), graphRevision: graphRevision(), deletedChatIds: [...chatIds] };
}
