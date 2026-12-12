"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { fitGraphView, fitZoomFor, zoomedGraphView, type Viewport } from "@/components/pan-zoom";
import {
	chartTextMeasurer,
	planToMermaid,
	renderPlanSvg,
	type LayoutNode,
	type PlanDiagram,
	type PlanGeometry,
	type PlanStatuses,
} from "@/components/plan-layout";
import type { PlanBlockData, PlanNodeStatus, PlanTree } from "@/src/core";
import { derivedNodeStatus, derivePlanStatuses } from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { useAppearance } from "@/components/settings/appearance";
import { InteractionLayerOwner } from "./interaction-layers";
import { PageSurfaceFrame, usePageSurfaceLayer } from "./page-surface-frame";

/**
 * PLAN BLOCKS — the plan lives in the chat (wave 4): persisted
 * `data-plan-block` parts render as DAG blocks in the transcript flow.
 *
 * - kind "full": the whole DAG, BORDERLESS — no wrapping chrome, the diagram
 *   scales to the full column width (the pele svg's viewBox covers the graph
 *   plus padding, so strokes/glow never clip), natural height, labels capped
 *   at the chat's reading size (textCap: fills the column, never oversizes
 *   text).
 * - Clicking opens the full plan in a session-scoped focus overlay
 *   (absolute inside the session area, below the drag bar; was a fixed
 *   inset-0 full-screen popup) — the LIVE plan: the latest tree from the
 *   transcript with statuses derived at click time (contracts/plan.ts
 *   derivePlanStatuses). Blocks are frozen snapshots rendered exactly as
 *   carried (never re-derived); the popup is the live view (user decision,
 *   2026-09).
 *
 * Diagrams are pele flowcharts (components/plan-layout.ts adapts the tree);
 * the plan skin lives in plan-scoped CSS (app/globals.css). Box sizes come
 * from the label font: before mount the pure chart estimate, after mount the
 * resolved prose font via pele's measurer (#671). Pan/zoom in the popup is a
 * wrapper transform (fit-floor semantics: fully zoomed out IS the fit;
 * panning locks at the floor).
 */

// ─── The label font (#671) ────────────────────────────────────────────────────

/** The container's resolved font stack; undefined on the server. */
function proseFontFamily(el: Element | null): string | undefined {
	if (!el || typeof getComputedStyle !== "function") return undefined;
	return getComputedStyle(el).fontFamily || undefined;
}

/** The plan's label font after mount: the resolved prose stack of the
 *  diagram's own container, plus an epoch bumped when webfonts finish
 *  loading so pele re-measures even when the family string did not change.
 *  Before mount the family is undefined and the pure chart measurer runs, so
 *  server HTML and the first client render agree.
 *
 *  Re-reads on every signal that can change which face the CSS draws:
 *  the Appearance reading-font setting (its provider writes the variables in
 *  a layout effect of its own, hence the next-frame read), raw style/class
 *  writes on <html>, and font-load completion. */
export function usePlanFont(holderRef: RefObject<HTMLDivElement | null>): { fontFamily: string | undefined; epoch: number } {
	const { appearance } = useAppearance();
	const [font, setFont] = useState<{ fontFamily: string | undefined; epoch: number }>({ fontFamily: undefined, epoch: 0 });
	useLayoutEffect(() => {
		let active = true;
		const refresh = (bump: boolean) => {
			if (!active) return;
			const next = proseFontFamily(holderRef.current);
			setFont((prev) => {
				const epoch = bump ? prev.epoch + 1 : prev.epoch;
				return prev.fontFamily === next && prev.epoch === epoch ? prev : { fontFamily: next, epoch };
			});
		};
		refresh(false);
		// Child layout effects run before the Appearance provider's: read the
		// variables it is about to write on the next frame.
		const frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => refresh(false)) : undefined;
		const fonts = typeof document === "undefined" ? undefined : document.fonts;
		const onFontsLoaded = () => refresh(true);
		fonts?.addEventListener("loadingdone", onFontsLoaded);
		void fonts?.ready.then(onFontsLoaded);
		const observer = typeof MutationObserver === "undefined" ? undefined : new MutationObserver(() => refresh(false));
		observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
		return () => {
			active = false;
			if (frame !== undefined) cancelAnimationFrame(frame);
			fonts?.removeEventListener("loadingdone", onFontsLoaded);
			observer?.disconnect();
		};
	}, [holderRef, appearance.fontFamily]);
	return font;
}

