import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { collectSessionPdfs, extractSessionCitations, isPdfPath } from "./citations.ts";
import { readFastPdfMetadata, readSafeLocalPdf } from "./pdf-file.ts";

export interface PdfViewerSettings {
	defaultDarkMode: boolean;
	autoOpenOnCitation: boolean;
	revision: number;
}

export const DEFAULT_SETTINGS: PdfViewerSettings = {
	defaultDarkMode: false,
	autoOpenOnCitation: true,
	revision: 0,
};

export const PDF_CITATION_INSTRUCTIONS = [
	"## Mandatory PDF Grounding & Clickable Citations",
	"Whenever the current session contains an attached or referenced PDF, treat that document as the primary source of truth for teaching, probing, explanations, examples, and practice feedback—even when the learner does not explicitly ask you to cite pages.",
	"1. Inspect the PDF first using the `pdf` tool so your explanations and questions match the document's exact terminology, notation, and 1-based PDF file page numbers. When calling the `pdf` tool, explicitly ask for 1-based overall PDF page numbers (matching `Pages consulted`), not printed header/footer or table-of-contents page numbers.",
	"2. Every time you explain a concept, define a term, reference a figure/table/formula/example, pose a question about the material, or mention a page from the PDF (in any language—English, German, etc.), you MUST include a clickable inline markdown citation link:",
	"   - Format: `[filename.pdf, p. 13](#pdf-cite?file=filename.pdf&page=13&quote=short+verbatim+phrase)` (or localized visible label like `[S. 13](#pdf-cite?file=Skript.pdf&page=13&quote=...)`).",
	"   - Good: `The encoder consists of six identical layers [attention-is-all-you-need.pdf, p. 3](#pdf-cite?file=attention-is-all-you-need.pdf&page=3&quote=The+encoder+is+composed+of+a+stack+of+N+%3D+6+identical+layers).`",
	"   - Bad: `As described on page 3...`, `(p. 3)`, `page 12`, `S. 13`, `Seite 13`, or `## The Model [page 72-73]` as plain unlinked text. NEVER write bare unlinked page numbers anywhere (prose, headings, tables, or bullet points)—always wrap them in `[...](#pdf-cite?...)`.",
	"3. For EVERY single-page citation, ALWAYS include `&quote=4-10+exact+verbatim+words` copied verbatim from that PDF page so clicking highlights the exact passage inside the PDF (even when you already quoted it in prose right before the link). Always percent-encode spaces (`+` or `%20`), umlauts/non-ASCII characters (`%C3%BC`, etc.), and punctuation (`:`, `(`, `)`) so the URL is pure ASCII. Page-range citations (e.g. `pp. 12–14`) may omit `&quote=...`.",
	"4. ALWAYS use the 1-based overall PDF file page number (the physical page index `1..N` of the entire PDF, matching the PDF viewer and `Pages consulted`)—NEVER the printed page number shown on the page header/footer or in the table of contents when title pages, Roman numerals, or front matter shift the numbering (for example, if printed page 13 is physical PDF page 19, cite `[Skript.pdf, p. 19](#pdf-cite?file=Skript.pdf&page=19&quote=...)`, NOT `page=13`). Both the visible label and `&page=` / `&endPage=` must use the overall PDF page number.",
].join("\n");

function parseSettings(raw: unknown): PdfViewerSettings {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_SETTINGS };
	const obj = raw as Record<string, unknown>;
	return {
		defaultDarkMode: typeof obj.defaultDarkMode === "boolean" ? obj.defaultDarkMode : DEFAULT_SETTINGS.defaultDarkMode,
		autoOpenOnCitation: typeof obj.autoOpenOnCitation === "boolean" ? obj.autoOpenOnCitation : DEFAULT_SETTINGS.autoOpenOnCitation,
		revision: typeof obj.revision === "number" && Number.isSafeInteger(obj.revision) && obj.revision >= 0 ? obj.revision : 0,
	};
}

