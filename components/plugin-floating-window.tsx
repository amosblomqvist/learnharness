"use client";

import { useCallback, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { PluginFloatingWindowProps } from "@/src/core";
import { PageWidgetPin, useWidgetDocked, type DockablePageWidget } from "./dockable-page-widget";
import { FloatingWindow, FloatingWindowHeader } from "./floating-window";
import { fitFloatingFrame, type FloatingFrame, type FloatingViewport } from "./floating-window-geometry";
import { closestThroughShadow, containsThroughShadow } from "./focus-origin";
import { InteractionLayerOwner, isInteractionElementVisible, useInteractionLayer, type CloseOutcome } from "./interaction-layers";
import type { SurfaceBoundary } from "./plugin-surface-targets";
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
	beforeDispose: { current?: () => void };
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
	// Unpinning the control's surface puts it on top again. Register after it,
	// so the window stays in front.
	const [behind, setBehind] = useState(false);
	const layer = useInteractionLayer({ kind: "view", id, rootRef: root, portalRef: popup,
		enabled: !behind && !docked && !signal.aborted && !boundary.signal.aborted,
		ownerId: controller.ownerOf(boundary.body)?.id ?? null,
		// A nonmodal float owns keys while focus is in it. It doesn't make a
		// click into the uncovered page, sidebar, or companion inert.
		// Over a surface it also owns them while nothing has focus, as after a dialog
		// it opened: focus can return to it, and Escape doesn't close the surface.
		isAvailable: () => {
			if (!isInteractionElementVisible(root.current)) return false;
			const { activeElement, body } = root.current.ownerDocument;
			return entering.current || root.current.contains(activeElement) || (overSurface() && (!activeElement?.isConnected || activeElement === body));
		},
		focusInitial, onClose: requestClose,
	});
	const owner = anchor && controller.ownerOf(anchor);
	const covered = !!owner && owner.kind === "view" && layer.order > 0 && owner.order > layer.order;
	useLayoutEffect(() => { setBehind(covered); }, [covered]);
	// Other floating windows share one rank, where a later one would paint over this.
	const raised = !!anchor && !docked && controller.getSnapshot().some(below => below.order < layer.order &&
		(below === owner ? below.kind === "view" : below.coversPage && !!boundary.stack?.contains(below.rootRef.current)));
	// What holds the control, kept for when the control itself is removed.
	const source = useRef<Element | null>(null);
	useLayoutEffect(() => { source.current = closestThroughShadow(anchor, SOURCES) ?? source.current; });
	useLayoutEffect(() => {
		beforeDispose.current = () => {
			if (docked || boundary.signal.aborted || controller.getActiveModal() || !isInteractionElementVisible(root.current)) return;
			// Over a surface it owns the keys while nothing has focus, so it returns them too.
			if (!root.current.contains(root.current.ownerDocument.activeElement) && controller.getTopLayer()?.id !== id) return;
			const from = (closestThroughShadow(anchor, SOURCES) ?? source.current) as HTMLElement | null;
			const revision = controller.getFocusRevision();
			const layers = controller.getSnapshot();
			queueMicrotask(() => {
				if (boundary.signal.aborted || controller.getFocusRevision() !== revision || controller.getSnapshot().some(layer => !layers.includes(layer))) return;
				// A floating window owns keys only while it has focus, so its control isn't eligible yet.
				const floating = from?.hasAttribute(FLOATING) ? controller.getSnapshot().find(layer => layer.rootRef.current === from) : undefined;
				if (controller.isElementEligible(opener) || (floating && !controller.getActiveModal() && from!.contains(opener) && isInteractionElementVisible(opener))) {
					opener!.focus({ preventScroll: true });
					const active = opener!.ownerDocument.activeElement;
					if (!anchor || (active && active !== active.ownerDocument.body && containsThroughShadow(active, opener!))) return;
				}
				// The control is gone or can't hold focus: keep the keys with what held it.
				if (floating) floating.focusInitial?.();
				else enterRegion(boundary, controller.isElementEligible(from) ? from! : boundary.body, true);
			});
		};
		return () => { beforeDispose.current = undefined; };
	}, [anchor, beforeDispose, boundary, controller, docked, id, opener]);
	const enterWhenPlaced = () => {
		if (passive || docked || entered.current || controller.getActiveModal() || !isInteractionElementVisible(box.current)) return;
		const foreground = controller.getTopLayerFor(box.current);
		if (foreground && foreground.id !== id && !foreground.rootRef.current?.hasAttribute(FLOATING)
			&& !(overSurface() && foreground.rootRef.current && containsThroughShadow(foreground.rootRef.current, anchor!))) return;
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
