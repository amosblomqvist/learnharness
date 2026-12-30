"use client";

import { createContext, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import type { PluginSurfaceTarget } from "@/src/core";
import { Button } from "@/components/ui/button";
import { TopBar } from "./top-bar";
import { RightPanelTabs } from "./right-panel-tabs";
import { RightPanelTabDrag } from "./right-panel-tab-drag";
import { FloatingPinButton } from "./floating-window";
import { useInteractionLayers } from "./interaction-layers";
import { findCurrentSurfaceBoundary, findSurfaceBoundary } from "./plugin-surface-targets";
import { rootRem } from "./question-layout";
import { SIDEBAR_AUTOCLOSE, useSidebar } from "./sidebar";
import { NATIVE_SIDE_PANEL, NATIVE_SIDE_PANEL_IDENTITY, panelCapacity, panelChromeMinimum, panelColumnWidths, panelExpansionTarget, panelMinimums, panelMinimumFrame, panelWidth, rightPanelState, type RightPanelState } from "./right-panel-state";
import { rightPanelLayouts, type PanelIntent } from "./right-panel-layout";
const INITIAL: ReturnType<RightPanelState["getSnapshot"]> = { entries: [], columns: [], active: null, visible: false };
const NativePanelChrome = createContext(false);
export const useRightPanelChrome = () => useContext(NativePanelChrome);

export function RightPanelHideButton({ onHide }: { onHide(): void }) {
	return <Button type="button" size="icon" variant="ghost" className="shrink-0" aria-label="Hide right panel" title="Hide right panel" onClick={onHide}><PanelRightCloseIcon className="size-4" aria-hidden="true" /></Button>;
}

/** One main-chrome reveal button, present only while entries are hidden. */
export function RightPanelRevealButton({ target, floating = false }: { target: PluginSurfaceTarget | undefined; floating?: boolean }) {
	const state = findSurfaceBoundary(target)?.rightPanel;
	const button = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => { if (state && button.current) return state.bindRevealButton(button.current); }, [state]);
	return <Button ref={button} type="button" size="icon" variant="ghost" aria-label="Show right panel" title="Show right panel" data-right-panel-reveal=""
		hidden className={`lh-no-drag pointer-events-auto shrink-0 transition-colors ${floating ? "relative z-30 ml-auto bg-background lh-wco-reveal" : ""}`} onClick={() => state?.show()}><PanelRightOpenIcon className="size-4" aria-hidden="true" /></Button>;
}

const empty = () => INITIAL;
const subscribeEmpty = () => () => {};

/** Full-height companion, sibling of the entire main column. Native and plugin
 * mounts share geometry; hidden/inactive entries retain actual mounted DOM. */
