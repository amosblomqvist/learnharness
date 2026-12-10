"use client";

import { createContext, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { PanelRightCloseIcon, PanelRightOpenIcon, X } from "lucide-react";
import type { PluginSurfaceTarget } from "@/src/core";
import { Button } from "@/components/ui/button";
import { TopBar } from "./top-bar";
import { useInteractionLayers } from "./interaction-layers";
import { findCurrentSurfaceBoundary, findSurfaceBoundary } from "./plugin-surface-targets";
import { rootRem } from "./question-layout";
import { SIDEBAR_AUTOCLOSE, useSidebar } from "./sidebar";
import { NATIVE_SIDE_PANEL, panelChromeMinimum, panelMinimumFrame, panelWidth, rightPanelState, type RightPanelState } from "./right-panel-state";

const WIDTH_KEY = "lh:right-panel-width";
const desiredByDocument = new WeakMap<Document, number>();
const INITIAL = { entries: [], active: null, visible: false } as const;
const NativePanelChrome = createContext<{ multiple: boolean; hide(): void } | null>(null);
export const useRightPanelChrome = () => useContext(NativePanelChrome);

export function RightPanelHideButton({ onHide }: { onHide(): void }) {
	return <Button type="button" size="icon-xs" variant="ghost" aria-label="Hide right panel" title="Hide right panel" onClick={onHide}><PanelRightCloseIcon aria-hidden="true" /></Button>;
}

/** One main-chrome reveal button, present only while entries are hidden. */
export function RightPanelRevealButton({ target, floating = false }: { target: PluginSurfaceTarget | undefined; floating?: boolean }) {
	const state = findSurfaceBoundary(target)?.rightPanel;
	const button = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => { if (state && button.current) return state.bindRevealButton(button.current); }, [state]);
	return <Button ref={button} type="button" size="icon" variant="ghost" aria-label="Show right panel" title="Show right panel" data-right-panel-reveal=""
		hidden style={{ display: "none" }} className={`lh-no-drag pointer-events-auto shrink-0 transition-colors ${floating ? "relative z-30 ml-auto bg-background lh-wco-reveal" : ""}`} onClick={() => state?.show()}><PanelRightOpenIcon className="size-4" aria-hidden="true" /></Button>;
}

function closeLabel(entry: { id: string; title: string }) { return entry.id === NATIVE_SIDE_PANEL ? "Close side conversation" : `Close ${entry.title}`; }
const empty = () => INITIAL;
const subscribeEmpty = () => () => {};

function desiredWidth(element: HTMLElement) {
	const remembered = desiredByDocument.get(element.ownerDocument);
	if (remembered !== undefined) return remembered;
	try {
		const width = Number(element.ownerDocument.defaultView?.localStorage.getItem(WIDTH_KEY));
		if (Number.isFinite(width) && width > 0) { desiredByDocument.set(element.ownerDocument, width); return width; }
	} catch { /* Storage is optional layout memory. */ }
	return 22 * (parseFloat(getComputedStyle(element.ownerDocument.documentElement).fontSize) || 16);
}

/** Full-height companion, sibling of the entire main column. Native and plugin
 * mounts share geometry; hidden/inactive entries retain actual mounted DOM. */
