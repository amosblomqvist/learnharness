"use client";

import { attachPinchZoom } from "@/components/pinch-zoom";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { fitGraphView, fitZoomFor, zoomedGraphView, type Viewport } from "@/components/pan-zoom";
import { renderMermaid, resolvedChartFont } from "@/components/mermaid-render";
import { MermaidError } from "@/components/mermaid-error";
import { Hint } from "@/components/ui/hint";
import { SvgImage } from "@/components/artifacts/svg-image";
import { InteractionLayerOwner, useInteractionLayers } from "./interaction-layers";
import { PageSurfaceFrame, usePageSurfaceLayer } from "./page-surface-frame";

/**
 * SESSION-SCOPED OVERLAYS (owner wave, 2026-09-19): the "fullscreen"
 * expansions — the plan focus, this mermaid focus — do NOT cover the app
 * chrome. They mount ABSOLUTE INSIDE THE SESSION AREA (the `relative` div
 * below the top bar, right of the sidebar, where the transcript and dock
 * live), so the 60px drag bar stays sharp, visible, and draggable and the X
 * can never land in drag territory — the old `fixed inset-0` overlays put it
 * exactly there, which is what drove this redesign. Surface: 80% background +
 * blur (user-decided) — the transcript ghosts through while the focus owns
 * the session area.
 *
 * The chart source registers from wherever it lives in the transcript
 * (md-blocks' expand button) via the context below; the CHAT PAGE owns the
 * open state so this overlay mounts as a sibling of the scroller inside the
 * session area — never inside it (an absolute inset-0 inside the scroller
 * would cover the scrollable extent, not the visible area).
 */

export interface SessionImage {
	src: string;
	width: number;
	height: number;
	label?: string;
	opener?: HTMLButtonElement;
}

/** A static copy from the completed core TikZ mount, with its source lifetime. */
export interface TikzFocus {
	instance: number;
	svg: SVGSVGElement;
	width: number;
	height: number;
	signal: AbortSignal;
	opener: HTMLButtonElement;
}

/** Private chat expand seam. Mermaid passes chart source, figures pass raw SVG
 *  and invert state, images pass their native dimensions, and core TikZ passes
 *  an already sanitized SVG copy (kept inline to retain fonts and theme colors).
 *  Null outside chat, so the transcript expand buttons don't render there. */
export const SessionMermaidContext = createContext<{
	openMermaid: (chart: string) => void;
	openFigure: (svg: string, inverted: boolean) => void;
	openImage?: (image: SessionImage) => void;
	openTikz?: (diagram: TikzFocus) => void;
} | null>(null);

export function useSessionMermaid() {
	return useContext(SessionMermaidContext);
}

/** A chart svg's natural size — mermaid always emits a viewBox; this is the
 *  extent at zoom 1 (1 svg unit = 1 px), like the plan diagram's natural
 *  size. Figure svgs (2026-10-07) may declare width/height instead — that
 *  pair is the fallback. The final fallback covers a degenerate svg with
 *  neither. Pure. */
export function chartSize(svg: string): { w: number; h: number } {
	const m = /<svg[^>]*\bviewBox="([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)"/.exec(svg);
	if (m) {
		const w = Number.parseFloat(m[3]!);
		const h = Number.parseFloat(m[4]!);
		if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { w, h };
	}
	const attr = (name: string): number | null => {
		const a = new RegExp(`<svg\\b[^>]*?\\b${name}\\s*=\\s*["'](\\d+(?:\\.\d+)?)(?:px)?["']`, "i").exec(svg);
		if (!a) return null;
		const n = Number.parseFloat(a[1]!);
		return Number.isFinite(n) && n > 0 ? n : null;
	};
	const w = attr("width");
	const h = attr("height");
	if (w !== null && h !== null) return { w, h };
	return { w: 600, h: 400 };
}

/** Resolved reading font stack after mount plus a font-load epoch counter, so
 *  Pele measures the chart's own container font and re-measures when webfonts
 *  finish loading even if the CSS font-family string did not change. */
