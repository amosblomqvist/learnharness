/**
 * JobStore — the fs JSON adapter: one file per background sub-agent job in
 * data/jobs/ (contracts.ts "THE ASYNC PROTOCOL"). Keyed by toolCallId for
 * dedup: the chat-handler spawn hook never creates two jobs for the same
 * tool part. Implements core/ports.ts JobStore. Idioms: sync fs, id-guarded
 * filenames, JSON with tab indentation. Writes are small and rare (activity
 * line updates); read-modify-write sections contain no awaits. Plugin-linked
 * jobs require atomic replacement before linkage is acknowledged. Native jobs
 * retain the Windows held-file compatibility fallback (owner integration q22).
 */

import fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { JobStore } from "../core/ports.ts";
import type { CreateJobInit, JobPatch } from "../core/ports.ts";
import type { JobRecord } from "../core/contracts.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

/** Background jobs (data/jobs). Not in config.ts PATHS (orchestrator-owned). */
const JOBS_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "jobs");
const SAFE_JOB_ID_RE = /^[A-Za-z0-9_-]+$/;
const SCRATCH_BUF_LIMIT = 262_144;
let scratchReadBuf = Buffer.allocUnsafe(65_536);

interface CachedJob {
	file: string;
	mtimeMs: number;
	size: number;
	record: JobRecord;
}

interface JobCacheState {
	byName: Map<string, CachedJob>;
	indexLoaded: boolean;
	dirMtimeMs: number | null;
	indexDirty: boolean;
	allJobs: JobRecord[];
	byChat: Map<string, JobRecord[]>;
	activeNames: Set<string>;
}

interface LhJobCacheGlobal {
	__lhJobStoreCaches?: Map<string, JobCacheState>;
}

function cacheState(): JobCacheState {
	const g = globalThis as typeof globalThis & LhJobCacheGlobal;
	const caches = (g.__lhJobStoreCaches ??= new Map());
	let state = caches.get(JOBS_DIR);
	if (!state) {
		state = {
			byName: new Map(),
			indexLoaded: false,
			dirMtimeMs: null,
			indexDirty: true,
			allJobs: [],
			byChat: new Map(),
			activeNames: new Set(),
		};
		caches.set(JOBS_DIR, state);
	}
	return state;
}

function cloneJob(record: JobRecord): JobRecord {
	return {
		...record,
		...(record.delivery ? { delivery: { ...record.delivery } } : {}),
		...(record.plugin ? { plugin: { ...record.plugin } } : {}),
		...(record.usage ? {
			usage: {
				...record.usage,
				...(record.usage.calls ? { calls: record.usage.calls.map((call) => ({ ...call })) } : {}),
			},
		} : {}),
	};
}

function isListableJob(record: JobRecord): boolean {
	return typeof record.id === "string" && typeof record.chatId === "string" && typeof record.updatedAt === "string";
}

function isActiveJob(record: JobRecord): boolean {
	return record.status === "running" || record.delivery?.status === "pending";
}

function dirMtimeOf(dir: string): number | null {
	try {
		return fs.statSync(/* turbopackIgnore: true */ dir).mtimeMs;
	} catch {
		return null;
	}
}

function rebuildIndex(cache: JobCacheState): void {
	const all: JobRecord[] = [];
	const activeNames = new Set<string>();
	for (const [name, entry] of cache.byName.entries()) {
		if (!isListableJob(entry.record)) continue;
		all.push(entry.record);
		if (isActiveJob(entry.record)) activeNames.add(name);
	}
	all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	const byChat = new Map<string, JobRecord[]>();
	for (const record of all) {
		const list = byChat.get(record.chatId);
		if (list) list.push(record);
		else byChat.set(record.chatId, [record]);
	}
	cache.allJobs = all;
	cache.byChat = byChat;
	cache.activeNames = activeNames;
	cache.indexDirty = false;
}

function jobFileName(id: string): string {
	if (!SAFE_JOB_ID_RE.test(id)) throw new Error(`Invalid job id: ${id}`);
	return `${id}.json`;
}

function jobFile(id: string): string {
	return path.join(/* turbopackIgnore: true */ JOBS_DIR, jobFileName(id));
}

/** Use the shared retry/cleanup law, but never truncate a plugin-linked job.
 * Metadata also makes a builtin job strict: accepted plugin linkage must stay
 * readable even when its worker is native. A malformed/missing plugin identity
 * cannot grant plugin-kind jobs permission to fall back in place. */
