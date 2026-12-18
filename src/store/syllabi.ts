/**
 * Filesystem store for synced NotebookLM textbook syllabi (`data/syllabi/*.json`)
 * and extracted chapter Markdown notes (`data/syllabi/notes/<syllabusId>/*.md`).
 * Uses atomic crash-safe writes (`writeFileAtomicSync`).
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { SyllabusChapter, SyllabusRecord, SyllabusTopic } from "../core/syllabus.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

export interface SyllabusChatMatch {
	syllabus: SyllabusRecord;
	chapter: SyllabusChapter;
	topic: SyllabusTopic;
	mode: "teach" | "practice";
}

export interface SyllabusStore {
	list(): SyllabusRecord[];
	get(id: string): SyllabusRecord | null;
	findByNotebookId(notebookId: string): SyllabusRecord | null;
	findByChatId(chatId: string): SyllabusChatMatch | null;
	save(record: SyllabusRecord): void;
	delete(id: string): boolean;
	saveChapterNotes(syllabusId: string, filename: string, markdown: string): string;
}

const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function assertSafeId(id: string): void {
	if (!VALID_ID.test(id)) {
		throw new Error(`Invalid syllabus id "${id}"`);
	}
}

export function createSyllabusStore(
	dir: string = PATHS.syllabi,
	notesDir: string = PATHS.syllabusNotes,
): SyllabusStore {
	const fileFor = (id: string) => {
		assertSafeId(id);
		return path.join(/* turbopackIgnore: true */ dir, `${id}.json`);
	};

	const readOne = (filePath: string): SyllabusRecord | null => {
		try {
			const raw = fs.readFileSync(filePath, "utf-8");
			const parsed = JSON.parse(raw) as SyllabusRecord;
			if (!parsed || typeof parsed !== "object" || typeof parsed.id !== "string" || !Array.isArray(parsed.chapters)) {
				return null;
			}
			return parsed;
		} catch {
			return null;
		}
	};

	const list = (): SyllabusRecord[] => {
		let entries: string[];
		try {
			entries = fs.readdirSync(dir);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw err;
		}
		const records: SyllabusRecord[] = [];
		for (const name of entries) {
			if (!name.endsWith(".json")) continue;
			const rec = readOne(path.join(dir, name));
			if (rec) records.push(rec);
		}
		records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		return records;
	};

	const get = (id: string): SyllabusRecord | null => {
		if (!VALID_ID.test(id)) return null;
		return readOne(fileFor(id));
	};

	const findByNotebookId = (notebookId: string): SyllabusRecord | null => {
		return list().find((s) => s.notebookId === notebookId) ?? null;
	};

	const findByChatId = (chatId: string): SyllabusChatMatch | null => {
		for (const syllabus of list()) {
			for (const chapter of syllabus.chapters) {
				for (const topic of chapter.topics) {
					if (topic.linkedTeachChatIds.includes(chatId)) {
						return { syllabus, chapter, topic, mode: "teach" };
					}
					if (topic.linkedPracticeChatIds.includes(chatId)) {
						return { syllabus, chapter, topic, mode: "practice" };
					}
				}
			}
		}
		return null;
	};

	const save = (record: SyllabusRecord): void => {
		const target = fileFor(record.id);
		fs.mkdirSync(dir, { recursive: true });
		writeFileAtomicSync(target, JSON.stringify(record, null, "\t"), { allowInPlaceFallback: true });
	};

	const del = (id: string): boolean => {
		if (!VALID_ID.test(id)) return false;
		const target = fileFor(id);
		let existed = false;
		try {
			fs.unlinkSync(target);
			existed = true;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		removeLeftoverTemps(target);
		const chapterNotesDir = path.join(notesDir, id);
		try {
			fs.rmSync(chapterNotesDir, { recursive: true, force: true });
		} catch {
			/* best-effort cleanup */
		}
		return existed;
	};

	const saveChapterNotes = (syllabusId: string, filename: string, markdown: string): string => {
		assertSafeId(syllabusId);
		const safeName = path.basename(filename).replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "_") || "chapter.md";
		const targetDir = path.join(/* turbopackIgnore: true */ notesDir, syllabusId);
		fs.mkdirSync(targetDir, { recursive: true });
		const fullPath = path.join(/* turbopackIgnore: true */ targetDir, safeName);
		writeFileAtomicSync(fullPath, markdown, { allowInPlaceFallback: true });
		return fullPath;
	};

	return {
		list,
		get,
		findByNotebookId,
		findByChatId,
		save,
		delete: del,
		saveChapterNotes,
	};
}

export const syllabusStore: SyllabusStore = createSyllabusStore();
