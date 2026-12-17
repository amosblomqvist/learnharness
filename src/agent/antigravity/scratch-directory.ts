import { lstat, mkdir, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { agyDiagnostic } from "./diagnostics.ts";

const MAX_RETRIES = 5;
const RETRY_DELAY_MS = 100;

function errorCode(error: unknown): string | undefined {
	return (error as NodeJS.ErrnoException | undefined)?.code;
}

async function existingWorkspace(path: string): Promise<boolean> {
	const stat = await lstat(path).catch(error => {
		if (errorCode(error) === "ENOENT") return undefined;
		throw error;
	});
	if (!stat) return false;
	if (!stat.isDirectory() || stat.isSymbolicLink() ||
		(typeof process.getuid === "function" && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
		throw new Error("Not a private working directory");
	}
	return true;
}

/** A resumable run keeps its deterministic cwd. Only a disposable one-shot
 * workspace has a removal callback, to be called after writer retirement. */
export async function createAcpScratchDirectory(path: string, keep: boolean): Promise<(() => Promise<void>) | undefined> {
	try {
		if (keep && await existingWorkspace(path)) return;
		await mkdir(path, { mode: 0o700 });
	} catch {
		throw new Error("Antigravity could not use its working folder. Check your system's temporary directory and retry.");
	}
	if (keep) return;
	return async () => {
		try {
			if (process.platform !== "win32") {
				await rm(path, { recursive: true, force: true, maxRetries: MAX_RETRIES, retryDelay: RETRY_DELAY_MS });
				return;
			}
			// Node's preflight lstat is outside fs.rm's built-in retries.
			for (let retry = 0; ; retry++) {
				try { await rm(path, { recursive: true, force: true }); return; }
				catch (error) {
					const code = errorCode(error);
					if (retry >= MAX_RETRIES || !["EBUSY", "EPERM", "EMFILE", "ENFILE", "ENOTEMPTY"].includes(code ?? "")) throw error;
					await delay(RETRY_DELAY_MS * (retry + 1));
				}
			}
		} catch (error) {
			const code = errorCode(error);
			agyDiagnostic("acp.scratch_cleanup_failed", { code: typeof code === "string" && /^(?:E[A-Z0-9]{2,19}|UNKNOWN)$/.test(code) ? code : null });
		}
	};
}