function annotationFileFor(dataDirectory: string, docKey: string): string {
	const hash = crypto.createHash("sha256").update(docKey).digest("hex").slice(0, 32);
	return path.join(dataDirectory, "annotations", `${hash}.json`);
}

function writeAtomic(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
	try {
		fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
		fs.renameSync(tmp, filePath);
	} finally {
		fs.rmSync(tmp, { force: true });
	}
}

export function activate(ctx: PluginBackendContext): () => void {
	const settingsFile = path.join(ctx.dataDirectory, "settings.json");
	let settings: PdfViewerSettings;
	try {
		settings = parseSettings(JSON.parse(fs.readFileSync(settingsFile, "utf8")));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		settings = { ...DEFAULT_SETTINGS };
	}

	let disposed = false;
	const assertActive = () => {
		if (disposed || ctx.signal.aborted) throw new Error("PDF Viewer plugin is disabled.");
	};

	const unregisterInstructions = ctx.registerInstructions({
		agents: ["prober", "teacher", "practice", "side"],
		text: PDF_CITATION_INSTRUCTIONS,
	});

	const offReadPdf = ctx.handle("read-pdf", async (input) => {
		assertActive();
		if (!input || typeof input !== "object" || Array.isArray(input)) {
			throw new Error("Expected { path: string }.");
		}
		const pdfPath = (input as { path?: unknown }).path;
		if (typeof pdfPath !== "string" || !pdfPath.trim()) {
			throw new Error("Expected a non-empty PDF path.");
		}
		const result = await readSafeLocalPdf(pdfPath);
		if (!result.ok) throw new Error(result.error);
		return {
			base64: Buffer.from(result.bytes).toString("base64"),
			resolvedPath: result.resolvedPath,
			fileName: result.fileName,
			size: result.size,
		};
	});

	const offSessionPdfs = ctx.handle("get-session-pdfs", (input) => {
		assertActive();
		if (!input || typeof input !== "object" || Array.isArray(input)) {
			throw new Error("Expected { sessionId: string }.");
		}
		const sessionId = (input as { sessionId?: unknown }).sessionId;
		if (typeof sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(sessionId)) {
			throw new Error("Invalid sessionId.");
		}
		const record = ctx.learning.getSession(sessionId);
		if (!record) return { pdfs: [] };
		return { pdfs: collectSessionPdfs(record.messages) };
	});

	const offSessionCitations = ctx.handle("get-session-citations", (input) => {
		assertActive();
		if (!input || typeof input !== "object" || Array.isArray(input)) {
			throw new Error("Expected { sessionId: string }.");
		}
		const sessionId = (input as { sessionId?: unknown }).sessionId;
		if (typeof sessionId !== "string" || !/^[A-Za-z0-9_-]+$/.test(sessionId)) {
			throw new Error("Invalid sessionId.");
		}
		const record = ctx.learning.getSession(sessionId);
		if (!record) return { citations: [] };
		return {
			citations: extractSessionCitations(
				record as unknown as { messages?: readonly unknown[]; sideChats?: readonly unknown[] },
			),
		};
	});

	const offListMentionablePdfs = ctx.handle("list-mentionable-pdfs", async (input) => {
		assertActive();
		const sessionId =
			input && typeof input === "object" && !Array.isArray(input) && typeof (input as { sessionId?: unknown }).sessionId === "string"
				? (input as { sessionId: string }).sessionId
				: undefined;

		if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) {
			return { pdfs: [] };
		}

		const candidates: Array<{ path: string; source: "session" }> = [];
		const seen = new Set<string>();
		const addCandidate = (rawPath: string) => {
			const cleaned = rawPath.trim();
			if (!isPdfPath(cleaned)) return;
			const key = /^[a-z]:[\\/]/i.test(cleaned) ? cleaned.replace(/\\/g, "/").toLowerCase() : cleaned;
			if (seen.has(key)) return;
			seen.add(key);
			candidates.push({ path: cleaned, source: "session" });
		};

		// Strictly scope `@` mentions to PDFs attached or read in the active chat session
		try {
			const cur = ctx.learning.getSession(sessionId);
			if (cur) {
				for (const pdf of collectSessionPdfs(cur.messages)) {
					addCandidate(pdf.path);
				}
			}
		} catch {
			// ignore invalid session lookup
		}

		const enriched = await Promise.all(
			candidates.slice(0, 60).map(async (c) => {
				const meta = await readFastPdfMetadata(c.path);
				if (!meta) return null;
				return {
					path: meta.resolvedPath,
					label: meta.fileName,
					...(meta.title ? { title: meta.title } : {}),
					...(meta.author ? { author: meta.author } : {}),
					...(meta.year ? { year: meta.year } : {}),
					source: c.source,
				};
			}),
		);

		// Deduplicate after realpath resolution
		const finalItems: NonNullable<(typeof enriched)[number]>[] = [];
		const seenResolved = new Set<string>();
		for (const item of enriched) {
			if (!item) continue;
			const key = /^[a-z]:[\\/]/i.test(item.path) ? item.path.replace(/\\/g, "/").toLowerCase() : item.path;
			if (seenResolved.has(key)) continue;
			seenResolved.add(key);
			finalItems.push(item);
			if (finalItems.length >= 50) break;
		}
		return { pdfs: finalItems };
	});

	const offGetAnnotations = ctx.handle("get-annotations", (input) => {
		assertActive();
		if (!input || typeof input !== "object" || Array.isArray(input)) {
			throw new Error("Expected { documentKey: string }.");
		}
		const documentKey = (input as { documentKey?: unknown }).documentKey;
		if (typeof documentKey !== "string" || !documentKey.trim()) {
			throw new Error("Expected documentKey.");
		}
		const file = annotationFileFor(ctx.dataDirectory, documentKey.trim());
		try {
			const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
			return { annotations: Array.isArray(parsed) ? parsed : [] };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return { annotations: [] };
			throw error;
		}
	});

	const offSaveAnnotations = ctx.handle("save-annotations", (input) => {
		assertActive();
		if (!input || typeof input !== "object" || Array.isArray(input)) {
			throw new Error("Expected { documentKey, annotations }.");
		}
		const { documentKey, annotations } = input as { documentKey?: unknown; annotations?: unknown };
		if (typeof documentKey !== "string" || !documentKey.trim() || !Array.isArray(annotations)) {
			throw new Error("Expected documentKey and annotations array.");
		}
		const file = annotationFileFor(ctx.dataDirectory, documentKey.trim());
		writeAtomic(file, JSON.stringify(annotations, null, 2) + "\n");
		return { ok: true, count: annotations.length };
	});

	const offGetSettings = ctx.handle("get-settings", () => {
		assertActive();
		return { ...settings };
	});

	const offSetSettings = ctx.handle("set-settings", (input) => {
		assertActive();
		if (!input || typeof input !== "object" || Array.isArray(input)) {
			throw new Error("Expected settings patch object.");
		}
		const patch = input as Record<string, unknown>;
		const next: PdfViewerSettings = {
			defaultDarkMode: typeof patch.defaultDarkMode === "boolean" ? patch.defaultDarkMode : settings.defaultDarkMode,
			autoOpenOnCitation: typeof patch.autoOpenOnCitation === "boolean" ? patch.autoOpenOnCitation : settings.autoOpenOnCitation,
			revision: settings.revision + 1,
		};
		writeAtomic(settingsFile, JSON.stringify(next, null, 2) + "\n");
		settings = next;
		ctx.events.emit("settings-changed", { ...settings });
		return { ...settings };
	});

	return () => {
		if (disposed) return;
		disposed = true;
		unregisterInstructions();
		offReadPdf();
		offSessionPdfs();
		offSessionCitations();
		offListMentionablePdfs();
		offGetAnnotations();
		offSaveAnnotations();
		offGetSettings();
		offSetSettings();
	};
}
