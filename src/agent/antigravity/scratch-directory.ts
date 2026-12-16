import { lstat, mkdir, rm, rmdir } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { agyDiagnostic } from "./diagnostics.ts";

const MAX_RETRIES = 5;
const RETRY_DELAY_MS = 100;
const MAX_REMEMBERED_FAILURES = 256;

interface FailedCleanup {
	identity?: string;
	code: string | null;
	reclaiming?: boolean;
}

// A process restart deliberately loses this evidence. A deterministic path
// alone is not proof of ownership (another app process may even be using it).
const FAILURE_KEY = Symbol.for("lh.antigravity.scratch-cleanup-failures");
const shared = globalThis as typeof globalThis & { [FAILURE_KEY]?: Map<string, FailedCleanup> };
const failures = shared[FAILURE_KEY] ??= new Map();

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | undefined)?.code;
}

async function retryWindowsRemoval<T>(operation: () => Promise<T>, retryNonempty = false): Promise<T> {
	for (let retry = 0; ; retry++) {
		try { return await operation(); }
		catch (error) {
			const code = errorCode(error);
			const retryable = code === "EBUSY" || code === "EPERM" || code === "EMFILE" || code === "ENFILE"
				|| (retryNonempty && code === "ENOTEMPTY");
			if (retry >= MAX_RETRIES || !retryable) throw error;
			await delay(RETRY_DELAY_MS * (retry + 1));
		}
	}
}

async function directoryIdentity(path: string): Promise<string | undefined> {
	const stat = await lstat(path, { bigint: true });
	if (!stat.isDirectory() || stat.isSymbolicLink() || !stat.ino || !stat.birthtimeNs) return;
	return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function occupied(path: string, failure: FailedCleanup | undefined): Error {
	const code = failure?.code ? ` Previous cleanup error: ${failure.code}.` : "";
	return new Error(`Antigravity's temporary working folder already exists (${basename(path)}).${code} Quit LearnHarness and stop any running Antigravity CLI sessions. In your system's temporary directory, remove that folder only if it is empty, then reopen LearnHarness and retry.`);
}

async function removeRetiredEmptyDirectory(path: string, identity: string): Promise<boolean> {
	try {
		return await retryWindowsRemoval(async () => {
			if (await directoryIdentity(path) !== identity) return false;
			// The identity check and rmdir are not atomic against an external
			// path swap. Accept that residual race because non-recursive removal
			// cannot delete directory contents or follow a junction to its target.
			await rmdir(path);
			return true;
		});
	} catch (error) { return errorCode(error) === "ENOENT"; }
}

/** Acquire an empty cwd exclusively. The caller must retire its writer before
 * invoking the returned cleanup. A cleanup failure never invalidates output. */
export async function createAcpScratchDirectory(path: string): Promise<() => Promise<void>> {
	const windows = process.platform === "win32";
	const previous = windows ? failures.get(path) : undefined;
	if (previous?.reclaiming) throw occupied(path, previous);
	if (previous) previous.reclaiming = true;
	const create = () => mkdir(path, { mode: 0o700 });
	try {
		try { await create(); }
		catch (error) {
			if (errorCode(error) !== "EEXIST") throw error;
			if (!previous?.identity || !await removeRetiredEmptyDirectory(path, previous.identity)) throw occupied(path, previous);
			// Never adopt a leftover. If another process acquired this path
			// after removal, exclusive creation fails; don't touch it again.
			try { await create(); }
			catch (error) { throw errorCode(error) === "EEXIST" ? occupied(path, previous) : error; }
		}
		if (previous) failures.delete(path);
	} finally {
		if (previous) previous.reclaiming = false;
	}

	const identity = windows ? await directoryIdentity(path).catch(() => undefined) : undefined;
	return async () => {
		try {
			// Node's preflight lstat is outside fs.rm's built-in retries. Retry
			// the whole call on Windows, with the same total backoff budget.
			if (windows) await retryWindowsRemoval(() => rm(path, { recursive: true, force: true }), true);
			else await rm(path, { recursive: true, force: true, maxRetries: MAX_RETRIES, retryDelay: RETRY_DELAY_MS });
		} catch (error) {
			const rawCode = errorCode(error);
			const code = typeof rawCode === "string" && /^(?:E[A-Z0-9]{2,19}|UNKNOWN)$/.test(rawCode) ? rawCode : null;
			if (windows) {
				failures.set(path, { identity, code });
				if (failures.size > MAX_REMEMBERED_FAILURES) {
					for (const [oldPath, failure] of failures) {
						if (!failure.reclaiming) { failures.delete(oldPath); break; }
					}
				}
			}
			agyDiagnostic("acp.scratch_cleanup_failed", { code });
		}
	};
}