export function useChartFont(targetRef?: RefObject<Element | null>): { fontFamily: string | undefined; fontEpoch: number } {
	const [state, setState] = useState<{ fontFamily: string | undefined; fontEpoch: number }>({
		fontFamily: undefined,
		fontEpoch: 0,
	});
	useEffect(() => {
		const refresh = (bumpEpoch = false) => {
			const next = resolvedChartFont(targetRef?.current);
			setState((prev) => {
				const epoch = bumpEpoch ? prev.fontEpoch + 1 : prev.fontEpoch;
				return prev.fontFamily === next && prev.fontEpoch === epoch ? prev : { fontFamily: next, fontEpoch: epoch };
			});
		};
		refresh(false);
		let cancelled = false;
		const onFontsLoaded = () => {
			if (!cancelled) refresh(true);
		};
		void document.fonts?.ready.then(onFontsLoaded);
		document.fonts?.addEventListener?.("loadingdone", onFontsLoaded);
		const observer = typeof MutationObserver !== "undefined" ? new MutationObserver(() => refresh(false)) : null;
		observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
		return () => {
			cancelled = true;
			document.fonts?.removeEventListener?.("loadingdone", onFontsLoaded);
			observer?.disconnect();
		};
	}, [targetRef]);
	return state;
}

/** The diagram focus: the chart at natural size inside a pan/zoom viewport
 *  (the plan popup's fit-floor semantics — fitGraphView/zoomedGraphView in
 *  pan-zoom.ts), Esc/X close. Renders its own copy of the chart synchronously
 *  via pele (with a per-instance idPrefix to avoid SVG ID collisions), not the
 *  injected inline svg. FIGURE MODE (2026-10-07): pass a raw `svg` instead of
 *  a mermaid `chart` — the same shell then focuses a figure card's svg on a
 *  white stage, with the caller's invert state carried over (the filter rides
 *  the white stage, exactly like the in-card holder). */
