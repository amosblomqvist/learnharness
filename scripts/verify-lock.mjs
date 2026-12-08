/**
 * Per-checkout verify lock: a file in the checkout's git dir (each worktree has its own) that
 * serializes `npm run verify` runs. Holder info is pid + hostname + start time. A lock is stale
 * when its holder pid is dead on this host, or when it is older than STALE_MS. The lock is created
 * atomically with its content (temp file + hard link). Only the process holding `<lock>.takeover` may
 * remove a stale lock, after reading it again, so a replacement lock is never removed. An empty or
 * unreadable lock counts as live until its mtime is older than GRACE_MS; so does a leftover takeover file.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

export const LOCK_NAME = "lh-verify.lock";
export const STALE_MS = 30 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
export const GRACE_MS = 10 * 1000;
export const LOCK_TIMEOUT_CODE = "LH_VERIFY_LOCK_TIMEOUT";
const POLL_MS = 1000;
const uniqueSuffix = () => `${process.pid}.${randomBytes(6).toString("hex")}`;

/** The lock file of a checkout; env LH_VERIFY_LOCK_FILE overrides it (tests running verify inside verify). */
export function resolveLockPath(cwd) {
	if (process.env.LH_VERIFY_LOCK_FILE) return path.resolve(process.env.LH_VERIFY_LOCK_FILE);
	const gitDir = execFileSync("git", ["rev-parse", "--git-dir"], { cwd, encoding: "utf8" }).trim();
	return path.join(path.resolve(cwd, gitDir), LOCK_NAME);
}

function pidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

function readLock(file) {
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return null;
	}
}

function isStale(file, info, now) {
	if (info === null) {
		try {
			return now - fs.statSync(file).mtimeMs > GRACE_MS;
		} catch {
			return true;
		}
	}
	const started = Number(info.startedAt);
	if (!Number.isFinite(started) || now - started > STALE_MS) return true;
	if (info.hostname === os.hostname() && Number.isInteger(info.pid) && !pidAlive(info.pid)) return true;
	return false;
}

function tryCreate(file) {
	const info = { pid: process.pid, hostname: os.hostname(), startedAt: Date.now() };
	const tmp = `${file}.${uniqueSuffix()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(info));
	try {
		fs.linkSync(tmp, file);
		return true;
	} catch (error) {
		if (error.code === "EEXIST") return false;
		throw error;
	} finally {
		fs.rmSync(tmp, { force: true });
	}
}

/** Removes the lock if it is still stale. False when another process is already taking it over. */
function takeOver(file) {
	const guard = `${file}.takeover`;
	try {
		fs.writeFileSync(guard, "", { flag: "wx" });
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
		if (isStale(guard, null, Date.now())) fs.rmSync(guard, { force: true });
		return false;
	}
	try {
		if (isStale(file, readLock(file), Date.now())) fs.rmSync(file, { force: true });
		return true;
	} finally {
		fs.rmSync(guard, { force: true });
	}
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Acquires the lock, waiting while a live holder owns it. Returns a release function.
 * @param {string} file
 * @param {{ timeoutMs?: number, pollMs?: number, log?: (line: string) => void }} [options]
 */
export async function acquireLock(file, options = {}) {
	const timeoutMs = options.timeoutMs ?? (Number(process.env.LH_VERIFY_LOCK_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);
	const pollMs = options.pollMs ?? POLL_MS;
	const log = options.log ?? ((line) => console.log(line));
	const deadline = Date.now() + timeoutMs;
	let announced = null;
	for (;;) {
		if (tryCreate(file)) break;
		const info = readLock(file);
		if (isStale(file, info, Date.now()) && takeOver(file)) continue;
		const holder = info?.pid ?? "unknown";
		if (announced !== holder) {
			log(`[verify] waiting for lock held by pid ${holder}`);
			announced = holder;
		}
		if (Date.now() >= deadline) {
			throw Object.assign(new Error(`timed out after ${timeoutMs}ms waiting for verify lock held by pid ${holder} (${file})`), {
				code: LOCK_TIMEOUT_CODE,
				holderPid: holder,
			});
		}
		await sleep(pollMs);
	}

	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		process.off("exit", release);
		const info = readLock(file);
		if (info && info.pid === process.pid) fs.rmSync(file, { force: true });
	};
	process.on("exit", release);
	return release;
}
