/**
 * Disk store for Official Exam Formula Sheets (`data/formula-sheets/<id>/`).
 *
 * Layout per sheet:
 *   meta.json   — metadata, page list, must-memorize items
 *   sheet.md    — UTF-8 Markdown + LaTeX transcription of the official sheet
 *   pages/<fn>  — original exam page images (PNG / JPEG / WEBP)
 */

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FORMULA_SHEETS_DIR } from "../../config.ts";
import {
	isFormulaPageId,
	isFormulaSheetId,
	toFormulaSheetSummary,
	type FormulaSheet,
	type FormulaSheetPage,
	type FormulaSheetSummary,
	type MustMemorizeItem,
} from "../core/contracts/formula-sheets.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

interface FormulaSheetMetaFile {
	id: string;
	title: string;
	course?: string;
	pages: FormulaSheetPage[];
	mustMemorize: MustMemorizeItem[];
	createdAt: string;
	updatedAt: string;
}

const MIME_TO_EXT: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/jpg": "jpg",
	"image/webp": "webp",
};

function sanitizeMime(mimeType: string): string {
	const lower = mimeType.toLowerCase().trim();
	if (lower === "image/jpg") return "image/jpeg";
	if (lower in MIME_TO_EXT) return lower;
	return "image/png";
}

function slugifyTitle(title: string): string {
	const ascii = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
	const suffix = randomBytes(4).toString("hex");
	return ascii ? `${ascii}-${suffix}` : `sheet-${suffix}`;
}

function sheetDir(id: string): string {
	return path.join(/* turbopackIgnore: true */ FORMULA_SHEETS_DIR, id);
}

function metaFile(id: string): string {
	return path.join(/* turbopackIgnore: true */ sheetDir(id), "meta.json");
}

function markdownFile(id: string): string {
	return path.join(/* turbopackIgnore: true */ sheetDir(id), "sheet.md");
}

function pagesDir(id: string): string {
	return path.join(/* turbopackIgnore: true */ sheetDir(id), "pages");
}

function sanitizePage(raw: unknown): FormulaSheetPage | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (!isFormulaPageId(r.id) || typeof r.filename !== "string" || !r.filename || r.filename.includes("/") || r.filename.includes("\\") || r.filename.includes("..")) {
		return null;
	}
	const mimeType = typeof r.mimeType === "string" ? sanitizeMime(r.mimeType) : "image/png";
	const page: FormulaSheetPage = {
		id: r.id,
		filename: r.filename,
		mimeType,
	};
	if (typeof r.label === "string" && r.label.trim()) page.label = r.label.trim();
	if (typeof r.sourcePage === "number" && Number.isInteger(r.sourcePage) && r.sourcePage > 0) page.sourcePage = r.sourcePage;
	return page;
}

function sanitizeMustMemorize(raw: unknown): MustMemorizeItem | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || !r.id.trim() || typeof r.formula !== "string" || !r.formula.trim()) {
		return null;
	}
	const item: MustMemorizeItem = {
		id: r.id.trim(),
		formula: r.formula.trim(),
		addedAt: typeof r.addedAt === "string" && r.addedAt ? r.addedAt : new Date().toISOString(),
	};
	if (typeof r.title === "string" && r.title.trim()) item.title = r.title.trim();
	if (typeof r.note === "string" && r.note.trim()) item.note = r.note.trim();
	if (typeof r.chatId === "string" && r.chatId.trim()) item.chatId = r.chatId.trim();
	return item;
}

