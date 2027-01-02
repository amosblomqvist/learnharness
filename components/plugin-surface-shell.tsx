"use client";

import { useCallback, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { InteractionLayerOwner, type CloseOutcome } from "./interaction-layers";
import { PageWidgetPin, useWidgetDocked, type DockablePageWidget } from "./dockable-page-widget";
import { PageSurfaceFrame, usePageSurfaceLayer } from "./page-surface-frame";
import type { SurfaceBoundary } from "./plugin-surface-targets";
import type { PluginSurfaceProps } from "@/src/core";

interface SurfaceRuntime {
	signal: AbortSignal;
	report(error: unknown): void;
	dispose(): void;
}
const EDITABLE_FIELDS = "input:not([type]), input[type='text'], input[type='search'], input[type='email'], input[type='url'], input[type='tel'], input[type='password'], input[type='number'], textarea, [contenteditable='true'], [contenteditable=''], [contenteditable='plaintext-only']";

export function enterRegion(boundary: SurfaceBoundary, root: HTMLElement, remembered = false, pluginFocus = root.hasAttribute("data-plugin-session-surface")) {
	const { controller } = boundary;
	if (boundary.signal.aborted || !controller.isElementEligible(root)) return;
	const active = root.ownerDocument.activeElement;
	if (active instanceof HTMLElement && root.contains(active) && controller.isElementEligible(active)) return;
	const previous = remembered ? boundary.remembered.get(root) : undefined;
	if (previous && controller.isElementEligible(previous)) { previous.focus({ preventScroll: true }); return; }
	// Opt-in content entry only. Owning-page/native return policy is unchanged.
	if (pluginFocus) {
		const marked = [...root.querySelectorAll<HTMLElement>("[data-plugin-initial-focus]")].find(element => controller.isElementEligible(element));
		if (marked) {
			marked.focus({ preventScroll: true });
			if (root.ownerDocument.activeElement === marked) return;
		}
	}
	for (const field of root.querySelectorAll<HTMLElement>(EDITABLE_FIELDS)) {
		if (field.matches("[readonly], [aria-readonly='true']") || !controller.isElementEligible(field)) continue;
		field.focus({ preventScroll: true }); return;
	}
	const heading = root.querySelector<HTMLElement>("h1,h2,h3,h4,h5,h6,[role='heading']");
	if (heading && controller.isElementEligible(heading)) {
		if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
		heading.focus({ preventScroll: true });
	} else {
		// The semantic surface root is display:contents; focus its painted frame.
		const fallback = root.querySelector<HTMLElement>("[data-plugin-session-surface-frame]") ?? root;
		if (!fallback.hasAttribute("tabindex")) fallback.setAttribute("tabindex", "-1");
		fallback.focus({ preventScroll: true });
	}
}

/** A view, not a modal: no trap, global hiding, viewport portal or scroll lock. */
export function PluginSurface({ pluginId, viewId, title, background = "dimmed", requestClose, runtime, boundary, opener, dock, children }: {
	pluginId?: string;
	/** Set only for a registered page window: its shortcut view ID. */
	viewId?: string;
	title: string;
	background?: PluginSurfaceProps["background"];
	requestClose(): CloseOutcome;
	dock?: DockablePageWidget;
	runtime: SurfaceRuntime;
	boundary: SurfaceBoundary;
	opener: HTMLElement | null;
	children: ReactNode;
}) {
	const root = useRef<HTMLDivElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	const layerId = useId();
	const controller = boundary.controller;
	const docked = useWidgetDocked(dock);
	const entered = useRef(false);
	const focusInitial = useCallback(() => {
		if (controller.getTopLayer()?.id === layerId && root.current) enterRegion(boundary, root.current);
	}, [boundary, controller, layerId]);
	// Capture authority BEFORE useInteractionLayer's registration cleanup. A
	// covered disposal and a departing page have no return authority.
	useLayoutEffect(() => () => {
		if (boundary.signal.aborted || controller.getTopLayer()?.id !== layerId) return;
		// Closing a main-only cover must not pull focus out of its independent companion.
		if (boundary.rightPanel?.region.contains(boundary.body.ownerDocument.activeElement)) return;
		const generation = controller.getGeneration() + 1;
		const revision = controller.getFocusRevision();
		queueMicrotask(() => {
			if (boundary.signal.aborted || controller.getGeneration() !== generation || controller.getFocusRevision() !== revision) return;
			if (controller.isElementEligible(opener)) { opener!.focus({ preventScroll: true }); return; }
			// A side question in front takes focus back only if the learner came from it.
			const foreground = [...controller.getSnapshot()].reverse().find(layer => layer.kind === "view" && layer.rootRef.current && boundary.stack?.contains(layer.rootRef.current) &&
				(!layer.rootRef.current.hasAttribute("data-plugin-floating-window") || controller.isElementEligible(layer.rootRef.current)));
			const surviving = foreground?.rootRef.current ?? boundary.body;
			enterRegion(boundary, surviving, true);
		});
	}, [boundary, controller, layerId, opener]);
	const layer = usePageSurfaceLayer({
		id: layerId, enabled: !docked && !runtime.signal.aborted && !boundary.signal.aborted,
		// Stack siblings share only the page owner, never another surface's
		// lifecycle (a menu/dialog may explicitly own a surface descendant).
		ownerId: controller.ownerOf(boundary.body)?.id ?? null,
		rootRef: root, portalRef: popup, onClose: requestClose, focusInitial,
	});
	useLayoutEffect(() => {
		if (runtime.signal.aborted) return;
		if (boundary.signal.aborted || !boundary.stack?.isConnected || !boundary.body.isConnected) {
			runtime.report(new Error("Surface target is no longer active")); runtime.dispose(); return;
		}
		if (!layer.isTop || entered.current) return;
		entered.current = true;
		focusInitial();
	}, [boundary, runtime, layer.isTop, focusInitial]);
	useLayoutEffect(() => { dock?.restoreFocus(focusInitial); }, [dock, docked, focusInitial]);
	return <InteractionLayerOwner.Provider value={docked ? null : layer.id}>
		<div ref={root} data-plugin-session-surface="" data-plugin-shortcut-owner={pluginId} data-plugin-shortcut-view={viewId} data-interaction-layer={docked ? undefined : layer.id}
			role="region" aria-label={title} style={{ display: "contents" }}>
			<PageSurfaceFrame data-plugin-session-surface-frame="" tabIndex={-1} aria-label={title}
				background={background} className="overflow-hidden outline-none" zIndex={layer.zIndex} docked={docked}
				cornerClose={{ onClose: requestClose, title: "Close" }}
				cornerPin={!docked && dock ? <PageWidgetPin dock={dock} title={title} corner /> : undefined}>
				<div data-plugin-surface-scroll="" className="min-h-0 w-full flex-1 overflow-y-auto">{children}</div>
			</PageSurfaceFrame>
			{/* Same INTEGER rank, after the frame: even passive z-50 tooltips
			    paint above this frame, while the host remains below newer views.
			    No transform: fixed-position popup geometry remains viewport-based. */}
			<div ref={popup} hidden={docked} data-interaction-popup-host={layer.id}
				className="pointer-events-none [&>*]:pointer-events-auto"
				style={{ position: "absolute", inset: 0, zIndex: layer.zIndex }} />
		</div>
	</InteractionLayerOwner.Provider>;
}
