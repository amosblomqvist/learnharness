"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { WaypointsIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { IMPORT_ACCEPT } from "@/lib/notes-import-limits.ts";
import { useInteractionLayer, useInteractionLayers } from "@/components/interaction-layers";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { clientTranslate, translateEn, useT, type Translate } from "@/components/i18n";
import { createNotesImportQueue, EMPTY_IMPORT_QUEUE, notesPath } from "./notes-import-queue";

export { MAX_IMPORT_BYTES } from "@/lib/notes-import-limits.ts";
export { notesPath } from "./notes-import-queue";

/**
 * The import UI's EN mirror stays exported as a drift-guard fixture (the
 * chatgpt-ui-i18n pattern). Every value here is byte-identical to the
 * matching messages/en.json leaf; the plural categories are mirrored in full
 * (one/few/many/other) so the CLDR selection stays honest. The queue and the
 * transport helpers take an optional `translate` that defaults to `translateEn`,
 * so the EN path (and every literal-count test pin) stays byte-identical.
 */
export const NOTES_IMPORT_EN: Record<string, string> = {
	"notesImport.extractTooltip": "Extract files into the graph",
	"notesImport.extractFiles": "Extract files…",
	"notesImport.extracting": "Extracting…",
	"notesImport.menuAria": "Extract files into the graph",
	"notesImport.lessonsHint": "For lessons, attach material to a session instead.",
	"notesImport.files": "Files",
	"notesImport.folder": "Folder",
	"notesImport.invalidResponse": "Invalid import response. Check the graph before retrying.",
	"notesImport.importFailed.other": "Import request failed (HTTP {status}){detail} Check the graph before retrying.",
	"notesImport.invalidResponseDetail": ": {error}",
	"notesImport.noExtension": "no extension",
	"notesImport.unsupportedSummary.one": "Skipped {count} file that isn't text, Markdown, or PDF ({extensions}).",
	"notesImport.unsupportedSummary.few": "Skipped {count} files that aren't text, Markdown, or PDF ({extensions}).",
	"notesImport.unsupportedSummary.many": "Skipped {count} files that aren't text, Markdown, or PDF ({extensions}).",
	"notesImport.unsupportedSummary.other": "Skipped {count} files that aren't text, Markdown, or PDF ({extensions}).",
	"notesImport.unsafeSummary.one": "Skipped {count} file with a name the import can't use (e.g. a ':' in the name).",
	"notesImport.unsafeSummary.few": "Skipped {count} files with names the import can't use (e.g. a ':' in the name).",
	"notesImport.unsafeSummary.many": "Skipped {count} files with names the import can't use (e.g. a ':' in the name).",
	"notesImport.unsafeSummary.other": "Skipped {count} files with names the import can't use (e.g. a ':' in the name).",
	"notesImport.tooBig": "Too big. Max 25 MB.",
};

// Transport-only types: never import the server's extraction/agent module here.
export interface NotesImportResult {
	requestIndex: number;
	filePath: string;
	ok: boolean;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	stats?: { nodes: number; chains?: number; droppedChains?: number };
	error?: string;
	code?: string;
	missing?: string[];
	provider?: string;
	slots?: string[];
	notice?: string;
}

/** Contributor's strict attribution: validate the complete response before
 * applying any row, even when several files have identical basenames. */
export function parseNotesImportResults(body: unknown, files: readonly File[], translate: Translate = translateEn): NotesImportResult[] {
	const invalid = () => new Error(translate("notesImport.invalidResponse"));
	if (!body || typeof body !== "object" || !("results" in body) || !Array.isArray(body.results) || body.results.length !== files.length) throw invalid();
	const seen = new Set<number>();
	for (const raw of body.results) {
		if (!raw || typeof raw !== "object") throw invalid();
		const r = raw as NotesImportResult;
		if (!Number.isInteger(r.requestIndex) || r.requestIndex < 0 || r.requestIndex >= files.length || seen.has(r.requestIndex) || r.filePath !== notesPath(files[r.requestIndex]!)) throw invalid();
		seen.add(r.requestIndex);
		if (!["completed", "failed", "partial", "aborted", "busy"].includes(r.outcome) || typeof r.ok !== "boolean" || r.ok !== (r.outcome === "completed")) throw invalid();
		if (r.stats !== undefined && (!r.stats || typeof r.stats !== "object" || !Number.isFinite(r.stats.nodes) || r.stats.nodes < 0 || (r.stats.chains !== undefined && (!Number.isFinite(r.stats.chains) || r.stats.chains < 0)))) throw invalid();
		if (r.ok && !r.stats) throw invalid();
		if (!r.ok && typeof r.error !== "string") throw invalid();
		for (const field of ["error", "code", "provider", "notice"] as const) if (r[field] !== undefined && typeof r[field] !== "string") throw invalid();
		for (const field of ["missing", "slots"] as const) if (r[field] !== undefined && (!Array.isArray(r[field]) || !r[field]!.every((v) => typeof v === "string"))) throw invalid();
	}
	return body.results as NotesImportResult[];
}

