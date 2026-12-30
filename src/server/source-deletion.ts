import { deleteSourcesTraces, type ChatDeleteMode } from "../core/graph-deletion.ts";
import { folderIsEmpty, type SourceDirectory } from "../core/source-organization.ts";
import { folderDeletionScope, type FolderDeletionScope } from "../core/session-folders.ts";
import { extractionStatuses, isChatExtractionRunning } from "../agent/subagents/extraction.ts";
import { stores } from "./stores.ts";
import { sourceDirectory } from "./source-organization.ts";
import {
	ChatDeletionError, deleteReservedChatRecord, deleteReservedChats, deletionIoFailure, deletionReport, type DeletionReport,
	markGraphDeletion, requireDeletionReservation, runningWorkBlocker,
} from "./chat-deletion.ts";
import { equalFolderDeletionScopes, FolderDeletionPendingError, protectFolderScope, requireFolderScopesUnchanged } from "./folder-deletion-scope.ts";
import { graphRevision } from "./graph.ts";
import { chatRecordTarget } from "./record-kinds.ts";
import { classifyChatSessionKind, sessionKindHost } from "./session-kinds.ts";
import { hasNoBoundRecord, isNativeSessionKind } from "../core/session-kinds.ts";
import { translateEn, type Translate } from "../core/i18n.ts";

export class SourceDeletionError extends Error {
	constructor(message: string, public status = 400, public code = "invalid_source_deletion", public report?: DeletionReport) { super(message); }
}
export interface SourceDeletionRequest { sourceIds: string[]; folderIds: string[]; deleteSessions: boolean }
export function parseSourceDeletion(raw: unknown, translate: Translate = translateEn): SourceDeletionRequest {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SourceDeletionError(translate("sourceDeletionErrors.invalidRequest"));
	const r = raw as Record<string, unknown>;
	const ids = (value: unknown) => {
		if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && id.length > 0)) throw new SourceDeletionError(translate("sourceDeletionErrors.idsMustBeArrays"));
		return [...new Set(value)] as string[];
	};
	if (typeof r.deleteSessions !== "boolean") throw new SourceDeletionError(translate("sourceDeletionErrors.deletionExplicit"));
	const result = { sourceIds: ids(r.sourceIds), folderIds: ids(r.folderIds), deleteSessions: r.deleteSessions };
	if (!result.sourceIds.length && !result.folderIds.length) throw new SourceDeletionError(translate("sourceDeletionErrors.selectAtLeastOne"));
	return result;
}

function sourceDeletionError(error: unknown, directory: SourceDirectory, translate: Translate = translateEn): never {
	if (error instanceof FolderDeletionPendingError) throw new SourceDeletionError(error.message, error.status, error.code);
	if (error instanceof ChatDeletionError) {
		const code = error.code;
		// The quote glyphs live INSIDE the catalog leaves (EN curly “…”, RU guillemets «…» per the DEL-1 ruling), so
		// composition stays byte-identical in EN and naturally localized in RU.
		const title = directory.sources.find(s => s.id === error.chatId)?.label ?? null;
		const name = title !== null ? translate("sourceDeletionErrors.titleQuoted", { title }) : translate("sourceDeletionErrors.untitledQuoted");
		const message = code === "turn_in_flight" ? translate("sourceDeletionErrors.turnInFlightNamed", { name })
			: code === "jobs_running" ? translate("sourceDeletionErrors.jobsRunningNamed", { name })
			: code === "extraction_winding_down" ? translate("sourceDeletionErrors.extractionWindingDownNamed", { name })
			: error.message;
		throw new SourceDeletionError(message, error.status, code, error.report);
	}
	throw error;
}

function withoutSelection(directory: SourceDirectory, request: SourceDeletionRequest, removed: ReadonlySet<string>): SourceDirectory {
	const state = structuredClone(directory.organization);
	state.placements = Object.fromEntries(Object.entries(state.placements).filter(([id]) => !removed.has(id)));
	const sources = directory.sources.filter(s => !removed.has(s.id));
	const remainingSources = new Set(sources.map(s => s.id));
	// Bottom-up fixed point: remove selected empty descendants and ancestors.
	let changed = true;
	while (changed) {
		changed = false;
		for (const id of request.folderIds) {
			if (state.folders.some(f => f.id === id) && folderIsEmpty(state, id, remainingSources)) {
				state.folders = state.folders.filter(f => f.id !== id);
				state.placements = Object.fromEntries(Object.entries(state.placements).filter(([, p]) => p.folderId !== id));
				changed = true;
			}
		}
	}
	return { organization: state, sources };
}

