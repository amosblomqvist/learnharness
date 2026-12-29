"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type RefObject } from "react";
import { WaypointsIcon, XIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { IMPORT_ACCEPT } from "@/lib/notes-import-limits.ts";
import { useInteractionLayer, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { currentPanel } from "@/components/panel-focus";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { isKeyboardFocused, placeFocus } from "@/components/focus-origin";
import { claimHeldKey } from "@/components/held-keys";
import { createNotesImportQueue, EMPTY_IMPORT_QUEUE, notesPath, type ImportFileRow } from "./notes-import-queue";

export { MAX_IMPORT_BYTES } from "@/lib/notes-import-limits.ts";
export { notesPath } from "./notes-import-queue";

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
export function parseNotesImportResults(body: unknown, files: readonly File[]): NotesImportResult[] {
	const invalid = () => new Error("Invalid import response. Check the graph before retrying.");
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

export async function postNotesImport(files: readonly File[]): Promise<NotesImportResult[]> {
	const form = new FormData();
	for (const file of files) {
		form.append("files", file);
		form.append("paths", notesPath(file));
	}
	const response = await fetch("/api/graph/import", { method: "POST", body: form });
	let body: unknown;
	try { body = await response.json(); }
	catch { throw new Error("Invalid import response. Check the graph before retrying."); }
	if (!response.ok) {
		const detail = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? `: ${body.error}` : "";
		throw new Error(`Import request failed (HTTP ${response.status})${detail}${/[.!?]$/.test(detail) ? "" : "."} Check the graph before retrying.`);
	}
	return parseNotesImportResults(body, files);
}

// Client module singleton: shared by both home views and successive selections.
// SSR never appends Files, and uses the immutable empty server snapshot.
const pageImportQueue = createNotesImportQueue(postNotesImport);
export function useNotesImport(callbacks: { onStart?: () => void; onFinish?: () => void } = {}) {
	const snapshot = useSyncExternalStore(pageImportQueue.subscribe, pageImportQueue.getSnapshot, () => EMPTY_IMPORT_QUEUE);
	const latest = useRef(callbacks);
	latest.current = callbacks;
	const seenCompletion = useRef(snapshot.completion);
	const triggerRef = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (seenCompletion.current !== snapshot.completion) {
			seenCompletion.current = snapshot.completion;
			latest.current.onFinish?.();
		}
	}, [snapshot.completion]);
	return {
		errors: snapshot.errors, notices: snapshot.notices, importing: snapshot.importing,
		files: snapshot.files, triggerRef,
		onCancelFile: pageImportQueue.cancel,
		onDismissFiles: pageImportQueue.dismiss,
		onImportFiles: (files: FileList | null) => {
			if (!files || files.length === 0) return;
			latest.current.onStart?.();
			pageImportQueue.append(Array.from(files));
		},
	};
}

/** PR198's shared Files / Folder native picker. Unlike the donor, it remains
 * available while work is running; later selections join the SAME queue. */
export function NotesImportControl({ importing, onImportFiles, triggerRef }: {
	importing: boolean;
	onImportFiles: (files: FileList | null) => void;
	triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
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
	const choices = [["Files", filesRef], ["Folder", folderRef]] as const;
	return (
		<div ref={rootRef} className="relative shrink-0 rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur"
			onBlur={(event) => { if (interactions.isElementEligible(panelRef.current) && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
			<input ref={filesRef} type="file" multiple accept={IMPORT_ACCEPT} className="hidden" onChange={onChange} />
			<input ref={folderRef} type="file" {...{ webkitdirectory: "" }} className="hidden" onChange={onChange} />
			<Hint label="Extract files into the graph" side="bottom">
				<button ref={triggerRef} type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" data-testid="import-notes"
					className="flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent">
					<WaypointsIcon className="size-3" />{importing ? "Extracting…" : "Extract files…"}
				</button>
			</Hint>
			{open && (
				<div ref={panelRef} role="menu" aria-label="Extract files into the graph" aria-describedby={hintId} style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }} className="absolute right-0 top-full mt-1 w-52 rounded-lg border bg-card p-1 shadow-lg">
					<div role="none"><p id={hintId} className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">For lessons, attach material to a session instead.</p></div>
					{choices.map(([label, input]) => <button key={label} type="button" role="menuitem" className="block w-full rounded px-2 py-1 text-left text-xs hover:bg-accent"
						onClick={() => { setOpen(false); input.current?.click(); }}>{label}</button>)}
				</div>
			)}
		</div>
	);
}

const fileStateLabels = {
	waiting: "Waiting",
	running: "Running",
	done: "Done",
	failed: "Failed",
	cancelled: "Cancelled",
} satisfies Record<ImportFileRow["state"], string>;

const importActions = (root: HTMLElement | null) => Array.from(root?.querySelectorAll<HTMLButtonElement>("button") ?? []);

export function NotesImportFiles({ files, importing, onCancel, onDismiss, triggerRef }: {
	files: readonly ImportFileRow[];
	importing: boolean;
	onCancel: (id: number) => void;
	onDismiss: () => void;
	triggerRef?: RefObject<HTMLButtonElement | null>;
}) {
	const interactions = useOptionalInteractionLayers();
	const rootRef = useRef<HTMLDivElement>(null);
	const focusLost = useRef<{ button: HTMLButtonElement; index: number } | null>(null);
	// The browser drops focus when a waiting file starts or is cancelled, or
	// when Close removes the list. Record the retiring control before removal.
	const actionRef = useCallback((button: HTMLButtonElement | null) => {
		if (!button) return;
		return () => {
			if (button.ownerDocument.activeElement === button) {
				focusLost.current = { button, index: importActions(rootRef.current).indexOf(button) };
			}
		};
	}, []);
	useLayoutEffect(() => {
		const lost = focusLost.current;
		focusLost.current = null;
		if (!lost || lost.button.isConnected) return;
		const doc = lost.button.ownerDocument;
		if (doc.activeElement && doc.activeElement !== doc.body && doc.activeElement !== lost.button) return;
		const actions = importActions(rootRef.current);
		const successor = actions[Math.min(Math.max(lost.index, 0), actions.length - 1)];
		const next = successor ?? triggerRef?.current ?? null;
		if (!next || !isInteractionScopeEligible(next, interactions)) return;
		placeFocus(next);
		// Reveal a successor within the list without scrolling the page or
		// making automatic focus count as a keyboard choice for Enter.
		const scroller = successor?.closest("ul");
		if (scroller && doc.activeElement === successor) {
			const view = scroller.getBoundingClientRect();
			const button = next.getBoundingClientRect();
			if (button.top < view.top) scroller.scrollTop += button.top - view.top;
			else if (button.bottom > view.bottom) scroller.scrollTop += button.bottom - view.bottom;
		}
	}, [files, importing, interactions, triggerRef]);

	const shown = files.length > 0;
	useEffect(() => {
		const root = rootRef.current;
		if (!shown || !root) return;
		const doc = root.ownerDocument;
		const main = root.closest<HTMLElement>('[data-lh-panel="main"]');
		function enterQueue(event: KeyboardEvent) {
			if (event.key !== "ArrowDown" || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const trigger = triggerRef?.current;
			const target = event.target as Element | null;
			// An explicit local entry from the import trigger or neutral Home
			// focus, not a document-wide navigation key or a native Tab stop.
			if (!(trigger && target === trigger) && !(main && (target === main || (target === doc.body && currentPanel(doc, target) === main)))) return;
			const first = importActions(rootRef.current)[0] ?? null;
			if (!first || !isInteractionScopeEligible(first, interactions)) return;
			event.preventDefault();
			event.stopPropagation();
			first.focus();
		}
		doc.addEventListener("keydown", enterQueue);
		return () => doc.removeEventListener("keydown", enterQueue);
	}, [shown, interactions, triggerRef]);

	if (!shown) return null;
	const finished = files.filter(({ state }) => state === "done" || state === "failed").length;
	const total = files.filter(({ state }) => state !== "cancelled").length;
	const buttonClass = "grid size-6 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent focus:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
	return (
		<div ref={rootRef} role="group" aria-label="Notes import queue" className="w-72 max-w-full rounded-xl border bg-card/85 p-2 text-xs shadow-lg backdrop-blur"
			onKeyDown={(event) => {
				if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
				const actions = importActions(event.currentTarget);
				const index = actions.indexOf(event.target as HTMLButtonElement);
				if (index < 0 || !isInteractionScopeEligible(actions[index]!, interactions)) return;
				if (event.key === "Enter") {
					// Match Home's Enter policy: only a keyboard-walked button
					// activates. Keep that press through focus return on removal.
					if (!isKeyboardFocused(actions[index]!)) return;
					if (event.repeat) event.preventDefault();
					else claimHeldKey(event.nativeEvent);
					event.stopPropagation();
					return;
				}
				if (event.key === "Escape" && interactions?.getEventOwner(event)) return;
				const next = event.key === "Escape" ? triggerRef?.current ?? null
					: event.key === "Home" ? actions[0]!
					: event.key === "End" ? actions.at(-1)!
					: event.key === "ArrowDown" ? actions[Math.min(index + 1, actions.length - 1)]!
					: event.key === "ArrowUp" ? actions[Math.max(index - 1, 0)]! : null;
				if (!next || !isInteractionScopeEligible(next, interactions)) return;
				if (event.key === "Escape") {
					interactions?.claimEscape(event);
					claimHeldKey(event.nativeEvent);
				}
				event.preventDefault();
				event.stopPropagation();
				next.focus();
			}}>
			<div className="flex items-center justify-between gap-2">
				<span role="status" className="tabular-nums">{finished} of {total} finished</span>
				{!importing && (
					<button ref={actionRef} type="button" aria-label="Close import list" className={buttonClass} onClick={onDismiss}>
						<XIcon className="size-3" />
					</button>
				)}
			</div>
			<ul className="mt-1 max-h-[40dvh] overflow-y-auto">
				{files.map(({ id, path, state }) => {
					const nameStart = path.lastIndexOf("/") + 1;
					return (
						<li key={id} className="flex min-h-6 items-center gap-2">
							<span title={path} className="flex min-w-0 flex-1">
								<span className="truncate text-muted-foreground">{path.slice(0, nameStart)}</span>
								<span className="min-w-0 max-w-full shrink-0 truncate">{path.slice(nameStart)}</span>
							</span>
							<span className={state === "failed" ? "text-error" : "text-muted-foreground"}>{fileStateLabels[state]}</span>
							<span className="w-6 shrink-0">
								{state === "waiting" && (
									<button ref={actionRef} type="button" aria-label={`Cancel ${path}`} className={buttonClass} onClick={() => onCancel(id)}>
										<XIcon className="size-3" />
									</button>
								)}
							</span>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

export function NotesImportErrors({ errors }: { errors: readonly string[] }) {
	return <>{errors.map((error, i) => <p key={i} role="alert" className="max-w-full whitespace-pre-wrap break-words text-xs text-error">{error}</p>)}</>;
}
export function NotesImportNotices({ notices }: { notices: readonly string[] }) {
	return <>{notices.map((notice, i) => <p key={i} role="status" className="max-w-full whitespace-pre-wrap break-words text-xs text-muted-foreground">{notice}</p>)}</>;
}