export function MermaidOverlay({
	chart,
	svg: rawSvg,
	image,
	tikz,
	inverted = false,
	onClose,
}: {
	chart?: string;
	svg?: string;
	image?: SessionImage;
	tikz?: TikzFocus;
	inverted?: boolean;
	onClose: () => void;
}) {
	// ── chart render (synchronous via pele); figure mode uses the raw svg ──
	const rootRef = useRef<HTMLDivElement>(null);
	const chartId = useId();
	const [attempt, setAttempt] = useState(0);
	const { fontFamily: chartFont, fontEpoch } = useChartFont(rootRef);
	const diagram = useMemo(() => {
		if (image || tikz || rawSvg !== undefined || chart === undefined) return null;
		void attempt;
		void fontEpoch;
		return renderMermaid(chart, chartFont, `ov-${chartId}`);
	}, [image, tikz, rawSvg, chart, chartFont, fontEpoch, chartId, attempt]);
	const svg = image || tikz ? null : rawSvg !== undefined ? rawSvg : (diagram?.svg ?? null);
	const error = image || tikz || rawSvg !== undefined ? null : (diagram?.error ?? null);

	const controller = useInteractionLayers();
	const opener = image?.opener ?? tikz?.opener;
	const sourceSignal = tikz?.signal;
	const entered = useRef(false);
	const dismissed = useRef(false);
	const dismiss = () => { dismissed.current = true; onClose(); };
	const focusMedia = useCallback(() => {
		if (!sourceSignal?.aborted && controller.getTopLayer()?.id === chartId) rootRef.current?.focus({ preventScroll: true });
	}, [controller, chartId, sourceSignal]);
	// Retirement is not dismissal: no focus return to a stale transcript mount.
	useLayoutEffect(() => {
		if (!sourceSignal) return;
		if (sourceSignal.aborted) { onClose(); return; }
		sourceSignal.addEventListener("abort", onClose, { once: true });
		return () => sourceSignal.removeEventListener("abort", onClose);
	}, [sourceSignal, onClose]);
	// Check authority before layer cleanup, then return after the page cover
	// releases its inert siblings. Route changes and newer focus win.
	useLayoutEffect(() => {
		const frame = rootRef.current;
		return () => {
			if (!opener || !frame || !dismissed.current || sourceSignal?.aborted || controller.getTopLayer()?.id !== chartId) return;
			const { activeElement, body } = frame.ownerDocument;
			if (activeElement && activeElement !== body && activeElement !== opener && !frame.contains(activeElement)) return;
			const generation = controller.getGeneration() + 1;
			const revision = controller.getFocusRevision();
			queueMicrotask(() => { if (!sourceSignal?.aborted) controller.restoreFocus(opener, generation, revision); });
		};
	}, [controller, chartId, opener, sourceSignal]);
	const layer = usePageSurfaceLayer({
		id: chartId, enabled: true, rootRef,
		onClose: () => { dismiss(); return "closed"; },
		focusInitial: opener ? focusMedia : undefined,
	});
	useLayoutEffect(() => {
		if (!opener || !layer.isTop || entered.current) return;
		entered.current = true;
		focusMedia();
	}, [opener, layer.isTop, focusMedia]);

	// ── pan/zoom viewport (same wiring as the plan popup) ──
	const viewportRef = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	useEffect(() => {
		const el = viewportRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const media = image ?? tikz;
	const box = useMemo(() => media ? { w: media.width, h: media.height } : svg ? chartSize(svg) : { w: 0, h: 0 }, [svg, media]);
	const mountTikz = useCallback((holder: HTMLDivElement | null) => {
		if (holder && tikz && !tikz.signal.aborted) holder.replaceChildren(tikz.svg);
	}, [tikz]);
	const mediaName = image ? "Image" : "Diagram";
	const fitLabel = image ? "Fit image to view" : "Fit diagram to view";
	const fitZoom = useMemo(() => fitZoomFor(box, size), [box, size]);

	const [view, setView] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
	const userAdjustedRef = useRef(false);
	const atFloor = view.zoom <= fitZoom + 1e-9;
	const [settled, setSettled] = useState(false);
	const [panning, setPanning] = useState(false);

	useEffect(() => {
		if (atFloor) userAdjustedRef.current = false;
	}, [atFloor]);
	useEffect(() => {
		if (userAdjustedRef.current || !size.w || !size.h || (!svg && !media)) return;
		setView(fitGraphView(box, size, fitZoom));
		const raf = requestAnimationFrame(() => setSettled(true));
		return () => cancelAnimationFrame(raf);
	}, [fitZoom, size, box, svg, media]);

	useEffect(() => {
		// The shared corner X is a sibling of the viewport. Listen on the frame
		// so wheel zoom works there too, but keep the anchor viewport-relative.
		const frame = rootRef.current;
		const viewport = viewportRef.current;
		if (!frame || !viewport || !box.w || !box.h) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
			const factor = Math.exp(-dy * 0.0015);
			const rect = viewport.getBoundingClientRect();
			setView((v) =>
				zoomedGraphView(v, factor, fitZoom, { x: e.clientX - rect.left, y: e.clientY - rect.top }, box, size),
			);
			userAdjustedRef.current = true;
		};
		frame.addEventListener("wheel", onWheel, { passive: false });
		const offPinch = attachPinchZoom(viewport, {
			// The second finger takes over from the first one's pan.
			start: () => { dragRef.current = null; setPanning(true); },
			zoom: (factor, anchor) => {
				setView((v) => zoomedGraphView(v, factor, fitZoom, anchor, box, size));
				userAdjustedRef.current = true;
			},
			end: () => setPanning(false),
		});
		return () => { frame.removeEventListener("wheel", onWheel); offPinch(); };
	}, [fitZoom, box, size]);

	const dragRef = useRef<{ px: number; py: number; x: number; y: number; moved: boolean } | null>(null);
	const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		if ((e.target as HTMLElement).closest("button")) return;
		if (atFloor) return;
		dragRef.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y, moved: false };
		setPanning(true);
		e.currentTarget.classList.add("cursor-grabbing");
		e.currentTarget.setPointerCapture(e.pointerId);
	};
	const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d) return;
		d.moved = true;
		setView((v) =>
			v.zoom <= fitZoom + 1e-9 ? v : { ...v, x: d.x + (e.clientX - d.px), y: d.y + (e.clientY - d.py) },
		);
	};
	const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (d) {
			dragRef.current = null;
			if (d.moved) userAdjustedRef.current = true;
		}
		setPanning(false);
		e.currentTarget.classList.remove("cursor-grabbing");
	};
	const stepZoom = (factor: number) => {
		userAdjustedRef.current = true;
		setView((v) => zoomedGraphView(v, factor, fitZoom, { x: size.w / 2, y: size.h / 2 }, box, size));
	};
	const fitView = () => {
		userAdjustedRef.current = false;
		if (!size.w || !size.h) return;
		setView(fitGraphView(box, size, fitZoom));
	};

	return (
		<InteractionLayerOwner.Provider value={layer.id}>
		<PageSurfaceFrame ref={rootRef} data-testid="mermaid-overlay" zIndex={layer.zIndex}
			role="region" aria-label={`${mediaName} focus`} tabIndex={opener ? -1 : undefined}
			cornerClose={{ onClose: dismiss, testId: "mermaid-overlay-close", wrap: button => <Hint label="Close" binding="escape" side="left">{button}</Hint> }}>
			<div
				ref={viewportRef}
				data-media-viewport=""
				className={cn(
					"relative min-h-0 flex-1 overflow-hidden select-none",
					(svg || media) && "touch-none",
					atFloor ? "cursor-default" : "cursor-grab",
				)}
				onPointerDown={startDrag}
				onPointerMove={moveDrag}
				onPointerUp={endDrag}
				onPointerCancel={endDrag}
			>
				{error ? (
					<div className="flex h-full flex-col overflow-auto p-4">
						<MermaidError className="mx-auto my-auto max-w-full" chart={chart ?? ""} error={error} retry={() => setAttempt((a) => a + 1)} />
					</div>
				) : (svg || media) ? (
					<>
						<div
							className="absolute top-0 left-0 origin-top-left"
							style={{
								width: `${box.w}px`,
								transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
								// Hidden until the first fit has APPLIED: the fit runs in an
							// effect (after paint), and the chart would otherwise flash
							// at the initial top-left zoom:1 state for a frame (the
							// owner saw exactly that; transition-gating alone doesn't
							// hide it — VISIBILITY must be gated on settled too).
								opacity: settled ? 1 : 0,
								transition:
									panning || !settled
										? "none"
										: "transform 180ms ease-out, opacity 160ms ease-out",
							}}
						>
							{/* Figures share the card's image boundary and white backing.
							    Mermaid keeps its inline renderer; globals.css removes
							    its max-width cap so it fills the natural-size box. */}
							{image ? (
								// Reuse the figure viewport without re-encoding or inverting raster bytes.
								// eslint-disable-next-line @next/next/no-img-element
								<img src={image.src} alt={image.label ?? "Submitted image"} draggable={false} className="block h-auto w-full" />
							) : tikz ? (
								<div key="tikz" data-lh-overlay-chart data-language="tikz" ref={mountTikz}
									className="rich-code-blocks rich-code-blocks--rendered pointer-events-none" style={{ padding: 0, overflow: "visible" }} />
							) : rawSvg !== undefined ? (
								<div
									data-lh-overlay-chart
									className="bg-white"
									style={inverted ? { filter: "invert(1) hue-rotate(180deg)" } : undefined}
								>
									<SvgImage svg={svg ?? ""} className="block h-auto w-full" />
								</div>
							) : (
								<div
									data-lh-overlay-chart
									className="[&_svg]:h-auto [&_svg]:w-full"
									dangerouslySetInnerHTML={{ __html: svg ?? "" }}
								/>
							)}
						</div>
						<div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-wrap items-end justify-between gap-2 p-2">
							<span className="min-w-0 text-xs text-muted-foreground/60 pointer-coarse:hidden">Drag to pan · scroll to zoom</span>
							<div className="ml-auto flex max-w-full flex-wrap justify-end gap-1">
								<Hint label="Zoom out" side="bottom">
<button
									type="button"
									aria-label="Zoom out"
									onClick={() => stepZoom(1 / 1.25)}
									className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
								>
									<MinusIcon className="size-3.5" />
								</button>
</Hint>
								<Hint label={fitLabel} side="bottom">
<button
									type="button"
									aria-label={fitLabel}
									onClick={fitView}
									className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
								>
									<MaximizeIcon className="size-3.5" />
								</button>
</Hint>
								<Hint label="Zoom in" side="bottom">
<button
									type="button"
									aria-label="Zoom in"
									onClick={() => stepZoom(1.25)}
									className="pointer-events-auto flex size-7 items-center justify-center rounded-md border border-border/70 bg-card/80 text-muted-foreground backdrop-blur transition-colors hover:bg-accent hover:text-foreground"
								>
									<PlusIcon className="size-3.5" />
								</button>
</Hint>
							</div>
						</div>
					</>
				) : (
					<div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
						<span className="inline-block size-4 animate-spin rounded-full border border-current border-b-2" />
						Rendering diagram…
					</div>
				)}
			</div>
		</PageSurfaceFrame>
		</InteractionLayerOwner.Provider>
	);
}