function readSheet(id: string): FormulaSheet | null {
	if (!isFormulaSheetId(id)) return null;
	try {
		const rawMeta = JSON.parse(fs.readFileSync(metaFile(id), "utf-8")) as Record<string, unknown>;
		if (!rawMeta || typeof rawMeta !== "object") return null;
		const title = typeof rawMeta.title === "string" && rawMeta.title.trim() ? rawMeta.title.trim() : id;
		const course = typeof rawMeta.course === "string" && rawMeta.course.trim() ? rawMeta.course.trim() : undefined;
		const pages = Array.isArray(rawMeta.pages)
			? rawMeta.pages.map(sanitizePage).filter((p): p is FormulaSheetPage => p !== null)
			: [];
		const mustMemorize = Array.isArray(rawMeta.mustMemorize)
			? rawMeta.mustMemorize.map(sanitizeMustMemorize).filter((m): m is MustMemorizeItem => m !== null)
			: [];
		let markdown = "";
		try {
			markdown = fs.readFileSync(markdownFile(id), "utf-8");
		} catch {
			markdown = "";
		}
		const now = new Date().toISOString();
		return {
			id,
			title,
			...(course ? { course } : {}),
			markdown,
			pages,
			mustMemorize,
			createdAt: typeof rawMeta.createdAt === "string" && rawMeta.createdAt ? rawMeta.createdAt : now,
			updatedAt: typeof rawMeta.updatedAt === "string" && rawMeta.updatedAt ? rawMeta.updatedAt : now,
		};
	} catch {
		return null;
	}
}

function writeSheetFiles(sheet: FormulaSheet): void {
	fs.mkdirSync(sheetDir(sheet.id), { recursive: true });
	const meta: FormulaSheetMetaFile = {
		id: sheet.id,
		title: sheet.title,
		...(sheet.course ? { course: sheet.course } : {}),
		pages: sheet.pages,
		mustMemorize: sheet.mustMemorize,
		createdAt: sheet.createdAt,
		updatedAt: sheet.updatedAt,
	};
	writeFileAtomicSync(metaFile(sheet.id), `${JSON.stringify(meta, null, "\t")}\n`);
	writeFileAtomicSync(markdownFile(sheet.id), sheet.markdown);
}

export interface CreateFormulaSheetInput {
	id?: string;
	title: string;
	course?: string;
	markdown?: string;
	mustMemorize?: MustMemorizeItem[];
}

export interface UpdateFormulaSheetInput {
	title?: string;
	course?: string;
	markdown?: string;
	mustMemorize?: MustMemorizeItem[];
}

export interface AddFormulaPageInput {
	bytes: Buffer | Uint8Array;
	mimeType: string;
	label?: string;
	sourcePage?: number;
}

export interface AddMustMemorizeInput {
	title?: string;
	formula: string;
	note?: string;
	chatId?: string;
}

export interface MergeFormulaSheetsInput {
	sourceIds: readonly string[];
	title: string;
	course?: string;
	markdown: string;
	deleteSources?: boolean;
}