// ─── One plan's diagram ──────────────────────────────────────────────────────

/** Stable empties for "no plan yet" (the layout keys on identity). */
const NO_NODES: readonly LayoutNode[] = [];
const NO_EDGES: ReadonlyArray<{ from: string; to: string }> = [];

/**
 * One plan's rendered diagram. Pass the result to PlanDiagramSvg.
 *
 * - Server render and the first client render lay out with
 *   `chartTextMeasurer` (the Source Sans estimate), so the server HTML and
 *   hydration agree.
 * - Right after mount (layout effect, before paint) the real prose font is
 *   resolved and pele measures with it; font and font-load changes re-render.
 * - Geometry changes re-render. Fresh record identities do not: the plan is
 *   keyed by its ordered content. Status changes restyle the node classes;
 *   pele re-renders, but statuses never enter the layout, so no box moves.
 */
export function usePlanDiagram(
	plan: PlanGeometry | null,
	options: { statuses?: PlanStatuses; monochrome?: boolean; padding?: number } = {},
): PlanDiagram & { holderRef: RefObject<HTMLDivElement | null> } {
	const { statuses, monochrome = false, padding = 0 } = options;
	// Canonical reads can recreate the same plan: key on ordered geometry
	// content, not the identities of the record's arrays.
	const geometryKey = plan?.nodes.length
		? JSON.stringify([plan.nodes.map(({ id, title }) => ({ id, title })), plan.edges.map(({ from, to }) => ({ from, to }))])
		: "";
	const [nodes, edges] = useMemo((): readonly [readonly LayoutNode[], ReadonlyArray<{ from: string; to: string }>] =>
		geometryKey ? JSON.parse(geometryKey) : [NO_NODES, NO_EDGES], [geometryKey]);
	// Status CONTENT, not the map's identity: a re-derived map with the same
	// answers must not re-render the diagram. Monochrome ignores statuses
	// entirely, so it skips the work.
	const statusKey = monochrome ? "" : nodes.map((node) => statuses?.get(node.id) ?? "upcoming").join("|");
	const holderRef = useRef<HTMLDivElement>(null);
	const { fontFamily, epoch } = usePlanFont(holderRef);
	const source = useMemo(() => {
		const resolved = monochrome
			? undefined
			: new Map(nodes.map((node, index) => [node.id, statusKey.split("|")[index] as PlanNodeStatus]));
		return planToMermaid({ nodes, edges }, resolved, monochrome);
	}, [nodes, edges, statusKey, monochrome]);
	const diagram = useMemo(() => {
		void epoch; // font loads change canvas metrics without changing the family string
		return renderPlanSvg(source, {
			fontFamily,
			...(fontFamily === undefined ? { measurer: chartTextMeasurer } : {}),
			padding,
		});
	}, [source, fontFamily, epoch, padding]);
	return { ...diagram, holderRef };
}

/** SVG-unit padding around the diagram: strokes are centered on the
 *  geometry (half bleeds outside) and the current node's glow reaches past
 *  the boxes — without this pad the outermost borders clip at the edge. */
export const GRAPH_PAD = 8;
/** The current node's yellow glow reach: the old blurred-fill halo's margin
 *  plus ≈3σ. The popup and marginalia pad their frames by it; the CSS glow's
 *  blur is matched to it. */
export const GLOW_REACH = 8 + 3 * 5;

// ─── The SVG holder ─────────────────────────────────────────────────────────

/** The diagram's container: owns the font cascade, the sizing mode and the
 *  injected pele markup (trusted local text only). */
