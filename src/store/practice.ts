import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { PRACTICE_DIR } from "../../config.ts";
import type { PracticeFile, PracticeFileKind, PracticeSet } from "../core/practice.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;

const ID = /^[a-z0-9_-]{6,64}$/i;
export const isPracticeId = (id: string) => ID.test(id);

export function newPracticeId(): string {
	return `pr_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

export function practiceDir(id: string): string {
	if (!isPracticeId(id)) throw new Error("bad practice id");
	return path.join(/* turbopackIgnore: true */ PRACTICE_DIR, id);
}

const setFile = (id: string) => path.join(/* turbopackIgnore: true */ practiceDir(id), "set.json");

export function readPracticeSet(id: string): PracticeSet | null {
	if (!isPracticeId(id)) return null;
	try {
		const parsed = JSON.parse(fs.readFileSync(setFile(id), "utf8")) as PracticeSet;
		return parsed && parsed.version === 1 && parsed.id === id ? parsed : null;
	} catch {
		return null;
	}
}

export function writePracticeSet(set: PracticeSet): PracticeSet {
	const next = { ...set, updatedAt: new Date().toISOString() };
	fs.mkdirSync(practiceDir(set.id), { recursive: true });
	writeFileAtomicSync(setFile(set.id), `${JSON.stringify(next, null, "\t")}\n`);
	return next;
}

export function listPracticeSets(): PracticeSet[] {
	let names: string[] = [];
	try { names = fs.readdirSync(PRACTICE_DIR); } catch { return []; }
	return names
		.filter((n) => n !== "uploads" && isPracticeId(n))
		.map((n) => readPracticeSet(n))
		.filter((s): s is PracticeSet => s !== null)
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deletePracticeSet(id: string): boolean {
	const dir = practiceDir(id);
	if (!fs.existsSync(dir)) return false;
	fs.rmSync(dir, { recursive: true, force: true });
	return true;
}

export function sniffFileKind(name: string, bytes: Uint8Array): PracticeFileKind | null {
	const head = Buffer.from(bytes.subarray(0, 8));
	if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
	if (head[0] === 0x89 && head.subarray(1, 4).toString("latin1") === "PNG") return "image";
	if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image";
	if (/\.(txt|md|markdown|tex)$/i.test(name)) {
		const text = Buffer.from(bytes).toString("utf8");
		return text.includes("�") ? null : "text";
	}
	return null;
}

export function safeFileName(name: string): string {
	const cleaned = path.basename(name).replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/\s+/g, " ").trim().slice(0, 120);
	return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "file";
}

const uploadsDir = () => path.join(/* turbopackIgnore: true */ PRACTICE_DIR, "uploads");

export function stageUpload(name: string, bytes: Uint8Array, kind: PracticeFileKind, pages: number): PracticeFile {
	const id = `f_${randomBytes(6).toString("hex")}`;
	const file: PracticeFile = { id, name: safeFileName(name), kind, pages, bytes: bytes.byteLength };
	const dir = path.join(/* turbopackIgnore: true */ uploadsDir(), id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, file.name), bytes);
	return file;
}

export function practiceFilePath(file: PracticeFile, setId: string | null): string | null {
	if (!ID.test(file.id)) return null;
	const name = safeFileName(file.name);
	const inSet = setId ? path.join(/* turbopackIgnore: true */ practiceDir(setId), "files", file.id, name) : null;
	if (inSet && fs.existsSync(inSet)) return inSet;
	const staged = path.join(/* turbopackIgnore: true */ uploadsDir(), file.id, name);
	return fs.existsSync(staged) ? staged : null;
}

// A staged file that vanished is dropped from the result.
export function claimFiles(setId: string, files: readonly PracticeFile[]): PracticeFile[] {
	const kept: PracticeFile[] = [];
	for (const file of files) {
		const name = safeFileName(file.name);
		const target = path.join(/* turbopackIgnore: true */ practiceDir(setId), "files", file.id, name);
		if (!fs.existsSync(target)) {
			const staged = path.join(/* turbopackIgnore: true */ uploadsDir(), file.id, name);
			if (!fs.existsSync(staged)) continue;
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.renameSync(staged, target);
			fs.rmSync(path.dirname(staged), { recursive: true, force: true });
		}
		kept.push({ ...file, name });
	}
	return kept;
}

export function sweepStagedUploads(maxAgeMs = 86_400_000): number {
	const now = Date.now();
	let removed = 0;
	let names: string[] = [];
	try { names = fs.readdirSync(uploadsDir()); } catch { return 0; }
	for (const n of names) {
		const dir = path.join(/* turbopackIgnore: true */ uploadsDir(), n);
		try {
			if (now - fs.statSync(dir).mtimeMs > maxAgeMs) { fs.rmSync(dir, { recursive: true, force: true }); removed++; }
		} catch { /* raced */ }
	}
	return removed;
}
