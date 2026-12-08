import { createElement } from "react";
import { createRoot, type Root as ReactRoot } from "react-dom/client";
import type {
	PluginAction,
	PluginActionContext,
	PluginComposerCompletionItem,
	PluginFrontendContext,
	PluginSettingsSchema,
	PluginSidePanelProps,
	PluginSurfaceTarget,
	PluginWidgetHandle,
} from "learnharness-plugin-api";
import {
	PDF_CITE_HREF_PREFIX,
	buildPdfCitationHref,
	collectSessionPdfs,
	filePathLabel,
	parsePdfCitationHref,
	preprocessPdfCitations,
	resolveSessionPdfPath,
	type SessionPdf,
} from "./citations.ts";
import {
	disposePreviewCache,
	getCachedPdfMetadata,
	loadCitationPreview,
	type PdfCitationPreviewData,
} from "./pdf-preview.ts";
import { PdfViewerPanel, type PdfPanelState } from "./viewer-panel.tsx";

const PDF_ICON_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/></svg>`;

interface ViewerSettings {
	defaultDarkMode: boolean;
	autoOpenOnCitation: boolean;
	revision: number;
}

interface MentionablePdfItem {
	path: string;
	label: string;
	title?: string;
	author?: string;
	year?: string;
	source: "session" | "recent" | "folder";
}

interface SessionPanelOwner {
	sessionId: string;
	target: PluginSurfaceTarget;
	controller: AbortController;
	handle?: PluginWidgetHandle<PluginSidePanelProps>;
	reactRoot?: ReactRoot;
	container?: HTMLElement;
	state: PdfPanelState;
	closed: boolean;
}

function parseSettings(raw: unknown): ViewerSettings {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { defaultDarkMode: false, autoOpenOnCitation: true, revision: 0 };
	}
	const obj = raw as Record<string, unknown>;
	return {
		defaultDarkMode: typeof obj.defaultDarkMode === "boolean" ? obj.defaultDarkMode : false,
		autoOpenOnCitation: typeof obj.autoOpenOnCitation === "boolean" ? obj.autoOpenOnCitation : true,
		revision: typeof obj.revision === "number" ? obj.revision : 0,
	};
}

/** Extract clean surrounding prose from the paragraph containing a citation pill
 *  so single-page citations without `&quote=` (or repeated-term citations) can
 *  disambiguate the exact sentence on the PDF page. */
function surroundingContextOf(anchor: HTMLElement): string | undefined {
	const block = anchor.closest("p, li, blockquote, td, h1, h2, h3, h4");
	if (!block) return undefined;
	const clone = block.cloneNode(true) as HTMLElement;
	for (const pill of clone.querySelectorAll('[data-testid="pdf-citation-pill"]')) {
		pill.remove();
	}
	const text = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
	return text.length >= 16 ? text.slice(0, 420) : undefined;
}

/** Lightweight shared floating hover preview card for inline PDF citation pills. */
function createCitationHoverCardController() {
	let cardEl: HTMLDivElement | null = null;
	let openTimer = 0;
	let closeTimer = 0;
	let hoverSerial = 0;

	const clearTimers = () => {
		window.clearTimeout(openTimer);
		window.clearTimeout(closeTimer);
		openTimer = 0;
		closeTimer = 0;
	};

	const hide = () => {
		clearTimers();
		hoverSerial++;
		cardEl?.remove();
		cardEl = null;
	};

	const scheduleHide = () => {
		window.clearTimeout(openTimer);
		openTimer = 0;
		window.clearTimeout(closeTimer);
		closeTimer = window.setTimeout(hide, 180);
	};

	const positionCard = (card: HTMLDivElement, anchor: HTMLElement) => {
		const rect = anchor.getBoundingClientRect();
		const width = Math.min(360, Math.max(260, window.innerWidth - 24));
		card.style.width = `${width}px`;
		const measuredHeight = card.offsetHeight || 150;
		const spaceBelow = window.innerHeight - rect.bottom - 12;
		const spaceAbove = rect.top - 12;
		const placeBelow = spaceBelow >= measuredHeight || spaceBelow >= spaceAbove;
		const top = placeBelow
			? Math.min(window.innerHeight - measuredHeight - 10, rect.bottom + 8)
			: Math.max(10, rect.top - measuredHeight - 8);
		const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2));
		card.style.left = `${Math.round(left)}px`;
		card.style.top = `${Math.round(top)}px`;
	};

	const renderContent = (
		card: HTMLDivElement,
		data: {
			title: string;
			meta?: string;
			paragraphs: string[];
			loading?: boolean;
		},
		onOpen: () => void,
	) => {
		card.replaceChildren();
		const doc = card.ownerDocument;

		const titleEl = doc.createElement("div");
		titleEl.className = "lhpv-cite-hover-title";
		titleEl.textContent = data.title;
		card.appendChild(titleEl);

		if (data.meta) {
			const metaEl = doc.createElement("div");
			metaEl.className = "lhpv-cite-hover-meta";
			metaEl.textContent = data.meta;
			card.appendChild(metaEl);
		}

		const body = doc.createElement("div");
		body.className = "lhpv-cite-hover-body";
		if (data.paragraphs.length > 0) {
			for (const para of data.paragraphs) {
				const p = doc.createElement("p");
				p.className = "lhpv-cite-hover-para";
				p.textContent = para;
				body.appendChild(p);
			}
		} else if (data.loading) {
			const p = doc.createElement("p");
			p.className = "lhpv-cite-hover-para";
			p.textContent = "Loading preview…";
			body.appendChild(p);
		}
		card.appendChild(body);

		const footer = doc.createElement("div");
		footer.className = "lhpv-cite-hover-footer";
		const openBtn = doc.createElement("button");
		openBtn.type = "button";
		openBtn.className = "lhpv-cite-hover-open";
		openBtn.textContent = "Open";
		openBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			hide();
			onOpen();
		});
		footer.appendChild(openBtn);
		card.appendChild(footer);
	};

	const formatMeta = (data: Pick<PdfCitationPreviewData, "author" | "year" | "page" | "endPage" | "fileName" | "titleIsFileName">) => {
		const pageLabel = data.endPage && data.endPage > data.page ? `pp. ${data.page}–${data.endPage}` : `p. ${data.page}`;
		const parts = [
			!data.titleIsFileName ? data.fileName : undefined,
			data.author,
			data.year,
			pageLabel,
		].filter(Boolean);
		return parts.join(" · ");
	};

	const show = (opts: {
		anchor: HTMLElement;
		quick: { title: string; meta: string; paragraphs: string[] };
		loadFull: () => Promise<PdfCitationPreviewData | null>;
		onOpen: () => void;
	}) => {
		clearTimers();
		const token = ++hoverSerial;
		openTimer = window.setTimeout(() => {
			if (token !== hoverSerial || !opts.anchor.isConnected) return;
			const doc = opts.anchor.ownerDocument;
			if (!cardEl || !cardEl.isConnected) {
				cardEl?.remove();
				cardEl = doc.createElement("div");
				cardEl.className = "lhpv-cite-hover-card";
				cardEl.setAttribute("role", "tooltip");
				cardEl.setAttribute("data-testid", "pdf-citation-hover-card");
				cardEl.addEventListener("mouseenter", () => {
					window.clearTimeout(closeTimer);
					closeTimer = 0;
				});
				cardEl.addEventListener("mouseleave", scheduleHide);
				doc.body.appendChild(cardEl);
			}
			renderContent(
				cardEl,
				{
					title: opts.quick.title,
					meta: opts.quick.meta,
					paragraphs: opts.quick.paragraphs,
					loading: opts.quick.paragraphs.length === 0,
				},
				opts.onOpen,
			);
			positionCard(cardEl, opts.anchor);

			void opts.loadFull().then((full) => {
				if (token !== hoverSerial || !cardEl || !cardEl.isConnected || !opts.anchor.isConnected || !full) return;
				renderContent(
					cardEl,
					{
						title: full.title,
						meta: formatMeta(full),
						paragraphs: full.paragraphs,
					},
					opts.onOpen,
				);
				positionCard(cardEl, opts.anchor);
			}).catch(() => {});
		}, 240);
	};

	return { show, scheduleHide, hide };
}

function filterMentionablePdfs(items: readonly MentionablePdfItem[], rawQuery: string): MentionablePdfItem[] {
	const query = rawQuery.trim().toLowerCase();
	if (!query) return items.slice(0, 8);
	const tokens = query.split(/\s+/).filter(Boolean);
	const scored: Array<{ item: MentionablePdfItem; score: number }> = [];
	for (const item of items) {
		const hayLabel = item.label.toLowerCase();
		const hayTitle = (item.title ?? "").toLowerCase();
		const hayMeta = `${item.author ?? ""} ${item.year ?? ""}`.toLowerCase();
		const combined = `${hayTitle} ${hayLabel} ${hayMeta}`;
		if (!tokens.every((t) => combined.includes(t))) continue;
		let score = item.source === "session" ? 40 : item.source === "folder" ? 20 : 10;
		if (hayTitle.startsWith(query) || hayLabel.startsWith(query)) score += 30;
		else if (hayTitle.includes(query) || hayLabel.includes(query)) score += 15;
		scored.push({ item, score });
	}
	scored.sort((a, b) => b.score - a.score);
	return scored.slice(0, 8).map((entry) => entry.item);
}

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
	let disposed = false;
	let settings: ViewerSettings = { defaultDarkMode: false, autoOpenOnCitation: true, revision: 0 };
	let settingsHandle: PluginWidgetHandle<PluginSettingsSchema> | undefined;
	const cleanups: (() => void)[] = [];

	const panels = new Map<string, SessionPanelOwner>();
	const knownPdfsBySession = new Map<string, SessionPdf[]>();
	const probedSessions = new Set<string>();
	const mentionableCache = new Map<string, { items: MentionablePdfItem[]; fetchedAt: number }>();
	const activeCitationListeners = new Set<() => void>();
	const hoverCard = createCitationHoverCardController();
	let activeHighlightKey = "";
	let requestSerial = 0;

	const notifyPills = () => {
		for (const listener of activeCitationListeners) listener();
	};

	const renderPanel = (owner: SessionPanelOwner) => {
		if (owner.closed || !owner.reactRoot) return;
		owner.reactRoot.render(
			createElement(PdfViewerPanel, {
				ctx,
				state: owner.state,
				callbacks: {
					onSelectPdf: (pdfPath) => {
						const tabs = owner.state.openTabs.includes(pdfPath)
							? owner.state.openTabs
							: [...owner.state.openTabs, pdfPath];
						owner.state = {
							...owner.state,
							openTabs: tabs,
							activePdfPath: pdfPath,
							targetPage: 1,
							highlightText: null,
							highlightInferred: false,
							highlightContextHint: undefined,
						};
						activeHighlightKey = "";
						notifyPills();
						renderPanel(owner);
					},
					onCloseTab: (pdfPath) => {
						const remaining = owner.state.openTabs.filter((p) => p !== pdfPath);
						if (remaining.length === 0) {
							closePanel(owner);
							return;
						}
						const nextActive = owner.state.activePdfPath === pdfPath ? remaining[remaining.length - 1]! : owner.state.activePdfPath;
						owner.state = {
							...owner.state,
							openTabs: remaining,
							activePdfPath: nextActive,
							targetPage: 1,
							highlightText: null,
							highlightInferred: false,
							highlightContextHint: undefined,
						};
						activeHighlightKey = "";
						notifyPills();
						renderPanel(owner);
					},
					onClearHighlight: () => {
						owner.state = {
							...owner.state,
							highlightText: null,
							highlightInferred: false,
							highlightContextHint: undefined,
						};
						activeHighlightKey = "";
						notifyPills();
						renderPanel(owner);
					},
					onClosePanel: () => closePanel(owner),
					onAddToChat: (payload) => {
						const sourceRef = buildPdfCitationHref({
							file: filePathLabel(payload.path),
							page: payload.page,
							quote: payload.text.slice(0, 140),
						});
						return ctx.ui.insertCitation(owner.target, {
							text: payload.text,
							sourceLabel: `${filePathLabel(payload.path)}, p. ${payload.page}`,
							sourcePath: payload.path,
							sourceRef,
						});
					},
					onAskPassage: (payload) => {
						const sourceRef = buildPdfCitationHref({
							file: filePathLabel(payload.path),
							page: payload.page,
							quote: payload.text.slice(0, 140),
						});
						return ctx.ui.openSideQuestion(owner.target, {
							text: payload.text,
							sourceLabel: `${filePathLabel(payload.path)}, p. ${payload.page}`,
							sourcePath: payload.path,
							sourceRef,
							anchorElement: payload.anchorElement,
							anchorRect: payload.anchorRect,
						});
					},
				},
			}),
		);
	};

	const closePanel = (owner: SessionPanelOwner) => {
		if (owner.closed) return;
		owner.closed = true;
		if (panels.get(owner.sessionId) === owner) panels.delete(owner.sessionId);
		owner.reactRoot?.unmount();
		owner.reactRoot = undefined;
		owner.controller.abort();
		owner.handle?.dispose();
		activeHighlightKey = "";
		notifyPills();
		ctx.refreshActions();
	};

	const fetchSessionPdfs = async (sessionId: string): Promise<SessionPdf[]> => {
		try {
			const res = await ctx.call<{ pdfs: SessionPdf[] }>("get-session-pdfs", { sessionId });
			const pdfs = Array.isArray(res?.pdfs) ? res.pdfs : [];
			const prev = knownPdfsBySession.get(sessionId);
			knownPdfsBySession.set(sessionId, pdfs);
			if (!prev || prev.length !== pdfs.length) {
				ctx.refreshActions();
			}
			return pdfs;
		} catch {
			return knownPdfsBySession.get(sessionId) ?? [];
		}
	};

	const fetchMentionablePdfs = async (sessionId?: string): Promise<MentionablePdfItem[]> => {
		const key = sessionId ?? "__global__";
		const cached = mentionableCache.get(key);
		if (cached && Date.now() - cached.fetchedAt < 15_000) return cached.items;
		try {
			const res = await ctx.call<{ pdfs: MentionablePdfItem[] }>("list-mentionable-pdfs", {
				...(sessionId ? { sessionId } : {}),
			});
			const items = Array.isArray(res?.pdfs) ? res.pdfs : [];
			mentionableCache.set(key, { items, fetchedAt: Date.now() });
			return items;
		} catch {
			return cached?.items ?? [];
		}
	};

	const openOrUpdatePanel = async (opts: {
		sessionId: string;
		surfaceTarget: PluginSurfaceTarget;
		fileHint?: string;
		page?: number;
		quote?: string;
		quoteInferred?: boolean;
		contextHint?: string;
		knownPdfs?: SessionPdf[];
	}) => {
		if (disposed || ctx.signal.aborted) return;
		const sessionPdfs = opts.knownPdfs?.length
			? opts.knownPdfs
			: await fetchSessionPdfs(opts.sessionId);
		if (disposed || ctx.signal.aborted) return;

		const existing = panels.get(opts.sessionId);
		const resolvedPath = resolveSessionPdfPath(opts.fileHint, sessionPdfs, existing?.state.activePdfPath);
		const mergedPdfs = [...sessionPdfs];
		if (resolvedPath && !mergedPdfs.some((p) => p.path === resolvedPath)) {
			mergedPdfs.push({ path: resolvedPath, label: filePathLabel(resolvedPath) });
		}
		knownPdfsBySession.set(opts.sessionId, mergedPdfs);

		const nextRequestId = ++requestSerial;

		if (existing && !existing.closed && existing.target === opts.surfaceTarget) {
			const tabs = resolvedPath && !existing.state.openTabs.includes(resolvedPath)
				? [...existing.state.openTabs, resolvedPath]
				: existing.state.openTabs.length > 0
					? existing.state.openTabs
					: resolvedPath
						? [resolvedPath]
						: [];
			existing.state = {
				...existing.state,
				sessionPdfs: mergedPdfs,
				openTabs: tabs,
				activePdfPath: resolvedPath ?? existing.state.activePdfPath,
				targetPage: opts.page ?? existing.state.targetPage ?? 1,
				highlightText: opts.quote ?? null,
				highlightInferred: Boolean(opts.quoteInferred),
				highlightContextHint: opts.contextHint,
				highlightRequestId: nextRequestId,
				defaultDarkMode: settings.defaultDarkMode,
			};
			activeHighlightKey = opts.quote ? `${opts.sessionId}:${resolvedPath ?? ""}:${opts.page ?? 1}:${opts.quote}` : "";
			notifyPills();
			renderPanel(existing);
			return;
		}

		if (existing) closePanel(existing);

		const initialTabs = resolvedPath
			? [resolvedPath]
			: mergedPdfs[0]
				? [mergedPdfs[0].path]
				: [];

		const owner: SessionPanelOwner = {
			sessionId: opts.sessionId,
			target: opts.surfaceTarget,
			controller: new AbortController(),
			closed: false,
			state: {
				sessionId: opts.sessionId,
				sessionPdfs: mergedPdfs,
				openTabs: initialTabs,
				activePdfPath: initialTabs[0] ?? null,
				targetPage: opts.page ?? 1,
				highlightText: opts.quote ?? null,
				highlightInferred: Boolean(opts.quoteInferred),
				highlightContextHint: opts.contextHint,
				highlightRequestId: nextRequestId,
				defaultDarkMode: settings.defaultDarkMode,
			},
		};
		panels.set(opts.sessionId, owner);
		activeHighlightKey = opts.quote ? `${opts.sessionId}:${initialTabs[0] ?? ""}:${opts.page ?? 1}:${opts.quote}` : "";
		notifyPills();

		try {
			owner.handle = ctx.ui.openSidePanel(
				opts.surfaceTarget,
				{
					title: "PDF Viewer",
					defaultWidthPercent: 48,
					content(container, signal) {
						if (owner.closed || signal.aborted) return;
						owner.container = container;
						const root = createRoot(container);
						owner.reactRoot = root;
						renderPanel(owner);
						return () => {
							root.unmount();
							if (owner.reactRoot === root) {
								owner.reactRoot = undefined;
								queueMicrotask(() => {
									if (!owner.reactRoot) closePanel(owner);
								});
							}
						};
					},
					onClose: () => closePanel(owner),
				},
				{ signal: owner.controller.signal },
			);
			if (owner.closed) owner.handle.dispose();
		} catch (error) {
			closePanel(owner);
			throw error;
		}
		ctx.refreshActions();
	};

	// Keep session PDF caches fresh when messages or chats update
	cleanups.push(
		ctx.onAppEvent((event) => {
			if (event.type === "record-changed" && "chatId" in event && typeof event.chatId === "string") {
				mentionableCache.delete(event.chatId);
				mentionableCache.delete("__global__");
				void fetchSessionPdfs(event.chatId);
			} else if (event.type === "chats-changed") {
				mentionableCache.clear();
			}
		}),
	);

	// 1. Top-bar action + Mod+Shift+P shortcut
	const toggleAction: PluginAction = {
		id: "toggle-pdf-viewer",
		name: "PDF",
		icon: PDF_ICON_SVG,
		shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+p" },
		async run(context: PluginActionContext) {
			if (context.surface !== "session") return;
			const existing = panels.get(context.sessionId);
			if (existing && !existing.closed) {
				closePanel(existing);
				return;
			}
			const fromView = context.view ? collectSessionPdfs(context.view.messages) : [];
			await openOrUpdatePanel({
				sessionId: context.sessionId,
				surfaceTarget: context.surfaceTarget,
				knownPdfs: fromView,
			});
		},
	};
	cleanups.push(ctx.registerAction(toggleAction));
	cleanups.push(
		ctx.placeAction({
			id: "session-pdf-viewer",
			actionId: "toggle-pdf-viewer",
			location: "top-bar",
			sessions: ["teaching", "practice"],
		}),
	);

	// 2. Clickable inline Markdown citations (`#pdf-cite?...`) + session-aware preprocessor + hover preview cards
	cleanups.push(
		ctx.registerMarkdownLink({
			hrefPrefix: `${PDF_CITE_HREF_PREFIX}?`,
			preprocess: (markdown, prepCtx) => {
				const sessionId = prepCtx?.sessionId;
				if (sessionId && !probedSessions.has(sessionId)) {
					probedSessions.add(sessionId);
					void fetchSessionPdfs(sessionId);
				}
				const sessionPdfs = sessionId ? knownPdfsBySession.get(sessionId) ?? [] : [];
				const hasSessionPdfs = sessionPdfs.length > 0;
				return preprocessPdfCitations(markdown, {
					defaultFile: sessionPdfs[0]?.label,
					enableBarePageCitations: hasSessionPdfs,
				});
			},
			mount(container, link) {
				const parsed = parsePdfCitationHref(link.href);
				const btn = container.ownerDocument.createElement("button");
				btn.type = "button";
				btn.className = "lhpv-cite-pill";
				btn.setAttribute("data-testid", "pdf-citation-pill");
				if (parsed?.file) btn.setAttribute("data-pdf-file", parsed.file);
				if (parsed?.page) btn.setAttribute("data-pdf-page", String(parsed.page));
				if (parsed?.quote) btn.setAttribute("data-pdf-quote", parsed.quote);

				const icon = container.ownerDocument.createElement("span");
				icon.className = "lhpv-cite-pill-icon";
				icon.setAttribute("aria-hidden", "true");
				icon.innerHTML = PDF_ICON_SVG;

				const label = container.ownerDocument.createElement("span");
				label.className = "lhpv-cite-pill-label";
				label.textContent = link.text.trim() || (parsed ? `p. ${parsed.page}` : "PDF");

				btn.append(icon, label);
				container.appendChild(btn);

				const syncActive = () => {
					if (!parsed || !link.sessionId) {
						btn.setAttribute("data-active", "false");
						return;
					}
					const key = `${link.sessionId}:${resolveSessionPdfPath(parsed.file, knownPdfsBySession.get(link.sessionId) ?? [], null) ?? ""}:${parsed.page}:${parsed.quote ?? ""}`;
					btn.setAttribute("data-active", activeHighlightKey && activeHighlightKey === key ? "true" : "false");
				};
				syncActive();
				activeCitationListeners.add(syncActive);

				const openCitation = () => {
					if (!parsed || !link.sessionId || !link.surfaceTarget) return;
					if (!settings.autoOpenOnCitation && !panels.has(link.sessionId)) return;
					const contextHint = surroundingContextOf(btn);
					const isSinglePageRange = !parsed.endPage || parsed.endPage <= parsed.page;
					const quote = parsed.quote ?? (isSinglePageRange ? contextHint : undefined);
					void openOrUpdatePanel({
						sessionId: link.sessionId,
						surfaceTarget: link.surfaceTarget,
						fileHint: parsed.file,
						page: parsed.page,
						quote,
						quoteInferred: !parsed.quote && Boolean(quote),
						contextHint,
					});
				};

				const onClick = (event: MouseEvent) => {
					event.preventDefault();
					event.stopPropagation();
					hoverCard.hide();
					openCitation();
				};

				const onMouseEnter = () => {
					if (!parsed || !link.sessionId) return;
					const sessionId = link.sessionId;
					const known = knownPdfsBySession.get(sessionId) ?? [];
					const existingActive = panels.get(sessionId)?.state.activePdfPath ?? null;
					const resolved = resolveSessionPdfPath(parsed.file, known, existingActive);
					const fileName = resolved ? filePathLabel(resolved) : (parsed.file ? filePathLabel(parsed.file) : "PDF");
					const cachedMeta = resolved ? getCachedPdfMetadata(resolved) : undefined;
					const pageLabel = parsed.endPage && parsed.endPage > parsed.page ? `pp. ${parsed.page}–${parsed.endPage}` : `p. ${parsed.page}`;
					const contextHint = surroundingContextOf(btn);
					const previewQuote = parsed.quote ?? ((!parsed.endPage || parsed.endPage <= parsed.page) ? contextHint : undefined);

					hoverCard.show({
						anchor: btn,
						quick: {
							title: cachedMeta?.title ?? fileName,
							meta: [
								cachedMeta?.title ? fileName : undefined,
								cachedMeta?.author,
								cachedMeta?.year,
								pageLabel,
							].filter(Boolean).join(" · "),
							paragraphs: parsed.quote ? [parsed.quote] : [],
						},
						loadFull: async () => {
							const pdfs = known.length ? known : await fetchSessionPdfs(sessionId);
							const targetPath = resolveSessionPdfPath(parsed.file, pdfs, panels.get(sessionId)?.state.activePdfPath ?? null);
							if (!targetPath) return null;
							return loadCitationPreview(ctx, targetPath, parsed.page, parsed.endPage, previewQuote);
						},
						onOpen: openCitation,
					});
				};

				const onMouseLeave = () => hoverCard.scheduleHide();

				btn.addEventListener("click", onClick);
				btn.addEventListener("mouseenter", onMouseEnter);
				btn.addEventListener("mouseleave", onMouseLeave);

				return () => {
					activeCitationListeners.delete(syncActive);
					btn.removeEventListener("click", onClick);
					btn.removeEventListener("mouseenter", onMouseEnter);
					btn.removeEventListener("mouseleave", onMouseLeave);
					btn.remove();
				};
			},
		}),
	);

	// 3. Clickable `.pdf` FilePathChip & source-citation opener inside sessions
	cleanups.push(
		ctx.registerFileOpener({
			extensions: [".pdf"],
			label: "Open in PDF Viewer",
			async open(fileCtx) {
				if (!fileCtx.sessionId || !fileCtx.surfaceTarget) return;
				const parsedRef = fileCtx.sourceRef ? parsePdfCitationHref(fileCtx.sourceRef) : null;
				await openOrUpdatePanel({
					sessionId: fileCtx.sessionId,
					surfaceTarget: fileCtx.surfaceTarget,
					fileHint: fileCtx.path,
					page: parsedRef?.page ?? 1,
					quote: fileCtx.quote ?? parsedRef?.quote,
				});
			},
		}),
	);

	// 4. Native `@pdfname` inline composer autocomplete (PathInput + SideThreadBody)
	cleanups.push(
		ctx.registerComposerCompleter({
			id: "pdf-mentions",
			trigger: "@",
			label: "PDF mentions",
			async items({ query, sessionId, signal }): Promise<PluginComposerCompletionItem[]> {
				const all = await fetchMentionablePdfs(sessionId);
				if (signal.aborted || disposed) return [];
				const matched = filterMentionablePdfs(all, query);
				return matched.map((pdf) => {
					const detailParts = [
						pdf.author,
						pdf.year,
						!pdf.author && !pdf.year && pdf.title ? pdf.label : undefined,
					].filter(Boolean);
					return {
						id: pdf.path,
						label: pdf.title ?? pdf.label,
						...(detailParts.length ? { detail: detailParts.join(" · ") } : {}),
						title: pdf.path,
						icon: PDF_ICON_SVG,
						insert: { kind: "filePath", path: pdf.path },
					};
				});
			},
		}),
	);

	// 5. Settings rows (Settings -> Core plugins -> PDF Viewer)
	const buildSettingsSchema = (s: ViewerSettings): PluginSettingsSchema => ({
		rows: [
			{
				key: "defaultDarkMode",
				type: "toggle",
				label: "Default dark PDF rendering",
				description: "Start newly opened PDFs in inverted dark colors (still toggleable per document via Show original colors).",
				value: s.defaultDarkMode,
				async onChange(value) {
					applySettings(await ctx.call("set-settings", { defaultDarkMode: value }));
				},
			},
			{
				key: "autoOpenOnCitation",
				type: "toggle",
				label: "Open viewer on citation click",
				description: "Automatically open the split-screen PDF viewer when clicking an inline [p. N] citation pill.",
				value: s.autoOpenOnCitation,
				async onChange(value) {
					applySettings(await ctx.call("set-settings", { autoOpenOnCitation: value }));
				},
			},
		],
	});

	const applySettings = (raw: unknown) => {
		if (disposed || ctx.signal.aborted) return;
		const next = parseSettings(raw);
		if (next.revision < settings.revision) return;
		settings = next;
		if (settingsHandle) settingsHandle.update(buildSettingsSchema(settings));
		else settingsHandle = ctx.registerSettings(buildSettingsSchema(settings));
	};

	cleanups.push(
		ctx.onNotification((event) => {
			if (event.topic === "settings-changed") applySettings(event.data);
		}),
	);

	try {
		applySettings(await ctx.call("get-settings"));
	} catch {
		applySettings(settings);
	}

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		hoverCard.hide();
		disposePreviewCache();
		for (const owner of [...panels.values()]) closePanel(owner);
		panels.clear();
		knownPdfsBySession.clear();
		probedSessions.clear();
		mentionableCache.clear();
		activeCitationListeners.clear();
		settingsHandle?.dispose();
		for (const fn of cleanups.splice(0).reverse()) {
			try {
				fn();
			} catch {
				// ignore individual cleanup error
			}
		}
	};
	ctx.cleanup(dispose);
	return dispose;
}
