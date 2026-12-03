// Temp file, fsync, rename. Limits:
// - The folder is not fsynced, so this protects against interrupted writes, not power loss.
// - No locking: two writers of one file race and the last one wins.
// - Windows refuses to rename over a file another process holds open (antivirus, indexer). The rename
//   is retried for ~100 ms; after that only allowInPlaceFallback callers write in place, never via a symlink.
// - Rename replaces the named path, including a symlink, not its target.
// - Crashes can leave `<file>.tmp-<uuid>`; store listings only read .json/.md names, so they skip it.
// - New files get `mode` (default 0o666 minus umask), not the old file's.

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const TEMP_MARKER = ".tmp-";
const RENAME_RETRY_MS = 100;

// If the in-place fallback fails midway, the temp file keeps the complete new bytes.
export function writeFileAtomicSync(file: string, text: string, options?: { mode?: number; allowInPlaceFallback?: boolean }): void {
	const tmp = `${file}${TEMP_MARKER}${randomUUID()}`;
	let target: number;
	try {
		const fd = fs.openSync(tmp, "wx", options?.mode ?? 0o666);
		try {
			if (options?.mode !== undefined) fs.fchmodSync(fd, options.mode); // umask may have cleared bits of the create mode
			fs.writeFileSync(fd, text, "utf-8");
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
		if (renameRetryingSync(tmp, file, options?.allowInPlaceFallback ?? false)) return;
		target = fs.openSync(file, "w"); // still held after the retry: save in place
	} catch (error) {
		removeTemp(tmp);
		throw error;
	}
	try {
		fs.writeFileSync(target, text, "utf-8"); // if this fails, the temp is kept: it is the only complete copy
	} finally {
		fs.closeSync(target);
	}
	console.warn(`[store] ${file} is held open by another program; saved it in place`);
	removeTemp(tmp);
}

// Call after deleting `file`, or leftovers would keep the deleted record's newest bytes on disk.
export function removeLeftoverTemps(file: string): void {
	const prefix = `${path.basename(file)}${TEMP_MARKER}`;
	let names: string[];
	try {
		names = fs.readdirSync(path.dirname(file));
	} catch (error) {
		// Report, don't throw: the record itself is already deleted.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not look for temp files beside ${file}:`, error);
		return;
	}
	for (const name of names) if (name.startsWith(prefix)) removeTemp(path.join(path.dirname(file), name));
}

function renameRetryingSync(tmp: string, file: string, allowInPlaceFallback: boolean): boolean {
	const deadline = Date.now() + RENAME_RETRY_MS;
	for (let delay = 5; ; delay = Math.min(delay * 2, 40)) {
		try {
			fs.renameSync(tmp, file);
			return true;
		} catch (error) {
			if (!isSharingViolation(error, file)) throw error;
			if (Date.now() >= deadline) {
				// Opening a symlink with "w" would truncate its target instead of replacing the path.
				if (allowInPlaceFallback && !fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
				throw error;
			}
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay); // sleep without spinning
		}
	}
}

// Read-only targets fail with the same error, but waiting can't fix those.
function isSharingViolation(error: unknown, file: string): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	if (process.platform !== "win32" || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) return false;
	let stat: fs.Stats | undefined;
	try {
		stat = fs.statSync(file, { throwIfNoEntry: false });
	} catch {
		return false;
	}
	if (!stat) return true; // no target yet: the handle is on the temp file
	return stat.isFile() && (stat.mode & 0o200) !== 0;
}

function removeTemp(tmp: string): void {
	try {
		fs.unlinkSync(tmp); // not rmSync: on Node 25 for Windows it silently skips non-ASCII paths
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[store] could not remove temp file ${tmp}:`, error);
	}
}
