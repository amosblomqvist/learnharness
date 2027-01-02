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

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import type { JobStore } from "../core/ports.ts";
import type { CreateJobInit, JobPatch } from "../core/ports.ts";
import type { JobRecord } from "../core/contracts.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import { getGlobalMap, stampMatches, statFileAsync, statFileSync, type FileStamp } from "./stat-cache.ts";

/** Background jobs (data/jobs). Not in config.ts PATHS (orchestrator-owned). */
const JOBS_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "jobs");

interface CachedJob {
	stamp: FileStamp;
	record: JobRecord;
}

const jobCache = getGlobalMap<CachedJob>(Symbol.for("lh.cache.jobs"));

function jobFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid job id: ${id}`);
	return path.join(/* turbopackIgnore: true */ JOBS_DIR, `${id}.json`);
}

function readJobRawSync(file: string, nowMs: number = Date.now()): JobRecord | null {
	const live = statFileSync(file);
	if (!live) {
		jobCache.delete(file);
		return null;
	}
	const cached = jobCache.get(file);
	if (cached && stampMatches(cached.stamp, live, nowMs)) return cached.record;
	try {
		const record = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")) as JobRecord;
		jobCache.set(file, { stamp: live, record });
		return record;
	} catch {
		jobCache.delete(file);
		return null;
	}
}

async function readJobRawAsync(file: string, nowMs: number): Promise<JobRecord | null> {
	const live = await statFileAsync(file);
	if (!live) {
		jobCache.delete(file);
		return null;
	}
	const cached = jobCache.get(file);
	if (cached && stampMatches(cached.stamp, live, nowMs)) return cached.record;
	try {
		const record = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf-8")) as JobRecord;
		jobCache.set(file, { stamp: live, record });
		return record;
	} catch {
		jobCache.delete(file);
		return null;
	}
}

function pruneDeletedJobCache(liveFiles: Set<string>): void {
	const prefix = `${JOBS_DIR}${path.sep}`;
	for (const key of jobCache.keys()) {
		if (key.startsWith(prefix) && !liveFiles.has(key)) jobCache.delete(key);
	}
}

/** Use the shared retry/cleanup law, but never truncate a plugin-linked job.
 * Metadata also makes a builtin job strict: accepted plugin linkage must stay
 * readable even when its worker is native. A malformed/missing plugin identity
 * cannot grant plugin-kind jobs permission to fall back in place. */
function writeJob(record: JobRecord): void {
	const strict = record.kind === "plugin" || record.plugin !== undefined;
	const file = jobFile(record.id);
	writeFileAtomicSync(file, JSON.stringify(record, null, "\t"), {
		allowInPlaceFallback: !strict,
		...(strict ? { mode: 0o600 } : {}),
	});
	jobCache.delete(file);
	if (strict && process.platform !== "win32") {
		const directory = fs.openSync(JOBS_DIR, "r");
		try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
	}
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
	fs.mkdirSync(JOBS_DIR, { recursive: true });
	writeJob(record);
	emit("jobs-changed", { chatId: init.chatId });
	return record;
}

function getJob(id: string): JobRecord | null {
	try {
		const record = readJobRawSync(jobFile(id));
		return record ? structuredClone(record) : null;
	} catch {
		return null;
	}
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
	return next;
}

function newestFirst(a: JobRecord, b: JobRecord): number {
	return b.updatedAt.localeCompare(a.updatedAt);
}

function readAllJobsRawSync(): JobRecord[] {
	const names = fs.readdirSync(/* turbopackIgnore: true */ JOBS_DIR);
	const nowMs = Date.now();
	const liveFiles = new Set<string>();
	const out: JobRecord[] = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const id = name.slice(0, -5);
		if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
		const file = path.join(/* turbopackIgnore: true */ JOBS_DIR, name);
		liveFiles.add(file);
		const job = readJobRawSync(file, nowMs);
		if (job) out.push(job);
	}
	pruneDeletedJobCache(liveFiles);
	return out;
}

async function readAllJobsRawAsync(): Promise<JobRecord[]> {
	try {
		const names = await fs.promises.readdir(/* turbopackIgnore: true */ JOBS_DIR);
		const nowMs = Date.now();
		const files: string[] = [];
		const liveFiles = new Set<string>();
		for (const name of names) {
			if (!name.endsWith(".json")) continue;
			const id = name.slice(0, -5);
			if (!/^[A-Za-z0-9_-]+$/.test(id)) continue;
			const file = path.join(/* turbopackIgnore: true */ JOBS_DIR, name);
			liveFiles.add(file);
			files.push(file);
		}
		const records = await Promise.all(files.map((file) => readJobRawAsync(file, nowMs)));
		pruneDeletedJobCache(liveFiles);
		const out: JobRecord[] = [];
		for (const job of records) if (job) out.push(job);
		return out;
	} catch {
		return [];
	}
}

/** Async stat-validated scan of all jobs in data/jobs/. Runs stats/reads
 *  concurrently across libuv's threadpool without blocking the event loop. */
export async function listAllJobsAsync(): Promise<JobRecord[]> {
	const raw = await readAllJobsRawAsync();
	return raw.map((job) => structuredClone(job));
}

/** Async stat-validated scan returning only jobs matching predicate (clones
 *  only matched records — avoids cloning hundreds of terminal jobs). */
export async function listMatchingJobsAsync(predicate: (job: Readonly<JobRecord>) => boolean): Promise<JobRecord[]> {
	const raw = await readAllJobsRawAsync();
	const out: JobRecord[] = [];
	for (const job of raw) {
		if (predicate(job)) out.push(structuredClone(job));
	}
	return out;
}

/** All jobs for a chat, newest activity first. */
function listJobs(chatId: string): JobRecord[] {
	try {
		return readAllJobsRawSync()
			.filter((job) => job.chatId === chatId)
			.map((job) => structuredClone(job))
			.sort(newestFirst);
	} catch {
		return [];
	}
}

/** One scan for several chats, with the same ordering and read policy as listJobs. */
function listJobsByChat(chatIds: readonly string[]): Map<string, JobRecord[]> {
	const grouped = new Map<string, JobRecord[]>();
	if (!chatIds.length) return grouped;
	const included = new Set(chatIds);
	try {
		for (const job of readAllJobsRawSync()) {
			if (!included.has(job.chatId)) continue;
			const copy = structuredClone(job);
			const jobs = grouped.get(copy.chatId);
			if (jobs) jobs.push(copy);
			else grouped.set(copy.chatId, [copy]);
		}
	} catch {
		return new Map();
	}
	for (const [chatId, jobs] of grouped) {
		try {
			jobs.sort(newestFirst);
		} catch {
			// Like listJobs, an unsortable list is empty for this chat only.
			grouped.delete(chatId);
		}
	}
	return grouped;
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
	let removed = 0;
	for (const job of listJobs(chatId)) {
		try {
			const file = jobFile(job.id);
			fs.unlinkSync(file);
			jobCache.delete(file);
			removeLeftoverTemps(file);
			removed++;
		} catch {
			/* already gone — the count is best-effort truth */
		}
	}
	// Only when something actually died — a zero-file delete wrote nothing
	// (the endTurn present-entry law).
	if (removed > 0) emit("jobs-changed", { chatId });
	return removed;
}

export const jobStore: JobStore & { listJobsByChat: typeof listJobsByChat } = {
	createJob,
	getJob,
	updateJob,
	listJobs,
	listJobsByChat,
	findJobByToolCallId,
	deleteJobsForChat,
};