export async function postNotesImport(files: readonly File[], translate: Translate = translateEn): Promise<NotesImportResult[]> {
	const form = new FormData();
	for (const file of files) {
		form.append("files", file);
		form.append("paths", notesPath(file));
	}
	const response = await fetch("/api/graph/import", { method: "POST", body: form });
	let body: unknown;
	try { body = await response.json(); }
	catch { throw new Error(translate("notesImport.invalidResponse")); }
	if (!response.ok) {
		const detail = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? translate("notesImport.invalidResponseDetail", { error: body.error }) : "";
		// The period is conditional: a server detail that already ends in .!? keeps
		// its own punctuation, otherwise the template supplies it. Reproduced in code,
		// not baked into the catalog value.
		const punct = /[.!?]$/.test(detail) ? "" : ".";
		throw new Error(translate("notesImport.importFailed.other", { status: response.status, detail: detail + punct }));
	}
	return parseNotesImportResults(body, files, translate);
}

// Client module singleton: shared by both home views and successive selections.
// SSR never appends Files, and uses the immutable empty server snapshot. The
// translate reads <html lang> per call (clientTranslate), so a language switch
// — which reloads the page — is always reflected; the EN default keeps the
// pure tests green.
const pageImportQueue = createNotesImportQueue(postNotesImport, clientTranslate);
export function useNotesImport(callbacks: { onStart?: () => void; onFinish?: () => void } = {}) {
	const snapshot = useSyncExternalStore(pageImportQueue.subscribe, pageImportQueue.getSnapshot, () => EMPTY_IMPORT_QUEUE);
	const latest = useRef(callbacks);
	latest.current = callbacks;
	const seenCompletion = useRef(snapshot.completion);
	useEffect(() => {
		if (seenCompletion.current !== snapshot.completion) {
			seenCompletion.current = snapshot.completion;
			latest.current.onFinish?.();
		}
	}, [snapshot.completion]);
	return {
		errors: snapshot.errors, notices: snapshot.notices, importing: snapshot.importing,
		onImportFiles: (files: FileList | null) => {
			if (!files || files.length === 0) return;
			latest.current.onStart?.();
			pageImportQueue.append(Array.from(files));
		},
	};
}

/** PR198's shared Files / Folder native picker. Unlike the donor, it remains
 * available while work is running; later selections join the SAME queue. */
export function NotesImportControl({ importing, onImportFiles }: { importing: boolean; onImportFiles: (files: FileList | null) => void }) {
	const t = useT();
	const filesRef = useRef<HTMLInputElement>(null);
	const folderRef = useRef<HTMLInputElement>(null);
	const [open, setOpen] = useState(false);
	const hintId = useId();
	const onChange = (event: ChangeEvent<HTMLInputElement>) => {
		onImportFiles(event.target.files);
		event.target.value = "";
	};
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const interactions = useInteractionLayers();
	const popupLayer = useInteractionLayer({ kind: "popup", enabled: open, rootRef: panelRef, anchorRef: rootRef,
		onClose: () => { setOpen(false); return "closed"; } });
	const choices = [[t("notesImport.files"), filesRef], [t("notesImport.folder"), folderRef]] as const;
	return (
		<div ref={rootRef} className="relative shrink-0 rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur"
			onBlur={(event) => { if (interactions.isElementEligible(panelRef.current) && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
			<input ref={filesRef} type="file" multiple accept={IMPORT_ACCEPT} className="hidden" onChange={onChange} />
			<input ref={folderRef} type="file" {...{ webkitdirectory: "" }} className="hidden" onChange={onChange} />
			<Hint label={t("notesImport.extractTooltip")} side="bottom">
				<button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" data-testid="import-notes"
					className="flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent">
					<WaypointsIcon className="size-3" />{importing ? t("notesImport.extracting") : t("notesImport.extractFiles")}
				</button>
			</Hint>
			{open && (
				<div ref={panelRef} role="menu" aria-label={t("notesImport.menuAria")} aria-describedby={hintId} style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }} className="absolute right-0 top-full mt-1 w-52 rounded-lg border bg-card p-1 shadow-lg">
					<div role="none"><p id={hintId} className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">{t("notesImport.lessonsHint")}</p></div>
					{choices.map(([label, input]) => <button key={label} type="button" role="menuitem" className="block w-full rounded px-2 py-1 text-left text-xs hover:bg-accent"
						onClick={() => { setOpen(false); input.current?.click(); }}>{label}</button>)}
				</div>
			)}
		</div>
	);
}

export function NotesImportErrors({ errors }: { errors: readonly string[] }) {
	return <>{errors.map((error, i) => <p key={i} role="alert" className="max-w-full whitespace-pre-wrap break-words text-xs text-error">{error}</p>)}</>;
}
export function NotesImportNotices({ notices }: { notices: readonly string[] }) {
	return <>{notices.map((notice, i) => <p key={i} role="status" className="max-w-full whitespace-pre-wrap break-words text-xs text-muted-foreground">{notice}</p>)}</>;
}
