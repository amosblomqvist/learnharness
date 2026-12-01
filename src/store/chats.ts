/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (ChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { mergeLearningEvents } from "../core/learning-history.ts";
import { serializeChat } from "./chat-json.ts";
import { emit } from "../core/events.ts";
import type { ChatStore } from "../core/ports.ts";
import type { ChatRecord, ChatSettings, ChatSummary, ExtractionRunUsage, ImageSnapshot, PlanTree, SideChatThread, TurnUsage } from "../core/contracts.ts";
import { cleanName, CURRENT_CHAT_VERSION } from "../core/contracts.ts";
import { READABLE_CHAT_VERSION } from "../core/fork-config.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import { estimatedLessonSpans } from "../core/lesson-time.ts";
import { studyDuration, type StudySpan } from "../core/study-activity.ts";
import { deleteStudySpans, readStudyActivity } from "./study-activity.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { CHAT_ORGANIZATION_FILE, createChatOrganizationStore, withOrganization } from "./chat-organization.ts"; // FORK: pin/archive/project live outside the record

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

/** THE SILENCE LAW (push S6, 2026-10-02): chats-changed announces ONLY
 *  list-SHAPE mutations — createChat, renameChat, deleteChat (below,
 *  each emits post-write). The content writers (saveMessages,
 *  appendTurnUsage, appendExtractionUsage, saveSettings, saveTree) are
 *  DELIBERATELY SILENT: saveMessages fires per turn-persist and would
 *  spam the bus, and every list-visible change it causes (title, order,
 *  phase, busy, pendingQuestion) is already announced by turn-started /
 *  turn-settled, which the sidebar refetches on. Silence here is law,
 *  not oversight. */
function createChat(title: string, kind?: "practice"): ChatRecord {
	const now = new Date().toISOString();
	const record: ChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: cleanName(title) || "Untitled session",
		createdAt: now,
		updatedAt: now,
		messages: [],
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind === "practice" ? { kind: "practice" as const } : {}),
	};
	fs.mkdirSync(PATHS.chats, { recursive: true });
	writeChat(record);
	emit("chats-changed", {});
	return { ...record, version: CURRENT_CHAT_VERSION }; // the in-memory twin of what landed on disk
}

/** THE WRITE CHOKE POINT (schema-versioning wave, owner 2026-10-10): every
 *  record persist goes through here and carries the CURRENT version stamp —
 *  lazy migration means existing files only get stamped on their next write.
 *  A future-version guard lives on the read side (getChat). The record
 *  cache keeps what was written, so the next read does not parse it. */
function writeChat(record: ChatRecord): void {
	const file = chatFile(record.id);
	const stamped = { ...withOrganization(record, organization.entry(record.id)), version: CURRENT_CHAT_VERSION }; // FORK: the record keeps current flags for older builds
	const previous = recordCache.get(record.id)?.record;
	// FORK: a cached chat with big (image) messages reuses their bytes; the file's bytes are the same (store/chat-json.ts).
	const reused = previous ? serializeChat(stamped) : undefined;
	const json = reused ? "" : JSON.stringify(stamped, null, "\t");
	forgetRecord(record.id);
	writeFileAtomicSync(file, reused?.bytes ?? json, { allowInPlaceFallback: true });
	let stat: fs.Stats;
	try {
		stat = fs.statSync(file);
	} catch {
		return; // the next getChat reads the file
	}
	if (stat.size > RECORD_CACHE_BYTES) return;
	const written = writtenRecord(stamped, json, previous);
	rememberRecord(record.id, signatureOf(stat), stat.size, written);
	reused?.keep(written.messages);
}

/** What a fresh parse of the file writeChat just wrote returns, without
 *  parsing it: values the previous cached record already holds are cache-
 *  owned and reused as they are; every other value goes through JSON, so
 *  the cache shares nothing the caller still holds and keeps nothing JSON
 *  drops or transforms (undefined, Dates). */
function writtenRecord(stamped: ChatRecord, json: string, previous: ChatRecord | undefined): ChatRecord {
	if (!previous) return JSON.parse(json) as ChatRecord;
	const owned = new Set<unknown>();
	for (const value of Object.values(previous)) {
		if (Array.isArray(value)) for (const item of value) owned.add(item);
		else owned.add(value);
	}
	const viaJson = (value: unknown): unknown => {
		if (owned.has(value)) return value;
		const text = JSON.stringify(value);
		return text === undefined ? undefined : JSON.parse(text);
	};
	const record: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(stamped)) {
		const copy = Array.isArray(value) ? Array.from(value, (item) => viaJson(item) ?? null) : viaJson(value);
		if (copy !== undefined) record[key] = copy;
	}
	return record as unknown as ChatRecord;
}

