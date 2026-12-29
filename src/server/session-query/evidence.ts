import { projectSessionEvidence, type SessionGrepInput, type SessionMemory } from "../../core/session-evidence.ts";
import { readSavedChatsForEvidence } from "../../store/chats.ts";
import { runSessionGrep, runSessionSql, type SavedEvidence, type SessionSqlBatch, type SessionSqlSetup } from "./runtime.ts";

const MAX_SAVED_FILE_BYTES = 32 * 1024 * 1024;

// This projection, not the native storage schema or provider replay, is
// the SQL contract. Rows are loaded into a fresh in-memory database.
const inserts = (table: string, count: number) => `INSERT INTO ${table} VALUES (${Array<string>(count).fill("?").join(", ")})`;
const setup: SessionSqlSetup = {
	schema: `
		CREATE TABLE sessions (
			session_id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL,
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL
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
	inserts: { sessions: inserts("sessions", 5), events: inserts("events", 27), side_messages: inserts("side_messages", 10) },
};

const flag = (value: boolean | undefined) => value === undefined ? null : Number(value);
const json = (value: unknown) => value === undefined ? null : JSON.stringify(value);
function asIso(value: string) {
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

async function* savedEvidence(
	signal: AbortSignal,
	options?: Parameters<typeof readSavedChatsForEvidence>[2],
): AsyncGenerator<SavedEvidence | null> {
	for await (const record of readSavedChatsForEvidence(MAX_SAVED_FILE_BYTES, signal, options)) {
		if (!record) { yield null; continue; }
		const kind = record.kind === undefined ? "teach" : record.kind;
		const createdAt = asIso(record.createdAt);
		const updatedAt = asIso(record.updatedAt);
		if ((kind !== "teach" && kind !== "practice") || !createdAt || !updatedAt) { yield null; continue; }
		const evidence = projectSessionEvidence(record);
		yield evidence && { id: record.id, title: record.title, kind, createdAt, updatedAt, ...evidence };
	}
}

async function* sqlBatches(signal: AbortSignal): AsyncGenerator<SessionSqlBatch | null> {
	for await (const evidence of savedEvidence(signal)) {
		if (!evidence) { yield null; continue; }
		const { id, title, kind, createdAt, updatedAt } = evidence;
		yield {
			sessions: [[id, title, kind, createdAt, updatedAt]],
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

export function querySavedSessions(sql: string, signal?: AbortSignal) {
	return runSessionSql(setup, sqlBatches, sql, signal);
}

export function grepSavedSessions(input: SessionGrepInput, signal?: AbortSignal) {
	return runSessionGrep(bounded => savedEvidence(bounded, { sessionId: input.session_id, ordered: true }), input, signal);
}

export const savedSessionMemory: SessionMemory = { query: querySavedSessions, grep: grepSavedSessions };
