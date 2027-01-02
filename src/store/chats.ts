/**
 * ChatStore — the fs JSON adapter (one file per chat in data/chats/).
 *
 * Implements core/ports.ts ChatStore; the record shapes live in
 * core/contracts.ts (SavedChatRecord/ChatSummary). Idioms: sync fs, tiny
 * records, id-guarded filenames, JSON with tab indentation. Wired in the
 * composition root (src/server/stores.ts); nothing else constructs it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { ChatStore, ChatWriteOptions } from "../core/ports.ts";
import type { ChatRecord, ChatSessionKindBinding, ChatSettings, ChatSummary, ExtractionRunUsage, ImageSnapshot, PlanTree, PluginSessionKindId, SavedChatRecord, SideChatThread, TurnUsage } from "../core/contracts.ts";
import { BOUND_PLUGIN_CHAT_VERSION, CURRENT_CHAT_VERSION, MAX_READABLE_CHAT_VERSION } from "../core/contracts.ts";
import { hasNoBoundRecord, savedSessionKindBinding } from "../core/session-kinds.ts";
import { sameAntigravityResume, validAntigravityResume, type AntigravityResumeReference, type StoredChatRecord, type StoredSideChatThread } from "../core/antigravity-resume.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { activeProblemOf, danglingQuestionOf } from "../core/native-messages.ts";
import { phaseAt3Lh } from "../core/phases.ts";
import type { CoverageSlot } from "../core/coverage.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { getGlobalMap, stampMatches, statFileAsync, statFileSync, type FileStamp } from "./stat-cache.ts";

interface CachedChatMeta {
	stamp: FileStamp;
	id: string;
	title: string;
	summary: ChatSummary | null;
	extractions?: ExtractionRunUsage[];
}

interface CachedFullChat {
	stamp: FileStamp;
	record: StoredChatWithSideResume;
	coverageSlots?: CoverageSlot[];
}

const MAX_FULL_CHAT_CACHE = 16;
const chatMetaCache = getGlobalMap<CachedChatMeta>(Symbol.for("lh.cache.chatMeta"));
const chatFullCache = getGlobalMap<CachedFullChat>(Symbol.for("lh.cache.chatFull"));

const stampMapHost = globalThis as typeof globalThis & { __lhChatRecordStamps?: WeakMap<object, { file: string; stamp: FileStamp }> };
const recordStamps = (stampMapHost.__lhChatRecordStamps ??= new WeakMap());

function deepFreeze<T>(value: T): T {
	if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
	Object.freeze(value);
	for (const key of Object.keys(value as Record<string, unknown>)) {
		deepFreeze((value as Record<string, unknown>)[key]);
	}
	return value;
}

function evictChatCache(file: string): void {
	chatMetaCache.delete(file);
	chatFullCache.delete(file);
}

function setFullChatCache(file: string, entry: CachedFullChat): void {
	chatFullCache.delete(file);
	chatFullCache.set(file, entry);
	while (chatFullCache.size > MAX_FULL_CHAT_CACHE) {
		const oldest = chatFullCache.keys().next().value;
		if (oldest === undefined) break;
		chatFullCache.delete(oldest);
	}
}

function pruneDeletedChatCache(liveFiles: Set<string>): void {
	const prefix = `${PATHS.chats}${path.sep}`;
	for (const key of chatMetaCache.keys()) {
		if (key.startsWith(prefix) && !liveFiles.has(key)) {
			chatMetaCache.delete(key);
			chatFullCache.delete(key);
		}
	}
}

function chatFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid chat id: ${id}`);
	return path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`);
}

interface ChatWriteObserver {
	committed(record: SavedChatRecord, transcriptChanged: boolean): void;
	invalidate(): void;
}
interface ChatWriteObservers {
	readonly adapters: WeakSet<ChatStore>;
	readonly byFile: Map<string, Set<ChatWriteObserver>>;
}
const observerHost = globalThis as typeof globalThis & { __lhChatWriteObservers?: ChatWriteObservers };
const writeObservers = observerHost.__lhChatWriteObservers ??= { adapters: new WeakSet(), byFile: new Map() };

/** Internal, live-only observation of this adapter's committed JSON. Route
 * module instances share the same files and therefore the same observers. */
