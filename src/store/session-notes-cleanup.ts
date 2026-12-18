import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { safePluginDataDirectory } from "./plugin-data-paths.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const ID = "session-notes";
const validId = (id: string) => /^[A-Za-z0-9_-]{1,250}$/.test(id) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id);
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const isDigest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

interface Paths { data: string; chats: string }
interface Receipt { version: 1; id: string; scope: string; note: string }
export type SessionNoteCleanup = "pending" | "retained";

function noteDirectory(paths: Paths) {
	const root = fs.lstatSync(paths.data, { throwIfNoEntry: false });
	if (!root) return null;
	if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("Unsafe learning data directory");
	return safePluginDataDirectory(paths.data, ID, { ids: [ID], directory: path.join(/* turbopackIgnore: true */ paths.data, "core-plugin-data") });
}

function noteFile(directory: string, id: string) {
	return path.join(/* turbopackIgnore: true */ directory, id + ".md");
}

function fingerprint(file: string) {
	const stat = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
	if (!stat) return null;
	if (!stat.isFile() || stat.nlink !== 1n) throw new Error("Unsafe Session Notes file");
	return hash([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"));
}

function chatFile(paths: Paths, id: string) {
	return path.join(/* turbopackIgnore: true */ paths.chats, id + ".json");
}

function scopeOf(paths: Paths, notes: string) {
	// Chats can be an intentional junction. A retry applies only to the same
	// physical directories, never a temporarily missing/moved profile.
	return hash(JSON.stringify([paths.chats, notes].map(directory => {
		const stat = fs.statSync(directory, { bigint: true });
		if (!stat.isDirectory()) throw new Error("Unsafe session cleanup directory");
		return [fs.realpathSync(/* turbopackIgnore: true */ directory), String(stat.dev), String(stat.ino)];
	})));
}

function retryDirectory(notes: string, create = false) {
	const directory = path.join(/* turbopackIgnore: true */ notes, ".delete-retries");
	if (create && !fs.lstatSync(directory, { throwIfNoEntry: false })) fs.mkdirSync(directory, { mode: 0o700 });
	const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
	if (!stat) return null;
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe Session Notes retry directory");
	return directory;
}

const receiptName = (id: string) => hash(id) + ".json";

type DeletionCandidate = { state: "gone" | "retain" } | { state: "removable"; file: string; directory: string };

function deletionCandidate(paths: Paths, receipt: Receipt): DeletionCandidate {
	const directory = noteDirectory(paths);
	if (!directory || scopeOf(paths, directory) !== receipt.scope ||
		fs.lstatSync(chatFile(paths, receipt.id), { throwIfNoEntry: false })) return { state: "retain" };
	const file = noteFile(directory, receipt.id), current = fingerprint(file);
	// A restored lesson or independently replaced note invalidates the receipt.
	if (current === null) return { state: "gone" };
	return current === receipt.note ? { state: "removable", file, directory } : { state: "retain" };
}

/** Capture the exact note before the local server enters its delete block.
 * "Missing chat" is only ever a veto check after a POSITIVE deletion result,
 * not authorization. No plugin code, activation or third-party files involved. */
export function prepareSessionNoteCleanup(paths: Paths, id: string): (() => SessionNoteCleanup | undefined) | undefined {
	if (!validId(id)) return;
	let receipt: Receipt;
	try {
		const directory = noteDirectory(paths);
		if (!directory) return;
		const note = fingerprint(noteFile(directory, id));
		if (!note) return;
		const chat = fs.lstatSync(chatFile(paths, id), { throwIfNoEntry: false });
		if (!chat?.isFile() || chat.nlink !== 1) return () => "retained";
		receipt = { version: 1, id, scope: scopeOf(paths, directory), note };
	} catch { return () => "retained"; }
	return () => {
		try {
			const candidate = deletionCandidate(paths, receipt);
			if (candidate.state !== "removable") return candidate.state === "retain" ? "retained" : undefined;
			try { fs.unlinkSync(candidate.file); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
				// Typically a Windows scanner/file lock. Record only this positively
				// confirmed deletion; successful deletes never create a receipt.
				const retry = deletionCandidate(paths, receipt);
				if (retry.state !== "removable") return retry.state === "retain" ? "retained" : undefined;
				const directory = retryDirectory(retry.directory, true)!;
				const name = receiptName(id);
				const file = path.join(/* turbopackIgnore: true */ directory, name);
				if (fs.lstatSync(file, { throwIfNoEntry: false })) readReceipt(file, name);
				writeFileAtomicSync(file, JSON.stringify(receipt), { mode: 0o600 });
				return "pending";
			}
		} catch { return "retained"; }
	};
}

function readReceipt(file: string, name: string): Receipt {
	const before = fs.lstatSync(file);
	if (!before.isFile() || before.nlink !== 1 || before.size > 1024) throw new Error("Unsafe Session Notes receipt");
	const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
	try {
		const stat = fs.fstatSync(fd);
		if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== before.dev || stat.ino !== before.ino || stat.size > 1024) throw new Error("Unsafe Session Notes receipt");
		const bytes = Buffer.alloc(stat.size);
		if (fs.readSync(fd, bytes) !== bytes.length || fs.fstatSync(fd).size !== bytes.length) throw new Error("Changed Session Notes receipt");
		const row = JSON.parse(bytes.toString("utf8")) as Receipt;
		if (row?.version !== 1 || typeof row.id !== "string" || !validId(row.id) || receiptName(row.id) !== name ||
			!isDigest(row.scope) || !isDigest(row.note)) throw new Error("Invalid Session Notes receipt");
		return row;
	} finally { fs.closeSync(fd); }
}

/** At boot, inspect only this private receipt namespace, not chats or notes.
 * Any ambiguous state retains the note. Replaying a successful unlink is a no-op. */
export async function retrySessionNoteCleanup(paths: Paths): Promise<void> {
	try {
		const notes = noteDirectory(paths);
		const receipts = notes && retryDirectory(notes);
		if (!receipts) return;
		const opened = fs.lstatSync(receipts, { bigint: true });
		// Stream this private queue. Locked/invalid receipts cannot starve the
		// next entry, and even a large retry queue won't block server startup.
		const dir = await fs.promises.opendir(/* turbopackIgnore: true */ receipts);
		for await (const entry of dir) {
			if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
			if (noteDirectory(paths) !== notes || retryDirectory(notes) !== receipts) return;
			const current = fs.lstatSync(receipts, { bigint: true });
			if (opened.dev !== current.dev || opened.ino !== current.ino) return;
			const file = path.join(/* turbopackIgnore: true */ receipts, entry.name);
			try {
				const receipt = readReceipt(file, entry.name);
				const candidate = deletionCandidate(paths, receipt);
				if (candidate.state === "removable") {
					try { fs.unlinkSync(candidate.file); }
					catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
				} else if (candidate.state === "retain") console.warn("[session-notes] Saved-note cleanup skipped after storage or session changed.");
				fs.unlinkSync(file);
			} catch {
				// Locks and unverified paths are not permission to delete or
				// start guessing ownership. Try this same receipt on another boot.
				console.warn("[session-notes] Saved-note cleanup remains pending.");
			}
		}
	} catch { console.warn("[session-notes] Could not inspect saved-note cleanup receipts."); }
}

export function sessionNoteCleanupWarning(results: readonly SessionNoteCleanup[]): string | undefined {
	if (!results.length) return;
	const pending = results.filter(result => result === "pending").length;
	const retained = results.length - pending;
	return [
		pending ? (pending === 1 ? "One Session Notes file couldn't be removed. LearnHarness will retry when it starts." : "Some Session Notes files couldn't be removed. LearnHarness will retry when it starts.") : "",
		retained ? (retained === 1 ? "One Session Notes file couldn't be verified or removed safely and may remain in the learning data folder." : "Some Session Notes files couldn't be verified or removed safely and may remain in the learning data folder.") : "",
	].filter(Boolean).join(" ");
}
