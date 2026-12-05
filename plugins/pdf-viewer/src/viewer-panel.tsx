import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, FileTextIcon, PlusIcon, XIcon } from "lucide-react";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { filePathLabel, type SessionPdf } from "./citations.ts";
import { useDismissOnOutsideClick } from "./dismiss.ts";
import { LectorDocument, type PdfSelectionPayload } from "./lector-document.tsx";
import { loadCachedPdfBytes, pdfBytesCache } from "./pdf-preview.ts";

export interface PdfPanelState {
	sessionId: string;
	sessionPdfs: SessionPdf[];
	openTabs: string[];
	activePdfPath: string | null;
	targetPage: number | null;
	highlightText: string | null;
	highlightInferred?: boolean;
	highlightContextHint?: string;
	highlightRequestId: number;
	defaultDarkMode: boolean;
}

export interface PdfPanelCallbacks {
	onSelectPdf: (path: string) => void;
	onCloseTab: (path: string) => void;
	onClearHighlight: () => void;
	onClosePanel: () => void;
	onAddToChat: (payload: PdfSelectionPayload) => boolean;
	onAskPassage: (payload: PdfSelectionPayload) => boolean;
}

export function PdfViewerPanel({
	ctx,
	state,
	callbacks,
}: {
	ctx: PluginFrontendContext;
	state: PdfPanelState;
	callbacks: PdfPanelCallbacks;
}) {
	const [bytes, setBytes] = useState<Uint8Array | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pickerOpen, setPickerOpen] = useState(false);
	const [toast, setToast] = useState<string | null>(null);
	const toastTimerRef = useRef<number | undefined>(undefined);
	const pickerBtnRef = useRef<HTMLButtonElement>(null);
	const pickerMenuRef = useRef<HTMLDivElement>(null);

	useDismissOnOutsideClick(pickerOpen, [pickerBtnRef, pickerMenuRef], () => setPickerOpen(false));

	const showToast = useCallback((message: string) => {
		setToast(message);
		window.clearTimeout(toastTimerRef.current);
		toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
	}, []);

	useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

	const tabsScrollRef = useRef<HTMLDivElement>(null);
	const [scrollMeta, setScrollMeta] = useState({ left: false, right: false, thumbLeft: 0, thumbWidth: 0, showThumb: false });
	const thumbTimerRef = useRef<number | undefined>(undefined);

	const updateTabsScroll = useCallback((flashThumb = false) => {
		const el = tabsScrollRef.current;
		if (!el) return;
		const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
		const left = el.scrollLeft > 2;
		const right = maxScroll - el.scrollLeft > 2;
		const thumbWidth = maxScroll > 2 ? Math.max(24, (el.clientWidth / el.scrollWidth) * el.clientWidth) : 0;
		const thumbLeft = maxScroll > 2 ? (el.scrollLeft / maxScroll) * (el.clientWidth - thumbWidth) : 0;
		setScrollMeta((prev) => ({
			left,
			right,
			thumbLeft,
			thumbWidth,
			showThumb: flashThumb && maxScroll > 2 ? true : prev.showThumb && maxScroll > 2,
		}));
		if (flashThumb && maxScroll > 2) {
			window.clearTimeout(thumbTimerRef.current);
			thumbTimerRef.current = window.setTimeout(() => {
				setScrollMeta((prev) => ({ ...prev, showThumb: false }));
			}, 750);
		}
	}, []);

	useEffect(() => {
		updateTabsScroll(false);
		const el = tabsScrollRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => updateTabsScroll(false));
		ro.observe(el);
		return () => {
			ro.disconnect();
			window.clearTimeout(thumbTimerRef.current);
		};
	}, [state.openTabs, updateTabsScroll]);

	useEffect(() => {
		const activePath = state.activePdfPath;
		if (!activePath) {
			setBytes(null);
			setError(null);
			setLoading(false);
			return;
		}
		const cached = pdfBytesCache.get(activePath);
		if (cached) {
			setBytes(cached);
			setError(null);
			setLoading(false);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setError(null);
		setBytes(null);
		void loadCachedPdfBytes(ctx, activePath)
			.then((decoded) => {
				if (cancelled) return;
				setBytes(decoded);
				setLoading(false);
			})
			.catch((err) => {
				if (cancelled) return;
				setError(err instanceof Error ? err.message : "Could not load PDF.");
				setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [ctx, state.activePdfPath]);

	const maskImage = scrollMeta.left && scrollMeta.right
		? "linear-gradient(to right, transparent 0, black 20px, black calc(100% - 20px), transparent 100%)"
		: scrollMeta.left
			? "linear-gradient(to right, transparent 0, black 20px, black 100%)"
			: scrollMeta.right
				? "linear-gradient(to right, black 0, black calc(100% - 20px), transparent 100%)"
				: undefined;

	const handleAddToChat = useCallback(
		(payload: PdfSelectionPayload) => {
			const ok = callbacks.onAddToChat(payload);
			if (!ok) showToast("Composer is not available right now.");
		},
		[callbacks, showToast],
	);

	const handleAskPassage = useCallback(
		(payload: PdfSelectionPayload) => {
			const ok = callbacks.onAskPassage(payload);
			if (!ok) showToast("Start the conversation first to ask a side question.");
		},
		[callbacks, showToast],
	);

	return (
		<div className="lhpv-root" data-testid="pdf-viewer-panel" data-pdf-path={state.activePdfPath ?? ""}>
			{/* Multi-PDF tab bar */}
			<div className="lhpv-tabbar">
				<div className="lhpv-tabs-wrap">
					<div
						ref={tabsScrollRef}
						className="lhpv-tabs-scroll"
						style={maskImage ? { maskImage, WebkitMaskImage: maskImage } : undefined}
						onScroll={() => updateTabsScroll(true)}
						onWheel={(e) => {
							if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && tabsScrollRef.current) {
								tabsScrollRef.current.scrollLeft += e.deltaY;
								updateTabsScroll(true);
							}
						}}
					>
						{state.openTabs.map((tabPath) => {
							const active = tabPath === state.activePdfPath;
							const label = filePathLabel(tabPath);
							return (
								<div
									key={tabPath}
									role="tab"
									aria-selected={active}
									data-testid="pdf-viewer-tab"
									data-active={active ? "true" : "false"}
									className="lhpv-tab"
									title={tabPath}
									onClick={() => callbacks.onSelectPdf(tabPath)}
								>
									<FileTextIcon size={13} style={{ flexShrink: 0, color: active ? "var(--lhpv-accent)" : undefined }} />
									<span className="lhpv-tab-label">{label}</span>
									<button
										type="button"
										aria-label={`Close ${label}`}
										className="lhpv-tab-close"
										onClick={(e) => {
											e.stopPropagation();
											callbacks.onCloseTab(tabPath);
										}}
									>
										<XIcon size={11} />
									</button>
								</div>
							);
						})}
					</div>
					{scrollMeta.thumbWidth > 0 && (
						<div
							className="lhpv-tab-thumb"
							style={{
								left: scrollMeta.thumbLeft,
								width: scrollMeta.thumbWidth,
								opacity: scrollMeta.showThumb ? 0.9 : 0,
							}}
						/>
					)}
				</div>

				<div style={{ position: "relative", display: "flex", alignItems: "center", gap: 2 }}>
					<button
						ref={pickerBtnRef}
						type="button"
						className="lhpv-icon-btn"
						data-testid="pdf-viewer-all-pdfs"
						data-active={pickerOpen ? "true" : "false"}
						title="PDFs in this chat"
						aria-label="PDFs in this chat"
						onClick={() => setPickerOpen((v) => !v)}
					>
						<PlusIcon size={14} />
					</button>
					<button
						type="button"
						className="lhpv-icon-btn"
						data-testid="pdf-viewer-close"
						title="Close PDF viewer"
						aria-label="Close PDF viewer"
						onClick={callbacks.onClosePanel}
					>
						<XIcon size={14} />
					</button>

					{pickerOpen && (
						<div ref={pickerMenuRef} data-testid="pdf-picker-menu" className="lhpv-menu" style={{ right: 0, width: 256 }}>
							<div style={{ padding: "4px 8px", fontSize: 10.5, color: "var(--muted-foreground)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
								PDFs in this chat
							</div>
							{state.sessionPdfs.length === 0 ? (
								<p style={{ margin: 0, padding: 8, color: "var(--muted-foreground)" }}>
									No PDFs attached in this session yet.
								</p>
							) : (
								state.sessionPdfs.map((pdf) => {
									const isOpenTab = state.openTabs.includes(pdf.path);
									return (
										<button
											key={pdf.path}
											type="button"
											className="lhpv-menu-row"
											data-open-tab={isOpenTab ? "true" : "false"}
											onClick={() => {
												callbacks.onSelectPdf(pdf.path);
												setPickerOpen(false);
											}}
										>
											<span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
												<FileTextIcon
													size={13}
													style={{
														flexShrink: 0,
														color: isOpenTab ? "var(--lhpv-accent)" : "var(--muted-foreground)",
													}}
												/>
												<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
													{pdf.label}
												</span>
											</span>
											{isOpenTab && (
												<CheckIcon
													size={13}
													aria-label="Open in tab bar"
													style={{ flexShrink: 0, color: "var(--lhpv-accent)" }}
												/>
											)}
										</button>
									);
								})
							)}
						</div>
					)}
				</div>
			</div>

			{/* Main PDF document viewport */}
			{!state.activePdfPath ? (
				<div className="lhpv-empty">
					<FileTextIcon size={24} style={{ opacity: 0.5 }} />
					<div>Attach a PDF to this session or click a PDF citation pill to view it here.</div>
				</div>
			) : loading ? (
				<div className="lhpv-empty">Loading {filePathLabel(state.activePdfPath)}…</div>
			) : error ? (
				<div className="lhpv-empty" style={{ color: "var(--destructive)" }}>
					{error}
				</div>
			) : bytes ? (
				<LectorDocument
					ctx={ctx}
					bytes={bytes}
					documentKey={state.activePdfPath}
					targetPage={state.targetPage}
					highlightText={state.highlightText}
					highlightInferred={state.highlightInferred}
					highlightContextHint={state.highlightContextHint}
					highlightRequestId={state.highlightRequestId}
					defaultDarkMode={state.defaultDarkMode}
					onClearHighlight={callbacks.onClearHighlight}
					onAddToChat={handleAddToChat}
					onAskPassage={handleAskPassage}
					onError={(msg) => setError(msg)}
				/>
			) : null}

			{toast && (
				<div role="status" className="lhpv-toast" data-testid="pdf-viewer-toast">
					{toast}
				</div>
			)}
		</div>
	);
}
