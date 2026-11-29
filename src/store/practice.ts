import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { PRACTICE_DIR } from "../../config.ts";
import type { PracticeFile, PracticeFileKind, PracticeSet, PracticeSummary } from "../core/practice.ts";
import { practiceSummary } from "../core/practice.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

/**
 * Practice sets on disk: data/practice/<id>/set.json (+ set.tex, set.pdf,
 * files/<fileId>/<name>, pages/<file>-<page>.png). Uploads made before a set
 * exists wait in data/practice/uploads/<fileId>/<name>.
 */

export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;

const ID = /^[a-z0-9_-]{6,64}$/i;
export const isPracticeId = (id: string) => ID.test(id);

export function newPracticeId(now = Date.now()): string {
	return `pr_${now.toString(36)}_${randomBytes(4).toString("hex")}`;
}

export function practiceDir(id: string, root = PRACTICE_DIR): string {
	if (!isPracticeId(id)) throw new Error("bad practice id");
	return path.join(root, id);
}

const setFile = (id: string, root?: string) => path.join(practiceDir(id, root), "set.json");

export function readPracticeSet(id: string, root = PRACTICE_DIR): PracticeSet | null {
	if (!isPracticeId(id)) return null;
	try {
		const parsed = JSON.parse(fs.readFileSync(setFile(id, root), "utf8")) as PracticeSet;
		return parsed && parsed.version === 1 && parsed.id === id ? parsed : null;
	} catch {
		return null;
	}
}

export function writePracticeSet(set: PracticeSet, root = PRACTICE_DIR): PracticeSet {
	const next = { ...set, updatedAt: new Date().toISOString() };
	fs.mkdirSync(practiceDir(set.id, root), { recursive: true });
	writeFileAtomicSync(setFile(set.id, root), `${JSON.stringify(next, null, "\t")}\n`);
	return next;
}

export function listPracticeSets(root = PRACTICE_DIR): PracticeSet[] {
	let names: string[] = [];
	try { names = fs.readdirSync(root); } catch { return []; }
	return names
		.filter((n) => n !== "uploads" && isPracticeId(n))
		.map((n) => readPracticeSet(n, root))
		.filter((s): s is PracticeSet => s !== null)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function listPracticeSummaries(root = PRACTICE_DIR): PracticeSummary[] {
	return listPracticeSets(root).map(practiceSummary);
}

export function deletePracticeSet(id: string, root = PRACTICE_DIR): boolean {
	const dir = practiceDir(id, root);
	if (!fs.existsSync(dir)) return false;
	fs.rmSync(dir, { recursive: true, force: true });
	return true;
}

// ─── Files ────────────────────────────────────────────────────────────────

/** What a file is, from its bytes and name; null when it is not accepted. */
export function sniffFileKind(name: string, bytes: Uint8Array): PracticeFileKind | null {
	const head = Buffer.from(bytes.subarray(0, 8));
	if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
	if (head[0] === 0x89 && head.subarray(1, 4).toString("latin1") === "PNG") return "image";
	if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image";
	if (/\.(txt|md|markdown|tex)$/i.test(name)) {
		// Text must decode as UTF-8 without replacement characters.
		const text = Buffer.from(bytes).toString("utf8");
		return text.includes("�") ? null : "text";
	}
	return null;
}

export function safeFileName(name: string): string {
	const cleaned = path.basename(name).replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/\s+/g, " ").trim().slice(0, 120);
	return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "file";
}

const uploadsDir = (root = PRACTICE_DIR) => path.join(root, "uploads");

/** Stage an upload; `pages` comes from the caller (PDF page count). */
export function stageUpload(name: string, bytes: Uint8Array, kind: PracticeFileKind, pages: number, root = PRACTICE_DIR): PracticeFile {
	const id = `f_${randomBytes(6).toString("hex")}`;
	const file: PracticeFile = { id, name: safeFileName(name), kind, pages, bytes: bytes.byteLength };
	const dir = path.join(uploadsDir(root), id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, file.name), bytes);
	return file;
}

/** A file's path, in the set's files/ folder or still staged. */
export function practiceFilePath(file: PracticeFile, setId: string | null, root = PRACTICE_DIR): string | null {
	if (!ID.test(file.id)) return null;
	const name = safeFileName(file.name);
	const inSet = setId ? path.join(practiceDir(setId, root), "files", file.id, name) : null;
	if (inSet && fs.existsSync(inSet)) return inSet;
	const staged = path.join(uploadsDir(root), file.id, name);
	return fs.existsSync(staged) ? staged : null;
}

/** Move staged files into the set; files already there stay. Returns the
 *  files that exist afterwards (a staged file that vanished is dropped). */
export function claimFiles(setId: string, files: readonly PracticeFile[], root = PRACTICE_DIR): PracticeFile[] {
	const kept: PracticeFile[] = [];
	for (const file of files) {
		const name = safeFileName(file.name);
		const target = path.join(practiceDir(setId, root), "files", file.id, name);
		if (!fs.existsSync(target)) {
			const staged = path.join(uploadsDir(root), file.id, name);
			if (!fs.existsSync(staged)) continue;
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.renameSync(staged, target);
			fs.rmSync(path.dirname(staged), { recursive: true, force: true });
		}
		kept.push({ ...file, name });
	}
	return kept;
}

/** Staged uploads nobody claimed within a day are removed. */
export function sweepStagedUploads(maxAgeMs = 86_400_000, root = PRACTICE_DIR, now = Date.now()): number {
	let removed = 0;
	let names: string[] = [];
	try { names = fs.readdirSync(uploadsDir(root)); } catch { return 0; }
	for (const n of names) {
		const dir = path.join(uploadsDir(root), n);
		try {
			if (now - fs.statSync(dir).mtimeMs > maxAgeMs) { fs.rmSync(dir, { recursive: true, force: true }); removed++; }
		} catch { /* raced */ }
	}
	return removed;
}
