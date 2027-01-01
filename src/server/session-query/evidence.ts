import type { SourceOrganizationStore } from "../../core/ports.ts";
import { projectSessionEvidence, type SessionGrepInput, type SessionMemory } from "../../core/session-evidence.ts";
import {
	matchesFolderFilter,
	readSourceOrganizationSafe,
	rootFolderIdOf,
	sourceFolderOf,
	type SourceOrganization,
} from "../../core/source-organization.ts";
import { readSavedChatsForEvidence } from "../../store/chats.ts";
import { sourceOrganizationStore } from "../../store/source-organization.ts";
import { runSessionGrep, runSessionSql, type SavedEvidence, type SessionSqlBatch, type SessionSqlSetup } from "./runtime.ts";

const MAX_SAVED_FILE_BYTES = 32 * 1024 * 1024;

// This projection, not the native storage schema or provider replay, is
// the SQL contract. Rows are loaded into a fresh in-memory database.
const inserts = (table: string, count: number) => `INSERT INTO ${table} VALUES (${Array<string>(count).fill("?").join(", ")})`;
const setup: SessionSqlSetup = {
	schema: `
		CREATE TABLE sessions (
			session_id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL,
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
			folder_id TEXT, folder_path TEXT, is_current INTEGER NOT NULL
		) STRICT, WITHOUT ROWID;
		CREATE TABLE events (
			session_id TEXT NOT NULL, message_index INTEGER NOT NULL, part_index INTEGER NOT NULL,
			message_id TEXT NOT NULL, at_ms INTEGER, kind TEXT NOT NULL,
			text TEXT, context TEXT, tool TEXT, call_id TEXT, node_id TEXT, question_type TEXT,
			pose_message_index INTEGER, pose_part_index INTEGER, options_json TEXT, choices_json TEXT,
			other_text TEXT, thinking TEXT, reading_thinking TEXT, correct INTEGER, dont_know INTEGER,
			dismissed INTEGER, confidence INTEGER, reveal_text TEXT, outcome TEXT, rung TEXT, miss_class TEXT,
			PRIMARY KEY (session_id, message_index, part_index)
		) STRICT, WITHOUT ROWID;
		CREATE TABLE side_messages (
			session_id TEXT NOT NULL, thread_id TEXT NOT NULL, message_index INTEGER NOT NULL,
			message_id TEXT NOT NULL, at_ms INTEGER, role TEXT NOT NULL, text TEXT NOT NULL,
			anchor_message_id TEXT, anchor_part_id TEXT, anchor_block_index INTEGER,
			PRIMARY KEY (session_id, thread_id, message_index)
		) STRICT, WITHOUT ROWID;
	`,
	inserts: { sessions: inserts("sessions", 8), events: inserts("events", 27), side_messages: inserts("side_messages", 10) },
};

export interface SessionMemoryOptions {
	currentChatId?: string;
	sourceOrganizationStore?: Pick<SourceOrganizationStore, "read">;
}

interface ResolvedSessionMemoryOptions {
	currentChatId?: string;
	sourceOrganizationStore: Pick<SourceOrganizationStore, "read">;
}

