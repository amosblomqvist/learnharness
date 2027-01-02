import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";
import { CURRENT_CHAT_VERSION, type ChatRecord } from "../../core/contracts.ts";
import { projectSessionEvidence, type SessionGrepInput, type SessionGrepResult, type SessionMemory, type SessionQueryResult } from "../../core/session-evidence.ts";
import {
	runWithStandbyChild,
	type CorpusCacheEntry,
	type CorpusManifestEntry,
	type CorpusUpsert,
	type SavedEvidence,
	type SessionSqlBatch,
	type SessionSqlSetup,
	type StandbySessionContext,
} from "./runtime.ts";

const MAX_SAVED_FILE_BYTES = 32 * 1024 * 1024;
/** Windows NTFS coarse clock tick guard: always re-read files modified within 50 ms. */
const FRESH_MTIME_GUARD_NS = 50_000_000n;
const UPSERT_BATCH_SIZE = 16;

// This projection, not the native storage schema or provider replay, is
// the SQL contract. Rows are incrementally maintained in the warm standby
// child's in-memory database (never opening files inside the child).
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

function toSqlBatch(evidence: SavedEvidence): SessionSqlBatch {
	const { id, title, kind, createdAt, updatedAt } = evidence;
	return {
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

function toSavedEvidence(record: ChatRecord | null): SavedEvidence | null {
	if (!record) return null;
	const kind = record.kind === undefined ? "teach" : record.kind;
	const createdAt = asIso(record.createdAt);
	const updatedAt = asIso(record.updatedAt);
	if ((kind !== "teach" && kind !== "practice") || !createdAt || !updatedAt) return null;
	const evidence = projectSessionEvidence(record);
	return evidence && { id: record.id, title: record.title, kind, createdAt, updatedAt, ...evidence };
}

function statStamp(stat: fs.BigIntStats): string {
	return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

async function readEvidenceFileSafe(
	chatsDir: string,
	id: string,
	signal: AbortSignal,
): Promise<{ evidence: SavedEvidence | null; stamp: string | null; mtimeNs: bigint | null }> {
	const filePath = path.join(/* turbopackIgnore: true */ chatsDir, `${id}.json`);
	try {
		const file = await fs.promises.open(
			/* turbopackIgnore: true */ filePath,
			fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
		);
		try {
			const stat = await file.stat({ bigint: true });
			const stamp = statStamp(stat);
			if (!stat.isFile() || stat.size > BigInt(MAX_SAVED_FILE_BYTES)) return { evidence: null, stamp, mtimeNs: stat.mtimeNs };
			const size = Number(stat.size);
			const bytes = Buffer.allocUnsafe(size + 1);
			let length = 0;
			while (length < bytes.length) {
				signal.throwIfAborted();
				const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
				if (!bytesRead) break;
				length += bytesRead;
			}
			// Store writes normally rename. An in-place change in length is not
			// a complete observation and must not grow an unbounded allocation.
			if (length !== size) return { evidence: null, stamp: null, mtimeNs: null };
			signal.throwIfAborted();
			const record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length))) as ChatRecord | null;
			if (
				!record || record.id !== id || typeof record.title !== "string" || typeof record.createdAt !== "string" ||
				typeof record.updatedAt !== "string" || !Array.isArray(record.messages) ||
				(record.version !== undefined && (!Number.isInteger(record.version) || record.version < 1 || record.version > CURRENT_CHAT_VERSION))
			) {
				return { evidence: null, stamp, mtimeNs: stat.mtimeNs };
			}
			return { evidence: toSavedEvidence(record), stamp, mtimeNs: stat.mtimeNs };
		} finally {
			await file.close();
		}
	} catch {
		signal.throwIfAborted();
		return { evidence: null, stamp: null, mtimeNs: null };
	}
}