/** Parsed records keyed by id, valid while the file's stat signature holds
 *  (the same signature as the summary cache below). Only successful reads
 *  and writes are cached; least recently used records go first once the files they
 *  came from pass RECORD_CACHE_BYTES. Callers get a fresh top level and
 *  fresh top-level arrays, so they can replace fields and push or splice
 *  freely; everything deeper is shared and must be copied before it is
 *  changed. Tests deep-freeze the cached copy so a deep change fails loudly. */
const recordCache = new Map<string, { signature: string; bytes: number; record: ChatRecord }>();
// 128 MiB: a chat with many pasted images passes 32 MiB, and one that does not fit is parsed again on
// every read (measured: ~72 ms per read of a 33 MB chat, several reads per message; 0 ms once cached).
const RECORD_CACHE_BYTES = 128 * 1024 * 1024;
const FREEZE_CACHED_RECORDS = process.env.NODE_ENV === "test";
let recordCacheBytes = 0;

function signatureOf(stat: fs.Stats): string {
	return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

function forgetRecord(id: string): void {
	const cached = recordCache.get(id);
	if (!cached) return;
	recordCache.delete(id);
	recordCacheBytes -= cached.bytes;
}

function rememberRecord(id: string, signature: string, bytes: number, record: ChatRecord): void {
	forgetRecord(id);
	if (bytes > RECORD_CACHE_BYTES) return;
	if (FREEZE_CACHED_RECORDS) deepFreeze(record);
	recordCache.set(id, { signature, bytes, record });
	recordCacheBytes += bytes;
	for (const [oldest, entry] of recordCache) {
		if (recordCacheBytes <= RECORD_CACHE_BYTES) break;
		recordCache.delete(oldest);
		recordCacheBytes -= entry.bytes;
	}
}

function deepFreeze(value: unknown): void {
	if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
	Object.freeze(value);
	for (const child of Object.values(value)) deepFreeze(child);
}

function copyRecord(record: ChatRecord): ChatRecord {
	const copy: Record<string, unknown> = { ...record };
	for (const [key, value] of Object.entries(copy)) if (Array.isArray(value)) copy[key] = [...value];
	return copy as unknown as ChatRecord;
}

function getChat(id: string): ChatRecord | null {
	let stat: fs.Stats | undefined;
	try {
		stat = fs.statSync(chatFile(id));
	} catch {
		// Missing or unstattable: the uncached read below decides.
	}
	const signature = stat && signatureOf(stat);
	const cached = recordCache.get(id);
	if (signature && cached?.signature === signature) {
		recordCache.delete(id); // most recently used goes last
		recordCache.set(id, cached);
		return copyRecord(cached.record);
	}
	const record = readChat(id);
	if (!record || !stat || !signature) {
		forgetRecord(id);
		return record;
	}
	rememberRecord(id, signature, stat.size, record);
	return copyRecord(record);
}

function readChat(id: string): ChatRecord | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ chatFile(id), "utf-8"));
	} catch {
		return null;
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = (parsed as { version?: unknown }).version;
	if (typeof v === "number" && v > READABLE_CHAT_VERSION) { // FORK: reads accept upstream's version 2 (stage one of two)
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${READABLE_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	return parsed as ChatRecord;
}

/** Projection for the session list; null when the record is absent or fails to project. */
function summaryOf(id: string): { summary: ChatSummary; estimatedSpans: StudySpan[] } | null {
	const record = getChat(id);
	if (!record) return null;
	// Archived chats are listed, not kept in memory: they are rarely opened,
	// and a cold list would otherwise hold every one of them parsed.
	if (organization.entry(id)?.archived ?? record.archived) forgetRecord(id); // FORK: the organization file decides
	const { messages, tree, turns, extractions, learningEvents, imageSnapshots: _imageSnapshots, sideChats: _sideChats, ...summary } = record;
	// Per-record isolation (Wave B): a record whose messages fail the
	// projection (e.g. pre-Wave-B UIMessage-format scratch — the
	// zero-back-compat wipe makes these "corrupt") must not blank the
	// whole sidebar — same isolation getChat's per-file catch gives.
	try {
		const row: ChatSummary = {
			// turns and extractions stay out of the list payload (list =
			// summaries; usage aggregates ride the full record, the picker
			// never needs them).
			...summary,
			// Normalized kind: absent record field reads as teach.
			kind: summary.kind ?? "teach",
			messageCount: messages.length,
			// Record-derived status for the session picker: phase from the
			// transcript's explicit events (probe_done concluded / verdict
			// accepted — docs/archive/probe-teach-split.md §4), pending question
			// from the native dangling-call scan. Wave D: both folds read
			// the NATIVE record (core/phases.ts phaseAt3Lh +
			// native-messages.ts danglingQuestionOf). Liveness (busy) is
			// NOT record-derived — the API route merges it (ChatListItem).
			phase: phaseAt3Lh(messages),
			pendingQuestion: danglingQuestionOf(messages) !== null,
			// Practice: a posed problem with no conclude (the sidebar's
			// "Problem waiting"); false on teaching sessions, which
			// have no problem tool.
			pendingProblem: activeProblemOf(messages) !== null,
		} as ChatSummary;
		return { summary: row, estimatedSpans: estimatedLessonSpans(messages) };
	} catch (err) {
		console.error(`[chat ${summary.id}] summary projection failed:`, err);
		return null;
	}
}

/** Summaries keyed by file, valid while the file's stat signature holds.
 *  App writes are atomic renames (new inode); ctime also changes on any
 *  in-place write, even one that preserves mtime. Only successful
 *  projections are cached, so a transient read failure retries next list. */
const summaryCache = new Map<string, { signature: string; summary: ChatSummary; estimatedSpans: StudySpan[] }>();

function listChats(): ChatSummary[] {
	try {
		fs.mkdirSync(PATHS.chats, { recursive: true });
		const files = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats).filter((f) => f.endsWith(".json"));
		const present = new Set(files);
		for (const file of summaryCache.keys()) if (!present.has(file)) summaryCache.delete(file);
		const summaries: ChatSummary[] = [];
		const organized = organization.entries();
		let activity: ReturnType<typeof readStudyActivity> | undefined;
		try {
			activity = readStudyActivity();
		} catch (error) {
			console.error("[study activity] could not read timing", error);
		}
		const timedRow = ({ summary, estimatedSpans }: { summary: ChatSummary; estimatedSpans: StudySpan[] }): ChatSummary => {
			const spans = activity && Object.hasOwn(activity.lessons, summary.id) ? activity.lessons[summary.id]! : [];
			const active = studyDuration(spans);
			const historicalEstimate = studyDuration(estimatedSpans, -Infinity, activity?.startedAt ?? Infinity);
			// Organization is overlaid after the summary cache: a flag change never re-projects a record.
			return withOrganization({ ...summary, timeSpentMs: active + historicalEstimate, measuredStudyMs: active, estimatedStudyMs: historicalEstimate }, organized.get(summary.id));
		};
		for (const file of files) {
			let signature: string;
			try {
				const stat = fs.statSync(path.join(PATHS.chats, file));
				signature = signatureOf(stat);
			} catch {
				summaryCache.delete(file);
				continue;
			}
			const cached = summaryCache.get(file);
			if (cached?.signature === signature) {
				summaries.push(timedRow(cached));
				continue;
			}
			const summary = summaryOf(file.slice(0, -5));
			if (!summary) {
				summaryCache.delete(file);
				continue;
			}
			summaryCache.set(file, { signature, ...summary });
			summaries.push(timedRow(summary));
		}
		return summaries.sort((a, b) => Number(!!b.pinned)-Number(!!a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. A settling turn
 *  passes its usage entry too, so the messages and the usage log land in
 *  ONE atomic write with exactly appendTurnUsage's result. */
function saveMessages(id: string, messages: LhMessage[], usage?: TurnUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	const previous = mergeLearningEvents(record.learningEvents, record.messages);
	record.learningEvents = mergeLearningEvents(previous, messages);
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	if (usage) record.turns = withTurnUsage(record.turns, usage);
	writeChat(record);
}

/** Backfill existing timestamped facts without changing lesson activity dates. */
export function captureChatLearningHistory(id: string): number {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	const events = mergeLearningEvents(record.learningEvents, record.messages);
	const added = events.length - (record.learningEvents?.length ?? 0);
	if (added > 0) {
		record.learningEvents = events;
		writeChat(record);
	}
	return added;
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record);
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.turns = withTurnUsage(record.turns, entry);
	writeChat(record);
}

function withTurnUsage(turns: TurnUsage[] | undefined, entry: TurnUsage): TurnUsage[] {
	return turns?.some((t) => t.id === entry.id) ? turns : [...(turns ?? []), entry];
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record);
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	record.settings = settings;
	writeChat(record);
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): ChatRecord {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.title = cleanName(title) || "Untitled session";
	writeChat(record);
	emit("chats-changed", {});
	return withOrganization(record, organization.entry(id)); // FORK
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	try {
		forgetRecord(id);
		fs.unlinkSync(chatFile(id));
		removeLeftoverTemps(chatFile(id));
		try {
			deleteStudySpans(id);
		} catch (error) {
			console.warn("[study activity] could not remove deleted lesson timing", error);
		}
		try {
			organization.remove(id); // FORK
		} catch (error) {
			console.warn("[chat organization] could not remove the deleted chat's entry", error);
		}
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = getChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record);
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[]): SideChatThread[] | null {
	const record = getChat(id);
	if (!record) return null;
	const next = update(record.sideChats ?? []);
	if (next.length > 0) record.sideChats = next;
	else delete record.sideChats;
	writeChat(record);
	return next;
}

export const chatStore: ChatStore = {
	createChat,
	getChat: organizedChat, // FORK: callers see the organization file's flags
	listChats,
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveSettings,
	renameChat,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
};

/** Hanson's fork: pin, archive and project live in <DATA_ROOT>/chat-organization.json
 *  (store/chat-organization.ts), overlaid on every read, so changing one never
 *  parses or rewrites the chat's record. Internal readers above use the raw
 *  record (the summary cache stays valid across flag changes); writeChat
 *  copies the current flags into what it writes. */
const organization = createChatOrganizationStore(CHAT_ORGANIZATION_FILE);

function organizedChat(id: string): ChatRecord | null {
	const record = getChat(id);
	return record && withOrganization(record, organization.entry(id));
}

/** Hanson's fork: title, archive state and cram style for the open chat's light
 *  re-checks (every chats-changed event triggers them), from the list's summary
 *  cache. A re-check never parses the record again: a 33 MB record costs ~75 ms
 *  per parse and is too big for the record cache. Falls back to the record when
 *  its summary cannot be projected. */
export function chatHeader(id: string): { title: string; archived: boolean; style: "cram" | null } | null {
	let signature: string;
	try {
		signature = signatureOf(fs.statSync(chatFile(id)));
	} catch {
		return null;
	}
	const name = `${id}.json`;
	let cached = summaryCache.get(name);
	if (cached?.signature !== signature) {
		const fresh = summaryOf(id);
		if (fresh) summaryCache.set(name, (cached = { signature, ...fresh }));
		else {
			summaryCache.delete(name);
			cached = undefined;
		}
	}
	const row: { title: string; archived?: boolean; style?: "cram" } | null = cached ? cached.summary : getChat(id);
	if (!row) return null;
	return { title: row.title, archived: (organization.entry(id)?.archived ?? row.archived) === true, style: row.style ?? null };
}

/** Whether the chat's record file exists, without reading it. */
export function chatExists(id: string): boolean {
	try {
		return fs.statSync(chatFile(id)).isFile();
	} catch {
		return false;
	}
}

/** Organization does not count as lesson activity or rewrite conversation
 *  history: pin, archive and project write only the organization file. The
 *  cram style is lesson behaviour and stays in the record. */
export function setChatOrganization(id: string, updates: { pinned?: boolean; archived?: boolean; projectId?: string | null; style?: "cram" | null }): void {
	if (!chatExists(id)) throw new Error("Chat not found.");
	const { style, ...flags } = updates;
	const record = style === undefined ? undefined : getChat(id);
	if (record === null) throw new Error("Chat not found.");
	if (flags.pinned !== undefined || flags.archived !== undefined || flags.projectId !== undefined) organization.update(id, flags);
	if (record) {
		if (style === null) delete record.style;
		else record.style = style;
		writeChat(record);
	}
	// Archived chats are not kept in memory (summaryOf).
	const cached = recordCache.get(id);
	if (cached && (organization.entry(id)?.archived ?? cached.record.archived)) forgetRecord(id);
	emit("chats-changed", {});
}

/** Whether a chat's parsed record is held in memory (tests). */
export function isChatCached(id: string): boolean {
	return recordCache.has(id);
}
