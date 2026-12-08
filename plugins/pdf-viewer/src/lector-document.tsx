import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	AnnotationHighlightLayer,
	AnnotationsStoreProvider,
	CanvasLayer,
	HighlightLayer,
	Page,
	Pages,
	Root,
	TextLayer,
	calculateHighlightRects,
	useAnnotations,
	usePdf,
	usePdfJump,
	useSelectionDimensions,
	type Annotation,
	type AnnotationTooltipContentProps,
	type HighlightRect,
} from "@anaralabs/lector";
import { GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
	CheckIcon,
	CrosshairIcon,
	HighlighterIcon,
	MessageCircleQuestionIcon,
	MinusIcon,
	MoreVerticalIcon,
	PanelRightIcon,
	PlusIcon,
	QuoteIcon,
	StickyNoteIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import {
	PDF_HIGHLIGHT_COLORS,
	loadPdfAnnotations,
	savePdfAnnotations,
	type PdfHighlightColorPreset,
} from "./annotations-storage.ts";
import {
	expandMatchToSentenceBounds,
	filePathLabel,
	findBestContextPassageOnPage,
	findTextMatchOnPage,
	mergeLineHighlightRects,
} from "./citations.ts";
import { useDismissOnOutsideClick } from "./dismiss.ts";
import { annotatedFileName, buildAnnotatedPdfBytes, triggerPdfDownload } from "./pdf-export.ts";
import { PdfSidebar } from "./pdf-sidebar.tsx";

if (typeof window !== "undefined") {
	try {
		GlobalWorkerOptions.workerSrc = new URL("./assets/pdf.worker.min.js", import.meta.url).href;
	} catch {
		GlobalWorkerOptions.workerSrc = "/api/plugins/pdf-viewer/assets/assets/pdf.worker.min.js";
	}
}

export interface PdfSelectionPayload {
	path: string;
	page: number;
	text: string;
	anchorElement?: HTMLElement;
	anchorRect?: { left: number; top: number; right: number; bottom: number };
}

export interface LectorDocumentProps {
	ctx: PluginFrontendContext;
	bytes: Uint8Array;
	documentKey: string;
	targetPage: number | null;
	highlightText: string | null;
	highlightInferred?: boolean;
	highlightContextHint?: string;
	highlightRequestId: number;
	defaultDarkMode: boolean;
	onClearHighlight: () => void;
	onAddToChat: (payload: PdfSelectionPayload) => void;
	onAskPassage: (payload: PdfSelectionPayload) => void;
	onError?: (message: string) => void;
}

type HighlightStatus =
	| { kind: "idle" }
	| { kind: "searching"; page: number }
	| { kind: "matched"; page: number; rects: HighlightRect[] }
	| { kind: "page-only"; page: number };

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.15;

function clearBrowserSelection() {
	if (typeof window !== "undefined") {
		window.getSelection()?.removeAllRanges();
	}
}

function annotationTextOf(annotation: Annotation): string {
	const text = annotation.metadata?.text;
	return typeof text === "string" ? text : "";
}

function swatchForAnnotation(annotation: Annotation): string {
	const colorId = annotation.metadata?.colorId;
	const byId = typeof colorId === "string" ? PDF_HIGHLIGHT_COLORS.find((p) => p.id === colorId) : undefined;
	if (byId) return byId.swatch;
	const byColor = PDF_HIGHLIGHT_COLORS.find((p) => p.color === annotation.color);
	if (byColor) return byColor.swatch;
	return annotation.borderColor || PDF_HIGHLIGHT_COLORS[0]!.swatch;
}

function pageNumberFromNode(node: Node | null, fallback: number): number {
	const el = node instanceof Element ? node : node?.parentElement ?? null;
	const holder = el?.closest<HTMLElement>("[data-page-number]");
	if (holder) {
		const parsed = Number.parseInt(holder.dataset.pageNumber ?? "", 10);
		if (Number.isFinite(parsed) && parsed >= 1) return parsed;
	}
	return fallback;
}

interface ExtractedPageText {
	rawText: string;
	lineBreakOffsets: Set<number>;
}

/** Stream a single PDFPageProxy's text in the exact UTF-16 order Lector's
 *  calculateHighlightRects uses (`item.str` concatenated verbatim), while
 *  recording PDF.js `hasEOL` offsets so line-wrapped words never glue together. */
async function extractPageRawText(
	pageProxy: {
		streamTextContent: () => ReadableStream<{ items: Array<{ str?: string; hasEOL?: boolean }> }>;
	},
	signal: AbortSignal,
): Promise<ExtractedPageText> {
	const reader = pageProxy.streamTextContent().getReader();
	const chunks: string[] = [];
	const lineBreakOffsets = new Set<number>();
	let offset = 0;
	let complete = false;
	try {
		while (true) {
			const { value, done } = await reader.read();
			signal.throwIfAborted();
			if (done) {
				complete = true;
				break;
			}
			for (const item of value.items) {
				if (typeof item.str === "string" && item.str.length > 0) {
					chunks.push(item.str);
					offset += item.str.length;
				}
				if (item.hasEOL && offset > 0) {
					lineBreakOffsets.add(offset);
				}
			}
		}
	} finally {
		if (!complete) void reader.cancel().catch(() => {});
	}
	return { rawText: chunks.join(""), lineBreakOffsets };
}

/** Persists annotations to plugin backend dataDirectory (with localStorage cache). */
function AnnotationsPersistenceBridge({
	ctx,
	documentKey,
}: {
	ctx: PluginFrontendContext;
	documentKey: string;
}) {
	const annotations = useAnnotations((s) => s.annotations);
	const setAnnotations = useAnnotations((s) => s.setAnnotations);
	const hydratedKeyRef = useRef<string | null>(null);
	const saveTimerRef = useRef<number | undefined>(undefined);

	useEffect(() => {
		let cancelled = false;
		hydratedKeyRef.current = null;
		const local = loadPdfAnnotations(documentKey);
		setAnnotations(local);

		void ctx
			.call<{ annotations?: Annotation[] }>("get-annotations", { documentKey })
			.then((res) => {
				if (cancelled) return;
				const loaded = Array.isArray(res?.annotations) ? res.annotations : [];
				if (loaded.length > 0) {
					setAnnotations(loaded);
					savePdfAnnotations(documentKey, loaded);
				}
				hydratedKeyRef.current = documentKey;
			})
			.catch(() => {
				if (!cancelled) hydratedKeyRef.current = documentKey;
			});

		return () => {
			cancelled = true;
		};
	}, [ctx, documentKey, setAnnotations]);

	useEffect(() => {
		if (hydratedKeyRef.current !== documentKey) return;
		savePdfAnnotations(documentKey, annotations);
		window.clearTimeout(saveTimerRef.current);
		saveTimerRef.current = window.setTimeout(() => {
			void ctx.call("save-annotations", { documentKey, annotations }).catch(() => {});
		}, 180);
		return () => window.clearTimeout(saveTimerRef.current);
	}, [ctx, documentKey, annotations]);

	return null;
}

interface CapturedPdfSelection {
	text: string;
	pageNumber: number;
	highlights: HighlightRect[];
	left: number;
	top: number;
	anchorRect: { left: number; top: number; right: number; bottom: number };
}

function PdfSelectionToolbar({
	documentKey,
	viewportRef,
	onAnnotateCreated,
	onAsk,
	onAddToChat,
}: {
	documentKey: string;
	viewportRef: React.RefObject<HTMLDivElement | null>;
	onAnnotateCreated: (annotation: Annotation) => void;
	onAsk: (payload: PdfSelectionPayload) => void;
	onAddToChat: (payload: PdfSelectionPayload) => void;
}) {
	const { getDimension } = useSelectionDimensions();
	const currentPage = usePdf((s) => s.currentPage);
	const addAnnotation = useAnnotations((s) => s.addAnnotation);
	const [selection, setSelection] = useState<CapturedPdfSelection | null>(null);
	const toolbarRef = useRef<HTMLDivElement>(null);

	useDismissOnOutsideClick(selection !== null, [toolbarRef], () => setSelection(null));

	useEffect(() => {
		const updateSelection = () => {
			const viewport = viewportRef.current;
			const sel = window.getSelection();
			if (!viewport || !sel || sel.isCollapsed || sel.rangeCount === 0) {
				setSelection(null);
				return;
			}
			const anchor = sel.anchorNode;
			const focus = sel.focusNode;
			if (!anchor || !focus || !viewport.contains(anchor) || !viewport.contains(focus)) {
				setSelection(null);
				return;
			}
			const text = sel.toString().replace(/\s+/g, " ").trim();
			if (!text) {
				setSelection(null);
				return;
			}
			const dim = getDimension();
			if (!dim || dim.highlights.length === 0) {
				setSelection(null);
				return;
			}
			const rect = sel.getRangeAt(0).getBoundingClientRect();
			if (rect.width === 0 && rect.height === 0) {
				setSelection(null);
				return;
			}
			const pageNumber = pageNumberFromNode(anchor, currentPage);
			const left = Math.max(12, Math.min(window.innerWidth - 236, rect.left + rect.width / 2 - 112));
			const top = rect.top > 190 ? rect.top - 168 : Math.min(window.innerHeight - 178, rect.bottom + 10);
			setSelection({
				text,
				pageNumber,
				highlights: dim.highlights,
				left,
				top,
				anchorRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
			});
		};

		const onMouseUp = () => window.requestAnimationFrame(updateSelection);
		const onKeyUp = () => window.requestAnimationFrame(updateSelection);
		const onScroll = () => setSelection(null);
		document.addEventListener("mouseup", onMouseUp);
		document.addEventListener("keyup", onKeyUp);
		viewportRef.current?.addEventListener("scroll", onScroll, { passive: true, capture: true });
		return () => {
			document.removeEventListener("mouseup", onMouseUp);
			document.removeEventListener("keyup", onKeyUp);
			viewportRef.current?.removeEventListener("scroll", onScroll, { capture: true });
		};
	}, [viewportRef, getDimension, currentPage]);

	if (!selection || typeof document === "undefined") return null;

	const keepSelection = (e: React.MouseEvent | React.PointerEvent) => {
		e.preventDefault();
		e.stopPropagation();
	};

	const createHighlight = (preset: PdfHighlightColorPreset, openEditor: boolean) => {
		const now = new Date();
		const created: Annotation = {
			id: `hl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
			pageNumber: selection.pageNumber,
			highlights: selection.highlights,
			color: preset.color,
			borderColor: preset.borderColor,
			createdAt: now,
			updatedAt: now,
			metadata: { text: selection.text, colorId: preset.id },
		};
		addAnnotation(created);
		clearBrowserSelection();
		setSelection(null);
		if (openEditor) onAnnotateCreated(created);
	};

	return createPortal(
		<div
			ref={toolbarRef}
			data-testid="pdf-selection-toolbar"
			role="menu"
			aria-label="PDF selection actions"
			className="lhpv-popover"
			style={{ left: selection.left, top: selection.top, width: 224, padding: 6 }}
			onClick={(e) => e.stopPropagation()}
		>
			<div className="lhpv-color-row" aria-label="Highlight color">
				{PDF_HIGHLIGHT_COLORS.map((preset) => (
					<button
						key={preset.id}
						type="button"
						aria-label={`Highlight ${preset.label}`}
						title={preset.label}
						className="lhpv-swatch-btn"
						onPointerDown={keepSelection}
						onMouseDown={keepSelection}
						onClick={() => createHighlight(preset, false)}
					>
						<span className="lhpv-swatch-dot" style={{ backgroundColor: preset.swatch }} />
					</button>
				))}
			</div>
			<div className="lhpv-menu-sep" />
			<button
				type="button"
				className="lhpv-menu-row"
				onPointerDown={keepSelection}
				onMouseDown={keepSelection}
				onClick={() => createHighlight(PDF_HIGHLIGHT_COLORS[0]!, true)}
			>
				<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
					<StickyNoteIcon size={14} style={{ color: "var(--muted-foreground)" }} />
					Annotate
				</span>
			</button>
			<button
				type="button"
				className="lhpv-menu-row"
				onPointerDown={keepSelection}
				onMouseDown={keepSelection}
				onClick={() => {
					const payload: PdfSelectionPayload = {
						path: documentKey,
						page: selection.pageNumber,
						text: selection.text,
						anchorRect: selection.anchorRect,
					};
					clearBrowserSelection();
					setSelection(null);
					onAsk(payload);
				}}
			>
				<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
					<MessageCircleQuestionIcon size={14} style={{ color: "var(--muted-foreground)" }} />
					Ask
				</span>
			</button>
			<button
				type="button"
				className="lhpv-menu-row"
				onPointerDown={keepSelection}
				onMouseDown={keepSelection}
				onClick={() => {
					const payload = { path: documentKey, page: selection.pageNumber, text: selection.text };
					clearBrowserSelection();
					setSelection(null);
					onAddToChat(payload);
				}}
			>
				<span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
					<QuoteIcon size={14} style={{ color: "var(--muted-foreground)" }} />
					Add to chat
				</span>
			</button>
		</div>,
		document.body,
	);
}

function AnnotationEditorCard({
	annotation,
	documentKey,
	onClose,
	onAsk,
	onAddToChat,
}: AnnotationTooltipContentProps & {
	documentKey: string;
	onAsk: (payload: PdfSelectionPayload) => void;
	onAddToChat: (payload: PdfSelectionPayload) => void;
}) {
	const updateAnnotation = useAnnotations((s) => s.updateAnnotation);
	const deleteAnnotation = useAnnotations((s) => s.deleteAnnotation);
	const [comment, setComment] = useState(annotation.comment ?? "");
	const [menuOpen, setMenuOpen] = useState(false);
	const cardRef = useRef<HTMLDivElement>(null);
	const innerMenuBtnRef = useRef<HTMLButtonElement>(null);
	const innerMenuRef = useRef<HTMLDivElement>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);

	useDismissOnOutsideClick(menuOpen, [innerMenuBtnRef, innerMenuRef], () => setMenuOpen(false));
	useDismissOnOutsideClick(true, [cardRef], () => {
		setMenuOpen(false);
		onClose();
	});

	useEffect(() => {
		setComment(annotation.comment ?? "");
	}, [annotation.id, annotation.comment]);

	useLayoutEffect(() => {
		const el = textareaRef.current;
		if (!el) return;
		const scroller = el.closest("[data-lhpv-pages]") as HTMLElement | null;
		const prevTop = scroller?.scrollTop ?? null;
		const raf = window.requestAnimationFrame(() => {
			el.focus({ preventScroll: true });
			if (scroller && prevTop !== null && scroller.scrollTop !== prevTop) {
				scroller.scrollTop = prevTop;
			}
		});
		return () => window.cancelAnimationFrame(raf);
	}, [annotation.id]);

	const quote = annotationTextOf(annotation);
	const activeColorId = typeof annotation.metadata?.colorId === "string" ? annotation.metadata.colorId : "";

	return (
		<div
			ref={cardRef}
			data-testid="pdf-annotation-card"
			className="lhpv-popover lhpv-comment-card"
			style={{ position: "relative" }}
			onClick={(e) => e.stopPropagation()}
		>
			<div className="lhpv-comment-bar" style={{ backgroundColor: swatchForAnnotation(annotation) }} />
			<div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
				<textarea
					ref={textareaRef}
					value={comment}
					placeholder="Add a note…"
					aria-label="Annotation note"
					className="lhpv-comment-textarea"
					onChange={(e) => {
						const next = e.target.value;
						setComment(next);
						updateAnnotation(annotation.id, { comment: next });
					}}
				/>
				<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
					<div style={{ display: "flex", alignItems: "center", gap: 4 }}>
						{quote && (
							<>
								<button
									type="button"
									className="lhpv-menu-row"
									style={{ width: "auto", padding: "3px 7px", fontSize: 11 }}
									onClick={(e) => {
										const r = e.currentTarget.getBoundingClientRect();
										onAsk({
											path: documentKey,
											page: annotation.pageNumber,
											text: quote,
											anchorRect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
										});
										onClose();
									}}
								>
									Ask
								</button>
								<button
									type="button"
									className="lhpv-menu-row"
									style={{ width: "auto", padding: "3px 7px", fontSize: 11 }}
									onClick={() => {
										onAddToChat({ path: documentKey, page: annotation.pageNumber, text: quote });
										onClose();
									}}
								>
									Add to chat
								</button>
							</>
						)}
					</div>
					<div style={{ position: "relative" }}>
						<button
							ref={innerMenuBtnRef}
							type="button"
							className="lhpv-icon-btn"
							aria-label="Annotation options"
							onClick={() => setMenuOpen((v) => !v)}
						>
							<MoreVerticalIcon size={13} />
						</button>
						{menuOpen && (
							<div ref={innerMenuRef} className="lhpv-menu" style={{ right: 0, width: 196 }}>
								<div className="lhpv-color-row">
									{PDF_HIGHLIGHT_COLORS.map((preset) => (
										<button
											key={preset.id}
											type="button"
											className="lhpv-swatch-btn"
											title={preset.label}
											onClick={() => {
												updateAnnotation(annotation.id, {
													color: preset.color,
													borderColor: preset.borderColor,
													metadata: { ...annotation.metadata, colorId: preset.id },
												});
											}}
										>
											<span
												className="lhpv-swatch-dot"
												style={{
													backgroundColor: preset.swatch,
													outline: activeColorId === preset.id ? "2px solid var(--foreground)" : undefined,
													outlineOffset: 1,
												}}
											/>
										</button>
									))}
								</div>
								<div className="lhpv-menu-sep" />
								<button
									type="button"
									className="lhpv-menu-row lhpv-menu-row-danger"
									onClick={() => {
										deleteAnnotation(annotation.id);
										onClose();
									}}
								>
									<span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
										<Trash2Icon size={13} />
										Delete annotation
									</span>
								</button>
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

/** Try to infer a printed-page vs PDF-page offset (e.g. `| 13 |` or `Seite 13` on PDF page 19 => +6). */
function inferPrintedPageOffset(rawText: string, pdfPage: number): number | null {
	const head = rawText.slice(0, 120);
	const tail = rawText.slice(-120);
	const patterns = [
		/\|\s*(\d{1,4})\s*\|/,
		/(?:^|\s)(?:Seite|Page|p\.)\s*(\d{1,4})(?:\s|$)/i,
		/^\s*(\d{1,4})\s+/,
		/\s+(\d{1,4})\s*$/,
	];
	for (const sample of [head, tail]) {
		for (const re of patterns) {
			const m = re.exec(sample);
			if (!m) continue;
			const printed = Number.parseInt(m[1]!, 10);
			if (!Number.isFinite(printed) || printed < 1) continue;
			const delta = pdfPage - printed;
			if (delta >= 1 && delta <= 30) return delta;
		}
	}
	return null;
}

function CitationHighlightController({
	targetPage,
	highlightText,
	highlightInferred,
	highlightContextHint,
	highlightRequestId,
	onStatusChange,
	onPulse,
}: {
	targetPage: number | null;
	highlightText: string | null;
	highlightInferred?: boolean;
	highlightContextHint?: string;
	highlightRequestId: number;
	onStatusChange: (status: HighlightStatus) => void;
	onPulse: () => void;
}) {
	const virtualizer = usePdf((s) => s.virtualizer);
	const pdfDocumentProxy = usePdf((s) => s.pdfDocumentProxy);
	const totalPages = pdfDocumentProxy.numPages;
	const loadPdfPageProxy = usePdf((s) => s.loadPdfPageProxy);
	const setHighlight = usePdf((s) => s.setHighlight);
	const { jumpToPage, jumpToHighlightRects, scrollToHighlightRects } = usePdfJump();
	const lastHandledRef = useRef<number>(-1);

	// Keep latest callbacks in a ref so Lector callback identity churn never aborts an in-flight highlight lookup.
	const cbRef = useRef({
		loadPdfPageProxy,
		setHighlight,
		jumpToPage,
		jumpToHighlightRects,
		scrollToHighlightRects,
		onStatusChange,
		onPulse,
	});
	cbRef.current = {
		loadPdfPageProxy,
		setHighlight,
		jumpToPage,
		jumpToHighlightRects,
		scrollToHighlightRects,
		onStatusChange,
		onPulse,
	};

	useEffect(() => {
		if (!virtualizer || totalPages <= 0) return;
		if (targetPage === null && !highlightText) {
			cbRef.current.setHighlight([]);
			cbRef.current.onStatusChange({ kind: "idle" });
			return;
		}
		if (lastHandledRef.current === highlightRequestId) return;

		const clampedPage = Math.max(1, Math.min(totalPages, targetPage ?? 1));
		const query = highlightText?.trim() ?? "";

		if (!query) {
			cbRef.current.setHighlight([]);
			cbRef.current.onStatusChange({ kind: "idle" });
			const abort = new AbortController();
			let raf1 = 0;
			let raf2 = 0;
			void (async () => {
				try {
					await cbRef.current.loadPdfPageProxy(clampedPage);
				} catch {
					// best-effort preload
				}
				if (abort.signal.aborted) return;
				raf1 = window.requestAnimationFrame(() => {
					raf2 = window.requestAnimationFrame(() => {
						if (!abort.signal.aborted) {
							lastHandledRef.current = highlightRequestId;
							cbRef.current.jumpToPage(clampedPage, { align: "start", behavior: "smooth" });
						}
					});
				});
			})();
			return () => {
				abort.abort();
				if (raf1) window.cancelAnimationFrame(raf1);
				if (raf2) window.cancelAnimationFrame(raf2);
			};
		}

		const abort = new AbortController();
		const retryTimers: number[] = [];
		let settleRaf = 0;
		let userScrolled = false;
		const markUserScroll = () => {
			userScrolled = true;
		};
		window.addEventListener("wheel", markUserScroll, { passive: true, capture: true });
		window.addEventListener("pointerdown", markUserScroll, { passive: true, capture: true });
		cbRef.current.onStatusChange({ kind: "searching", page: clampedPage });

		const tryMatchOnPage = async (pageNum: number, allowContextFallback: boolean) => {
			const pageProxy = await cbRef.current.loadPdfPageProxy(pageNum);
			if (abort.signal.aborted) return null;
			const { rawText, lineBreakOffsets } = await extractPageRawText(
				pageProxy as unknown as Parameters<typeof extractPageRawText>[0],
				abort.signal,
			);
			if (abort.signal.aborted) return null;
			const rawMatch =
				findTextMatchOnPage(rawText, query, { lineBreakOffsets, contextHint: highlightContextHint }) ??
				(allowContextFallback ? findBestContextPassageOnPage(rawText, query, { lineBreakOffsets }) : null);
			// Expand matched snippets cleanly to full enclosing sentence boundaries so meaningful context isn't cut off mid-sentence
			const match = rawMatch ? expandMatchToSentenceBounds(rawText, rawMatch, lineBreakOffsets) : null;
			return { pageNum, pageProxy, rawText, match };
		};

		const ensureCenteredOnMatch = (pageNum: number, rects: HighlightRect[]) => {
			const attempt = () => {
				if (abort.signal.aborted || userScrolled) return;
				const ok = cbRef.current.scrollToHighlightRects(rects, "pixels", "center", 0, "smooth");
				if (!ok) {
					cbRef.current.jumpToPage(pageNum, { align: "center", behavior: "smooth" });
				}
			};
			attempt();
			// On cold PDF mount, Lector's virtualizer may still be measuring pages on frame 0.
			// Only retry smoothly if scrolling has actually settled/stalled without mounting the target page or highlight.
			for (const delay of [550, 1050]) {
				const id = window.setTimeout(() => {
					if (abort.signal.aborted || userScrolled) return;
					const scroller = document.querySelector<HTMLElement>("[data-lhpv-pages]");
					const startTop = scroller?.scrollTop ?? null;
					settleRaf = window.requestAnimationFrame(() => {
						if (abort.signal.aborted || userScrolled) return;
						// If a smooth scroll animation is still actively gliding, let it finish undisturbed.
						if (scroller && startTop !== null && Math.abs(scroller.scrollTop - startTop) > 1) return;
						const pageEl = document.querySelector<HTMLElement>(`[data-lhpv-pages] [data-page-number="${pageNum}"]`);
						const hlEl = document.querySelector<HTMLElement>(".lh-pdf-highlight");
						if (!pageEl || !hlEl) {
							attempt();
						}
					});
				}, delay);
				retryTimers.push(id);
			}
		};

		void (async () => {
			try {
				let found = await tryMatchOnPage(clampedPage, Boolean(highlightInferred));
				if (abort.signal.aborted) return;

				// If not found on the cited page, check PDF page labels, nearby pages (±1, ±2), and printed-vs-PDF page offset
				if (!found?.match) {
					const candidates: number[] = [];
					const pushCandidate = (p: number) => {
						if (p >= 1 && p <= totalPages && p !== clampedPage && !candidates.includes(p)) {
							candidates.push(p);
						}
					};
					// Check PDF embedded page labels (e.g. printed page "12" mapped to PDF index 18)
					try {
						const labels = await (pdfDocumentProxy as unknown as { getPageLabels?: () => Promise<string[] | null> }).getPageLabels?.();
						if (Array.isArray(labels)) {
							const targetLabel = String(clampedPage);
							const labelIdx = labels.findIndex((l) => l && l.trim() === targetLabel);
							if (labelIdx >= 0) pushCandidate(labelIdx + 1);
						}
					} catch {
						// ignore missing page labels
					}
					pushCandidate(clampedPage + 1);
					pushCandidate(clampedPage - 1);
					const offset = found ? inferPrintedPageOffset(found.rawText, clampedPage) : null;
					if (offset) {
						pushCandidate(clampedPage + offset);
						pushCandidate(clampedPage + offset + 1);
						pushCandidate(clampedPage + offset - 1);
					}
					pushCandidate(clampedPage + 2);
					pushCandidate(clampedPage - 2);

					for (const candidatePage of candidates) {
						const attempt = await tryMatchOnPage(candidatePage, false);
						if (abort.signal.aborted) return;
						if (attempt?.match) {
							found = attempt;
							break;
						}
					}
				}

				if (!found?.match) {
					lastHandledRef.current = highlightRequestId;
					cbRef.current.setHighlight([]);
					cbRef.current.onStatusChange(highlightInferred ? { kind: "idle" } : { kind: "page-only", page: clampedPage });
					cbRef.current.jumpToPage(clampedPage, { align: "start", behavior: "smooth" });
					return;
				}

				const rawRects = await calculateHighlightRects(found.pageProxy, {
					pageNumber: found.pageNum,
					text: found.rawText,
					matchIndex: found.match.matchIndex,
					matchLength: found.match.matchLength,
					searchText: query,
				});
				if (abort.signal.aborted) return;

				// Merge per-word PDF.js rects on the same visual line into smooth continuous annotation bars
				const rects = mergeLineHighlightRects(rawRects);

				if (rects.length > 0) {
					lastHandledRef.current = highlightRequestId;
					cbRef.current.setHighlight(rects);
					cbRef.current.onStatusChange({ kind: "matched", page: found.pageNum, rects });
					cbRef.current.onPulse();
					ensureCenteredOnMatch(found.pageNum, rects);
				} else {
					lastHandledRef.current = highlightRequestId;
					cbRef.current.setHighlight([]);
					cbRef.current.onStatusChange(highlightInferred ? { kind: "idle" } : { kind: "page-only", page: clampedPage });
					cbRef.current.jumpToPage(clampedPage, { align: "start", behavior: "smooth" });
				}
			} catch {
				if (abort.signal.aborted) return;
				lastHandledRef.current = highlightRequestId;
				cbRef.current.setHighlight([]);
				cbRef.current.onStatusChange(highlightInferred ? { kind: "idle" } : { kind: "page-only", page: clampedPage });
				cbRef.current.jumpToPage(clampedPage, { align: "start", behavior: "smooth" });
			}
		})();

		return () => {
			abort.abort();
			if (settleRaf) window.cancelAnimationFrame(settleRaf);
			for (const id of retryTimers) window.clearTimeout(id);
			window.removeEventListener("wheel", markUserScroll, true);
			window.removeEventListener("pointerdown", markUserScroll, true);
		};
	}, [virtualizer, totalPages, targetPage, highlightText, highlightInferred, highlightContextHint, highlightRequestId]);

	return null;
}

function DocumentRibbon({
	documentKey,
	bytes,
	colorScheme,
	onToggleColorScheme,
	sidebarOpen,
	onToggleSidebar,
	highlightText,
	highlightInferred,
	highlightStatus,
	onClearHighlight,
	onPulse,
	onAsk,
	onAddToChat,
}: {
	documentKey: string;
	bytes: Uint8Array;
	colorScheme: "light" | "dark";
	onToggleColorScheme: () => void;
	sidebarOpen: boolean;
	onToggleSidebar: () => void;
	highlightText: string | null;
	highlightInferred?: boolean;
	highlightStatus: HighlightStatus;
	onClearHighlight: () => void;
	onPulse: () => void;
	onAsk: (payload: PdfSelectionPayload) => void;
	onAddToChat: (payload: PdfSelectionPayload) => void;
}) {
	const currentPage = usePdf((s) => s.currentPage);
	const totalPages = usePdf((s) => s.pdfDocumentProxy.numPages);
	const zoom = usePdf((s) => s.zoom);
	const updateZoom = usePdf((s) => s.updateZoom);
	const zoomFitWidth = usePdf((s) => s.zoomFitWidth);
	const setHighlight = usePdf((s) => s.setHighlight);
	const { jumpToPage, scrollToHighlightRects } = usePdfJump();
	const annotations = useAnnotations((s) => s.annotations);
	const deleteAnnotation = useAnnotations((s) => s.deleteAnnotation);

	const [pageDraft, setPageDraft] = useState(String(currentPage));
	const [highlightsOpen, setHighlightsOpen] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const [exporting, setExporting] = useState(false);
	const highlightsBtnRef = useRef<HTMLButtonElement>(null);
	const highlightsDrawerRef = useRef<HTMLDivElement>(null);
	const menuBtnRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);

	useDismissOnOutsideClick(highlightsOpen, [highlightsBtnRef, highlightsDrawerRef], () => setHighlightsOpen(false));
	useDismissOnOutsideClick(menuOpen, [menuBtnRef, menuRef], () => setMenuOpen(false));

	useEffect(() => {
		setPageDraft(String(currentPage));
	}, [currentPage]);

	const sortedAnnotations = useMemo(
		() => [...annotations].sort((a, b) => a.pageNumber - b.pageNumber),
		[annotations],
	);

	const commitPage = () => {
		const parsed = Number.parseInt(pageDraft, 10);
		if (Number.isFinite(parsed) && parsed >= 1 && parsed <= totalPages) {
			jumpToPage(parsed, { align: "start", behavior: "smooth" });
		} else {
			setPageDraft(String(currentPage));
		}
	};

	const handleDownloadAnnotated = async () => {
		setExporting(true);
		try {
			const out = await buildAnnotatedPdfBytes(bytes, annotations);
			triggerPdfDownload(out, annotatedFileName(filePathLabel(documentKey)));
		} finally {
			setExporting(false);
			setMenuOpen(false);
		}
	};

	return (
		<div className="lhpv-ribbon-wrap">
			<div className="lhpv-ribbon">
				<div className="lhpv-ribbon-group">
					<button
						ref={highlightsBtnRef}
						type="button"
						className="lhpv-icon-btn"
						style={{ width: "auto", padding: "0 6px" }}
						data-testid="pdf-highlights-toggle"
						data-active={highlightsOpen ? "true" : "false"}
						aria-label="Highlights and notes"
						title="Highlights & notes"
						onClick={() => {
							setMenuOpen(false);
							setHighlightsOpen((v) => !v);
						}}
					>
						<HighlighterIcon size={14} />
						{annotations.length > 0 && <span className="lhpv-badge-count">{annotations.length}</span>}
					</button>
				</div>

				<div className="lhpv-ribbon-group">
					<input
						type="text"
						inputMode="numeric"
						aria-label="Current PDF page"
						value={pageDraft}
						onChange={(e) => setPageDraft(e.target.value)}
						onBlur={commitPage}
						onKeyDown={(e) => {
							if (e.key === "Enter") commitPage();
						}}
						className="lhpv-page-input"
					/>
					<span className="lhpv-page-total">/ {totalPages}</span>
					<div className="lhpv-ribbon-divider" />
					<button
						type="button"
						className="lhpv-icon-btn"
						aria-label="Zoom out"
						onClick={() => updateZoom(Math.max(MIN_ZOOM, Number((zoom - ZOOM_STEP).toFixed(2))))}
					>
						<MinusIcon size={13} />
					</button>
					<button
						type="button"
						className="lhpv-zoom-btn"
						title="Fit to width"
						onClick={() => zoomFitWidth()}
					>
						{Math.round(zoom * 100)}%
					</button>
					<button
						type="button"
						className="lhpv-icon-btn"
						aria-label="Zoom in"
						onClick={() => updateZoom(Math.min(MAX_ZOOM, Number((zoom + ZOOM_STEP).toFixed(2))))}
					>
						<PlusIcon size={13} />
					</button>
				</div>

				<div className="lhpv-ribbon-group">
					<button
						ref={menuBtnRef}
						type="button"
						className="lhpv-icon-btn"
						data-testid="pdf-options-toggle"
						data-active={menuOpen ? "true" : "false"}
						aria-label="PDF display options"
						onClick={() => {
							setHighlightsOpen(false);
							setMenuOpen((v) => !v);
						}}
					>
						<MoreVerticalIcon size={14} />
					</button>
					<button
						type="button"
						className="lhpv-icon-btn"
						data-active={sidebarOpen ? "true" : "false"}
						aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
						onClick={onToggleSidebar}
					>
						<PanelRightIcon size={14} />
					</button>
				</div>
			</div>

			{menuOpen && (
				<div ref={menuRef} data-testid="pdf-options-menu" className="lhpv-menu" style={{ right: 8 }} role="menu">
					<button
						type="button"
						role="menuitemcheckbox"
						aria-checked={colorScheme === "light"}
						className="lhpv-menu-row"
						onClick={onToggleColorScheme}
					>
						<span>Show original colors</span>
						{colorScheme === "light" && <CheckIcon size={13} />}
					</button>
					<div className="lhpv-menu-sep" />
					<button
						type="button"
						role="menuitem"
						className="lhpv-menu-row"
						onClick={() => {
							triggerPdfDownload(bytes, filePathLabel(documentKey));
							setMenuOpen(false);
						}}
					>
						<span>Download</span>
					</button>
					<button
						type="button"
						role="menuitem"
						className="lhpv-menu-row"
						disabled={exporting}
						onClick={() => void handleDownloadAnnotated()}
					>
						<span>{exporting ? "Preparing PDF…" : "Download with annotations"}</span>
					</button>
				</div>
			)}

			{highlightsOpen && (
				<div ref={highlightsDrawerRef} data-testid="pdf-highlights-drawer" className="lhpv-menu" style={{ left: 8, width: 280, maxHeight: 280, overflowY: "auto" }}>
					{sortedAnnotations.length === 0 ? (
						<p style={{ margin: 0, padding: 10, color: "var(--muted-foreground)", textAlign: "center" }}>
							No highlights yet. Select text in the PDF to highlight, annotate, ask, or add to chat.
						</p>
					) : (
						sortedAnnotations.map((annotation) => {
							const quote = annotationTextOf(annotation);
							return (
								<div
									key={annotation.id}
									style={{
										display: "flex",
										alignItems: "flex-start",
										gap: 8,
										padding: 7,
										borderRadius: 8,
										border: "1px solid color-mix(in oklab, var(--border) 60%, transparent)",
										marginBottom: 4,
									}}
								>
									<span
										className="lhpv-swatch-dot"
										style={{ width: 9, height: 9, marginTop: 4, flexShrink: 0, backgroundColor: swatchForAnnotation(annotation) }}
									/>
									<button
										type="button"
										style={{
											flex: 1,
											minWidth: 0,
											border: "none",
											background: "transparent",
											color: "inherit",
											textAlign: "left",
											cursor: "pointer",
											padding: 0,
										}}
										onClick={() => {
											if (annotation.highlights.length > 0) {
												scrollToHighlightRects(annotation.highlights, "pixels", "center", 0, "smooth");
											} else {
												jumpToPage(annotation.pageNumber, { align: "start", behavior: "smooth" });
											}
											setHighlightsOpen(false);
										}}
									>
										<div style={{ fontSize: 10, color: "var(--muted-foreground)" }}>p. {annotation.pageNumber}</div>
										{quote && (
											<div style={{ fontFamily: "var(--font-prose, sans-serif)", fontSize: 12, marginTop: 2 }}>
												“{quote.slice(0, 110)}{quote.length > 110 ? "…" : ""}”
											</div>
										)}
										{annotation.comment && (
											<div style={{ fontFamily: "var(--font-prose, sans-serif)", fontSize: 11.5, color: "var(--muted-foreground)", marginTop: 2 }}>
												{annotation.comment}
											</div>
										)}
									</button>
									<div style={{ display: "flex", gap: 2 }}>
										{quote && (
											<>
												<button
													type="button"
													className="lhpv-icon-btn"
													style={{ width: 20, height: 20 }}
													title="Ask about highlight"
													onClick={(e) => {
														const r = e.currentTarget.getBoundingClientRect();
														onAsk({
															path: documentKey,
															page: annotation.pageNumber,
															text: quote,
															anchorRect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
														});
														setHighlightsOpen(false);
													}}
												>
													<MessageCircleQuestionIcon size={12} />
												</button>
												<button
													type="button"
													className="lhpv-icon-btn"
													style={{ width: 20, height: 20 }}
													title="Add to chat"
													onClick={() => {
														onAddToChat({ path: documentKey, page: annotation.pageNumber, text: quote });
														setHighlightsOpen(false);
													}}
												>
													<QuoteIcon size={12} />
												</button>
											</>
										)}
										<button
											type="button"
											className="lhpv-icon-btn"
											style={{ width: 20, height: 20 }}
											title="Delete highlight"
											onClick={() => deleteAnnotation(annotation.id)}
										>
											<Trash2Icon size={12} />
										</button>
									</div>
								</div>
							);
						})
					)}
				</div>
			)}

			{highlightText && (!highlightInferred || highlightStatus.kind === "matched") && (
				<div className="lhpv-highlight-banner" data-testid="pdf-highlight-banner">
					<span className="lhpv-highlight-pill">
						{highlightStatus.kind === "matched"
							? `p. ${highlightStatus.page} highlighted`
							: highlightStatus.kind === "page-only"
								? `p. ${highlightStatus.page} (no exact text match)`
								: "Locating…"}
					</span>
					<span className="lhpv-highlight-quote" title={highlightText}>
						“{highlightText}”
					</span>
					{highlightStatus.kind === "matched" && (
						<button
							type="button"
							className="lhpv-icon-btn"
							style={{ width: 20, height: 20 }}
							title="Re-center highlight"
							onClick={() => {
								scrollToHighlightRects(highlightStatus.rects, "pixels", "center");
								onPulse();
							}}
						>
							<CrosshairIcon size={12} />
						</button>
					)}
					<button
						type="button"
						className="lhpv-icon-btn"
						style={{ width: 20, height: 20 }}
						title="Clear highlight"
						onClick={() => {
							setHighlight([]);
							onClearHighlight();
						}}
					>
						<XIcon size={12} />
					</button>
				</div>
			)}
		</div>
	);
}

const FALLBACK_VOID_DARK_COLORS = {
	background: "#080808",
	foreground: "#ededed",
};

/** Resolve any CSS color (hex, rgb, hsl, oklch, oklab, color-mix) into exact sRGB + hex
 *  via a 1x1 canvas so Lector's `darkModeColors` matches the active LearnHarness theme. */
function resolveCssColorToHex(cssValue: string): { hex: string; luminance: number } | null {
	if (typeof document === "undefined" || !cssValue.trim()) return null;
	try {
		const canvas = document.createElement("canvas");
		canvas.width = 1;
		canvas.height = 1;
		const ctx2d = canvas.getContext("2d", { willReadFrequently: true });
		if (!ctx2d) return null;
		ctx2d.clearRect(0, 0, 1, 1);
		ctx2d.fillStyle = cssValue.trim();
		ctx2d.fillRect(0, 0, 1, 1);
		const [r, g, b, a] = ctx2d.getImageData(0, 0, 1, 1).data;
		if (a === 0) return null;
		const hex = `#${r!.toString(16).padStart(2, "0")}${g!.toString(16).padStart(2, "0")}${b!.toString(16).padStart(2, "0")}`;
		const toLin = (c: number) => {
			const s = c / 255;
			return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
		};
		const luminance = 0.2126 * toLin(r!) + 0.7152 * toLin(g!) + 0.0722 * toLin(b!);
		return { hex, luminance };
	} catch {
		return null;
	}
}

function readThemeDarkModeColors(): { background: string; foreground: string } {
	if (typeof window === "undefined" || typeof document === "undefined") {
		return FALLBACK_VOID_DARK_COLORS;
	}
	const rootStyle = window.getComputedStyle(document.documentElement);
	const bodyStyle = window.getComputedStyle(document.body);
	const bgRaw = rootStyle.getPropertyValue("--background").trim();
	const fgRaw = rootStyle.getPropertyValue("--foreground").trim();
	const bg = resolveCssColorToHex(bgRaw) ?? resolveCssColorToHex(bodyStyle.backgroundColor);
	const fg = resolveCssColorToHex(fgRaw) ?? resolveCssColorToHex(bodyStyle.color);

	// Only inherit `--background` when the active LearnHarness theme itself is dark;
	// if the user is on a light theme and inverts the PDF, use deep void dark.
	if (bg && bg.luminance < 0.25) {
		return {
			background: bg.hex,
			foreground: fg && fg.luminance > 0.35 ? fg.hex : FALLBACK_VOID_DARK_COLORS.foreground,
		};
	}
	return FALLBACK_VOID_DARK_COLORS;
}

function useThemeDarkModeColors(): { background: string; foreground: string } {
	const [colors, setColors] = useState<{ background: string; foreground: string }>(() => readThemeDarkModeColors());

	useEffect(() => {
		const update = () => {
			const next = readThemeDarkModeColors();
			setColors((prev) =>
				prev.background === next.background && prev.foreground === next.foreground ? prev : next,
			);
		};
		update();
		const observer = new MutationObserver(update);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["class", "style", "data-theme", "data-color-scheme"],
		});
		observer.observe(document.body, {
			attributes: true,
			attributeFilter: ["class", "style", "data-theme"],
		});
		// Also catch dynamic <style> sheet injection when Appearance themes switch in Settings
		const headObserver = new MutationObserver(update);
		headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
		return () => {
			observer.disconnect();
			headObserver.disconnect();
		};
	}, []);

	return colors;
}