function writeJob(record: JobRecord): void {
	const cache = cacheState();
	const name = jobFileName(record.id);
	const file = path.join(/* turbopackIgnore: true */ JOBS_DIR, name);
	const preDirMtime = cache.indexLoaded ? dirMtimeOf(JOBS_DIR) : null;
	const dirWasSynced = cache.indexLoaded && cache.dirMtimeMs !== null && preDirMtime === cache.dirMtimeMs;
	const strict = record.kind === "plugin" || record.plugin !== undefined;
	writeFileAtomicSync(file, JSON.stringify(record, null, "\t"), {
		allowInPlaceFallback: !strict,
		...(strict ? { mode: 0o600 } : {}),
	});
	if (strict && process.platform !== "win32") {
		const directory = fs.openSync(/* turbopackIgnore: true */ JOBS_DIR, "r");
		try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
	}
	try {
		const stat = fs.statSync(/* turbopackIgnore: true */ file);
		cache.byName.set(name, { file, mtimeMs: stat.mtimeMs, size: stat.size, record: cloneJob(record) });
	} catch {
		cache.byName.delete(name);
	}
	cache.indexDirty = true;
	cache.dirMtimeMs = dirWasSynced ? dirMtimeOf(JOBS_DIR) : null;
}

/** Writes announce on the events channel AFTER the write lands (the
 *  notify-after-write law, beginTurn precedent) — jobs-changed is what
 *  retires the view's interval poll (push S4, 2026-10-02): dispatch cards,
 *  progress lines, settles, and aborts all surface as one fetch. */
