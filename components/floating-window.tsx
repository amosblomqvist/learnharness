"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { GripVertical, Pin, PinOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";
import { HostCloseButton } from "./host-close-button";
import { fitFloatingFrame, resizeFloatingFrame, type FloatingFrame, type FloatingPlacement, type FloatingResizeEdge, type FloatingViewport } from "./floating-window-geometry";

function windowControlsOverlay(win: Window) {
	return (win.navigator as Navigator & { windowControlsOverlay?: EventTarget & { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay;
}

export function floatingViewport(win: Window, avoidWindowControls: boolean): FloatingViewport {
	const viewport: FloatingViewport = { width: win.innerWidth, height: win.innerHeight };
	const root = win.document.documentElement;
	if (root.classList.contains("lh-electron") && root.dataset.lhPlatform === "darwin") {
		const css = win.getComputedStyle(root);
		const zoom = Number.parseFloat(css.getPropertyValue("--lh-zoom")) || 1;
		const width = Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-width")) / zoom;
		const height = Number.parseFloat(css.getPropertyValue("--lh-traffic-lights-height")) / zoom;
		if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) viewport.trafficLights = { width, height };
	}
	if (avoidWindowControls && root.classList.contains("lh-electron")) {
		const overlay = windowControlsOverlay(win);
		const area = overlay?.visible ? overlay.getTitlebarAreaRect() : undefined;
		if (area && area.height > 0 && area.right < viewport.width) viewport.windowControls = { width: viewport.width - area.right, height: area.bottom };
	}
	return viewport;
}

const RESIZE_HANDLES: { edge: FloatingResizeEdge; className: string }[] = [
	{ edge: "n", className: "inset-x-1.5 -top-1.5 h-2 cursor-ns-resize" },
	{ edge: "s", className: "inset-x-1.5 -bottom-1.5 h-2 cursor-ns-resize" },
	{ edge: "w", className: "inset-y-1.5 -left-1.5 w-2 cursor-ew-resize" },
	{ edge: "e", className: "inset-y-1.5 -right-1.5 w-2 cursor-ew-resize" },
	{ edge: "nw", className: "-left-1.5 -top-1.5 size-3 cursor-nwse-resize" },
	{ edge: "ne", className: "-right-1.5 -top-1.5 size-3 cursor-nesw-resize" },
	{ edge: "sw", className: "-bottom-1.5 -left-1.5 size-3 cursor-nesw-resize" },
	{ edge: "se", className: "-bottom-1.5 -right-1.5 size-3 cursor-nwse-resize" },
];

type StartDrag = (event: ReactPointerEvent<HTMLElement>) => void;
type PlaceWindow = (box: HTMLElement, viewport: FloatingViewport) => FloatingPlacement;

/** A painted floating frame; placement and the lifetime of its contents are
 * supplied by its caller. The chrome never takes focus on drag or resize. */
export function FloatingWindow({ boxRef, title, place, observeAnchor, onPlaced, initialFrame, onFrameCommit, testId, resizeTestPrefix,
	zIndex, className, avoidWindowControls = false, docked = false, children }: {
	boxRef: RefObject<HTMLDivElement | null>;
	title: string;
	place: PlaceWindow;
	observeAnchor?: (box: HTMLElement) => { area?: Element | null; dock?: Element | null };
	avoidWindowControls?: boolean;
	docked?: boolean;
	onPlaced?: () => void;
	initialFrame?: FloatingFrame;
	onFrameCommit?: (frame: FloatingFrame) => void;
	testId?: string;
	resizeTestPrefix?: string;
	zIndex: number;
	className?: string;
	children(startDrag: StartDrag): ReactNode;
}) {
	const [placement, setPlacement] = useState<FloatingPlacement | null>(null);
	const placementRef = useRef(placement); placementRef.current = placement;
	const [frame, setFrame] = useState<FloatingFrame | null>(initialFrame ?? null);
	const frameRef = useRef(frame); frameRef.current = frame;
	const placedCallback = useRef(onPlaced); placedCallback.current = onPlaced;
	const followAnchor = !!observeAnchor && frame === null && !docked;
	const measurePlacement = useCallback((box: HTMLElement, viewport: FloatingViewport) => {
		const next = place(box, viewport);
		const previous = placementRef.current;
		const { left, width, top, bottom, height } = next.style;
		if (previous && previous.maxHeight === next.maxHeight && previous.style.left === left && previous.style.width === width
			&& previous.style.top === top && previous.style.bottom === bottom && previous.style.height === height) return;
		placementRef.current = next;
		setPlacement(next);
	}, [place]);
	// A parent commit can move a visible anchor without any resize or scroll event.
	useLayoutEffect(() => {
		const box = boxRef.current, win = box?.ownerDocument.defaultView;
		if (followAnchor && box && win) measurePlacement(box, floatingViewport(win, avoidWindowControls));
	});
	useLayoutEffect(() => {
		const box = boxRef.current;
		const win = box?.ownerDocument.defaultView;
		if (!box || !win || docked) return;
		let raf = 0;
		const fit = () => {
			const viewport = floatingViewport(win, avoidWindowControls);
			const frame = frameRef.current;
			if (frame) {
				const next = fitFloatingFrame(frame, viewport);
				if (next.x !== frame.x || next.y !== frame.y || next.width !== frame.width || next.height !== frame.height) setFrame(next);
			} else measurePlacement(box, viewport);
		};
		const rePlace = () => { win.cancelAnimationFrame(raf); raf = win.requestAnimationFrame(fit); };
		if (!observeAnchor || frameRef.current) fit();
		const observer = followAnchor ? new MutationObserver(rePlace) : undefined;
		observer?.observe(box, { childList: true, subtree: true, characterData: true });
		const chromeObserver = new MutationObserver(rePlace);
		chromeObserver.observe(box.ownerDocument.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-lh-platform"] });
		const { area, dock } = (followAnchor && observeAnchor?.(box)) || {};
		const layoutObserver = followAnchor && typeof ResizeObserver !== "undefined" ? new ResizeObserver(rePlace) : undefined;
		if (area && area !== box) layoutObserver?.observe(area);
		if (dock) {
			layoutObserver?.observe(dock, { box: "border-box" });
			// The active dock variant can change without resizing its shell.
			observer?.observe(dock, { childList: true });
		}
		if (followAnchor) win.addEventListener("scroll", rePlace, true);
		win.addEventListener("resize", rePlace);
		const overlay = avoidWindowControls ? windowControlsOverlay(win) : undefined;
		overlay?.addEventListener("geometrychange", rePlace);
		return () => {
			overlay?.removeEventListener("geometrychange", rePlace);
			win.cancelAnimationFrame(raf); observer?.disconnect(); chromeObserver.disconnect(); layoutObserver?.disconnect();
			if (followAnchor) win.removeEventListener("scroll", rePlace, true);
			win.removeEventListener("resize", rePlace);
		};
	}, [avoidWindowControls, boxRef, docked, followAnchor, measurePlacement, observeAnchor]);
	const placed = !docked && (placement !== null || frame !== null);
	useEffect(() => { if (placed) placedCallback.current?.(); }, [placed]);

	const dragCleanup = useRef<() => void>(undefined);
	useLayoutEffect(() => () => dragCleanup.current?.(), [docked]);
	const track = (event: ReactPointerEvent<HTMLElement>, onMove: (event: PointerEvent) => void, commit: () => void) => {
		if (event.isPrimary === false) return;
		dragCleanup.current?.();
		const handle = event.currentTarget, pointer = event.pointerId, win = handle.ownerDocument.defaultView;
		try {
			handle.setPointerCapture?.(pointer);
		} catch {
			/* pointer capture unavailable */
		}
		let cleaned = false;
		const cleanup = (releaseCapture = true) => {
			if (cleaned) return;
			cleaned = true;
			handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", end);
			handle.removeEventListener("pointercancel", end); handle.removeEventListener("lostpointercapture", end);
			win?.removeEventListener("blur", end);
			if (releaseCapture) {
				try {
					if (typeof handle.hasPointerCapture !== "function" || handle.hasPointerCapture(pointer)) {
						handle.releasePointerCapture?.(pointer);
					}
				} catch {
					/* pointer capture already released */
				}
			}
			if (dragCleanup.current === cleanup) dragCleanup.current = undefined;
		};
		const move = (moveEvent: PointerEvent) => { if (moveEvent.pointerId === pointer) onMove(moveEvent); };
		const end = (endEvent: Event) => {
			const endPointerId = (endEvent as Partial<PointerEvent>).pointerId;
			if (typeof endPointerId === "number" && endPointerId !== pointer) return;
			cleanup(endEvent.type !== "lostpointercapture");
			commit();
		};
		dragCleanup.current = cleanup;
		handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", end);
		handle.addEventListener("pointercancel", end); handle.addEventListener("lostpointercapture", end);
		win?.addEventListener("blur", end);
	};
	const start = (event: ReactPointerEvent<HTMLElement>, edge?: FloatingResizeEdge) => {
		const box = boxRef.current, win = box?.ownerDocument.defaultView;
		if (event.isPrimary === false || event.button !== 0 || !box || !win || (!edge && (event.target as Element).closest("button"))) return;
		event.preventDefault();
		const rect = box.getBoundingClientRect();
		const current = frameRef.current ?? { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
		const origin = { x: event.clientX, y: event.clientY };
		let changed: FloatingFrame | undefined;
		setFrame(current);
		track(event, move => {
			const travel = { x: move.clientX - origin.x, y: move.clientY - origin.y };
			const viewport = floatingViewport(win, avoidWindowControls);
			changed = edge ? resizeFloatingFrame(current, edge, travel, viewport)
				: fitFloatingFrame({ ...current, x: current.x + travel.x, y: current.y + travel.y }, viewport);
			setFrame(changed);
		}, () => { if (changed) onFrameCommit?.(changed); });
	};
	const style: React.CSSProperties = frame ? { left: frame.x, top: frame.y, width: frame.width, height: frame.height }
		: placement ? { ...placement.style, maxHeight: placement.maxHeight } : { left: 0, top: 0, visibility: "hidden" };
	return <div ref={boxRef} role={docked ? "region" : "dialog"} aria-label={title} data-testid={testId} tabIndex={-1} data-lh-floating-window={docked ? undefined : ""}
		style={docked ? undefined : { position: "fixed", zIndex, ...style }} className={cn("lh-no-drag flex min-h-0 flex-col outline-none",
			docked ? "relative flex-1 overflow-hidden" : "overflow-visible rounded-xl border bg-background/50 p-3 text-sm shadow-xl backdrop-blur-[18px]", className)}>
		{children(start)}
		{!docked && RESIZE_HANDLES.map(({ edge, className }) => <div key={edge} aria-hidden="true" data-floating-resize={edge}
			data-testid={resizeTestPrefix && (edge === "s" ? resizeTestPrefix : `${resizeTestPrefix}-${edge}`)} className={`absolute touch-none ${className}`}
			onPointerDown={event => start(event, edge)} />)}
	</div>;
}

export function FloatingPinButton({ onClick, unpin = false, preserveFocus = false, label, title, className, unavailable = false, ...props }: {
	onClick(): void; unpin?: boolean; preserveFocus?: boolean; label: string; title: string; className?: string; unavailable?: boolean;
	"data-right-panel-native-pin"?: "";
	"data-right-panel-unpin"?: "";
	"data-page-surface-corner-pin"?: "";
	"data-page-widget-pin"?: "";
}) {
	return <Button {...props} type="button" size="icon-xs" variant="ghost" className={cn(className, unavailable && "opacity-40")}
		aria-label={label} title={title} aria-disabled={unavailable || undefined}
		onPointerDown={preserveFocus ? event => { if (event.button === 0) event.preventDefault(); } : undefined}
		onClick={unavailable ? undefined : onClick}>
		{unpin ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
	</Button>;
}

export function FloatingWindowHeader({ title, startDrag, icon, actions, close, closeLabel, testId }: {
	title: string; startDrag?: StartDrag; icon?: ReactNode; actions?: ReactNode; close(): void; closeLabel: string; testId?: string;
}) {
	return <div className={cn("flex shrink-0 items-center gap-1.5", startDrag && "cursor-grab touch-none select-none active:cursor-grabbing")}
		data-testid={testId} onPointerDown={startDrag}>
		{startDrag && <GripVertical aria-hidden="true" className="-ml-1 size-3.5 text-muted-foreground" />}
		{icon}
		<span className="min-w-0 flex-1 truncate font-ui text-xs text-muted-foreground">{title}</span>
		{actions}
		<HostCloseButton data-floating-window-close="" aria-label={closeLabel} title="Close" onClick={close} />
	</div>;
}