export function LectorDocument({
	ctx,
	bytes,
	documentKey,
	targetPage,
	highlightText,
	highlightInferred,
	highlightContextHint,
	highlightRequestId,
	defaultDarkMode,
	onClearHighlight,
	onAddToChat,
	onAskPassage,
	onError,
}: LectorDocumentProps) {
	const [colorScheme, setColorScheme] = useState<"light" | "dark">(defaultDarkMode ? "dark" : "light");
	const darkModeColors = useThemeDarkModeColors();
	const [sidebarOpen, setSidebarOpen] = useState(false);
	const [highlightStatus, setHighlightStatus] = useState<HighlightStatus>({ kind: "idle" });
	const [pulseKey, setPulseKey] = useState(0);
	const [focusedAnnotation, setFocusedAnnotation] = useState<Annotation | null>(null);
	const viewportRef = useRef<HTMLDivElement>(null);

	// Fresh copy for pdf.js (getDocument transfers the underlying ArrayBuffer to the worker).
	const source = useMemo(() => ({ data: bytes.slice() }), [bytes]);
	const handlePulse = useCallback(() => setPulseKey((k) => k + 1), []);

	return (
		<AnnotationsStoreProvider>
			<AnnotationsPersistenceBridge ctx={ctx} documentKey={documentKey} />
			<Root
				key={documentKey}
				source={source}
				colorScheme={colorScheme}
				darkModeColors={darkModeColors}
				isZoomFitWidth
				loader={<div className="lhpv-empty">Rendering PDF…</div>}
				onError={(err) =>
					onError?.(typeof err === "string" ? err : err instanceof Error ? err.message : "Failed to load PDF")
				}
				className="lhpv-root"
				style={{ flex: 1, minHeight: 0 }}
			>
				<CitationHighlightController
					targetPage={targetPage}
					highlightText={highlightText}
					highlightInferred={highlightInferred}
					highlightContextHint={highlightContextHint}
					highlightRequestId={highlightRequestId}
					onStatusChange={setHighlightStatus}
					onPulse={handlePulse}
				/>

				<DocumentRibbon
					documentKey={documentKey}
					bytes={bytes}
					colorScheme={colorScheme}
					onToggleColorScheme={() => setColorScheme((c) => (c === "light" ? "dark" : "light"))}
					sidebarOpen={sidebarOpen}
					onToggleSidebar={() => setSidebarOpen((v) => !v)}
					highlightText={highlightText}
					highlightInferred={highlightInferred}
					highlightStatus={highlightStatus}
					onClearHighlight={onClearHighlight}
					onPulse={handlePulse}
					onAsk={onAskPassage}
					onAddToChat={onAddToChat}
				/>

				<div className="lhpv-body" data-pdf-color-scheme={colorScheme}>
					<div
						ref={viewportRef}
						className="lhpv-viewport"
						style={colorScheme === "dark" ? { background: darkModeColors.background } : undefined}
					>
						<PdfSelectionToolbar
							documentKey={documentKey}
							viewportRef={viewportRef}
							onAnnotateCreated={setFocusedAnnotation}
							onAsk={onAskPassage}
							onAddToChat={onAddToChat}
						/>
						<Pages className="lhpv-pages" data-lhpv-pages="">
							<Page>
								<CanvasLayer />
								<TextLayer />
								<AnnotationHighlightLayer
									renderHoverTooltipContent={() => null}
									renderTooltipContent={(props) => (
										<AnnotationEditorCard
											{...props}
											documentKey={documentKey}
											onClose={() => {
												setFocusedAnnotation(null);
												props.onClose();
											}}
											onAsk={onAskPassage}
											onAddToChat={onAddToChat}
										/>
									)}
									focusedAnnotationId={focusedAnnotation?.id}
									onAnnotationClick={(ann) => setFocusedAnnotation(ann)}
								/>
								<HighlightLayer
									key={pulseKey}
									className="lh-pdf-highlight lh-pdf-highlight-pulse"
								/>
							</Page>
						</Pages>
					</div>

					{sidebarOpen && <PdfSidebar documentKey={documentKey} colorScheme={colorScheme} onPulse={handlePulse} />}
				</div>
			</Root>
		</AnnotationsStoreProvider>
	);
}
