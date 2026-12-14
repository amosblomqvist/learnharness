/**
 * Only this profile's successful native deletions authorize a plugin purge.
 * In particular, a missing chat (or getChat() refusing to parse one) isn't
 * evidence: another process can restore or relocate the chat directory.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ChatDeleteMode } from "../core/graph-deletion.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const SESSION = /^[A-Za-z0-9_-]+$/;
const RECEIPT = /^deleted-([A-Za-z0-9_-]+)\.json$/;
const STARTUP_LIMIT = 16;

export function createPluginSessionCleanup(paths: { data: string; chats: string }, purge: (id: string) => void) {
	// Deliberately outside chats/, graph/ and the plugin's own namespace.
	const directory = path.join(/* turbopackIgnore: true */ paths.data, "private-plugin-session-cleanup");
	const file = (id: string) => path.join(/* turbopackIgnore: true */ directory, "deleted-" + id + ".json");

	function available(create = false): boolean {
		const root = fs.lstatSync(paths.data, { throwIfNoEntry: false });
		if (!root && !create) return false;
		if (!root?.isDirectory() || root.isSymbolicLink()) throw new Error("Unsafe session cleanup root");
		if (create) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
		const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
		if (!stat) return false;
		if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe session cleanup directory");
		return true;
	}

	// The chats folder may be an intentional junction. A missing, inaccessible
	// or retargeted folder must not make all of its sessions look deleted.
	function scope(): string {
		const stat = fs.statSync(paths.chats, { bigint: true });
		if (!stat.isDirectory()) throw new Error("Cannot verify session directory");
		return createHash("sha256").update(JSON.stringify([
			fs.realpathSync(/* turbopackIgnore: true */ paths.data),
			fs.realpathSync(/* turbopackIgnore: true */ paths.chats),
			String(stat.dev), String(stat.ino),
		])).digest("hex");
	}
	const exists = (id: string) => fs.lstatSync(path.join(/* turbopackIgnore: true */ paths.chats, id + ".json"), { throwIfNoEntry: false });
	const encode = (id: string, mode: ChatDeleteMode, bucket: string) => JSON.stringify({ version: 1, sessionId: id, mode, scope: bucket });

	function receipt(id: string): ChatDeleteMode | undefined {
		if (!SESSION.test(id) || !available()) return;
		const target = file(id);
		const before = fs.lstatSync(target, { throwIfNoEntry: false });
		if (!before) return;
		if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 1024) throw new Error("Unsafe session cleanup receipt");
		const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
		try {
			const after = fs.fstatSync(fd);
			if (!after.isFile() || after.nlink !== 1 || before.dev !== after.dev || before.ino !== after.ino || after.size > 1024) throw new Error("Session cleanup receipt changed");
			const text = fs.readFileSync(fd, "utf8"), bucket = scope();
			for (const mode of ["preserve-graph", "delete-nodes"] as const) {
				if (text === encode(id, mode, bucket)) return mode;
			}
			throw new Error("Unrecognized session cleanup receipt");
		} finally { fs.closeSync(fd); }
	}

	function finish(id: string) {
		purge(id); // Partial failure leaves the receipt for an idempotent retry.
		fs.unlinkSync(file(id));
	}

	/** Reserve durable space before unlinking, then publish only on a positive
	 * native deletion. A crash between those operations leaves an ignored
	 * temp, never permission to infer a deletion from a missing chat. */
	function removeAndConfirm(id: string, mode: ChatDeleteMode, removeNative: () => boolean): false | (() => void) {
		if (!SESSION.test(id) || !available(true) || fs.lstatSync(file(id), { throwIfNoEntry: false })) throw new Error("Cannot create session cleanup receipt");
		const saved = exists(id);
		if (!saved?.isFile() || saved.isSymbolicLink() || saved.nlink !== 1) throw new Error("Unsafe native session record");
		const bucket = scope(), text = encode(id, mode, bucket);
		const temp = file(id) + ".tmp-" + randomUUID();
		const fd = fs.openSync(temp, "wx", 0o600);
		let published = false;
		try {
			try {
				fs.writeFileSync(fd, text, "utf8");
				fs.fsyncSync(fd);
			} finally { fs.closeSync(fd); }
			if (!removeNative()) return false;
			if (exists(id) || bucket !== scope()) throw new Error("Session storage changed during deletion");
			try {
				fs.renameSync(temp, file(id));
				published = true;
			} catch (error) {
				// A scanner can hold the private temp on Windows. The original
				// deletion still authorizes a fresh atomic publication.
				try { writeFileAtomicSync(file(id), text, { mode: 0o600, allowInPlaceFallback: false }); }
				catch (fallback) {
					console.error("[plugins] Could not persist session cleanup receipt", error, fallback);
					return () => purge(id); // still try synchronously, never infer later
				}
			}
			return () => finish(id);
		} finally {
			if (!published) {
				try { fs.unlinkSync(temp); }
				catch (error) { console.warn("[plugins] Could not remove unused session cleanup temp", error); }
			}
		}
	}

	function retry(id: string, requested?: ChatDeleteMode): "none" | "restored" | "mode_changed" | "cleaned" {
		const mode = receipt(id);
		if (!mode) return "none";
		// Even a future-version record, directory or broken link vetoes replay.
		// Retire the obsolete authorization so external removal can't revive it.
		if (exists(id)) {
			fs.unlinkSync(file(id));
			return "restored";
		}
		if (requested && requested !== mode) return "mode_changed";
		finish(id);
		return "cleaned";
	}

	/** Bounded boot replay. No scan of chats or plugin data for orphans. */
	function recover(): void {
		try {
			if (!available()) return;
			const dir = fs.opendirSync(/* turbopackIgnore: true */ directory);
			try {
				for (let i = 0; i < STARTUP_LIMIT; i++) {
					const entry = dir.readSync();
					if (!entry) break;
					const id = RECEIPT.exec(entry.name)?.[1];
					if (!id) continue; // includes incomplete atomic-write temps
					try { retry(id); }
					catch (error) { console.error("[plugins] Session data cleanup remains pending", error); }
				}
			} finally { dir.closeSync(); }
		} catch (error) { console.error("[plugins] Could not inspect session cleanup receipts", error); }
	}

	return { removeAndConfirm, retry, recover };
}