async function syncCorpus<Result>(
	ctx: StandbySessionContext<Result>,
	sessionId?: string,
): Promise<CorpusManifestEntry[]> {
	const { standby, bounded, stopped, crashed, exchange } = ctx;
	const chatsDir = PATHS.chats;
	const needsReset = !standby.corpusInitialized || standby.corpusDir !== chatsDir;
	if (needsReset) {
		standby.corpusDir = chatsDir;
		standby.corpusInitialized = false;
		standby.corpusCache.clear();
	}

	let entries: Array<{ id: string; isFile: boolean }> = [];
	try {
		bounded.throwIfAborted();
		let directory: fs.Dir | null = null;
		try {
			const info = await fs.promises.lstat(/* turbopackIgnore: true */ chatsDir);
			if (!info.isDirectory()) throw new Error("Saved sessions path is not a directory");
			directory = await fs.promises.opendir(/* turbopackIgnore: true */ chatsDir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		if (directory) {
			for await (const entry of directory) {
				bounded.throwIfAborted();
				if (!entry.name.endsWith(".json")) continue;
				const id = entry.name.slice(0, -5);
				if (sessionId === undefined || id === sessionId) {
					entries.push({ id, isFile: entry.isFile() });
				}
			}
		}
	} catch (error) {
		if (bounded.aborted) throw stopped();
		throw new Error("Could not load saved session evidence", { cause: error });
	}

	entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

	const seen = new Set<string>();
	const removedIds: string[] = [];
	const pendingUpserts: CorpusUpsert[] = [];
	const manifest: CorpusManifestEntry[] = [];
	const nowNs = BigInt(Date.now()) * 1_000_000n;

	let sentInitial = !needsReset;
	const flushSync = async (force: boolean) => {
		if (!force && pendingUpserts.length < UPSERT_BATCH_SIZE) return;
		const reset = !sentInitial;
		if (!reset && removedIds.length === 0 && pendingUpserts.length === 0) return;
		const reply = await exchange({
			type: "corpus_sync",
			reset,
			...(reset ? { setup } : {}),
			removedIds: removedIds.splice(0),
			upserts: pendingUpserts.splice(0),
		});
		if (reply.type !== "ready") throw crashed();
		sentInitial = true;
		standby.corpusInitialized = true;
	};

	try {
		for (const { id, isFile } of entries) {
			bounded.throwIfAborted();
			seen.add(id);
			const cached: CorpusCacheEntry | undefined = standby.corpusCache.get(id);

			if (!isFile || !/^[A-Za-z0-9_-]+$/.test(id)) {
				if (cached?.kind === "valid") removedIds.push(id);
				standby.corpusCache.delete(id);
				manifest.push({ id, kind: "skipped" });
				continue;
			}

			const filePath = path.join(/* turbopackIgnore: true */ chatsDir, `${id}.json`);
			let stat: fs.BigIntStats;
			try {
				stat = await fs.promises.lstat(/* turbopackIgnore: true */ filePath, { bigint: true });
			} catch {
				bounded.throwIfAborted();
				if (cached?.kind === "valid") removedIds.push(id);
				standby.corpusCache.delete(id);
				manifest.push({ id, kind: "skipped" });
				continue;
			}

			if (stat.isSymbolicLink() || !stat.isFile() || stat.size > BigInt(MAX_SAVED_FILE_BYTES)) {
				if (cached?.kind === "valid") removedIds.push(id);
				standby.corpusCache.delete(id);
				manifest.push({ id, kind: "skipped" });
				continue;
			}

			const stamp = statStamp(stat);
			const recentlyModified = nowNs - stat.mtimeNs < FRESH_MTIME_GUARD_NS;

			if (cached && !cached.unconfirmed && cached.stamp === stamp && !recentlyModified) {
				manifest.push({ id, kind: cached.kind });
				continue;
			}

			const { evidence, stamp: readStamp, mtimeNs: readMtimeNs } = await readEvidenceFileSafe(chatsDir, id, bounded);
			const unconfirmed = readMtimeNs === null ? true : nowNs - readMtimeNs < FRESH_MTIME_GUARD_NS;
			if (evidence) {
				pendingUpserts.push({ id, sqlBatch: toSqlBatch(evidence), evidence });
				if (readStamp) standby.corpusCache.set(id, { stamp: readStamp, kind: "valid", unconfirmed });
				else standby.corpusCache.delete(id);
				manifest.push({ id, kind: "valid" });
				await flushSync(false);
			} else {
				if (cached?.kind === "valid") removedIds.push(id);
				if (readStamp) standby.corpusCache.set(id, { stamp: readStamp, kind: "skipped", unconfirmed });
				else standby.corpusCache.delete(id);
				manifest.push({ id, kind: "skipped" });
			}
		}

		// Only prune missing files during a full scan (or the specifically requested session).
		if (sessionId === undefined) {
			for (const [id, entry] of [...standby.corpusCache.entries()]) {
				if (!seen.has(id)) {
					if (entry.kind === "valid") removedIds.push(id);
					standby.corpusCache.delete(id);
				}
			}
		} else if (!seen.has(sessionId)) {
			const entry = standby.corpusCache.get(sessionId);
			if (entry) {
				if (entry.kind === "valid") removedIds.push(sessionId);
				standby.corpusCache.delete(sessionId);
			}
		}

		await flushSync(true);
	} catch (error) {
		if (bounded.aborted) throw stopped();
		throw error;
	}

	return manifest;
}

export function querySavedSessions(sql: string, signal?: AbortSignal): Promise<SessionQueryResult> {
	return runWithStandbyChild<SessionQueryResult>("Session query", signal, undefined, async (ctx) => {
		const manifest = await syncCorpus(ctx);
		let sessions = 0;
		let skipped = 0;
		for (const entry of manifest) {
			if (entry.kind === "valid") sessions++;
			else skipped++;
		}
		const reply = await ctx.exchange({
			type: "corpus_sql",
			sql,
			coverage: { sessions, skipped, complete: skipped === 0 },
		});
		if (reply.type !== "result") throw ctx.crashed();
		return { result: reply.result, heapUsed: reply.heapUsed };
	});
}

export function grepSavedSessions(input: SessionGrepInput, signal?: AbortSignal): Promise<SessionGrepResult> {
	return runWithStandbyChild<SessionGrepResult>("Session search", signal, undefined, async (ctx) => {
		const manifest = await syncCorpus(ctx, input.session_id);
		const reply = await ctx.exchange({
			type: "corpus_grep",
			input,
			manifest,
		});
		if (reply.type !== "result") throw ctx.crashed();
		return { result: reply.result, heapUsed: reply.heapUsed };
	});
}

export const savedSessionMemory: SessionMemory = { query: querySavedSessions, grep: grepSavedSessions };
