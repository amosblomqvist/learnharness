import { useCallback, useEffect, useRef, useState } from "react";
import {
	Search,
	calculateHighlightRects,
	usePdf,
	usePdfJump,
	useSearch,
	type SearchResult,
} from "@anaralabs/lector";
import { ChevronDownIcon, ChevronRightIcon, Loader2Icon, SearchIcon, XIcon } from "lucide-react";
import { mergeLineHighlightRects, splitSearchSnippet } from "./citations.ts";

export type PdfSidebarTab = "outline" | "pages";

interface ResolvedOutlineItem {
	id: string;
	title: string;
	pageNumber: number | null;
	items: ResolvedOutlineItem[];
}

interface PdfJsOutlineNode {
	title?: string;
	dest?: string | unknown[] | null;
	items?: PdfJsOutlineNode[];
}

interface PdfJsDocOutlineApi {
	getOutline?: () => Promise<PdfJsOutlineNode[] | null>;
	getDestination?: (name: string) => Promise<unknown[] | null>;
	getPageIndex?: (ref: unknown) => Promise<number>;
}

async function resolveOutlineDestPage(doc: PdfJsDocOutlineApi, dest: unknown): Promise<number | null> {
	try {
		let resolvedDest = dest;
		if (typeof resolvedDest === "string" && doc.getDestination) {
			resolvedDest = await doc.getDestination(resolvedDest);
		}
		if (!Array.isArray(resolvedDest) || resolvedDest.length === 0) return null;
		const target = resolvedDest[0];
		if (typeof target === "number" && Number.isFinite(target)) return target + 1;
		if (target && typeof target === "object" && doc.getPageIndex) {
			const idx = await doc.getPageIndex(target);
			return Number.isFinite(idx) && idx >= 0 ? idx + 1 : null;
		}
	} catch {
		return null;
	}
	return null;
}

async function resolveOutlineTree(
	doc: PdfJsDocOutlineApi,
	nodes: readonly PdfJsOutlineNode[],
	prefix = "o",
): Promise<ResolvedOutlineItem[]> {
	const out: ResolvedOutlineItem[] = [];
	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i]!;
		const id = `${prefix}-${i}`;
		const title = (node.title ?? "").trim() || "Untitled section";
		const pageNumber = node.dest ? await resolveOutlineDestPage(doc, node.dest) : null;
		const items = Array.isArray(node.items) && node.items.length > 0
			? await resolveOutlineTree(doc, node.items, id)
			: [];
		out.push({ id, title, pageNumber, items });
	}
	return out;
}