export function RightPanelRegion({ regionRef: region, native, onNativeClose }: { regionRef: RefObject<HTMLElement | null>; native?: ReactNode; onNativeClose?: () => void }) {
	const interaction = useInteractionLayers();
	const { requestedOpen: sidebarRequested } = useSidebar();
	const id = useId();
	const nativeRoot = useRef<HTMLDivElement>(null);
	const overlayProbe = useRef<HTMLDivElement>(null);
	const nativeClose = useRef(onNativeClose); nativeClose.current = onNativeClose;
	const [state, setState] = useState<RightPanelState>();
	const [geometry, setGeometry] = useState({ width: 352, total: 0, chromeMinimum: 0 });
	const snapshot = useSyncExternalStore(state?.subscribe ?? subscribeEmpty, state?.getSnapshot ?? empty, empty);
	const hasNative = native !== undefined && native !== null && native !== false;
	useLayoutEffect(() => {
		if (!region.current) return;
		setState(rightPanelState(region.current, interaction));
	}, [interaction, region]);
	const open = snapshot.visible;
	const multiple = snapshot.entries.length > 1;
	const active = snapshot.entries.find(entry => entry.id === snapshot.active);
	useLayoutEffect(() => {
		const element = region.current;
		const body = element?.parentElement;
		if (!element || !body || !state) return;
		const desktop = navigator.userAgent.includes("Electron");
		const measure = () => {
			const total = body.clientWidth;
			if (!(total > 0)) return;
			const rem = rootRem(element.ownerDocument);
			const chromeMinimum = panelChromeMinimum(overlayProbe.current?.getBoundingClientRect().width ?? 0, rem);
			const width = panelWidth(desiredWidth(element), total, chromeMinimum);
			const minimumFrame = panelMinimumFrame(chromeMinimum);
			state.setNarrow(desktop && total < minimumFrame, () => {
				const outside = Math.max(0, window.innerWidth - body.clientWidth);
				let target = minimumFrame + outside;
				// A suppressed sidebar can return at the wider viewport. Reserve
				// its full rail if the expansion crosses that threshold.
				// Native ceil at the lowest supported zoom (.75) may add up to
				// two more CSS pixels; conservatively include the returning rail.
				if (sidebarRequested && Math.ceil(target) + 2 >= SIDEBAR_AUTOCLOSE) target = minimumFrame + Math.max(outside, 18 * rem);
				window.lh?.expandWindow(Math.ceil(target));
			});
			setGeometry(old => old.total === total && old.width === width && old.chromeMinimum === chromeMinimum ? old : { total, width, chromeMinimum });
		};
		measure();
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		observer?.observe(body);
		if (overlayProbe.current) observer?.observe(overlayProbe.current);
		// The probe tracks the renderer's env(titlebar-area-*) value even
		// when only the native overlay rectangle (not the frame) changes.
		window.addEventListener("resize", measure);
		const offZoom = window.lh?.onZoom?.(measure);
		return () => { observer?.disconnect(); offZoom?.(); window.removeEventListener("resize", measure); };
	}, [state, sidebarRequested]);
	useLayoutEffect(() => {
		if (!state || !hasNative || !nativeRoot.current) return;
		const root = nativeRoot.current;
		const active = root.ownerDocument.activeElement;
		state.add({ id: NATIVE_SIDE_PANEL, title: "Side question", root, opener: active instanceof HTMLElement ? active : null, close: () => nativeClose.current?.() });
		return () => state.remove(NATIVE_SIDE_PANEL, findCurrentSurfaceBoundary(root.ownerDocument)?.rightPanel === state);
	}, [state, hasNative]);
	const resize = (desired: number) => {
		const root = region.current;
		const total = root?.parentElement?.clientWidth ?? 0;
		if (!root || !total) return;
		const chromeMinimum = panelChromeMinimum(overlayProbe.current?.getBoundingClientRect().width ?? 0, rootRem(root.ownerDocument));
		const width = panelWidth(desired, total, chromeMinimum);
		// A drag against a temporary clamp must not replace the preferred width.
		if (Math.abs(width - panelWidth(desiredWidth(root), total, chromeMinimum)) < 0.5) return;
		desiredByDocument.set(root.ownerDocument, width);
		try { root.ownerDocument.defaultView?.localStorage.setItem(WIDTH_KEY, String(width)); } catch { /* optional memory */ }
		setGeometry({ total, width, chromeMinimum });
	};
	const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
	return <>
		{/* Keep the overlay probe in the frame rather than the hidden aside:
		    its CSS length must remain measurable during auto-suppression. */}
		<div ref={overlayProbe} data-right-panel-wco-probe="" aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 h-0" style={{ width: "var(--lh-wco-right, 0px)" }} />
		<aside ref={region} id={id} data-right-panel="" aria-label="Right panel" hidden={!open} inert={!open} aria-hidden={!open || undefined}
		className="lh-no-drag relative flex min-h-0 min-w-0 shrink-0 flex-col border-l border-border bg-background"
		style={{ display: open ? undefined : "none", width: geometry.total ? geometry.width : "22rem", maxWidth: "100%" }}>
		{multiple && <div data-right-panel-header="" className="shrink-0"><TopBar sidebarToggle={false}>
			<div role="tablist" aria-label="Right panel tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
				{snapshot.entries.map((entry, index) => <div key={entry.id} role="presentation" className={`group flex max-w-[14rem] shrink-0 items-center rounded ${snapshot.active === entry.id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent"}`}>
					<button id={`${id}-tab-${entry.id}`} role="tab" aria-selected={snapshot.active === entry.id} aria-controls={entry.root.id}
						data-right-panel-tab={entry.id} tabIndex={snapshot.active === entry.id ? 0 : -1}
						className="min-w-0 truncate px-2 py-1 text-xs" type="button" title={entry.title} onClick={() => state?.select(entry.id)} onKeyDown={event => {
							const count = snapshot.entries.length;
							const next = event.key === "ArrowLeft" ? (index + count - 1) % count : event.key === "ArrowRight" ? (index + 1) % count : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1;
							if (next < 0) return;
							event.preventDefault(); event.stopPropagation();
							const selected = snapshot.entries[next]!;
							state?.select(selected.id);
							event.currentTarget.ownerDocument.getElementById(`${id}-tab-${selected.id}`)?.focus();
						}}>{entry.title}</button>
					<Button type="button" size="icon-xs" variant="ghost" aria-label={closeLabel(entry)} title="Close" data-right-panel-tab-close={entry.id}
						className={snapshot.active === entry.id ? "shrink-0" : "shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"} onClick={entry.close}><X aria-hidden="true" /></Button>
				</div>)}
			</div>
			<RightPanelHideButton onHide={() => state?.hide()} />
		</TopBar></div>}
		{!multiple && active && active.id !== NATIVE_SIDE_PANEL && <div data-right-panel-utility="" className="absolute top-2 z-10 flex items-center gap-1" style={{ right: "calc(1.25rem + var(--lh-wco-right, 0px))" }}>
			<RightPanelHideButton onHide={() => state?.hide()} />
			<Button type="button" size="icon-xs" variant="ghost" aria-label={closeLabel(active)} title="Close" onClick={active.close}><X aria-hidden="true" /></Button>
		</div>}
		{hasNative && <div ref={nativeRoot} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none" data-right-panel-entry=""><NativePanelChrome.Provider value={{ multiple, hide: () => state?.hide() }}>{native}</NativePanelChrome.Provider></div>}
		<div data-right-panel-mounts="" style={{ display: "contents" }} />
		{/* Last in DOM: the resize hitbox carves out even the native drag band. */}
		<div role="separator" aria-label="Resize right panel" aria-orientation="vertical" tabIndex={0}
			aria-valuemin={Math.round(panelWidth(0, geometry.total, geometry.chromeMinimum))} aria-valuemax={Math.round(panelWidth(Infinity, geometry.total, geometry.chromeMinimum))} aria-valuenow={Math.round(geometry.width)}
			className="lh-no-drag absolute inset-y-0 -left-1 z-20 w-2 touch-none cursor-col-resize hover:bg-primary/25 focus-visible:bg-primary/25 focus-visible:outline-none"
			onPointerDown={event => {
				if (event.button !== 0) return;
				event.preventDefault(); drag.current = { pointer: event.pointerId, x: event.clientX, width: region.current!.getBoundingClientRect().width };
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerMove={event => { const start = drag.current; if (start?.pointer === event.pointerId) resize(start.width + start.x - event.clientX); }}
			onLostPointerCapture={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onPointerUp={() => { drag.current = null; }}
			onKeyDown={event => {
				if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
				event.preventDefault(); event.stopPropagation(); resize(geometry.width + (event.key === "ArrowLeft" ? 16 : -16));
			}} />
	</aside></>;
}
