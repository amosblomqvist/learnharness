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
import { emit, subscribe } from "../core/events.ts";
import type { JobStore } from "../core/ports.ts";
import type { CreateJobInit, JobPatch } from "../core/ports.ts";
import type { JobRecord } from "../core/contracts.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

/** Background jobs (data/jobs). Not in config.ts PATHS (orchestrator-owned). */
const JOBS_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "jobs");

function jobFile(id: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid job id: ${id}`);
	return path.join(/* turbopackIgnore: true */ JOBS_DIR, `${id}.json`);
}

/** Use the shared retry/cleanup law, but never truncate a plugin-linked job.
 * Metadata also makes a builtin job strict: accepted plugin linkage must stay
 * readable even when its worker is native. A malformed/missing plugin identity
 * cannot grant plugin-kind jobs permission to fall back in place. */
function writeJob(record: JobRecord): void {
	const strict = record.kind === "plugin" || record.plugin !== undefined;
	writeFileAtomicSync(jobFile(record.id), JSON.stringify(record, null, "\t"), {
		allowInPlaceFallback: !strict,
		...(strict ? { mode: 0o600 } : {}),
	});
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
		return JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ jobFile(id), "utf-8")) as JobRecord;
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

function readJobFiles(): JobRecord[] {
	fs.mkdirSync(JOBS_DIR, { recursive: true });
	return fs
		.readdirSync(/* turbopackIgnore: true */ JOBS_DIR)
		.filter((f) => f.endsWith(".json"))
		.map((f) => getJob(f.slice(0, -5)))
		.filter((job): job is JobRecord => job !== null);
}

function newestFirst(a: JobRecord, b: JobRecord): number {
	return b.updatedAt.localeCompare(a.updatedAt);
}

/** All jobs for a chat, newest activity first. */
function listJobs(chatId: string): JobRecord[] {
	try {
		return readJobFiles().filter((job) => job.chatId === chatId).sort(newestFirst);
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
		for (const job of readJobFiles()) {
			if (!included.has(job.chatId)) continue;
			const jobs = grouped.get(job.chatId);
			if (jobs) jobs.push(job);
			else grouped.set(job.chatId, [job]);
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

function listJobsForChats(chatIds: ReadonlySet<string>): Map<string, JobRecord[]> | null {
	const byChat = new Map<string, JobRecord[]>();
	try {
		fs.mkdirSync(JOBS_DIR, { recursive: true });
		for (const f of fs.readdirSync(/* turbopackIgnore: true */ JOBS_DIR)) {
			if (!f.endsWith(".json")) continue;
			const id = f.slice(0, -5);
			const job = getJob(id);
			// A failed read could be transient. Do not treat it as an empty
			// shared inventory and hide a job from another chat's later gate.
			// A mismatched record also needs the existing per-chat behavior.
			if (!job || job.id !== id) return null;
			if (!chatIds.has(job.chatId)) continue;
			const list = byChat.get(job.chatId);
			if (list) list.push(job);
			else byChat.set(job.chatId, [job]);
		}
		// Keep newest-first order. If a record can't be sorted, fall back
		// to the individual read so one corrupt chat doesn't hide another.
		for (const list of byChat.values()) list.sort(newestFirst);
	} catch { return null; }
	return byChat;
}

type DeletionJobs = Pick<JobStore, "listJobs" | "deleteJobsForChat">;

/** One fresh, lazy directory scan for a synchronous deletion phase. No
 * job snapshot crosses the awaited wind-down or survives this callback.
 * Store notifications can be synchronous, so a change to any remaining
 * target invalidates the snapshot before that chat's next gate. */
function withDeletionJobs<T>(chatIds: readonly string[], run: (jobs: DeletionJobs) => T): T {
	if (chatIds.length <= 1) return run(jobStore);
	const targets = new Set(chatIds);
	const processed = new Set<string>();
	let byChat: ReturnType<typeof listJobsForChats> | undefined;
	const resolve = (...args: Parameters<JobStore["listJobs"]>): JobRecord[] => {
		const [chatId] = args;
		if (chatId === undefined || !targets.has(chatId) || processed.has(chatId)) return listJobs(...args);
		if (byChat === undefined) byChat = listJobsForChats(targets);
		return byChat ? byChat.get(chatId) ?? [] : listJobs(chatId);
	};
	const unsubscribe = subscribe((event) => {
		if (event.type === "jobs-changed" &&
			(event.chatId === undefined || (targets.has(event.chatId) && !processed.has(event.chatId)))) {
			byChat = undefined;
		}
	});
	try {
		return run({
			listJobs: resolve,
			deleteJobsForChat(chatId) {
				const jobs = resolve(chatId);
				processed.add(chatId);
				return deleteListedJobs(chatId, jobs);
			},
		});
	} finally {
		unsubscribe();
		targets.clear();
		byChat = undefined;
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
	return deleteListedJobs(chatId, listJobs(chatId));
}

function deleteListedJobs(chatId: string, jobs: readonly JobRecord[]): number {
	let removed = 0;
	for (const job of jobs) {
		try {
			fs.unlinkSync(jobFile(job.id));
			removeLeftoverTemps(jobFile(job.id));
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

export const jobStore = {
	createJob,
	getJob,
	updateJob,
	listJobs,
	listJobsByChat,
	findJobByToolCallId,
	deleteJobsForChat,
	withDeletionJobs,
} satisfies JobStore & { listJobsByChat: typeof listJobsByChat; withDeletionJobs: typeof withDeletionJobs };