function OutlineNodeRow({
	item,
	depth,
	onJump,
}: {
	item: ResolvedOutlineItem;
	depth: number;
	onJump: (page: number) => void;
}) {
	const [expanded, setExpanded] = useState(depth < 1);
	const hasChildren = item.items.length > 0;
	return (
		<div>
			<div style={{ display: "flex", alignItems: "center", paddingLeft: `${depth * 10}px` }}>
				{hasChildren ? (
					<button
						type="button"
						className="lhpv-icon-btn"
						style={{ width: 20, height: 20 }}
						aria-label={expanded ? "Collapse section" : "Expand section"}
						onClick={() => setExpanded((v) => !v)}
					>
						{expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
					</button>
				) : (
					<span style={{ width: 20, flexShrink: 0 }} />
				)}
				<button
					type="button"
					className="lhpv-outline-btn"
					disabled={item.pageNumber === null}
					onClick={() => {
						if (item.pageNumber !== null) onJump(item.pageNumber);
					}}
				>
					<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
						{item.title}
					</span>
					{item.pageNumber !== null && (
						<span style={{ fontSize: 10, color: "var(--muted-foreground)", flexShrink: 0 }}>
							{item.pageNumber}
						</span>
					)}
				</button>
			</div>
			{hasChildren && expanded && item.items.map((child) => (
				<OutlineNodeRow key={child.id} item={child} depth={depth + 1} onJump={onJump} />
			))}
		</div>
	);
}

const thumbnailCache = new Map<string, string>();
const outlineCache = new Map<string, ResolvedOutlineItem[]>();

function SmoothPageThumbnail({
	documentKey,
	pageNumber,
	active,
	colorScheme,
	onClick,
}: {
	documentKey: string;
	pageNumber: number;
	active: boolean;
	colorScheme: "light" | "dark";
	onClick: () => void;
}) {
	const loadPdfPageProxy = usePdf((s) => s.loadPdfPageProxy);
	const btnRef = useRef<HTMLButtonElement>(null);
	const cacheKey = `${documentKey}#${pageNumber}`;
	const [imgSrc, setImgSrc] = useState<string | null>(() => thumbnailCache.get(cacheKey) ?? null);
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		setImgSrc(thumbnailCache.get(cacheKey) ?? null);
	}, [cacheKey]);

	useEffect(() => {
		const el = btnRef.current;
		if (!el) return;
		if (typeof IntersectionObserver === "undefined") {
			setVisible(true);
			return;
		}
		const io = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					setVisible(true);
					io.disconnect();
				}
			},
			{ rootMargin: "200px 0px" },
		);
		io.observe(el);
		return () => io.disconnect();
	}, [cacheKey]);

	useEffect(() => {
		if (!visible || imgSrc) return;
		let cancelled = false;
		let renderTask: { cancel?: () => void; promise: Promise<void> } | null = null;
		void (async () => {
			try {
				const pageProxy = await loadPdfPageProxy(pageNumber);
				if (cancelled) return;
				const base = pageProxy.getViewport({ scale: 1 });
				const targetWidth = 168;
				const dpr = Math.min(1.5, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
				const scale = (targetWidth * dpr) / Math.max(1, base.width);
				const viewport = pageProxy.getViewport({ scale });
				const canvas = document.createElement("canvas");
				canvas.width = Math.max(1, Math.round(viewport.width));
				canvas.height = Math.max(1, Math.round(viewport.height));
				const ctx = canvas.getContext("2d");
				if (!ctx) return;
				ctx.imageSmoothingEnabled = true;
				ctx.imageSmoothingQuality = "high";
				ctx.fillStyle = "#ffffff";
				ctx.fillRect(0, 0, canvas.width, canvas.height);
				renderTask = pageProxy.render({
					canvasContext: ctx,
					viewport,
				} as unknown as Parameters<typeof pageProxy.render>[0]);
				await renderTask.promise;
				if (cancelled) return;
				const url = canvas.toDataURL("image/jpeg", 0.86);
				if (thumbnailCache.size >= 180) {
					const oldest = thumbnailCache.keys().next().value;
					if (oldest) thumbnailCache.delete(oldest);
				}
				thumbnailCache.set(cacheKey, url);
				setImgSrc(url);
			} catch {
				// Ignore cancellation or render race on fast scroll
			}
		})();
		return () => {
			cancelled = true;
			try {
				renderTask?.cancel?.();
			} catch {
				// ignore
			}
		};
	}, [visible, imgSrc, loadPdfPageProxy, pageNumber, cacheKey]);

	return (
		<button
			ref={btnRef}
			type="button"
			data-testid={`pdf-thumbnail-${pageNumber}`}
			data-active={active ? "true" : "false"}
			className="lhpv-thumb-btn"
			onClick={onClick}
		>
			{imgSrc ? (
				/* eslint-disable-next-line @next/next/no-img-element */
				<img
					src={imgSrc}
					alt={`Page ${pageNumber}`}
					draggable={false}
					className="lhpv-thumb-canvas"
					style={
						colorScheme === "dark"
							? { filter: "invert(0.96) hue-rotate(180deg)", background: "var(--background)" }
							: undefined
					}
				/>
			) : (
				<div className="lhpv-thumb-placeholder" aria-hidden="true" />
			)}
			<span style={{ fontSize: 10.5, color: active ? "var(--foreground)" : "var(--muted-foreground)" }}>
				{pageNumber}
			</span>
		</button>
	);
}

