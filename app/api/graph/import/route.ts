/**
 * POST /api/graph/import — the format-agnostic front door's transport
 * (vision §1, 2026-09-13): raw personal-notes files in, one extraction run
 * per file through the SAME pipeline the sessions use. Multipart form data
 * (field "files"); the pipeline mints a deterministic source id per file
 * path, persists the source record (the file's provenance + the run's usage),
 * and runs
 * extractor → auditor → merger over the raw text.
 *
 * Only filename extensions listed in lib/notes-import-limits.ts are taken.
 * Among those files, a PDF (spotted by its %PDF- header) is converted to
 * Markdown first. Other files are decoded as UTF-8 unless a zero byte in
 * their first 8 KiB causes refusal. This is a binary-file heuristic, not
 * complete text or encoding validation. These refusals, and PDFs with
 * nothing to extract, occur before any source record or model call.
 *
 * Small concurrency cap: the model calls are the slow part, and a burst of
 * 25 simultaneous runs would trip provider rate limits — a 3-wide worker
 * pool keeps the run registry (the dock's status chips) and the ledgers
 * healthy. The dock's chips + graph refetch track progress live through
 * /api/graph/status, as with session runs.
 */
import { convertPdf, extraction, joinPages, NotesImportError, serverLocale, serverTranslateFor, sourceDirectory } from "@/src/server";
import { IMPORT_EXTENSIONS, MAX_IMPORT_BODY_BYTES, MAX_IMPORT_BYTES, validNotesPath } from "@/lib/notes-import-limits.ts";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";
import {
	emit,
	ModelsNotConfiguredError,
	modelsNotConfigured,
	pluralForm,
	PROVIDER_KEY_MISSING_CODE,
	ProviderKeyMissingError,
	providerKeyMissing,
	type AppLocale,
	type EmissionStats,
	type Translate,
} from "@/src/core";

export const dynamic = "force-dynamic";

interface ImportResult {
	requestIndex: number;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	filePath: string;
	ok: boolean;
	stats?: EmissionStats;
	error?: string;
	/** The machine discriminator when ok:false is a config refusal — the
	 * BYOK models refusal (owner, 2026-09-22) or the provider-key refusal
	 * (2026-09-25); the client can open the setup/keys flow off it. */
	code?: "models_not_configured" | (typeof PROVIDER_KEY_MISSING_CODE);
	missing?: string[];
	/** The key-refusal specifics (provider_key_missing only). */
	provider?: string;
	slots?: string[];
	/** Shown beside a completed import (every PDF: scanner text may be wrong). */
	notice?: string;
}

const MAX_PDF_PAGES = 1000;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

type NotesFile = { kind: "notes"; text: string; notice?: string } | { kind: "refused"; error: string };

/** A PDF becomes page-marked Markdown; any other accepted file is read as text.
 *  The fixed refusals and the scanner notice render under the learner's
 *  locale (increment 9): `t` is the handler-level seam and `locale` drives
 *  the omission's CLDR selection. Raw converter diagnostics stay EN. */
async function readNotesFile(file: File, t: Translate, locale: AppLocale): Promise<NotesFile> {
	if (!IMPORT_EXTENSIONS.test(file.name)) return { kind: "refused", error: t("graphImport.unsupportedType") };
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!PDF_MAGIC.every((byte, i) => bytes[i] === byte)) {
		if (bytes.subarray(0, 8192).includes(0)) return { kind: "refused", error: t("graphImport.notPlainText") };
		return { kind: "notes", text: new TextDecoder().decode(bytes) };
	}
	const pdf = await convertPdf(bytes, MAX_PDF_PAGES);
	switch (pdf.kind) {
		case "unreadable":
			return { kind: "refused", error: t("graphImport.pdfUnreadable") };
		case "too-long":
			return { kind: "refused", error: t("graphImport.pdfTooLong") };
		case "converted": {
			const text = joinPages(pdf.pages);
			if (!text) return { kind: "refused", error: t("graphImport.ocrUnsupported") };
			const skipped = pdf.pages.filter((page) => page.kind === "image-only").length;
			const omission = skipped > 0 ? t(`graphImport.pdfOmission.${pluralForm(locale, skipped)}`, { count: skipped }) : "";
			return { kind: "notes", text, notice: t("graphImport.pdfNotice") + omission };
		}
	}
}