export function PlanDiagramSvg({
	diagram,
	textCap,
	naturalSize,
	fill,
}: {
	/** usePlanDiagram's result for this plan. */
	diagram: PlanDiagram & { holderRef: RefObject<HTMLDivElement | null> };
	/** The largest on-screen label size (px): the diagram fills its column
	 *  but never scales labels past this. */
	textCap?: number;
	/** Renders at the viewBox width in px (1 svg unit = 1 px at zoom 1) —
	 *  the popup's transform math depends on it. */
	naturalSize?: boolean;
	/** Meet-fits the diagram inside a fixed box: the dock band's
	 *  marginalia mode. */
	fill?: boolean;
}) {
	const maxWidth =
		textCap === undefined ? undefined : Math.round(((diagram.width * textCap) / diagram.fontSize) * 100) / 100;
	return (
		<div
			ref={diagram.holderRef}
			data-testid="plan-diagram"
			className={cn(
				"plan-diagram block",
				fill ? "plan-fill h-full w-full" : naturalSize ? "" : "w-full",
				textCap !== undefined && "mx-auto",
			)}
			style={{
				// The READING font (owner, 2026-09-26) rides the runtime token,
				// so Appearance changes reach the SVG text.
				fontFamily: "var(--font-prose)",
				...(maxWidth !== undefined
					? { maxWidth: `${maxWidth}px` }
					: naturalSize
						? { width: `${diagram.width}px` }
						: {}),
			}}
			dangerouslySetInnerHTML={{ __html: diagram.svg }}
		/>
	);
}

// ─── The transcript block ────────────────────────────────────────────────────

/**
 * A persisted plan-block part, rendered as carried (snapshot statuses,
 * never re-derived): borderless and column-filling, it opens the live plan
 * popup. Full-only by design since the 2026-09-11 pivot (the neighborhood
 * fragments are retired).
 */
export function PlanBlock({ data, onOpen }: { data: PlanBlockData; onOpen: () => void }) {
	// Monochrome: the transcript never shows status, so none is passed.
	const diagram = usePlanDiagram(data, { monochrome: true, padding: GRAPH_PAD });
	const { appearance } = useAppearance();
	return (
		<Hint label="Open the full plan" side="bottom">
<button
			type="button"
			data-testid="plan-block-full"
			aria-label="Open the full plan"
			onClick={onOpen}
			className="block w-full text-left"
		>
			{/* The cap keeps node text at or below chat prose size while still
			    filling the column when it can (owner, plan-graph round 1). */}
			<PlanDiagramSvg diagram={diagram} textCap={appearance.proseFontSize} />
		</button>
</Hint>
	);
}

// ─── The live plan popup ─────────────────────────────────────────────────────

/** Minimal structural message slice (same trick as phases.ts). */
export interface PopupMessage {
	parts: ReadonlyArray<{ type: string; state?: string; input?: unknown; output?: unknown }>;
}

/** The latest plan tree in the transcript (latest tool-plan_ output). */
export function latestTree(messages: readonly PopupMessage[]): PlanTree | null {
	for (let m = messages.length - 1; m >= 0; m--) {
		const parts = messages[m]?.parts;
		if (!parts) continue;
		for (let p = parts.length - 1; p >= 0; p--) {
			const part = parts[p]!;
			if (!part.type.startsWith("tool-plan_") || part.state !== "output-available") continue;
			const output = part.output as { tree?: PlanTree } | undefined;
			if (output?.tree && Array.isArray(output.tree.nodes)) return output.tree;
		}
	}
	return null;
}

/** The popup shows the glow, so its frame pads by the glow's reach; the
 *  in-chat block (monochrome, no glow) stays tight at GRAPH_PAD. */
const POPUP_PAD = GLOW_REACH;

// Pan/zoom math lives in components/pan-zoom.ts (shared with the mermaid
// focus overlay): fit-floor semantics, panning locks at the floor, zoom
// ceiling 4× for reading node titles closely.

/**
 * The full plan, live: latest tree + statuses derived at click time. Esc,
 * backdrop click, or the X close it; drag pans, wheel zooms to the cursor,
 * the zoom floor is the fit (panning locks at it).
 *
 * SESSION-SCOPED: it mounts ABSOLUTE inside the chat page's session-area
 * div (chat.tsx) — below the 60px drag bar, right of the sidebar.
 */