/** Graph Sources only removes the selected graph traces, even when requested
 * to delete the chats too. Preflight every selected binding before any effect. */
export async function deleteSources(raw: unknown, translate: Translate = translateEn): Promise<SourceDirectory & { graphRevision: number; report?: DeletionReport }> {
	const request = parseSourceDeletion(raw, translate);
	const selected = new Set(request.sourceIds);
	const initial = sourceDirectory.read();
	const selectedChats = (directory: SourceDirectory) => directory.sources.filter(s => selected.has(s.id) && s.kind === "chat");
	const chats = request.deleteSessions ? selectedChats(initial) : [];
	const ids = chats.map(s => s.id);
	try {
		const reservation = requireDeletionReservation(ids, translate);
		try {
			const extractionBusy = () => new SourceDeletionError(translate("sourceDeletionErrors.extractionRunning"), 409, "extraction_running");
			// Check live selected claims before a host wait. No cancellation:
			// an existing extraction continues once this refusal releases us.
			if (ids.some(isChatExtractionRunning)) throw extractionBusy();
			const needsHost = chats.some(s => s.hasRecord !== false && !isNativeSessionKind(s.chatKind));
			const host = needsHost ? await sessionKindHost() : null;
			const directory = needsHost ? sourceDirectory.read() : initial;
			const targets = directory.sources.filter(s => selected.has(s.id));
			if (request.deleteSessions && selectedChats(directory).some(s => !ids.includes(s.id))) {
				throw new SourceDeletionError(translate("sourceDeletionErrors.selectedSessionsChanged"), 409, "source_scope_changed");
			}
			if (targets.length && (extractionStatuses().length || (needsHost && ids.some(isChatExtractionRunning)))) throw extractionBusy();
			const saved = ids.map(id => {
				const chat = stores.chatStore.getChat(id);
				if (!chat) throw new SourceDeletionError(translate("sourceDeletionErrors.sessionNoLongerExists"), 404, "not_found");
				if (!isNativeSessionKind(chat.kind) && !hasNoBoundRecord(chat)) {
					const target = chatRecordTarget(chat, classifyChatSessionKind(chat, host), host);
					if (target.status === "unavailable" || ((target.status === "graph" || target.status === "plugin") && target.isCurrent?.(chat) === false)) {
						throw new SourceDeletionError(translate("sourceDeletionErrors.recordBindingUnavailable"), 409, "record-kind-unavailable");
					}
				}
				const blocker = runningWorkBlocker(id, translate);
				if (blocker) throw blocker;
				return chat;
			});
			const removed = new Set(request.sourceIds.filter(id => !directory.sources.some(s => s.id === id)));
			for (const entry of targets) if (entry.kind !== "chat" || request.deleteSessions) removed.add(entry.id);
			const proposed = withoutSelection(directory, request, removed);
			requireFolderScopesUnchanged(proposed);
			const report = deletionReport(ids);
			try {
				// No-record chats are hidden in Graph Sources, but a stale or
				// crafted selection may still name one. Delete only bookkeeping
				// for a no-record chat that is actually being unlinked.
				const preserveIds = new Set(targets.filter(source => source.hasRecord === false).map(source => source.id));
				for (const chat of saved) if (hasNoBoundRecord(chat)) preserveIds.add(chat.id);
				const traceIds = new Set(targets.filter(source => request.deleteSessions || !preserveIds.has(source.id)).map(source => source.id));
				markGraphDeletion(report, () => {
					deleteSourcesTraces(stores, traceIds, "purge", preserveIds);
					stores.graphStore.deleteSources(new Set(targets.filter(s => s.kind === "notes").map(s => s.id)));
				});
				for (const [i, chat] of saved.entries()) deleteReservedChatRecord(chat, reservation, report.chats[i]!, translate);
				if (JSON.stringify(proposed.organization) !== JSON.stringify(directory.organization)) stores.sourceOrganizationStore.write(proposed.organization);
				return { ...sourceDirectory.read(), graphRevision: graphRevision(), ...(request.deleteSessions ? { report } : {}) };
			} catch (error) { throw request.deleteSessions ? deletionIoFailure(error, report, translate) : error; }
		} finally { reservation.release(); }
	} catch (error) { return sourceDeletionError(error, initial, translate); }
}