export async function POST(request: Request) {
	// Locale seam (increment 9): every refusal below is rendered in the
	// learner's locale at this boundary (the pure agent layer stays
	// EN-default); the pipeline's own fixed NotesImportError forms localize
	// at their throw-sites under the composition root's errorTranslate.
	const locale = serverLocale();
	const t = serverTranslateFor(locale);
	let form: FormData;
	try {
		form = await readBoundedFormData(request, MAX_IMPORT_BODY_BYTES);
	} catch (err) {
		const oversized = err instanceof FormBodyLimitError;
		return Response.json({ results: [] as ImportResult[], error: oversized
			? t("graphImport.requestTooLarge")
			: t("graphImport.uploadUnreadable") }, { status: oversized ? 413 : 400 });
	}
	const files = form.getAll("files").filter((f): f is File => f instanceof File);
	if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_BYTES) {
		return Response.json({ results: [] as ImportResult[], error: t("notesImport.tooBig") }, { status: 413 });
	}
	if (files.length === 0) {
		return Response.json({ results: [] as ImportResult[], error: t("graphImport.noFiles") }, { status: 400 });
	}

	// PR198: folder-relative identity, matched to either browser filename form.
	// Validate every path before conversions, metadata writes, or model calls.
	const suppliedPaths = form.getAll("paths");
	if (suppliedPaths.length > 0 && (suppliedPaths.length !== files.length || suppliedPaths.some((p) => typeof p !== "string"))) {
		return Response.json({ results: [], error: t("graphImport.invalidPaths") }, { status: 400 });
	}
	const paths = suppliedPaths.length > 0 ? suppliedPaths as string[] : files.map((f) => f.name);
	if (files.some((file, i) => !validNotesPath(paths[i]!, file.name))) {
		return Response.json({ results: [], error: t("graphImport.unsafePath") }, { status: 400 });
	}
	const results: ImportResult[] = [];
	const queue = files.map((file, requestIndex) => ({ file, requestIndex, filePath: paths[requestIndex]! }));
	const workers = Array.from({ length: Math.min(3, files.length) }, async () => {
		for (;;) {
			const next = queue.shift();
			if (!next) return;
			const { file, requestIndex, filePath } = next;
			try {
				const notes = await readNotesFile(file, t, locale);
				if (notes.kind === "refused") {
					results.push({ filePath, requestIndex, outcome: "failed", ok: false, error: notes.error });
					continue;
				}
				const stats = await extraction.importNotes({ filePath, text: notes.text }, () => sourceDirectory.registerImport(filePath));
				results.push({ filePath, requestIndex, outcome: "completed", ok: true, stats, ...(notes.notice ? { notice: notes.notice } : {}) });
			} catch (err) {
				// Increment 4 (BYOK envelopes): the pure agent layer's typed
				// errors carry EN defaults; REGENERATE the refusal text in the
				// learner's locale at this boundary so no EN leak reaches the
				// UI (the machine fields — code/missing/provider/slots — stay).
				// `t` is the handler-level locale seam. NotesImportError fixed
				// messages arrive localized (rendered at their throw-sites via
				// the pipeline's errorTranslate); the err.message passthrough
				// below keeps raw diagnostic wraps EN by design.
				if (err instanceof ModelsNotConfiguredError) {
					results.push({ filePath, ok: false, requestIndex, outcome: "failed", error: modelsNotConfigured(err.envelope.missing, t).error,
						code: "models_not_configured", missing: err.envelope.missing });
				} else if (err instanceof ProviderKeyMissingError) {
					results.push({ filePath, ok: false, requestIndex, outcome: "failed", error: providerKeyMissing(err.envelope.provider, err.envelope.slots, t).error,
						code: PROVIDER_KEY_MISSING_CODE, provider: err.envelope.provider, slots: err.envelope.slots });
				} else {
					results.push({ filePath, requestIndex, ok: false,
						outcome: err instanceof NotesImportError ? err.outcome : "failed",
						...(err instanceof NotesImportError ? { stats: err.partialStats } : {}),
						error: err instanceof Error ? err.message : String(err) });
				}
			} finally { emit("sources-changed", {}); }
		}
	});
	await Promise.all(workers);
	return Response.json({ results });
}
