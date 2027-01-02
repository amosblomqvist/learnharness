"use client";

import { useCallback, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { PluginFloatingWindowProps } from "@/src/core";
import { PageWidgetPin, useWidgetDocked, type DockablePageWidget } from "./dockable-page-widget";
import { FloatingWindow, FloatingWindowHeader } from "./floating-window";
import { fitFloatingFrame, type FloatingFrame, type FloatingViewport } from "./floating-window-geometry";
import { closestThroughShadow, containsThroughShadow } from "./focus-origin";
import { InteractionLayerOwner, isInteractionElementVisible, useInteractionLayer, type CloseOutcome, type InteractionLayer } from "./interaction-layers";
import { coveringView, type SurfaceBoundary } from "./plugin-surface-targets";
import { enterRegion } from "./plugin-surface-shell";
import { pageSurfaceRank } from "./page-surface-frame";
import { placeBelowControls } from "./side-thread-float";

const FLOATING = "data-plugin-floating-window";
const SOURCES = `[data-plugin-session-surface], [${FLOATING}], [data-right-panel-entry]`;

export function defaultPluginFloatingFrame(boundary: SurfaceBoundary, viewport: FloatingViewport) {
	const area = boundary.body.getBoundingClientRect();
	const width = 480, height = 360;
	return fitFloatingFrame({ x: area.left + (area.width - width) / 2, y: area.top + (area.height - height) / 2, width, height }, viewport);
}

export function PluginFloatingWindow({ title, pluginId, viewId, boundary, opener, signal, requestClose, beforeDispose, dock,
	passive = false, anchor, rememberedFrame, onFrameReady, onFrameCommit, children }: {
	title: PluginFloatingWindowProps["title"];
	pluginId?: string;
	/** Set only for a registered page window: its shortcut view ID. */
	viewId?: string;
	boundary: SurfaceBoundary;
	opener: HTMLElement | null;
	signal: AbortSignal;
	requestClose(): CloseOutcome;
	beforeDispose: { current?: () => void; byLearner?: boolean };
	dock?: DockablePageWidget;
	passive?: boolean;
	/** Side question only: the control that opens it, whose surface it stays in front of. */
	anchor?: HTMLElement;
	rememberedFrame?: FloatingFrame;
	onFrameReady?(frame: FloatingFrame): void;
	onFrameCommit?(frame: FloatingFrame): void;
	/** A function draws the caption itself. */
	children: ReactNode | ((startDrag: (event: PointerEvent<HTMLElement>) => void, docked: boolean) => ReactNode);
}) {
	const id = useId();
	const root = useRef<HTMLDivElement>(null);
	const box = useRef<HTMLDivElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	const entered = useRef(false);
	const entering = useRef(false);
	const controller = boundary.controller;
	const docked = useWidgetDocked(dock);
	const initialFrame = useRef<ReturnType<typeof fitFloatingFrame>>(undefined);
	// Read live: pinning moves the surface that holds the control.
	const overSurface = useCallback(() => !!anchor && !!boundary.stack && containsThroughShadow(boundary.stack, anchor), [anchor, boundary]);
	const place = useCallback((_box: HTMLElement, viewport: FloatingViewport) => {
		if (anchor) {
			const { top, right } = boundary.body.getBoundingClientRect();
			// A surface has its own close button in that corner.
			const close = overSurface() ? closestThroughShadow(anchor, "[data-plugin-session-surface]")?.querySelector("[data-page-surface-corner-close]")?.getBoundingClientRect().bottom ?? 0 : 0;
			return placeBelowControls(viewport, { top: Math.max(top, close), right });
		}
		initialFrame.current ??= defaultPluginFloatingFrame(boundary, viewport);
		const frame = fitFloatingFrame(initialFrame.current, viewport);
		return { style: { left: frame.x, top: frame.y, width: frame.width, height: frame.height }, maxHeight: frame.height };
	}, [boundary, anchor, overSurface]);
	const observeAnchor = useCallback(() => ({ area: boundary.body }), [boundary]);
	const focusInitial = () => {
		if (!box.current || signal.aborted) return;
		entering.current = true;
		try { enterRegion(boundary, box.current, false, true); }
		finally { entering.current = false; }
	};
	// Whether the learner was last in this side question. A dialog it opened, or a click on
	// its own text, can leave nothing focused. A click or focus elsewhere ends it, except in
	// a dialog or surface in front of it: the learner comes back from those.
	const lastUsed = useRef(false);
	useLayoutEffect(() => {
		if (!anchor) return;
		const doc = boundary.body.ownerDocument;
		// Dragging the page's scrollbar counts as a click there but keeps focus here, so a key pressed here counts too.
		const types = ["focusin", "pointerdown", "keydown"];
		const track = ({ type, target }: Event) => {
			if (root.current?.contains(target as Node)) lastUsed.current = true;
			else if (type === "keydown" || (type === "focusin" && target === doc.body) || controller.getActiveModal()
				|| (boundary.stack?.contains(target as Node) && !isInteractionElementVisible(root.current))) return;
			else lastUsed.current = false;
		};
		// The window can take focus before this runs.
		if (root.current?.contains(doc.activeElement)) lastUsed.current = true;
		for (const type of types) doc.addEventListener(type, track, true);
		return () => { for (const type of types) doc.removeEventListener(type, track, true); };
	}, [anchor, boundary, controller]);
	// A surface's frame can hold focus, so pressing its scrollbar would take focus from a floating side question.
	useLayoutEffect(() => {
		if (!anchor || docked) return;
		const doc = boundary.body.ownerDocument;
		const keepFocus = (event: MouseEvent) => {
			const scroller = event.target as HTMLElement;
			if (event.button !== 0 || !root.current?.contains(doc.activeElement) || !scroller.matches?.("[data-plugin-surface-scroll]") || !boundary.frame.contains(scroller)) return;
			// It has no border, so the space outside its content is the scrollbar. One drawn over the content takes no space and isn't recognized.
			if ((scroller.offsetWidth > scroller.clientWidth && event.offsetX >= scroller.clientWidth)
				|| (scroller.offsetHeight > scroller.clientHeight && event.offsetY >= scroller.clientHeight)) event.preventDefault();
		};
		doc.addEventListener("mousedown", keepFocus, true);
		return () => doc.removeEventListener("mousedown", keepFocus, true);
	}, [anchor, boundary, docked]);
	// Unpinning the control's surface puts it on top again. Register after it,
	// so the window stays in front.
	const [behind, setBehind] = useState(false);
	const layer = useInteractionLayer({ kind: "view", id, rootRef: root, portalRef: popup,
		enabled: !behind && !docked && !signal.aborted && !boundary.signal.aborted,
		ownerId: controller.ownerOf(boundary.body)?.id ?? null,
		// A nonmodal float owns keys while focus is in it. It doesn't make a
		// click into the uncovered page, sidebar, or companion inert.
		// A side question also owns them while nothing has focus, if it was used last:
		// focus can return to it, and Escape doesn't act on what is below.
		isAvailable: () => {
			if (!isInteractionElementVisible(root.current)) return false;
			const { activeElement, body } = root.current.ownerDocument;
			return entering.current || root.current.contains(activeElement) || (lastUsed.current && (!activeElement?.isConnected || activeElement === body));
		},
		focusInitial, onClose: requestClose,
	});
	const owner = anchor && controller.ownerOf(anchor);
	const covered = !!owner && owner.kind === "view" && layer.order > 0 && owner.order > layer.order;
	useLayoutEffect(() => { setBehind(covered); }, [covered]);
	// Floating windows normally share one rank and paint in page order. A side question ranks
	// above the windows and surfaces before it, and so does a window opened after it, unless
	// a surface covers the page: that covers ordinary windows too.
	const views = controller.getSnapshot().filter(view => view.kind === "view");
	const inStack = (view: InteractionLayer) => !!boundary.stack?.contains(view.rootRef.current);
	const isFloating = (view: InteractionLayer) => !!view.rootRef.current?.hasAttribute(FLOATING);
	const below = views.filter(view => view.order < layer.order);
	const raised = !docked && (anchor ? below.some(view => isFloating(view) || inStack(view))
		: below.some(inStack) && !coveringView(controller, boundary.stack));
	// What holds the control, kept for when the control is removed or leaves the page.
	const source = useRef<HTMLElement | null>(null);
	const trackSource = useCallback(() => {
		if (anchor && containsThroughShadow(boundary.frame, anchor)) source.current = closestThroughShadow(anchor, SOURCES) as HTMLElement | null;
		return source.current;
	}, [anchor, boundary]);
	useLayoutEffect(() => { trackSource(); });
	useLayoutEffect(() => {
		beforeDispose.current = () => {
			if (docked || boundary.signal.aborted || controller.getActiveModal() || !isInteractionElementVisible(root.current)) return;
			const { activeElement, body } = root.current.ownerDocument;
			// With nothing focused, a side question still returns focus if it owns the keys or the learner
			// closes it: Safari drops focus when a button is clicked.
			const unfocused = !!anchor && (!activeElement?.isConnected || activeElement === body);
			if (!root.current.contains(activeElement) && !(unfocused && (beforeDispose.byLearner || controller.getTopLayer()?.id === id))) return;
			const from = trackSource();
			const revision = controller.getFocusRevision();
			const layers = controller.getSnapshot();
			queueMicrotask(() => {
				if (boundary.signal.aborted || controller.getFocusRevision() !== revision || controller.getSnapshot().some(layer => !layers.includes(layer))) return;
				// A floating window owns keys only while it has focus, so its control isn't eligible yet.
				const floating = from?.hasAttribute(FLOATING) ? controller.getSnapshot().find(layer => layer.rootRef.current === from) : undefined;
				const onPage = !anchor || (!!opener && containsThroughShadow(boundary.frame, opener));
				if (onPage && (controller.isElementEligible(opener) || (floating && !controller.getActiveModal() && containsThroughShadow(from!, opener!) && isInteractionElementVisible(opener)))) {
					opener!.focus({ preventScroll: true });
					const active = opener!.ownerDocument.activeElement;
					if (!anchor || (active && active !== active.ownerDocument.body && containsThroughShadow(active, opener!))) return;
				}
				// The control is gone or can't hold focus: keep the keys with what held it, or what covers that.
				if (floating && !controller.getActiveModal() && isInteractionElementVisible(from)) { floating.focusInitial?.(); return; }
				if (!anchor) { enterRegion(boundary, boundary.body, true); return; }
				const cover = coveringView(controller, boundary.stack)?.rootRef.current ?? null;
				const region = controller.isElementEligible(from) ? from! : controller.isElementEligible(cover) ? cover! : boundary.body;
				// What was last focused there may have been pinned to the right panel since.
				enterRegion(boundary, region, region.contains(boundary.remembered.get(region) ?? null));
			});
		};
		return () => { beforeDispose.current = undefined; };
	}, [anchor, beforeDispose, boundary, controller, docked, id, opener, trackSource]);
	const enterWhenPlaced = () => {
		if (passive || docked || entered.current || controller.getActiveModal() || !isInteractionElementVisible(box.current)) return;
		const foreground = controller.getTopLayerFor(box.current);
		if (foreground && foreground.id !== id) {
			const floating = isFloating(foreground);
			if (!anchor) { if (!floating) return; }
			else {
				const own = controller.getLayer(id);
				if (!own || foreground.kind !== "view") return;
				if (foreground.order > own.order) {
					// A window opened since then already has focus. Don't take it later either.
					if (floating) entered.current = true;
					return;
				}
				// A side question is in front of the surfaces before it, also when its control is beside them in the right panel.
				if (!floating && !inStack(foreground) && !(foreground.rootRef.current && containsThroughShadow(foreground.rootRef.current, anchor))) return;
			}
		}
		entered.current = true;
		focusInitial();
	};
	useLayoutEffect(() => {
		enterWhenPlaced();
		entering.current = true;
		try { dock?.restoreFocus(focusInitial); } finally { entering.current = false; }
	});
	const onPlaced = () => {
		if (box.current) {
			const { left: x, top: y, width, height } = box.current.getBoundingClientRect();
			if (width > 0 && height > 0) onFrameReady?.({ x, y, width, height });
		}
		enterWhenPlaced();
	};
	return <InteractionLayerOwner.Provider value={docked ? null : id}>
		<div ref={root} data-plugin-floating-window="" data-plugin-shortcut-owner={pluginId} data-plugin-shortcut-view={viewId} data-interaction-layer={docked ? undefined : id}
			className={docked ? "flex min-h-0 flex-1 flex-col" : "pointer-events-none absolute inset-0 z-[60]"}
			style={raised ? { zIndex: pageSurfaceRank(layer.order) } : undefined}>
			<FloatingWindow boxRef={box} title={title} place={place} zIndex={layer.order} observeAnchor={anchor && observeAnchor} className={anchor && docked ? "pointer-events-auto p-3" : "pointer-events-auto"} avoidWindowControls onPlaced={onPlaced} initialFrame={rememberedFrame} onFrameCommit={onFrameCommit}
				testId="plugin-floating-window" resizeTestPrefix="plugin-floating-resize" docked={docked}>
				{drag => typeof children === "function" ? children(drag, docked) : <>
					{!docked && <FloatingWindowHeader title={title} startDrag={drag} close={requestClose} closeLabel={`Close ${title}`}
						actions={dock && <PageWidgetPin title={title} dock={dock} />} />}
					<div className={`${docked ? "" : "mt-3 "}min-h-0 w-full flex-1 overflow-y-auto`}>{children}</div>
				</>}
			</FloatingWindow>
			<div ref={popup} hidden={docked} data-interaction-popup-host={id} className="pointer-events-none absolute inset-0 [&>*]:pointer-events-auto" style={{ zIndex: layer.order }} />
		</div>
	</InteractionLayerOwner.Provider>;
}