function parseFolderDeletionScope(raw: unknown, translate: Translate = translateEn): FolderDeletionScope {
	const invalid = () => new SourceDeletionError(translate("sourceDeletionErrors.scopeRequired"), 400, "bad_folder_scope");
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid();
	const r = raw as Record<string, unknown>;
	const ids = (value: unknown): string[] => {
		if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && id.length > 0)) throw invalid();
		return [...value].sort();
	};
	if (r.parentId !== null && (typeof r.parentId !== "string" || !r.parentId)) throw invalid();
	return { parentId: r.parentId, folderIds: ids(r.folderIds), chatIds: ids(r.chatIds), noteIds: ids(r.noteIds) };
}

function requireFolderDeletionScope(directory: SourceDirectory, folderId: string, expected: FolderDeletionScope, translate: Translate = translateEn) {
	const actual = folderDeletionScope(directory, folderId);
	if (!actual) throw new SourceDeletionError(translate("sourceDeletionErrors.folderNotFound"), 404, "not_found");
	if (!equalFolderDeletionScopes(actual, expected)) {
		throw new SourceDeletionError(translate("sourceDeletionErrors.folderScopeChanged"), 409, "folder_scope_changed");
	}
	return actual;
}

function withoutTree(directory: SourceDirectory, scope: FolderDeletionScope): SourceDirectory {
	const state = structuredClone(directory.organization);
	const folderIds = new Set(scope.folderIds);
	const chatIds = new Set(scope.chatIds);
	state.folders = state.folders.filter(f => !folderIds.has(f.id));
	state.placements = Object.fromEntries(Object.entries(state.placements).flatMap(([id, placement]) => {
		if (chatIds.has(id)) return [];
		if (placement.folderId !== null && folderIds.has(placement.folderId)) return [[id, { ...placement, folderId: scope.parentId }]];
		return [[id, placement]];
	}));
	return { organization: state, sources: directory.sources.filter(source => !chatIds.has(source.id)) };
}

/** The reviewed tree is optimistic through wind-down, just like native-only
 * deletion. Only an async destructive window must exclude scope changes. */
export async function deleteFolderWithSessions(folderId: string, mode: ChatDeleteMode, rawScope: unknown, translate: Translate = translateEn): Promise<SourceDirectory & { graphRevision: number; deletedChatIds: string[]; report: DeletionReport }> {
	if (mode !== "preserve" && mode !== "purge") throw new SourceDeletionError('mode must be "preserve" or "purge"', 400, "bad_mode");
	const expected = parseFolderDeletionScope(rawScope, translate);
	const initial = sourceDirectory.read();
	const before = requireFolderDeletionScope(initial, folderId, expected, translate);
	try {
		return await deleteReservedChats(before.chatIds, mode, pluginPurge => {
			const directory = sourceDirectory.read();
			const scope = requireFolderDeletionScope(directory, folderId, expected, translate);
			requireFolderScopesUnchanged(withoutTree(directory, scope));
			return pluginPurge ? protectFolderScope(folderId, scope) : undefined;
		}, (plans, reservation, report) => {
			// Reload the state to preserve unrelated moves/renames during hooks.
			const next = withoutTree(sourceDirectory.read(), expected);
			const preserveIds = new Set(plans.filter(({ chat }) => hasNoBoundRecord(chat)).map(({ chat }) => chat.id));
			markGraphDeletion(report, () => deleteSourcesTraces(stores, new Set(expected.chatIds), mode, preserveIds));
			for (const { chat, entry } of plans) deleteReservedChatRecord(chat, reservation, entry, translate);
			stores.sourceOrganizationStore.write(next.organization);
			return { ...sourceDirectory.read(), graphRevision: graphRevision(), deletedChatIds: expected.chatIds, report };
		}, translate);
	} catch (error) {
		// Preserve the native folder purge refusal when the directory still
		// lists the reviewed source but its record cannot be fetched safely.
		if (mode === "purge" && error instanceof ChatDeletionError && error.code === "not_found" &&
			initial.sources.filter(source => source.kind === "chat" && expected.chatIds.includes(source.id)).every(source =>
				source.kind === "chat" && isNativeSessionKind(source.chatKind))) {
			requireFolderDeletionScope(sourceDirectory.read(), folderId, expected, translate);
			throw new SourceDeletionError(translate("sourceDeletionErrors.nativeSessionUnreadable"), 409, "purge-unsupported");
		}
		return sourceDeletionError(error, initial, translate);
	}
}