const flag = (value: boolean | undefined) => value === undefined ? null : Number(value);
const json = (value: unknown) => value === undefined ? null : JSON.stringify(value);
function asIso(value: string) {
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function matchingSourceIdsForFolder(org: SourceOrganization, filter: string): Set<string> {
	const matched = new Set<string>();
	for (const sourceId of Object.keys(org.placements)) {
		const { folderId, folderPath } = sourceFolderOf(org, sourceId);
		if (matchesFolderFilter(folderId, folderPath, filter)) matched.add(sourceId);
	}
	return matched;
}

function sameRootSourceIds(org: SourceOrganization, currentChatId: string): ReadonlySet<string> | undefined {
	const currentRoot = rootFolderIdOf(org, currentChatId);
	if (currentRoot === null) return undefined;
	const ids = new Set<string>([currentChatId]);
	for (const sourceId of Object.keys(org.placements)) {
		if (rootFolderIdOf(org, sourceId) === currentRoot) ids.add(sourceId);
	}
	return ids;
}

async function* savedEvidence(
	signal: AbortSignal,
	org: SourceOrganization,
	options?: Parameters<typeof readSavedChatsForEvidence>[2],
): AsyncGenerator<SavedEvidence | null> {
	for await (const record of readSavedChatsForEvidence(MAX_SAVED_FILE_BYTES, signal, options)) {
		if (!record) { yield null; continue; }
		const kind = record.kind === undefined ? "teach" : record.kind;
		const createdAt = asIso(record.createdAt);
		const updatedAt = asIso(record.updatedAt);
		if ((kind !== "teach" && kind !== "practice") || !createdAt || !updatedAt) { yield null; continue; }
		const evidence = projectSessionEvidence(record);
		if (!evidence) { yield null; continue; }
		const { folderId, folderPath } = sourceFolderOf(org, record.id);
		yield { id: record.id, title: record.title, kind, createdAt, updatedAt, folderId, folderPath, ...evidence };
	}
}

async function* sqlBatches(signal: AbortSignal, options: ResolvedSessionMemoryOptions): AsyncGenerator<SessionSqlBatch | null> {
	const org = readSourceOrganizationSafe(options.sourceOrganizationStore);
	for await (const evidence of savedEvidence(signal, org)) {
		if (!evidence) { yield null; continue; }
		const { id, title, kind, createdAt, updatedAt, folderId = null, folderPath = null } = evidence;
		const isCurrent = options.currentChatId !== undefined && id === options.currentChatId ? 1 : 0;
		yield {
			sessions: [[id, title, kind, createdAt, updatedAt, folderId, folderPath, isCurrent]],
			events: evidence.events.map(row => [
				id, row.messageIndex, row.partIndex, row.messageId, row.atMs, row.kind, row.text ?? null, row.context ?? null,
				row.tool ?? null, row.callId ?? null, row.nodeId ?? null, row.questionType ?? null,
				row.pose?.messageIndex ?? null, row.pose?.partIndex ?? null, json(row.options), json(row.choices),
				row.otherText ?? null, row.thinking ?? null, row.readingThinking ?? null, flag(row.correct), flag(row.dontKnow),
				flag(row.dismissed), row.confidence ?? null, row.revealText ?? null, row.outcome ?? null, row.rung ?? null, row.missClass ?? null,
			]),
			side_messages: evidence.sideMessages.map(row => [
				id, row.threadId, row.messageIndex, row.messageId, row.atMs, row.role, row.text,
				row.anchorMessageId ?? null, row.anchorPartId ?? null, row.anchorBlockIndex ?? null,
			]),
		};
	}
}

function querySavedSessionsWithOptions(sql: string, signal: AbortSignal | undefined, options: ResolvedSessionMemoryOptions) {
	return runSessionSql(setup, bounded => sqlBatches(bounded, options), sql, signal);
}

function grepSavedSessionsWithOptions(input: SessionGrepInput, signal: AbortSignal | undefined, options: ResolvedSessionMemoryOptions) {
	return runSessionGrep(bounded => {
		const org = readSourceOrganizationSafe(options.sourceOrganizationStore);
		let includeIds: ReadonlySet<string> | undefined;
		if (input.folder !== undefined) {
			const matched = matchingSourceIdsForFolder(org, input.folder);
			includeIds = input.session_id !== undefined
				? (matched.has(input.session_id) ? new Set([input.session_id]) : new Set())
				: matched;
		} else if (input.session_id !== undefined) {
			includeIds = new Set([input.session_id]);
		}
		const prioritizeIds = input.session_id === undefined && input.folder === undefined && options.currentChatId
			? sameRootSourceIds(org, options.currentChatId)
			: undefined;
		return savedEvidence(bounded, org, { sessionId: input.session_id, includeIds, prioritizeIds, ordered: true });
	}, input, signal);
}

export function createSessionMemory(options: SessionMemoryOptions = {}): SessionMemory {
	const resolved: ResolvedSessionMemoryOptions = {
		currentChatId: options.currentChatId,
		sourceOrganizationStore: options.sourceOrganizationStore ?? sourceOrganizationStore,
	};
	return {
		query: (sql, signal) => querySavedSessionsWithOptions(sql, signal, resolved),
		grep: (input, signal) => grepSavedSessionsWithOptions(input, signal, resolved),
	};
}

export function querySavedSessions(sql: string, signal?: AbortSignal) {
	return querySavedSessionsWithOptions(sql, signal, { sourceOrganizationStore });
}

export function grepSavedSessions(input: SessionGrepInput, signal?: AbortSignal) {
	return grepSavedSessionsWithOptions(input, signal, { sourceOrganizationStore });
}

export const savedSessionMemory: SessionMemory = { query: querySavedSessions, grep: grepSavedSessions };