export function RightPanelRegion({ regionRef: region, native, nativeThread, nativeRestored, nativeTarget, onNativeClose, onNativeFloat }: {
	regionRef: RefObject<HTMLElement | null>; native?: ReactNode;
	nativeThread?: { threadId: string; segmentId: string }; nativeRestored?: boolean; nativeTarget?: PluginSurfaceTarget;
	onNativeClose?: () => void; onNativeFloat?: () => void;
}) {
	const interaction = useInteractionLayers();
	const { requestedOpen: sidebarRequested } = useSidebar();
	const id = useId();
	const nativeRoot = useRef<HTMLDivElement>(null);
	const overlayProbe = useRef<HTMLDivElement>(null);
	const nativeClose = useRef(onNativeClose); nativeClose.current = onNativeClose;
	const nativeLayout = useRef({ nativeThread, nativeRestored }); nativeLayout.current = { nativeThread, nativeRestored };
	const attachedNative = useRef<string | undefined>(undefined);
	const [state, setState] = useState<RightPanelState>();
	const [geometry, setGeometry] = useState({ base: 352, first: 352, total: 0, chromeMinimum: 0 });
	const snapshot = useSyncExternalStore(state?.subscribe ?? subscribeEmpty, state?.getSnapshot ?? empty, empty);
	const hasNative = native !== undefined && native !== null && native !== false;
	useLayoutEffect(() => {
		if (!region.current) return;
		setState(rightPanelState(region.current, interaction));
	}, [interaction, region]);
	const open = snapshot.visible;
	const { columns } = snapshot;
	const wanted = columns.length ? columns.map(column => column.width ?? (column.id ? geometry.base : geometry.first)) : [snapshot.preferredWidth ?? geometry.first];
	const widths = geometry.total ? panelColumnWidths(wanted, geometry.total, geometry.chromeMinimum) : wanted;
	const sum = (items: readonly number[]) => items.reduce((all, item) => all + item, 0);
	useLayoutEffect(() => {
		const element = region.current;
		const body = element?.parentElement;
		if (!element || !body || !state) return;
		const desktop = navigator.userAgent.includes("Electron");
		let previousTotal = 0, previousChrome = 0;
		const measure = () => {
			const total = body.clientWidth;
			if (!(total > 0)) return;
			const rem = rootRem(element.ownerDocument);
			const chromeMinimum = panelChromeMinimum(overlayProbe.current?.getBoundingClientRect().width ?? 0, rem);
			if (previousTotal && (previousTotal !== total || previousChrome !== chromeMinimum)) state.finishMotion();
			previousTotal = total; previousChrome = chromeMinimum;
			const base = 22 * rem, first = rightPanelLayouts(element.ownerDocument).legacyWidth ?? base;
			state.setCapacity(panelCapacity(total, chromeMinimum));
			const minimumFrame = panelMinimumFrame(chromeMinimum);
			state.setNarrow(desktop && total < minimumFrame, () => {
				const outside = Math.max(0, window.innerWidth - body.clientWidth);
				window.lh?.expandWindow(panelExpansionTarget(minimumFrame, outside, sidebarRequested, 18 * rem, SIDEBAR_AUTOCLOSE));
			});
			setGeometry(old => old.total === total && old.base === base && old.first === first && old.chromeMinimum === chromeMinimum ? old : { total, base, first, chromeMinimum });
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
		const { nativeThread, nativeRestored } = nativeLayout.current;
		// The real session owns an exact boundary. A retained React tree cannot
		// re-add its old dock before the new boundary and restore decision.
		if (nativeThread && findSurfaceBoundary(nativeTarget)?.rightPanel !== state) return;
		const root = nativeRoot.current;
		const active = root.ownerDocument.activeElement;
		const entry = { id: NATIVE_SIDE_PANEL, title: "Side question", root, opener: !nativeRestored && active instanceof HTMLElement ? active : null, close: () => nativeClose.current?.() };
		if (nativeThread) {
			attachedNative.current = JSON.stringify(nativeThread);
			state.attachRemembered(entry, { id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread }, !nativeRestored);
		} else state.add(entry);
		return () => {
			attachedNative.current = undefined;
			state.remove(NATIVE_SIDE_PANEL, findCurrentSurfaceBoundary(root.ownerDocument)?.rightPanel === state);
		};
	}, [state, hasNative, nativeTarget]);
	// Switching a pinned conversation updates the exact identity data without
	// replacing its tab or changing the remembered tab order.
	useLayoutEffect(() => {
		if (!state || !nativeThread || nativeRestored || attachedNative.current === undefined || findSurfaceBoundary(nativeTarget)?.rightPanel !== state) return;
		const key = JSON.stringify(nativeThread);
		if (key === attachedNative.current) return;
		attachedNative.current = key;
		const intent: PanelIntent = { id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread };
		state.updateIntent(intent);
	}, [state, nativeThread, nativeRestored, nativeTarget]);
	/** How wide the panel right of a divider can get. The first divider is between
	 * the main column and the first panel, and the others between two panels. */
	const dividerRange = (index: number, from: readonly number[]): [number, number] => {
		if (from.length === 1) return [panelWidth(0, geometry.total, geometry.chromeMinimum), panelWidth(Infinity, geometry.total, geometry.chromeMinimum)];
		const minimums = panelMinimums(from.length, geometry.chromeMinimum), min = minimums[index]!;
		return [min, Math.max(min, index ? from[index]! + from[index - 1]! - minimums[index - 1]! : geometry.total - 320 - sum(from.slice(1)))];
	};
	const resize = (index: number, desired: number, commit = true, from: readonly number[] = widths) => {
		if (!state || !geometry.total || from.length !== columns.length) return;
		const [min, max] = dividerRange(index, from), width = Math.max(min, Math.min(desired, max));
		const next = [...from];
		next[index] = width;
		if (index) next[index - 1] = from[index - 1]! + from[index]! - width;
		// A drag against a temporary clamp must not replace the preferred width.
		if (next.every((item, at) => Math.abs(item - widths[at]!) < 0.5)) return;
		// While the panels don't get the widths they ask for, changing one
		// would change all, so what is shown becomes what they ask for.
		const squeezed = wanted.length > 1 && widths.some((item, at) => Math.abs(item - wanted[at]!) >= 0.5);
		state.finishMotion();
		state.setWidths(new Map(columns.flatMap((column, at) => squeezed || at === index || (index > 0 && at === index - 1) ? [[column.id, next[at]!] as const] : [])), commit);
	};
	const drag = useRef<{ pointer: number; index: number; x: number; widths: readonly number[]; lifetime: AbortSignal | undefined } | null>(null);
	const finishDrag = (pointer: number) => {
		const start = drag.current;
		if (start?.pointer !== pointer) return;
		drag.current = null;
		if (start.lifetime === state?.getPageLifetime() && !start.lifetime?.aborted) state?.flushWidth();
	};
	return <>
		{/* Keep the overlay probe in the frame rather than the hidden aside:
		    its CSS length must remain measurable during auto-suppression. */}
		<div ref={overlayProbe} data-right-panel-wco-probe="" aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 h-0" style={{ width: "var(--lh-wco-right, 0px)" }} />
		<aside ref={region} id={id} data-right-panel="" aria-label="Right panel" hidden={!open} inert={!open} aria-hidden={!open || undefined}
		className="lh-right-panel lh-no-drag relative flex min-h-0 min-w-0 shrink-0 flex-col items-end bg-background"
		style={{ "--lh-panel-width": geometry.total ? `${sum(widths)}px` : "22rem", maxWidth: "100%" } as React.CSSProperties}>
		{/* Each panel is a column: a frame behind it, its header, and its tabs'
		    content, which the state places. Lines between panels take the gaps. */}
		<div data-right-panel-inner="" className="relative grid h-full min-h-0 shrink-0 gap-x-px"
			style={{ width: "calc(var(--lh-panel-width) - 1px)", gridTemplateRows: "auto minmax(0, 1fr)",
				gridTemplateColumns: columns.length > 1 ? widths.map(width => `${width - 1}px`).join(" ") : "minmax(0, 1fr)" }}>
			{columns.map((column, index) => <div key={column.id} data-lh-panel="side" data-right-panel-in={column.id} className="pointer-events-none" style={{ gridColumn: index + 1, gridRow: "1 / 3" }} />)}
			{state && columns.map((column, index) => {
				const active = column.entries.find(entry => entry.id === column.active);
				return <div key={column.id} data-right-panel-header="" data-right-panel-in={column.id} data-right-panel-last={index === columns.length - 1 ? "" : undefined}
					className="min-w-0" style={{ gridColumn: index + 1, gridRow: 1 }}><TopBar sidebarToggle={false}>
					{index === 0 && <RightPanelHideButton onHide={state.hide} />}
					<RightPanelTabs state={state} column={column.id} entries={column.entries} active={column.active} />
					{active?.id === NATIVE_SIDE_PANEL && <FloatingPinButton unpin className="shrink-0" data-right-panel-native-pin="" label="Float side conversation" title="Unpin to float" onClick={() => onNativeFloat?.()} />}
					{active?.unpin && <FloatingPinButton unpin preserveFocus className="shrink-0" data-right-panel-unpin="" label={active.unpinLabel ?? `Unpin ${active.title}`} title={active.unpinLabel ?? "Unpin"} onClick={active.unpin} />}
				</TopBar></div>;
			})}
			{hasNative && <div ref={nativeRoot} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none" data-right-panel-entry=""><NativePanelChrome.Provider value>{native}</NativePanelChrome.Provider></div>}
			<div data-right-panel-mounts="" style={{ display: "contents" }} />
		</div>
		{/* Last in DOM: the resize hitboxes carve out even the native drag band. */}
		{widths.map((width, index) => {
			const [min, max] = dividerRange(index, widths);
			return <div key={columns[index]?.id ?? 0} role="separator" aria-label={index ? "Resize panels" : "Resize right panel"} aria-orientation="vertical" tabIndex={0} data-right-panel-in={columns[index]?.id}
				aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(width)}
				className={`lh-no-drag absolute inset-y-0 z-20 w-2 touch-none cursor-col-resize hover:bg-primary/25 focus-visible:bg-primary/25 focus-visible:outline-none ${index ? "before:absolute before:inset-y-0 before:left-1 before:w-px before:bg-border" : ""}`}
				style={{ left: sum(widths.slice(0, index)) - 4 }}
				onPointerDown={event => {
					if (event.button !== 0) return;
					event.preventDefault(); drag.current = { pointer: event.pointerId, index, x: event.clientX, widths, lifetime: state?.getPageLifetime() };
					event.currentTarget.setPointerCapture(event.pointerId);
				}}
				onPointerMove={event => {
					const start = drag.current;
					if (start?.pointer === event.pointerId && start.lifetime === state?.getPageLifetime() && !start.lifetime?.aborted) resize(start.index, start.widths[start.index]! + start.x - event.clientX, false, start.widths);
				}}
				onLostPointerCapture={event => finishDrag(event.pointerId)} onPointerCancel={event => finishDrag(event.pointerId)} onPointerUp={event => finishDrag(event.pointerId)}
				onKeyDown={event => {
					if (event.altKey || event.ctrlKey || event.metaKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
					event.preventDefault(); event.stopPropagation(); resize(index, width + (event.key === "ArrowLeft" ? 16 : -16));
				}} />;
		})}
		{state && <RightPanelTabDrag region={region} state={state} />}
	</aside></>;
}