export const formulaSheetStore = {
	listSummaries(): FormulaSheetSummary[] {
		return this.listSheets().map(toFormulaSheetSummary);
	},

	listSheets(): FormulaSheet[] {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(FORMULA_SHEETS_DIR, { withFileTypes: true });
		} catch {
			return [];
		}
		return entries
			.filter((e) => e.isDirectory() && isFormulaSheetId(e.name))
			.map((e) => readSheet(e.name))
			.filter((s): s is FormulaSheet => s !== null)
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	},

	getSheet: readSheet,

	createSheet(input: CreateFormulaSheetInput): FormulaSheet {
		const title = input.title.trim();
		if (!title) throw new Error("Formula sheet title is required");
		const id = input.id && isFormulaSheetId(input.id) ? input.id : slugifyTitle(title);
		const now = new Date().toISOString();
		const sheet: FormulaSheet = {
			id,
			title,
			...(input.course?.trim() ? { course: input.course.trim() } : {}),
			markdown: input.markdown ?? "",
			pages: [],
			mustMemorize: (input.mustMemorize ?? []).map(sanitizeMustMemorize).filter((m): m is MustMemorizeItem => m !== null),
			createdAt: now,
			updatedAt: now,
		};
		writeSheetFiles(sheet);
		return sheet;
	},

	updateSheet(id: string, patch: UpdateFormulaSheetInput): FormulaSheet | null {
		const existing = readSheet(id);
		if (!existing) return null;
		const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
		if (!nextTitle) throw new Error("Formula sheet title cannot be empty");
		const nextCourse = patch.course !== undefined ? (patch.course.trim() || undefined) : existing.course;
		const nextMust = patch.mustMemorize !== undefined
			? patch.mustMemorize.map(sanitizeMustMemorize).filter((m): m is MustMemorizeItem => m !== null)
			: existing.mustMemorize;
		const updated: FormulaSheet = {
			...existing,
			title: nextTitle,
			course: nextCourse,
			markdown: patch.markdown !== undefined ? patch.markdown : existing.markdown,
			mustMemorize: nextMust,
			updatedAt: new Date().toISOString(),
		};
		writeSheetFiles(updated);
		return updated;
	},

	deleteSheet(id: string): boolean {
		if (!isFormulaSheetId(id)) return false;
		const dir = sheetDir(id);
		if (!fs.existsSync(dir)) return false;
		fs.rmSync(dir, { recursive: true, force: true });
		removeLeftoverTemps(metaFile(id));
		removeLeftoverTemps(markdownFile(id));
		return true;
	},

	deleteSheets(ids: readonly string[]): string[] {
		const deleted: string[] = [];
		for (const id of new Set(ids)) {
			if (this.deleteSheet(id)) deleted.push(id);
		}
		return deleted;
	},

	updateSheetsCourse(ids: readonly string[], course: string): FormulaSheet[] {
		const updated: FormulaSheet[] = [];
		for (const id of new Set(ids)) {
			if (!isFormulaSheetId(id)) continue;
			const next = this.updateSheet(id, { course });
			if (next) updated.push(next);
		}
		return updated;
	},

	addPageImage(sheetId: string, input: AddFormulaPageInput): { sheet: FormulaSheet; page: FormulaSheetPage } | null {
		const existing = readSheet(sheetId);
		if (!existing) return null;
		const mimeType = sanitizeMime(input.mimeType);
		const ext = MIME_TO_EXT[mimeType] ?? "png";
		const pageId = `p_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
		const filename = `${pageId}.${ext}`;
		const dir = pagesDir(sheetId);
		fs.mkdirSync(dir, { recursive: true });
		const target = path.join(/* turbopackIgnore: true */ dir, filename);
		fs.writeFileSync(target, input.bytes);

		const page: FormulaSheetPage = {
			id: pageId,
			filename,
			mimeType,
			...(input.label?.trim() ? { label: input.label.trim() } : {}),
			...(input.sourcePage && input.sourcePage > 0 ? { sourcePage: input.sourcePage } : {}),
		};
		const updated: FormulaSheet = {
			...existing,
			pages: [...existing.pages, page],
			updatedAt: new Date().toISOString(),
		};
		writeSheetFiles(updated);
		return { sheet: updated, page };
	},

	deletePageImage(sheetId: string, pageId: string): FormulaSheet | null {
		const existing = readSheet(sheetId);
		if (!existing || !isFormulaPageId(pageId)) return null;
		const targetPage = existing.pages.find((p) => p.id === pageId);
		if (!targetPage) return existing;
		const filePath = path.join(/* turbopackIgnore: true */ pagesDir(sheetId), targetPage.filename);
		try {
			fs.rmSync(filePath, { force: true });
		} catch {
			// Ignore already-deleted image file
		}
		const updated: FormulaSheet = {
			...existing,
			pages: existing.pages.filter((p) => p.id !== pageId),
			updatedAt: new Date().toISOString(),
		};
		writeSheetFiles(updated);
		return updated;
	},

	getPageImage(sheetId: string, pageId: string): { page: FormulaSheetPage; filePath: string } | null {
		const existing = readSheet(sheetId);
		if (!existing || !isFormulaPageId(pageId)) return null;
		const page = existing.pages.find((p) => p.id === pageId);
		if (!page) return null;
		const filePath = path.join(/* turbopackIgnore: true */ pagesDir(sheetId), page.filename);
		if (!fs.existsSync(filePath)) return null;
		return { page, filePath };
	},

	addMustMemorize(sheetId: string, input: AddMustMemorizeInput): { sheet: FormulaSheet; item: MustMemorizeItem } | null {
		const existing = readSheet(sheetId);
		if (!existing) return null;
		const formula = input.formula.trim();
		if (!formula) throw new Error("Formula text is required");
		const item: MustMemorizeItem = {
			id: `mm_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`,
			...(input.title?.trim() ? { title: input.title.trim() } : {}),
			formula,
			...(input.note?.trim() ? { note: input.note.trim() } : {}),
			...(input.chatId?.trim() ? { chatId: input.chatId.trim() } : {}),
			addedAt: new Date().toISOString(),
		};
		const updated: FormulaSheet = {
			...existing,
			mustMemorize: [item, ...existing.mustMemorize],
			updatedAt: new Date().toISOString(),
		};
		writeSheetFiles(updated);
		return { sheet: updated, item };
	},

	deleteMustMemorize(sheetId: string, itemId: string): FormulaSheet | null {
		const existing = readSheet(sheetId);
		if (!existing) return null;
		const updated: FormulaSheet = {
			...existing,
			mustMemorize: existing.mustMemorize.filter((m) => m.id !== itemId),
			updatedAt: new Date().toISOString(),
		};
		writeSheetFiles(updated);
		return updated;
	},

	mergeSheets(input: MergeFormulaSheetsInput): { sheet: FormulaSheet; mergedCount: number } {
		const uniqueIds = [...new Set(input.sourceIds)].filter((id) => isFormulaSheetId(id));
		if (uniqueIds.length < 2) {
			throw new Error("Select at least 2 formula sheets to merge.");
		}
		const sources = uniqueIds
			.map((id) => readSheet(id))
			.filter((s): s is FormulaSheet => s !== null);
		if (sources.length < 2) {
			throw new Error("At least 2 existing formula sheets are required to merge.");
		}

		const seenFormulas = new Set<string>();
		const mergedMustMemorize: MustMemorizeItem[] = [];
		for (const src of sources) {
			for (const item of src.mustMemorize) {
				const norm = item.formula.replace(/\s+/g, " ").trim();
				if (!norm || seenFormulas.has(norm)) continue;
				seenFormulas.add(norm);
				mergedMustMemorize.push({ ...item });
			}
		}

		const inferredCourse = input.course?.trim()
			|| sources.map((s) => s.course?.trim()).find((c): c is string => Boolean(c));

		let merged = this.createSheet({
			title: input.title.trim() || (inferredCourse ? `${inferredCourse} · Merged Formula Sheet` : `${sources[0]!.title} (Merged)`),
			course: inferredCourse,
			markdown: input.markdown,
			mustMemorize: mergedMustMemorize,
		});

		const seenImageHashes = new Set<string>();
		for (const src of sources) {
			for (const page of src.pages) {
				const found = this.getPageImage(src.id, page.id);
				if (!found) continue;
				const bytes = fs.readFileSync(found.filePath);
				const hash = createHash("sha256").update(bytes).digest("hex");
				if (seenImageHashes.has(hash)) continue;
				seenImageHashes.add(hash);
				const added = this.addPageImage(merged.id, {
					bytes,
					mimeType: page.mimeType,
					label: page.label ? (page.label.includes(src.title) ? page.label : `${src.title} · ${page.label}`) : src.title,
					sourcePage: page.sourcePage,
				});
				if (added) merged = added.sheet;
			}
		}

		if (input.deleteSources) {
			for (const src of sources) {
				if (src.id !== merged.id) this.deleteSheet(src.id);
			}
		}

		return { sheet: merged, mergedCount: sources.length };
	},
};