function createJob(init: CreateJobInit): JobRecord {
	const now = new Date().toISOString();
	const record: JobRecord = {
		id: `job_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		kind: init.kind,
		chatId: init.chatId,
		toolCallId: init.toolCallId,
		...(init.input !== undefined ? { input: init.input } : {}),
		status: "running",
		activity: init.activity ?? "starting",
		createdAt: now,
		updatedAt: now,
		...(init.plugin ? { plugin: init.plugin } : {}),
	};
	fs.mkdirSync(/* turbopackIgnore: true */ JOBS_DIR, { recursive: true });
	writeJob(record);
	emit("jobs-changed", { chatId: init.chatId });
	return cloneJob(record);
}

function readJsonWithStatSync(file: string): { mtimeMs: number; size: number; parsed: unknown } | null {
	let fd: number;
	try {
		fd = fs.openSync(/* turbopackIgnore: true */ file, "r");
	} catch {
		return null;
	}
	try {
		const stat = fs.fstatSync(fd);
		if (stat.size === 0) return null;
		let buf: Buffer;
		if (stat.size <= scratchReadBuf.length) {
			buf = scratchReadBuf;
		} else if (stat.size <= SCRATCH_BUF_LIMIT) {
			scratchReadBuf = Buffer.allocUnsafe(stat.size);
			buf = scratchReadBuf;
		} else {
			buf = Buffer.allocUnsafe(stat.size);
		}
		let offset = 0;
		while (offset < stat.size) {
			const read = fs.readSync(fd, buf, offset, stat.size - offset, offset);
			if (read <= 0) break;
			offset += read;
		}
		const parsed: unknown = JSON.parse(buf.toString("utf-8", 0, offset));
		return { mtimeMs: stat.mtimeMs, size: stat.size, parsed };
	} catch {
		return null;
	} finally {
		fs.closeSync(fd);
	}
}

function readJobFileCached(name: string, file: string, cache: JobCacheState): JobRecord | null {
	const cached = cache.byName.get(name);
	if (cached) {
		let stat: fs.Stats;
		try {
			stat = fs.statSync(/* turbopackIgnore: true */ file);
		} catch {
			cache.byName.delete(name);
			cache.indexDirty = true;
			return null;
		}
		if (cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
			return cached.record;
		}
	}
	const loaded = readJsonWithStatSync(file);
	if (loaded && loaded.parsed && typeof loaded.parsed === "object" && !Array.isArray(loaded.parsed)) {
		const record = loaded.parsed as JobRecord;
		cache.byName.set(name, { file, mtimeMs: loaded.mtimeMs, size: loaded.size, record });
		cache.indexDirty = true;
		return record;
	}
	if (cache.byName.delete(name)) cache.indexDirty = true;
	return null;
}

function getJob(id: string): JobRecord | null {
	let name: string;
	try {
		name = jobFileName(id);
	} catch {
		return null;
	}
	const cache = cacheState();
	const file = cache.byName.get(name)?.file ?? path.join(/* turbopackIgnore: true */ JOBS_DIR, name);
	const record = readJobFileCached(name, file, cache);
	return record ? cloneJob(record) : null;
}

/** Merge a partial patch into the record (identity fields are immutable).
 *  An explicit patch.updatedAt is honored (tests pin deterministic order);
 *  otherwise the merge bumps it to now. */
function updateJob(id: string, patch: JobPatch): JobRecord | null {
	const record = getJob(id);
	if (!record) return null;
	const next: JobRecord = { ...record, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
	writeJob(next);
	// EVERY write, not just status flips: progress-line updates must reach
	// the dispatch cards (the view debounces the fetch bursts). A missing id
	// wrote nothing and stays silent.
	emit("jobs-changed", { chatId: next.chatId });
	return cloneJob(next);
}

/** All jobs, optionally scoped to one chat, newest activity first. */
function listJobs(chatId?: string): JobRecord[] {
	try {
		const cache = cacheState();
		let dirStat: fs.Stats;
		try {
			dirStat = fs.statSync(/* turbopackIgnore: true */ JOBS_DIR);
		} catch {
			fs.mkdirSync(/* turbopackIgnore: true */ JOBS_DIR, { recursive: true });
			dirStat = fs.statSync(/* turbopackIgnore: true */ JOBS_DIR);
		}
		const observedDirMtime = dirStat.mtimeMs;
		const entries = fs.readdirSync(/* turbopackIgnore: true */ JOBS_DIR);

		const dirChanged = !cache.indexLoaded || cache.dirMtimeMs === null || observedDirMtime !== cache.dirMtimeMs;
		if (dirChanged) {
			const seen = new Set<string>();
			for (let i = 0; i < entries.length; i++) {
				const name = entries[i]!;
				if (!name.endsWith(".json")) continue;
				if (!SAFE_JOB_ID_RE.test(name.slice(0, -5))) continue;
				seen.add(name);
			}
			for (const key of cache.byName.keys()) {
				if (!seen.has(key)) {
					cache.byName.delete(key);
					cache.indexDirty = true;
				}
			}
			for (const name of seen) {
				const file = cache.byName.get(name)?.file ?? path.join(/* turbopackIgnore: true */ JOBS_DIR, name);
				readJobFileCached(name, file, cache);
			}
			cache.indexLoaded = true;
			cache.dirMtimeMs = observedDirMtime;
			if (cache.indexDirty) rebuildIndex(cache);
		} else {
			let cachedHits = 0;
			let sawUncached = false;
			for (let i = 0; i < entries.length; i++) {
				const name = entries[i]!;
				if (!name.endsWith(".json")) continue;
				if (cache.byName.has(name)) {
					cachedHits++;
					continue;
				}
				const id = name.slice(0, -5);
				if (!SAFE_JOB_ID_RE.test(id)) continue;
				readJobFileCached(name, path.join(/* turbopackIgnore: true */ JOBS_DIR, name), cache);
				sawUncached = true;
			}
			if (cachedHits !== cache.byName.size || sawUncached) {
				const seen = new Set<string>();
				for (let i = 0; i < entries.length; i++) {
					const name = entries[i]!;
					if (name.endsWith(".json")) seen.add(name);
				}
				for (const key of cache.byName.keys()) {
					if (!seen.has(key)) {
						cache.byName.delete(key);
						cache.indexDirty = true;
					}
				}
			}
			if (cache.indexDirty) rebuildIndex(cache);
			if (chatId !== undefined) {
				for (const job of [...(cache.byChat.get(chatId) ?? [])]) {
					let name: string;
					try {
						name = jobFileName(job.id);
					} catch {
						continue;
					}
					const file = cache.byName.get(name)?.file ?? path.join(/* turbopackIgnore: true */ JOBS_DIR, name);
					readJobFileCached(name, file, cache);
				}
			} else {
				for (const name of [...cache.activeNames]) {
					const file = cache.byName.get(name)?.file ?? path.join(/* turbopackIgnore: true */ JOBS_DIR, name);
					readJobFileCached(name, file, cache);
				}
			}
			if (cache.indexDirty) rebuildIndex(cache);
		}

		return (chatId === undefined ? cache.allJobs : (cache.byChat.get(chatId) ?? [])).map(cloneJob);
	} catch {
		return [];
	}
}

/** The job fulfilling a given tool part, if any (spawn-hook dedup). */
function findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null {
	return listJobs(chatId).find((j) => j.toolCallId === toolCallId) ?? null;
}

/** Delete every job record file for a chat (session-deletion wave 6) —
 *  running or finished, they are the chat's records and die with it.
 *  Returns how many files were removed. The deletion route refuses while
 *  jobs are still running, so every record here is terminal. */
function deleteJobsForChat(chatId: string): number {
	const targets = listJobs(chatId);
	if (targets.length === 0) return 0;
	const cache = cacheState();
	const preDirMtime = cache.indexLoaded ? dirMtimeOf(JOBS_DIR) : null;
	const dirWasSynced = cache.indexLoaded && cache.dirMtimeMs !== null && preDirMtime === cache.dirMtimeMs;
	let removed = 0;
	for (const job of targets) {
		try {
			const name = jobFileName(job.id);
			const file = path.join(/* turbopackIgnore: true */ JOBS_DIR, name);
			fs.unlinkSync(file);
			cache.byName.delete(name);
			cache.indexDirty = true;
			removeLeftoverTemps(file);
			removed++;
		} catch {
			/* already gone — the count is best-effort truth */
		}
	}
	// Only when something actually died — a zero-file delete wrote nothing
	// (the endTurn present-entry law).
	if (removed > 0) {
		cache.dirMtimeMs = dirWasSynced ? dirMtimeOf(JOBS_DIR) : null;
		emit("jobs-changed", { chatId });
	}
	return removed;
}

export const jobStore: JobStore = {
	createJob,
	getJob,
	updateJob,
	listJobs,
	findJobByToolCallId,
	deleteJobsForChat,
};
