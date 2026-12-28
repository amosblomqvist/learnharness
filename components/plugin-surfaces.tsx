"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { PluginPageActionContext, PluginSurfaceTarget } from "@/src/core";
import { useInteractionLayers } from "./interaction-layers";
import { findSurfaceBoundary, registerSurfaceBoundary } from "./plugin-surface-targets";
import { pageSurfaceRank } from "./page-surface-frame";
import type { PanelViewKey } from "./right-panel-layout";
import { restoreRegisteredSidePanels } from "./right-panel-restoration";
import { restoreRegisteredPageWindows } from "./registered-page-windows";
import { usePlugins } from "./plugins";

/** A re-entered (even hide-retained) view always receives a fresh target. */
export function usePageSurfaceBoundary({ active, viewKey, bodyRef, frameRef, panelRef, panelView, panelAvailable = true, readSessionPanel }: {
	active: boolean;
	viewKey: string;
	bodyRef: RefObject<HTMLElement | null>;
	frameRef?: RefObject<HTMLElement | null>;
	panelRef?: RefObject<HTMLElement | null>;
	panelView?: PanelViewKey;
	/** Loading/unavailable plugin view shells are not yet restorable views. */
	panelAvailable?: boolean;
	readSessionPanel?: () => Extract<PluginPageActionContext, { surface: "session" }> | undefined;
}): PluginSurfaceTarget | undefined {
	const controller = useInteractionLayers();
	const { manager, uiStore } = usePlugins();
	const latest = useRef({ panelView, panelAvailable, readSessionPanel }); latest.current = { panelView, panelAvailable, readSessionPanel };
	const layoutKey = panelView && JSON.stringify(panelView);
	const [current, setCurrent] = useState<{ viewKey: string; target: PluginSurfaceTarget }>();
	useLayoutEffect(() => {
		if (!active || !bodyRef.current) return;
		const lifetime = new AbortController();
		const key = latest.current.panelView;
		const boundary = registerSurfaceBoundary(bodyRef.current, lifetime.signal, controller, frameRef?.current ?? bodyRef.current, panelRef?.current, key);
		if (key) boundary.readPanelContext = signal => {
			if (!latest.current.panelAvailable || signal.aborted || boundary.signal.aborted || !findSurfaceBoundary(boundary.target)) return;
			const base = { surfaceTarget: boundary.target, signal };
			if (key[0] === "home") return { ...base, surface: "home" };
			if (key[0] === "draft") return { ...base, surface: "draft", kind: key[1] };
			if (key[0] === "plugin-view") return { ...base, surface: "plugin-view", pluginId: key[1], viewId: key[2] };
			const session = latest.current.readSessionPanel?.();
			if (session?.surfaceTarget === boundary.target && session.sessionId === key[1]) return { ...base, surface: "session", sessionId: session.sessionId, kind: session.kind, sessionKindId: session.sessionKindId, view: session.view };
		};
		setCurrent({ viewKey, target: boundary.target });
		return () => lifetime.abort();
	}, [active, viewKey, layoutKey, bodyRef, frameRef, panelRef, controller]);
	const target = active && current?.viewKey === viewKey && findSurfaceBoundary(current.target) ? current.target : undefined;
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(target);
		if (!boundary || !manager || !panelAvailable) return;
		const stopPanels = restoreRegisteredSidePanels(boundary, manager);
		const stopWindows = uiStore && restoreRegisteredPageWindows(boundary, manager, uiStore);
		return () => { stopPanels(); stopWindows?.(); };
	}, [target, manager, uiStore, panelAvailable]);
	return target;
}

/** Floating page chrome shares only its own plugin surfaces' integer rank.
 * Callers render it after the body; newer pane pickers keep their higher rank. */
export function useSurfaceChromeStyle(target: PluginSurfaceTarget | undefined): CSSProperties | undefined {
	const controller = useInteractionLayers();
	const layers = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getServerSnapshot);
	const boundary = findSurfaceBoundary(target);
	let order = 0;
	for (const layer of layers) {
		const root = layer.rootRef.current;
		if (root?.hasAttribute("data-plugin-session-surface") && boundary?.stack?.contains(root)) order = Math.max(order, layer.order);
	}
	return order ? { zIndex: pageSurfaceRank(order) } : undefined;
}

/** Geometry and coverage for page views, without a separate stacking context.
 * Frames share the host main pane's isolated paint stratum with pane pickers;
 * global body dialogs remain above it even when a view opens asynchronously. */
export function SurfaceRegion({ target, children }: { target: PluginSurfaceTarget | undefined; children?: ReactNode }) {
	const controller = useInteractionLayers();
	const [stack, setStack] = useState<HTMLDivElement | null>(null);
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(target);
		if (!boundary || !stack) return;
		boundary.stack = stack;
		const retained = new Map<HTMLElement, { inert: string | null; hidden: string | null }>();
		const restore = (element: HTMLElement) => {
			const original = retained.get(element);
			if (!original) return;
			for (const [name, value] of [["inert", original.inert], ["aria-hidden", original.hidden]] as const) {
				if (value === null) element.removeAttribute(name); else element.setAttribute(name, value);
			}
			retained.delete(element);
		};
		const reconcile = () => {
			const views = controller.getSnapshot().filter(layer => layer.kind === "view" && !!layer.rootRef.current && stack.contains(layer.rootRef.current));
			// A side question opened from a surface sits over it without covering it.
			const cover = views.findLastIndex(layer => !layer.rootRef.current!.hasAttribute("data-plugin-floating-window"));
			const foreground = views[cover]?.rootRef.current;
			const covered = new Set<HTMLElement>();
			if (foreground) {
				for (const child of boundary.body.children) if (child !== stack && child instanceof HTMLElement) covered.add(child);
				for (const view of views.slice(0, cover)) if (view.rootRef.current) covered.add(view.rootRef.current);
			}
			for (const element of retained.keys()) if (!covered.has(element)) restore(element);
			for (const element of covered) {
				if (!retained.has(element)) retained.set(element, { inert: element.getAttribute("inert"), hidden: element.getAttribute("aria-hidden") });
				element.setAttribute("inert", "");
				element.setAttribute("aria-hidden", "true");
			}
		};
		const remember = (event: FocusEvent) => {
			const element = event.target;
			if (!(element instanceof HTMLElement)) return;
			const owner = controller.ownerOf(element)?.rootRef.current;
			boundary.remembered.set(owner && stack.contains(owner) ? owner : boundary.body, element);
		};
		boundary.body.addEventListener("focusin", remember);
		const focused = boundary.body.ownerDocument.activeElement;
		if (focused instanceof HTMLElement && boundary.body.contains(focused)) boundary.remembered.set(boundary.body, focused);
		const unsubscribe = controller.subscribe(reconcile);
		reconcile();
		return () => {
			unsubscribe();
			boundary.body.removeEventListener("focusin", remember);
			if (boundary.stack === stack) boundary.stack = null;
			for (const element of retained.keys()) restore(element);
		};
	}, [target, stack, controller]);
	return <div ref={setStack} data-session-surface-region="" className="pointer-events-none absolute inset-0">
		{children}
		<div data-session-surface-mounts="" style={{ display: "contents" }} />
	</div>;
}
