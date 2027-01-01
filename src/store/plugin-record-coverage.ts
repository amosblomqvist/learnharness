/** Internal, host-owned plugin coverage at records/<localId>/coverage.jsonl.
 * Nothing here is an entry point for plugin storage or for the native graph. */
import fs from "node:fs";
import path from "node:path";
import type { CoverageEntry } from "../core/contracts/graph.ts";
import { PLUGIN_KIND_LOCAL_ID_PATTERN } from "../core/session-kinds.ts";
import { writeOwnedFileAtomicSync } from "./atomic-write.ts";
import { credentialPathGuard, readStorageRoot, sameStorageFile, storageKey, withStorageFile, type StorageLeaf } from "./plugin-storage-paths.ts";

interface CoveragePath extends StorageLeaf {
	/** The existing prefix below the pinned plugin root. */
	directories: readonly fs.BigIntStats[];
}

interface SavedRow { entry: CoverageEntry; line: string }
const fromUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function isRow(value: unknown): value is CoverageEntry {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const row = value as Partial<CoverageEntry>;
	return typeof row.chatId === "string" && typeof row.fp === "string" && typeof row.foldedAt === "string" &&
		typeof row.tokens === "number" && Number.isFinite(row.tokens) && row.tokens >= 0;
}

function sameRevision(a: fs.BigIntStats, b: fs.BigIntStats): boolean {
	return sameStorageFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.nlink === b.nlink;
}

function readRows(leaf: CoveragePath): SavedRow[] {
	if (leaf.stat === undefined) return [];
	const expected = leaf.stat;
	const bytes = withStorageFile(leaf, fs.constants.O_RDONLY, (fd, stat) => {
		if (!sameRevision(expected, stat)) throw new Error("Record coverage changed before reading");
		const bytes = fs.readFileSync(fd);
		if (BigInt(bytes.length) !== stat.size || !sameRevision(stat, fs.fstatSync(fd, { bigint: true }))) {
			throw new Error("Record coverage changed while reading");
		}
		return bytes;
	});
	let text: string;
	try { text = fromUtf8.decode(bytes); }
	catch { throw new Error("Invalid UTF-8 in record coverage"); }
	const lines = text.split("\n");
	const last = lines.length - 1;
	if (lines[last] === "") lines.pop();
	return lines.map((line, index) => {
		let entry: unknown;
		try { entry = JSON.parse(line); } catch { /* Treat torn and malformed lines alike. */ }
		if (!isRow(entry)) throw new Error(`Invalid record coverage row at line ${index + 1}`);
		// Keep unrelated bytes, even unknown fields and historical CRLF.
		return { entry, line: index === last ? line : `${line}\n` };
	});
}

/** The trusted caller supplies the origin-aware root resolver and an
 * already-held record lease for each mutation. All read/check/replace work is
 * synchronous. This protects one app process, not external filesystem writers.
 * A missing ledger under a proven root is empty; I/O and malformed data fail
 * closed. No recovery sweep, repair, alternate destination or in-place write. */
export function createPluginRecordCoverage(deps: {
	resolveRoot(): string | null;
	readonly localRecordId: string;
	readonly authFile?: string | (() => string | undefined);
}) {
	const { localRecordId, authFile } = deps;
	if (typeof localRecordId !== "string" || !PLUGIN_KIND_LOCAL_ID_PATTERN.test(localRecordId)) throw new Error("Invalid local record kind id");
	const root = readStorageRoot(deps.resolveRoot());
	if (root.stat.ino === 0n) throw new Error("Record coverage root ownership cannot be verified");
	const key = storageKey(root.canonical);
	const directoryNames = ["records", localRecordId];
	const file = path.join(/* turbopackIgnore: true */ root.canonical, ...directoryNames, "coverage.jsonl");

	function locate(createParents = false): CoveragePath {
		const liveRoot = readStorageRoot(deps.resolveRoot());
		if (storageKey(liveRoot.canonical) !== key || !sameStorageFile(root.stat, liveRoot.stat)) throw new Error("Record coverage root changed");
		credentialPathGuard(authFile)(file);
		const directories: fs.BigIntStats[] = [];
		let dir = root.canonical;
		for (const name of directoryNames) {
			dir = path.join(/* turbopackIgnore: true */ dir, name);
			let stat = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
			if (stat === undefined) {
				if (!createParents) return { file, stat: undefined, directories };
				fs.mkdirSync(dir, { mode: 0o700 });
				stat = fs.lstatSync(dir, { bigint: true });
			}
			if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n || storageKey(fs.realpathSync.native(dir)) !== storageKey(dir)) {
				throw new Error("Unsafe record coverage directory");
			}
			directories.push(stat);
		}
		const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
		if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.ino === 0n || stat.nlink !== 1n || storageKey(fs.realpathSync.native(file)) !== storageKey(file))) {
			throw new Error("Unsafe record coverage file");
		}
		return { file, stat, directories };
	}

	function requireSamePath(before: CoveragePath, after: CoveragePath, allowAddedParents = false) {
		if ((!allowAddedParents && before.directories.length !== after.directories.length) ||
			before.directories.some((dir, index) => !after.directories[index] || !sameStorageFile(dir, after.directories[index]!)) ||
			(before.stat ? !after.stat || !sameRevision(before.stat, after.stat) : after.stat !== undefined)) {
			throw new Error("Record coverage destination changed before replacement");
		}
	}

	function replace(before: CoveragePath, text: string, requireActive: () => void): void {
		requireActive();
		requireSamePath(before, locate());
		const destination = locate(true);
		requireSamePath(before, destination, true);
		writeOwnedFileAtomicSync(file, text, () => {
			requireActive();
			requireSamePath(destination, locate());
		});
	}

	return Object.freeze({
		read(): CoverageEntry[] { return readRows(locate()).map(row => row.entry); },
		/** Checkpoint just the approved member rows for this chat, in one rename. */
		checkpoint(chatId: string, rows: readonly CoverageEntry[], requireActive: () => void): void {
			requireActive();
			const append = Array.from(rows, row => {
				if (!isRow(row) || row.chatId !== chatId) throw new Error("Invalid row for record coverage checkpoint");
				const { fp, tokens, foldedAt } = row;
				return JSON.stringify({ chatId, fp, tokens, foldedAt }) + "\n";
			}).join("");
			const before = locate();
			const previous = readRows(before).map(row => row.line).join("");
			if (append) replace(before, previous + (previous && !previous.endsWith("\n") ? "\n" : "") + append, requireActive);
		},
		/** Only coverage for this chat is removed. No hook or source deletion here. */
		invalidateChat(chatId: string, requireActive: () => void): number {
			requireActive();
			const before = locate();
			const previous = readRows(before);
			const kept = previous.filter(row => row.entry.chatId !== chatId);
			const removed = previous.length - kept.length;
			if (removed) replace(before, kept.map(row => row.line).join(""), requireActive);
			return removed;
		},
	});
}