export function observeChatWrites(store: ChatStore, id: string, observer: ChatWriteObserver): () => void {
	if (!writeObservers.adapters.has(store)) throw new Error("Record extraction requires an observable chat store");
	const file = chatFile(id);
	const observers = writeObservers.byFile.get(file) ?? new Set();
	observers.add(observer);
	writeObservers.byFile.set(file, observers);
	return () => {
		observers.delete(observer);
		if (observers.size === 0 && writeObservers.byFile.get(file) === observers) writeObservers.byFile.delete(file);
	};
}

function invalidateChatObservers(observers?: Set<ChatWriteObserver>): void {
	for (const observer of observers ?? []) {
		// An observer cannot turn either a successful write into a reported
		// failure or a failed write into a different exception.
		try { observer.invalidate(); } catch { /* The lease owns this latch. */ }
	}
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
function createChat(title: string, kind?: "practice" | PluginSessionKindId, binding?: ChatSessionKindBinding): SavedChatRecord {
	const plugin = kind !== undefined && kind !== "practice";
	const now = new Date().toISOString();
	const record: SavedChatRecord = {
		id: `chat_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		title: title.trim() || "Untitled session",
		createdAt: now,
		updatedAt: now,
		messages: [],
		// Practice sessions carry the marker; teach stays ABSENT (absence
		// reads as teach — pre-practice records never migrate).
		...(kind !== undefined ? { kind } : {}),
		...(plugin && binding ? {
			sessionKindBinding: {
				shape: binding.shape,
				...(binding.recordKindId !== undefined ? { recordKindId: binding.recordKindId } : {}),
				...(binding.lifecycle !== undefined ? { lifecycle: binding.lifecycle } : {}),
			},
			version: BOUND_PLUGIN_CHAT_VERSION,
		} : {}),
	};
	if (plugin && !savedSessionKindBinding(record)) throw new Error("Plugin chat creation requires a valid session binding");
	fs.mkdirSync(PATHS.chats, { recursive: true });
	const saved = writeChat(record);
	emit("chats-changed", {});
	return saved;
}

interface StoredChatWithSideResume extends StoredChatRecord { sideChats?: StoredSideChatThread[] }
const publicSide = ({ antigravityResume: _native, ...thread }: StoredSideChatThread): SideChatThread => thread;
function publicChat(record: StoredChatWithSideResume): StoredChatRecord {
	return { ...record, ...(record.sideChats ? { sideChats: record.sideChats.map(publicSide) } : {}) };
}

/** The one chat write point. Carry existing plugin wire data forward exactly
 * (including an absent or older stamp); only creation can bind or stamp v3.
 * Native records retain the existing lazy stamp at v2. Ordinary saves keep
 * the Windows in-place fallback, even when carrying a reference forward.
 * Native input, settlement and reference barriers do not. */
function writeChat(record: StoredChatWithSideResume, mutation: "transcript" | "metadata" = "transcript", requireAtomic = false): StoredChatWithSideResume {
	const saved = record.kind === undefined || record.kind === "teach" || record.kind === "practice"
		? { ...record, version: CURRENT_CHAT_VERSION }
		: record;
	const file = chatFile(saved.id);
	const observers = writeObservers.byFile.get(file);
	let wire: string;
	try {
		wire = JSON.stringify(saved, null, "\t");
		writeFileAtomicSync(file, wire, { allowInPlaceFallback: !requireAtomic });
		evictChatCache(file);
	} catch (error) {
		evictChatCache(file);
		// The Windows fallback can fail after truncating the destination.
		invalidateChatObservers(observers);
		throw error;
	}
	if (observers?.size) {
		try {
			// Compare exact normalized wire semantics only for a watched
			// transcript write. Metadata writers preserve the parsed messages.
			const edited = mutation === "transcript";
			const current: SavedChatRecord = edited ? JSON.parse(wire) : saved;
			for (const observer of observers) observer.committed(current, edited);
		} catch { invalidateChatObservers(observers); }
	}
	return saved;
}

function isJsonObject(value: unknown): value is object {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseStoredChat(id: string, raw: string): StoredChatWithSideResume | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isJsonObject(parsed)) {
		console.error(`[chat ${id}] expected a JSON object — refusing to read it`);
		return null;
	}
	// Honest refusal (owner ruling 2026-10-10): a record stamped NEWER than
	// this build (the downgrade scenario) reads as absent, never misparsed —
	// the next read-modify-write must not rewrite what it doesn't understand.
	const v = "version" in parsed ? parsed.version : undefined;
	if (typeof v === "number" && v > MAX_READABLE_CHAT_VERSION) {
		console.error(`[chat ${id}] record stamped with schema version ${v} > ${MAX_READABLE_CHAT_VERSION} — this app build is older; refusing to read it`);
		return null;
	}
	const record = parsed as StoredChatWithSideResume;
	// Refuse malformed side threads before reading resume refs or letting a
	// read-modify-write silently persist a damaged record.
	const { sideChats } = record;
	if (sideChats !== undefined && (!Array.isArray(sideChats) || !sideChats.every(thread =>
		isJsonObject(thread) && Array.isArray(thread.messages) && thread.messages.every(isJsonObject)
	))) {
		console.error(`[chat ${id}] malformed sideChats: expected thread objects with arrays of message objects — refusing to read it`);
		return null;
	}
	if (!validAntigravityResume(record.antigravityResume, record.messages?.length ?? 0)) delete record.antigravityResume;
	for (const thread of record.sideChats ?? []) if (!validAntigravityResume(thread.antigravityResume, thread.messages?.length ?? 0)) delete thread.antigravityResume;
	return record;
}

function buildSummary(id: string, record: StoredChatRecord, projectMessages?: (record: StoredChatRecord) => readonly LhMessage[]): ChatSummary | null {
	if (typeof record.updatedAt !== "string") {
		console.error(`[chat ${id}] expected updatedAt to be a string — skipping summary`);
		return null;
	}
	const { messages, tree: _tree, turns: _turns, extractions: _extractions, imageSnapshots: _imageSnapshots, sideChats: _sideChats, sessionKindBinding: _sessionKindBinding, antigravityResume: _antigravityResume, hasRecord: _hasRecord, ...summary } = record as StoredChatRecord & { hasRecord?: unknown };
	const projected = projectMessages?.(record) ?? messages;
	return {
		...summary,
		kind: summary.kind ?? "teach",
		...(hasNoBoundRecord(record) ? { hasRecord: false as const } : {}),
		messageCount: messages.length,
		phase: phaseAt3Lh(messages),
		pendingQuestion: danglingQuestionOf(projected) !== null,
		pendingProblem: activeProblemOf(projected) !== null,
	};
}

function buildChatMeta(id: string, record: StoredChatWithSideResume, stamp: FileStamp): CachedChatMeta {
	let summary: ChatSummary | null = null;
	try {
		summary = buildSummary(id, publicChat(record));
	} catch (err) {
		console.error(`[chat ${id}] summary read or projection failed:`, err);
	}
	return {
		stamp,
		id,
		title: record.title,
		summary,
		...(record.extractions?.length ? { extractions: structuredClone(record.extractions) } : {}),
	};
}

function getStoredChat(id: string): StoredChatWithSideResume | null {
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ chatFile(id), "utf-8");
	} catch {
		return null;
	}
	return parseStoredChat(id, raw);
}

function getStoredChatCached(id: string): { file: string; stamp: FileStamp; record: StoredChatWithSideResume } | null {
	let file: string;
	try {
		file = chatFile(id);
	} catch {
		return null;
	}
	const live = statFileSync(file);
	if (!live) {
		evictChatCache(file);
		return null;
	}
	const cached = chatFullCache.get(file);
	if (cached && stampMatches(cached.stamp, live)) {
		// Refresh LRU position.
		setFullChatCache(file, cached);
		return { file, stamp: cached.stamp, record: cached.record };
	}
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8");
	} catch {
		evictChatCache(file);
		return null;
	}
	const record = parseStoredChat(id, raw);
	if (!record) {
		evictChatCache(file);
		return null;
	}
	chatMetaCache.set(file, buildChatMeta(id, record, live));
	if (process.env.NODE_ENV !== "production") deepFreeze(record);
	const entry: CachedFullChat = { stamp: live, record };
	setFullChatCache(file, entry);
	return { file, stamp: live, record };
}

function getChat(id: string): StoredChatRecord | null {
	const found = getStoredChatCached(id);
	if (!found) return null;
	const cloned = structuredClone(publicChat(found.record));
	recordStamps.set(cloned, { file: found.file, stamp: found.stamp });
	return cloned;
}

/** Read-only stat-validated chat lookup for HTTP GET / preflight reads that
 *  do not mutate nested messages or imageSnapshots. Avoids deep-cloning large
 *  message arrays and base64 image pools while keeping public projection exact. */
export function getChatForRead(id: string): Readonly<StoredChatRecord> | null {
	const found = getStoredChatCached(id);
	if (!found) return null;
	const pub = publicChat(found.record);
	if (process.env.NODE_ENV !== "production") Object.freeze(pub);
	recordStamps.set(pub, { file: found.file, stamp: found.stamp });
	return pub;
}

/** Reuse precomputed coverage slots for an unchanged cached chat record. */
export function getCachedCoverageSlots(
	record: SavedChatRecord,
	compute: (messages: readonly LhMessage[]) => CoverageSlot[],
): CoverageSlot[] {
	const tag = recordStamps.get(record);
	if (tag) {
		const cached = chatFullCache.get(tag.file);
		if (cached && cached.stamp === tag.stamp && cached.record.messages.length === record.messages.length) {
			if (!cached.coverageSlots) cached.coverageSlots = compute(record.messages);
			return cached.coverageSlots;
		}
	}
	return compute(record.messages);
}

function getChatMetaSync(id: string, file: string, nowMs: number): CachedChatMeta | null {
	const live = statFileSync(file);
	if (!live) {
		evictChatCache(file);
		return null;
	}
	const cached = chatMetaCache.get(file);
	if (cached && stampMatches(cached.stamp, live, nowMs)) return cached;
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8");
	} catch {
		evictChatCache(file);
		return null;
	}
	const record = parseStoredChat(id, raw);
	if (!record) {
		evictChatCache(file);
		return null;
	}
	const meta = buildChatMeta(id, record, live);
	chatMetaCache.set(file, meta);
	return meta;
}

async function getChatMetaAsync(id: string, file: string, nowMs: number): Promise<CachedChatMeta | null> {
	const live = await statFileAsync(file);
	if (!live) {
		evictChatCache(file);
		return null;
	}
	const cached = chatMetaCache.get(file);
	if (cached && stampMatches(cached.stamp, live, nowMs)) return cached;
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8");
	} catch {
		evictChatCache(file);
		return null;
	}
	const record = parseStoredChat(id, raw);
	if (!record) {
		evictChatCache(file);
		return null;
	}
	const meta = buildChatMeta(id, record, live);
	chatMetaCache.set(file, meta);
	return meta;
}

/** Lightweight stat-validated title lookup (avoids full record cloning/parsing). */
export function getChatTitleSync(id: string): string | null {
	let file: string;
	try {
		file = chatFile(id);
	} catch {
		return null;
	}
	const meta = getChatMetaSync(id, file, Date.now());
	return meta ? meta.title : null;
}

/** Parallel async stat-validated title lookup across a set of candidate IDs. */
export async function getChatTitlesAsync(ids: Iterable<string>): Promise<Map<string, string>> {
	const nowMs = Date.now();
	const candidates: Array<{ id: string; file: string }> = [];
	for (const id of ids) {
		if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
		candidates.push({ id, file: path.join(/* turbopackIgnore: true */ PATHS.chats, `${id}.json`) });
	}
	const metas = await Promise.all(candidates.map(({ id, file }) => getChatMetaAsync(id, file, nowMs)));
	const out = new Map<string, string>();
	for (let i = 0; i < candidates.length; i++) {
		const meta = metas[i];
		if (meta) out.set(candidates[i]!.id, meta.title);
	}
	return out;
}

/** Lightweight extraction-usage projection across all chats without full record reads. */
export function listChatExtractions(): Array<{ title: string; extractions: ExtractionRunUsage[] }> {
	try {
		const names = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats);
		const nowMs = Date.now();
		const liveFiles = new Set<string>();
		const out: Array<{ title: string; extractions: ExtractionRunUsage[] }> = [];
		for (const name of names) {
			if (!name.endsWith(".json")) continue;
			const id = name.slice(0, -5);
			if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
			const file = path.join(/* turbopackIgnore: true */ PATHS.chats, name);
			liveFiles.add(file);
			const meta = getChatMetaSync(id, file, nowMs);
			if (meta?.summary && meta.extractions?.length) {
				out.push({ title: meta.title ?? id, extractions: structuredClone(meta.extractions) });
			}
		}
		pruneDeletedChatCache(liveFiles);
		return out;
	} catch {
		return [];
	}
}

export async function listChatExtractionsAsync(): Promise<Array<{ title: string; extractions: ExtractionRunUsage[] }>> {
	try {
		const names = await fs.promises.readdir(/* turbopackIgnore: true */ PATHS.chats);
		const nowMs = Date.now();
		const entries: Array<{ id: string; file: string }> = [];
		const liveFiles = new Set<string>();
		for (const name of names) {
			if (!name.endsWith(".json")) continue;
			const id = name.slice(0, -5);
			if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
			const file = path.join(/* turbopackIgnore: true */ PATHS.chats, name);
			liveFiles.add(file);
			entries.push({ id, file });
		}
		const metas = await Promise.all(entries.map(({ id, file }) => getChatMetaAsync(id, file, nowMs)));
		pruneDeletedChatCache(liveFiles);
		const out: Array<{ title: string; extractions: ExtractionRunUsage[] }> = [];
		for (let i = 0; i < entries.length; i++) {
			const meta = metas[i];
			if (meta?.summary && meta.extractions?.length) {
				out.push({ title: meta.title ?? entries[i]!.id, extractions: structuredClone(meta.extractions) });
			}
		}
		return out;
	} catch {
		return [];
	}
}

/** Read canonical saved records for session evidence, without the list view's
 * mkdir, UI folds, or second read. Null is a coverage gap, not an empty chat.
 * Do not follow links to other files or read anything named in a record. */
export async function* readSavedChatsForEvidence(
	maxFileBytes: number,
	signal: AbortSignal,
	options?: { sessionId?: string; ordered?: boolean },
): AsyncGenerator<ChatRecord | null> {
	signal.throwIfAborted();
	let directory: fs.Dir;
	try {
		const info = await fs.promises.lstat(/* turbopackIgnore: true */ PATHS.chats);
		if (!info.isDirectory()) throw new Error("Saved sessions path is not a directory");
		directory = await fs.promises.opendir(/* turbopackIgnore: true */ PATHS.chats);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	async function* candidates() {
		for await (const entry of directory) {
			signal.throwIfAborted();
			if (!entry.name.endsWith(".json")) continue;
			const id = entry.name.slice(0, -5);
			if (options?.sessionId === undefined || id === options.sessionId) yield { id, isFile: entry.isFile() };
		}
	}
	// Grep exposes source order and can stop at its hit cap. Sort IDs before
	// reading bodies, so first matches don't depend on directory enumeration.
	const entries = options?.ordered
		? (await Array.fromAsync(candidates())).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
		: candidates();
	for await (const { id, isFile } of entries) {
		signal.throwIfAborted();
		yield isFile && /^[A-Za-z0-9_-]+$/.test(id) ? await readEvidenceFile(id, maxFileBytes, signal) : null;
	}
}

async function readEvidenceFile(id: string, maxFileBytes: number, signal: AbortSignal): Promise<ChatRecord | null> {
	try {
		const file = await fs.promises.open(/* turbopackIgnore: true */ chatFile(id), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.size > maxFileBytes) return null;
			const bytes = Buffer.allocUnsafe(stat.size + 1);
			let length = 0;
			while (length < bytes.length) {
				signal.throwIfAborted();
				const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
				if (!bytesRead) break;
				length += bytesRead;
			}
			// Store writes normally rename. An in-place change in length is not
			// a complete observation and must not grow an unbounded allocation.
			if (length !== stat.size) return null;
			signal.throwIfAborted();
			const record = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length))) as ChatRecord | null;
			if (!record || record.id !== id || typeof record.title !== "string" || typeof record.createdAt !== "string" ||
				typeof record.updatedAt !== "string" || !Array.isArray(record.messages) ||
				(record.version !== undefined && (!Number.isInteger(record.version) || record.version < 1 || record.version > CURRENT_CHAT_VERSION))) return null;
			return record;
		} finally {
			await file.close();
		}
	} catch {
		signal.throwIfAborted();
		return null;
	}
}

function listChats(projectMessages?: (record: StoredChatRecord) => readonly LhMessage[]): ChatSummary[] {
	try {
		const names = fs.readdirSync(/* turbopackIgnore: true */ PATHS.chats);
		const nowMs = Date.now();
		if (!projectMessages) {
			const liveFiles = new Set<string>();
			const out: ChatSummary[] = [];
			for (const f of names) {
				if (!f.endsWith(".json")) continue;
				const id = f.slice(0, -5);
				if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
				const file = path.join(/* turbopackIgnore: true */ PATHS.chats, f);
				liveFiles.add(file);
				const meta = getChatMetaSync(id, file, nowMs);
				if (meta?.summary) out.push({ ...meta.summary });
			}
			pruneDeletedChatCache(liveFiles);
			return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		}
		return names
			.filter((f) => f.endsWith(".json"))
			.map((f) => {
				const id = f.slice(0, -5);
				// Neither reading one record nor projecting its messages may
				// blank the whole sidebar.
				try {
					const record = getChat(id);
					if (!record) return null;
					return buildSummary(id, record, projectMessages);
				} catch (err) {
					console.error(`[chat ${id}] summary read or projection failed:`, err);
					return null;
				}
			})
			.filter((s) => s !== null)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

export async function listChatsAsync(projectMessages?: (record: StoredChatRecord) => readonly LhMessage[]): Promise<ChatSummary[]> {
	if (projectMessages) return listChats(projectMessages);
	try {
		const names = await fs.promises.readdir(/* turbopackIgnore: true */ PATHS.chats);
		const nowMs = Date.now();
		const entries: Array<{ id: string; file: string }> = [];
		const liveFiles = new Set<string>();
		for (const f of names) {
			if (!f.endsWith(".json")) continue;
			const id = f.slice(0, -5);
			if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
			const file = path.join(/* turbopackIgnore: true */ PATHS.chats, f);
			liveFiles.add(file);
			entries.push({ id, file });
		}
		const metas = await Promise.all(entries.map(({ id, file }) => getChatMetaAsync(id, file, nowMs)));
		pruneDeletedChatCache(liveFiles);
		const out: ChatSummary[] = [];
		for (const meta of metas) {
			if (meta?.summary) out.push({ ...meta.summary });
		}
		return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/** Persist the full native message list (the record IS the agent state —
 *  Wave B: replay is state.messages = record.messages). SILENT by the
 *  events law — see the SILENCE LAW comment at createChat. */
function saveMessages(id: string, messages: LhMessage[], options?: ChatWriteOptions): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Invalidate a synchronized prefix on rewrite/truncation or compaction.
	// Ordinary write-ahead append keeps it eligible until runtime verifies
	// the actual projection and invalidates before mutating the native session.
	const count = record.antigravityResume?.messageCount;
	if (count !== undefined && (messages.length < count ||
		JSON.stringify(messages.slice(0, count)) !== JSON.stringify(record.messages.slice(0, count)) ||
		messages.slice(count).some(m => m.role === "custom" && m.customType === "compaction"))) {
		delete record.antigravityResume;
	}
	// Side-delivery watermarks are part of the appended native entries,
	// so input + updates commit together without mutating thread history.
	const hasSideResume = record.sideChats?.some(thread => thread.antigravityResume) ?? false;
	if (hasSideResume && (messages.length < record.messages.length || JSON.stringify(messages.slice(0, record.messages.length)) !== JSON.stringify(record.messages) || messages.slice(record.messages.length).some(m => m.role === "custom" && m.customType === "compaction"))) {
		for (const thread of record.sideChats ?? []) delete thread.antigravityResume;
	}
	record.messages = messages;
	record.updatedAt = new Date().toISOString();
	writeChat(record, "transcript", options?.nativeSettlement === true);
}

/** Persist only a verified native reference, never a transcript or prompt.
 * Silent and not conversation activity. Invalidating is a synchronous write
 * barrier before the native runtime can mutate its session. */
function saveAntigravityResume(id: string, reference?: AntigravityResumeReference): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (reference) {
		if (!validAntigravityResume(reference, record.messages.length)) throw new Error("Invalid Antigravity resume reference");
		record.antigravityResume = { sessionId: reference.sessionId, messageCount: reference.messageCount, fingerprint: reference.fingerprint };
	} else {
		if (!record.antigravityResume) return;
		delete record.antigravityResume;
	}
	// In particular, a Windows sharing violation must refuse native
	// mutation rather than proceed after a non-atomic in-place cache clear.
	writeChat(record, "metadata", true);
}

/** A synchronous read/merge/write keeps concurrent worker and turn writes from losing snapshots. */
function saveImageSnapshot(id: string, snapshotId: string, image: ImageSnapshot): void {
	if (!/^[a-f0-9]{64}$/.test(snapshotId) || createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== snapshotId) {
		throw new Error("Invalid image snapshot identity");
	}
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	if (record.imageSnapshots?.[snapshotId]) return;
	record.imageSnapshots = { ...record.imageSnapshots, [snapshotId]: {
		mimeType: image.mimeType, data: image.data, width: image.width, height: image.height,
	} };
	writeChat(record, "metadata");
}

/** Append one usage entry to the record's turn log — idempotent per
 * turn id: each REQUEST carries its own id, so a replay of the same turn's
 * persist appends once, while continuation turns (which share a response
 *  message id) each keep their usage. */
function appendTurnUsage(id: string, entry: TurnUsage, options?: ChatWriteOptions): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.turns = record.turns?.some((t) => t.id === entry.id)
		? record.turns
		: [...(record.turns ?? []), entry];
	writeChat(record, "metadata", options?.nativeSettlement === true);
}

/** Append one extraction-run usage entry to the record's extractions
 * log — idempotent per startedAt: a retry that reaches the append twice
 * (abort replays) does not double-count spend. */
function appendExtractionUsage(id: string, entry: ExtractionRunUsage): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.extractions = record.extractions?.some((r) => r.startedAt === entry.startedAt)
		? record.extractions
		: [...(record.extractions ?? []), entry];
	writeChat(record, "metadata");
}

/** Persist the per-chat model/thinking settings — replace-whole (the
 * picker sends the complete object; absent = config defaults). */
function saveSettings(id: string, settings: ChatSettings): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	// Like saveTree: a settings tweak is not conversation activity, so it
	// deliberately does NOT bump updatedAt (sidebar order must not churn).
	// A picker change does not mutate any native session or canonical prefix.
	// The next native use must still prove the reference against its selection.
	record.settings = settings;
	writeChat(record, "metadata");
}

/** Rename a session (the header's click-to-edit title, 2026-09-17). Like
 * saveSettings, a rename is NOT conversation activity: updatedAt stays put
 * so sidebar order never churns. Same fallback as createChat — the empty
 * string becomes "Untitled session" (the API gate rejects it first; this
 * is the honest floor for any other caller). */
function renameChat(id: string, title: string): StoredChatRecord {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.title = title.trim() || "Untitled session";
	writeChat(record, "metadata");
	emit("chats-changed", {});
	return publicChat(record);
}

/** Delete the session record file entirely (session-deletion wave 6,
 *  owner 2026-09-22). False when the id is unknown — the route turns that
 *  into a 404. The record's graph traces and jobs are the route's
 *  choreography (core/graph-deletion.ts), not the store's. */
function deleteChat(id: string): boolean {
	try {
		const file = chatFile(id);
		fs.unlinkSync(file);
		evictChatCache(file);
		invalidateChatObservers(writeObservers.byFile.get(file));
		removeLeftoverTemps(file);
		emit("chats-changed", {}); // only a real removal — the present-entry law
		return true;
	} catch {
		return false; // never existed, already deleted, or unreadable — same answer
	}
}

/** Persist the session plan tree (plan tools call this in execute). */
function saveTree(id: string, tree: PlanTree): void {
	const record = getStoredChat(id);
	if (!record) throw new Error(`Chat not found: ${id}`);
	record.tree = tree;
	// Deliberately does NOT bump updatedAt: tree mutations piggyback on the
	// turn's saveMessages, and sidebar ordering shouldn't churn on tree edits.
	writeChat(record, "metadata");
}

/** Side-question threads (2026-11-02): one synchronous read-modify-write,
 *  so a concurrent turn's saveMessages (which re-reads the record) never
 *  loses a thread and a thread write never loses messages. Null when the
 *  chat is gone (a side answer finishing after session deletion). Silent
 *  and not conversation activity, like saveSettings. */
function updateSideChats(id: string, update: (threads: SideChatThread[]) => SideChatThread[], options?: ChatWriteOptions): SideChatThread[] | null {
	const record = getStoredChat(id);
	if (!record) return null;
	const previous = record.sideChats ?? [];
	const next = update(previous.map(thread => structuredClone(publicSide(thread)))).map(publicSide);
	const stored = next.map(thread => {
		const old = previous.find(entry => entry.id === thread.id);
		const ref = old?.antigravityResume;
		return ref && JSON.stringify(thread.anchor) === JSON.stringify(old!.anchor) && thread.createdAt === old!.createdAt && JSON.stringify(thread.messages.slice(0, ref.messageCount)) === JSON.stringify(old!.messages.slice(0, ref.messageCount))
			? { ...thread, antigravityResume: ref } : thread;
	});
	if (stored.length > 0) record.sideChats = stored;
	else delete record.sideChats;
	writeChat(record, "metadata", options?.nativeSettlement === true);
	return next;
}

function getSideAntigravityResume(id: string, threadId: string): AntigravityResumeReference | undefined {
	return getStoredChat(id)?.sideChats?.find(thread => thread.id === threadId)?.antigravityResume;
}

function saveSideAntigravityResume(id: string, thread: SideChatThread, expected: AntigravityResumeReference | undefined, reference?: AntigravityResumeReference, messages?: SideChatThread["messages"]): void {
	const record = getStoredChat(id);
	const stored = record?.sideChats?.find(entry => entry.id === thread.id);
	if (!record || !stored || stored.createdAt !== thread.createdAt || JSON.stringify(stored.anchor) !== JSON.stringify(thread.anchor) || JSON.stringify(stored.messages) !== JSON.stringify(thread.messages) || !sameAntigravityResume(stored.antigravityResume, expected)) throw new Error("Native side thread or reference changed or was removed");
	// Optional settlement replacement shares this exact compare-and-save
	// barrier with the private ref, without overwriting the live open flag.
	if (messages) stored.messages = messages;
	if (reference) {
		if (!validAntigravityResume(reference, stored.messages.length)) throw new Error("Invalid Antigravity resume reference");
		stored.antigravityResume = { sessionId: reference.sessionId, messageCount: reference.messageCount, fingerprint: reference.fingerprint };
	} else delete stored.antigravityResume;
	writeChat(record, "metadata", true);
}

export const chatStore: ChatStore = {
	createChat,
	getChat,
	listChats,
	saveAntigravityResume,
	saveMessages,
	saveImageSnapshot,
	saveTree,
	saveSettings,
	renameChat,
	deleteChat,
	appendTurnUsage,
	appendExtractionUsage,
	updateSideChats,
	getSideAntigravityResume,
	saveSideAntigravityResume,
};
writeObservers.adapters.add(chatStore);