export function PlanPopup({ messages, onClose }: { messages: readonly PopupMessage[]; onClose: () => void }) {
	const tree = useMemo(() => latestTree(messages), [messages]);
	const statuses = useMemo(() => {
		if (!tree) return undefined;
		const derived = derivePlanStatuses(tree, messages as Parameters<typeof derivePlanStatuses>[1]);
		return new Map(tree.nodes.map((n) => [n.id, derivedNodeStatus(derived, n.id)] as const));
	}, [tree, messages]);

	const rootRef = useRef<HTMLDivElement>(null);
	const layer = usePageSurfaceLayer({
		enabled: true, rootRef,
		onClose: () => { onClose(); return "closed"; },
	});

	// ── pan/zoom viewport (harvested semantics: fit floor = the default) ──
	// The stage receives gestures over both canvas and controls, but the
	// viewport measures only the canvas so fit cannot hide ink under chrome.
	const stageRef = useRef<HTMLDivElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	useEffect(() => {
		const el = viewportRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	// ONE diagram for both the fit math and the drawing — rendered once, so
	// the zoom-to-fit frames exactly what is on screen.
	const diagram = usePlanDiagram(tree, { statuses, padding: POPUP_PAD });
	const box = useMemo(
		() => (tree ? { w: diagram.width, h: diagram.height } : { w: 0, h: 0 }),
		[tree, diagram.width, diagram.height],
	);
	const fitZoom = useMemo(() => fitZoomFor(box, size), [box, size]);

	const [view, setView] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
	const userAdjustedRef = useRef(false);
	const atFloor = view.zoom <= fitZoom + 1e-9;
	// The transition stays off until the FIRST fit has been applied.
	const [settled, setSettled] = useState(false);

	useEffect(() => {
		if (atFloor) userAdjustedRef.current = false;
	}, [atFloor]);
	useEffect(() => {
		if (userAdjustedRef.current || !size.w || !size.h) return;
		setView(fitGraphView(box, size, fitZoom));
		// Enable the transition only AFTER the fit has painted.
		const raf = requestAnimationFrame(() => setSettled(true));
		return () => cancelAnimationFrame(raf);
	}, [fitZoom, size, box]);

	useEffect(() => {
		const el = stageRef.current;
		const viewport = viewportRef.current;
		if (!el || !viewport) return;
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
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, [fitZoom, box, size]);

	// Smooth zoom: the transform eases between states. Panning is per-frame.
	const [panning, setPanning] = useState(false);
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
		<PageSurfaceFrame ref={rootRef} data-testid="plan-popup" className="p-2 pt-8" zIndex={layer.zIndex}
			role="region" aria-label="The full plan" closeOnBackdrop
			cornerClose={{ onClose, testId: "plan-popup-close", wrap: button => <Hint label="Close" binding="escape" side="left">{button}</Hint> }}>
			{/* Leave only a thin backdrop rim and room for the corner close. The
			    unboxed canvas owns its blank space, so clicking it never dismisses
			    the Plan. Fit measures the canvas between the X and the controls. */}
			<div
				ref={stageRef}
				className={cn(
					"flex min-h-0 flex-1 flex-col touch-none select-none",
					atFloor ? "cursor-default" : "cursor-grab",
				)}
				onPointerDown={startDrag}
				onPointerMove={moveDrag}
				onPointerUp={endDrag}
				onPointerCancel={endDrag}
			>
				<div ref={viewportRef} data-plan-viewport="" className="relative min-h-0 flex-1 overflow-hidden">
					{tree ? (
						<>
							<div
								className="absolute top-0 left-0 origin-top-left"
								style={{
									transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
									// Hidden until the first fit has APPLIED — the fit runs in an
									// effect (after paint), so an opacity-gated chart can never flash
									// at the initial top-left zoom:1 state (same fix as the mermaid
									// overlay; transition-gating alone didn't hide the fly-in the
									// owner kept seeing in rounds 4–7).
									opacity: settled ? 1 : 0,
									transition:
										panning || !settled
											? "none"
											: "transform 180ms ease-out, opacity 160ms ease-out",
								}}
							>
								<PlanDiagramSvg diagram={diagram} naturalSize />
							</div>
						</>
					) : (
						<div className="flex h-full items-center justify-center text-sm text-muted-foreground">
							No plan in this session yet.
						</div>
					)}
				</div>
				{tree && (
					<div className="pointer-events-none flex shrink-0 flex-wrap items-end justify-between gap-2">
						<span className="min-w-0 text-xs text-muted-foreground/60">Drag to pan · scroll to zoom</span>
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
							<Hint label="Fit plan to screen" side="bottom">
								<button
									type="button"
									aria-label="Fit plan to screen"
									onClick={fitView}
									data-testid="plan-popup-fit"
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
				)}
			</div>
		</PageSurfaceFrame>
		</InteractionLayerOwner.Provider>
	);
}