function renderHighlightedSnippet(result: SearchResult, fallbackQuery: string) {
	// Lector's result.text is already a pre-sliced context snippet around the match
	// (while result.matchIndex is the character offset into the full page text).
	const snippet = result.text;
	const term = (result.searchText ?? fallbackQuery).trim();
	const parts = splitSearchSnippet(snippet, term);
	if (!parts) {
		return <span className="lhpv-search-snippet">{snippet}</span>;
	}
	return (
		<span className="lhpv-search-snippet">
			{parts.before}
			<mark className="lhpv-search-mark">{parts.match}</mark>
			{parts.after}
		</span>
	);
}

function SidebarSearchResults({
	query,
	onSelectResult,
}: {
	query: string;
	onSelectResult: (result: SearchResult) => void;
}) {
	const { search, searchResults, isSearching } = useSearch();

	useEffect(() => {
		const trimmed = query.trim();
		if (!trimmed) {
			search("");
			return;
		}
		const id = window.setTimeout(() => search(trimmed, { limit: 60 }), 120);
		return () => window.clearTimeout(id);
	}, [query, search]);

	const matches = searchResults.exactMatches.length > 0
		? searchResults.exactMatches
		: searchResults.fuzzyMatches;

	return (
		<div className="lhpv-sidebar-content">
			{isSearching ? (
				<div style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--muted-foreground)", padding: 8 }}>
					<Loader2Icon size={13} />
					<span>Searching…</span>
				</div>
			) : matches.length === 0 ? (
				<p style={{ color: "var(--muted-foreground)", padding: 8, margin: 0 }}>
					No matches found.
				</p>
			) : (
				<div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
					<div style={{ fontSize: 10.5, color: "var(--muted-foreground)", padding: "0 4px" }}>
						{matches.length} {matches.length === 1 ? "match" : "matches"}
					</div>
					{matches.slice(0, 80).map((result, idx) => (
						<button
							key={`${result.pageNumber}-${result.matchIndex}-${idx}`}
							type="button"
							className="lhpv-outline-btn"
							style={{
								flexDirection: "column",
								alignItems: "flex-start",
								border: "1px solid color-mix(in oklab, var(--border) 60%, transparent)",
								padding: "6px 8px",
							}}
							onClick={() => onSelectResult(result)}
						>
							<span style={{ fontSize: 10, color: "var(--muted-foreground)" }}>
								p. {result.pageNumber}
							</span>
							{renderHighlightedSnippet(result, query.trim())}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

export function PdfSidebar({
	documentKey,
	colorScheme,
	onPulse,
}: {
	documentKey: string;
	colorScheme: "light" | "dark";
	onPulse: () => void;
}) {
	const cachedOutline = outlineCache.get(documentKey);
	const [tab, setTab] = useState<PdfSidebarTab>(() => (cachedOutline && cachedOutline.length > 0 ? "outline" : "pages"));
	const [query, setQuery] = useState("");
	const [searchActivated, setSearchActivated] = useState(false);
	const [outline, setOutline] = useState<ResolvedOutlineItem[]>(() => cachedOutline ?? []);
	const [outlineLoaded, setOutlineLoaded] = useState(() => cachedOutline !== undefined);

	const pdfDocumentProxy = usePdf((s) => s.pdfDocumentProxy);
	const currentPage = usePdf((s) => s.currentPage);
	const loadPdfPageProxy = usePdf((s) => s.loadPdfPageProxy);
	const { jumpToPage, jumpToHighlightRects } = usePdfJump();

	useEffect(() => {
		const cached = outlineCache.get(documentKey);
		if (cached !== undefined) {
			setOutline(cached);
			setOutlineLoaded(true);
			if (cached.length > 0) setTab("outline");
			return;
		}
		let cancelled = false;
		setOutlineLoaded(false);
		void (async () => {
			const api = pdfDocumentProxy as unknown as PdfJsDocOutlineApi;
			const raw = (await api?.getOutline?.()) ?? [];
			const resolved = await resolveOutlineTree(api, raw);
			if (!cancelled) {
				outlineCache.set(documentKey, resolved);
				setOutline(resolved);
				setOutlineLoaded(true);
				if (resolved.length > 0) setTab("outline");
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [documentKey, pdfDocumentProxy]);

	const handleSelectSearchResult = useCallback(
		async (result: SearchResult) => {
			try {
				const pageProxy = await loadPdfPageProxy(result.pageNumber);
				const rawRects = await calculateHighlightRects(pageProxy, result);
				const rects = mergeLineHighlightRects(rawRects);
				if (rects.length > 0) {
					jumpToHighlightRects(rects, "pixels", "center");
					onPulse();
					return;
				}
			} catch {
				// fall back to page jump
			}
			jumpToPage(result.pageNumber, { align: "start", behavior: "smooth" });
		},
		[loadPdfPageProxy, jumpToHighlightRects, jumpToPage, onPulse],
	);

	return (
		<aside className="lhpv-sidebar" data-testid="pdf-sidebar" aria-label="PDF navigation sidebar">
			<div className="lhpv-sidebar-search">
				<div className="lhpv-search-box">
					<SearchIcon size={13} style={{ color: "var(--muted-foreground)", flexShrink: 0 }} />
					<input
						type="text"
						value={query}
						onChange={(e) => {
							const next = e.target.value;
							if (next.trim() && !searchActivated) setSearchActivated(true);
							setQuery(next);
						}}
						placeholder="Search document…"
						aria-label="Search PDF document"
						className="lhpv-search-input"
					/>
					{query && (
						<button
							type="button"
							className="lhpv-icon-btn"
							style={{ width: 18, height: 18 }}
							aria-label="Clear search"
							onClick={() => setQuery("")}
						>
							<XIcon size={12} />
						</button>
					)}
				</div>
			</div>

			{/* Lazy-mount Lector <Search> only once the user actually searches so opening the sidebar never blocks on full-PDF text extraction */}
			{searchActivated && query.trim() ? (
				<Search>
					<SidebarSearchResults
						query={query}
						onSelectResult={(r) => void handleSelectSearchResult(r)}
					/>
				</Search>
			) : (
				<>
					<div className="lhpv-sidebar-tabs" role="tablist">
						<button
							type="button"
							role="tab"
							aria-selected={tab === "outline"}
							data-active={tab === "outline" ? "true" : "false"}
							className="lhpv-sidebar-tab"
							onClick={() => setTab("outline")}
						>
							Outline
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={tab === "pages"}
							data-active={tab === "pages" ? "true" : "false"}
							className="lhpv-sidebar-tab"
							onClick={() => setTab("pages")}
						>
							Pages
						</button>
					</div>

					<div className="lhpv-sidebar-content">
						{tab === "outline" ? (
							!outlineLoaded ? (
								<p style={{ color: "var(--muted-foreground)", padding: 8, margin: 0 }}>Loading outline…</p>
							) : outline.length === 0 ? (
								<p style={{ color: "var(--muted-foreground)", padding: 8, margin: 0 }}>
									This PDF has no document outline.
								</p>
							) : (
								outline.map((item) => (
									<OutlineNodeRow
										key={item.id}
										item={item}
										depth={0}
										onJump={(p) => jumpToPage(p, { align: "start", behavior: "smooth" })}
									/>
								))
							)
						) : (
							Array.from({ length: pdfDocumentProxy?.numPages ?? 0 }, (_, idx) => idx + 1).map((pageNumber) => (
								<SmoothPageThumbnail
									key={pageNumber}
									documentKey={documentKey}
									pageNumber={pageNumber}
									active={currentPage === pageNumber}
									colorScheme={colorScheme}
									onClick={() => jumpToPage(pageNumber, { align: "start", behavior: "smooth" })}
								/>
							))
						)}
					</div>
				</>
			)}
		</aside>
	);
}
