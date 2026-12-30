"use client";

import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type PointerEvent as ReactPointerEvent,
	type RefObject,
} from "react";
import { cn } from "@/lib/utils";
import { DOCK_HEIGHT_REGION, minContentHeight, naturalRegionHeight, regionChrome } from "./dock-height";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Manual height override for bottom-docked multiline PathInput surfaces
 * (PracticeDock, QuestionDock, Composer):
 * - `floor`: content fits at `height`; the box stays at least `height` tall
 *   (so edits or deletions never collapse a user's manual expansion) while
 *   still auto-expanding if later content grows past it up to the auto cap.
 * - `fixed`: content still overflows `height` (user shrank a long answer or
 *   expanded an overflowing one past the auto cap); keep the chosen viewport
 *   height until resized again, reset, submitted, or switched to a new item.
 */
export type ManualDockInputHeight = { mode: "floor" | "fixed"; height: number };

export const DOCK_INPUT_KEYBOARD_STEP_PX = 24;
// Grow up to half the viewport on desktop while leaving room for the card's
// Problem/Question region, submit row, and outer dock chrome on shorter windows.
export const DOCK_CARD_AUTO_MAX_CSS = "clamp(10rem, calc(100dvh - 23rem), 50dvh)";
// Composer has no question/problem header above it, so shorter windows can give
// more vertical room to the message input.
export const COMPOSER_AUTO_MAX_CSS = "clamp(10rem, calc(100dvh - 14rem), 50dvh)";
export const DOCK_INPUT_MANUAL_MAX_CSS = "75dvh";

export function resolveManualDockInputHeight(
	targetHeight: number,
	contentHeight: number,
	minHeight: number,
): ManualDockInputHeight | null {
	const floor = Math.max(0, Math.round(minHeight));
	const height = Math.max(floor, Math.round(targetHeight));
	if (height <= floor && contentHeight <= floor + 1) return null;
	return { mode: contentHeight > height + 1 ? "fixed" : "floor", height };
}

export function dockInputResizeStyle(
	manual: ManualDockInputHeight | null,
	{ minHeightRem, autoMaxCss }: { minHeightRem: number; autoMaxCss: string },
): CSSProperties {
	if (!manual) return { maxHeight: autoMaxCss };
	const clamped = `clamp(${minHeightRem}rem, ${manual.height}px, ${DOCK_INPUT_MANUAL_MAX_CSS})`;
	if (manual.mode === "fixed") return { height: clamped, maxHeight: clamped };
	return {
		minHeight: clamped,
		maxHeight: `max(${autoMaxCss}, ${clamped})`,
	};
}

function baseMinHeightPx(input: HTMLElement, minHeightRem: number): number {
	const win = input.ownerDocument.defaultView;
	const rootFont = win?.getComputedStyle ? Number.parseFloat(win.getComputedStyle(input.ownerDocument.documentElement).fontSize) : NaN;
	const rem = Number.isFinite(rootFont) && rootFont > 0 ? rootFont : 16;
	return Math.round(rem * minHeightRem);
}

/** Measure true natural content height without losing scroll position or leaving
 * temporary inline styles behind (mirrors `naturalDockHeight` in dock-morph). */
function naturalInputHeight(input: HTMLElement): number {
	const prevHeight = input.style.height;
	const prevMin = input.style.minHeight;
	const prevMax = input.style.maxHeight;
	const prevScrollTop = input.scrollTop;
	try {
		input.style.height = "auto";
		input.style.minHeight = "0px";
		input.style.maxHeight = "none";
		return input.scrollHeight;
	} finally {
		input.style.height = prevHeight;
		input.style.minHeight = prevMin;
		input.style.maxHeight = prevMax;
		input.scrollTop = prevScrollTop;
	}
}

/** Ceiling for manual vertical resizing: up to 75% of the viewport, further
 * constrained to the dock viewport budget (when inside an active question or
 * practice card) so the question/problem region keeps at least its 3-line
 * scrollable minimum and the submit row stays visible. */
export function measureMaxDockInputHeight(root: HTMLElement | null, input: HTMLElement | null, minHeight: number): number {
	const win = input?.ownerDocument.defaultView;
	const innerHeight = win?.innerHeight || 800;
	const viewportCap = Math.floor(innerHeight * 0.75);
	const viewportFallback = Math.max(minHeight, Math.min(viewportCap, Math.floor(innerHeight - 180)));
	if (!root || !input) return viewportFallback;
	const viewport = root.closest<HTMLElement>("[data-dock-viewport]");
	if (!viewport) return viewportFallback;
	const viewportMax = Number.parseFloat(viewport.style.maxHeight);
	if (!Number.isFinite(viewportMax) || viewportMax <= 0) return viewportFallback;
	const body = viewport.firstElementChild as HTMLElement | null;
	const bodyHeight = (body ?? root).getBoundingClientRect().height;
	const inputHeight = input.getBoundingClientRect().height;
	const region = root.querySelector<HTMLElement>(DOCK_HEIGHT_REGION);
	let regionCurrent = 0;
	let regionMin = 0;
	if (region) {
		regionCurrent = region.getBoundingClientRect().height;
		const measuredNatural = naturalRegionHeight(region, regionCurrent);
		const regionNatural = Number.isFinite(measuredNatural) ? measuredNatural : regionCurrent;
		const minVisible = typeof getComputedStyle === "function" ? regionChrome(region) + minContentHeight(region) : 0;
		regionMin = Math.min(regionNatural, Number.isFinite(minVisible) ? minVisible : 0);
	}
	const fixedOther = Math.max(bodyHeight - inputHeight - regionCurrent, 0) + regionMin;
	// Stay 1px inside the viewport budget so dragging to the ceiling keeps the
	// scrollable region's cap instead of flipping whole-dock scroll.
	const dockMax = Math.floor(viewportMax - fixedOther - 1);
	return Math.max(minHeight, Math.min(dockMax, viewportCap));
}

export interface DockInputResizeHandleProps {
	label: string;
	testId: string;
	/** "border": centered on a bordered inner box's top edge (-top-1.5, h-3).
	 *  "inset": flush inside an overflow-hidden outer shell (top-0, h-2.5). */
	placement?: "border" | "inset";
	resizing: boolean;
	bounds: { min: number; max: number; now: number };
	onMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
	onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
	onDoubleClick: () => void;
	onFocus: () => void;
	onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

export function DockInputResizeHandle({
	label,
	testId,
	placement = "border",
	resizing,
	bounds,
	onMouseDown,
	onPointerDown,
	onDoubleClick,
	onFocus,
	onKeyDown,
}: DockInputResizeHandleProps) {
	return (
		<div
			role="separator"
			aria-orientation="horizontal"
			aria-label={label}
			aria-valuemin={bounds.min}
			aria-valuemax={bounds.max}
			aria-valuenow={bounds.now}
			tabIndex={0}
			data-testid={testId}
			title="Drag to resize · Double-click to reset"
			onMouseDown={onMouseDown}
			onPointerDown={onPointerDown}
			onDoubleClick={onDoubleClick}
			onFocus={onFocus}
			onKeyDown={onKeyDown}
			className={cn(
				"lh-no-drag group/resize absolute inset-x-3 z-10 flex cursor-ns-resize touch-none justify-center rounded-full select-none focus-visible:outline-none",
				placement === "inset" ? "top-0 h-2.5 items-start pt-[2px]" : "-top-1.5 h-3 items-center",
			)}
		>
			<span
				aria-hidden="true"
				className={cn(
					"h-[3px] w-9 rounded-full transition-colors",
					resizing
						? "bg-primary/80"
						: "bg-border/90 group-hover/resize:bg-muted-foreground/80 group-focus-visible/resize:bg-primary/80 group-focus-visible/resize:ring-1 group-focus-visible/resize:ring-ring",
				)}
			/>
		</div>
	);
}

export function useDockInputResize({
	rootRef,
	inputRef,
	resetKey,
	minHeightRem,
	autoMaxCss,
	active = true,
}: {
	rootRef: RefObject<HTMLElement | null>;
	inputRef: RefObject<HTMLDivElement | null>;
	resetKey: string;
	minHeightRem: number;
	autoMaxCss: string;
	active?: boolean;
}) {
	const defaultMin = Math.round(minHeightRem * 16);
	const [manualState, setManualState] = useState<{ key: string; value: ManualDockInputHeight | null }>({ key: resetKey, value: null });
	const manualHeight = manualState.key === resetKey ? manualState.value : null;
	const manualRef = useRef(manualHeight);
	manualRef.current = manualHeight;
	const revisionRef = useRef(0);

	const commit = useCallback((value: ManualDockInputHeight | null) => {
		manualRef.current = value;
		revisionRef.current++;
		setManualState({ key: resetKey, value });
	}, [resetKey]);

	const [resizing, setResizing] = useState(false);
	const [bounds, setBounds] = useState({ min: defaultMin, max: 600, now: defaultMin });
	const dragCleanup = useRef<(() => void) | undefined>(undefined);

	useIsoLayoutEffect(() => {
		if (!active) setResizing(false);
		return () => { dragCleanup.current?.(); };
	}, [active, resetKey]);

	const syncBounds = useCallback(() => {
		const input = inputRef.current;
		if (!input) return;
		const minHeight = baseMinHeightPx(input, minHeightRem);
		const maxHeight = measureMaxDockInputHeight(rootRef.current, input, minHeight);
		const now = Math.max(minHeight, Math.min(maxHeight, Math.round(input.getBoundingClientRect().height)));
		setBounds({ min: minHeight, max: maxHeight, now });
	}, [inputRef, rootRef, minHeightRem]);

	const reset = useCallback(() => {
		commit(null);
		const input = inputRef.current;
		if (!input) return;
		const minHeight = baseMinHeightPx(input, minHeightRem);
		const maxHeight = measureMaxDockInputHeight(rootRef.current, input, minHeight);
		const contentHeight = naturalInputHeight(input);
		setBounds({ min: minHeight, max: maxHeight, now: Math.max(minHeight, Math.min(maxHeight, Math.round(contentHeight))) });
	}, [commit, inputRef, rootRef, minHeightRem]);

	/** Clear manual height on optimistic submit; returns a restorer for refusals
	 * that leaves any newer manual resize intact. */
	const captureRestore = useCallback(() => {
		const previous = manualRef.current;
		commit(null);
		const clearRevision = revisionRef.current;
		return () => {
			if (revisionRef.current === clearRevision && previous) commit(previous);
		};
	}, [commit]);

	const onMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
		// Prevent focus/selection transfer while keeping native dblclick working.
		if (event.button === 0) event.preventDefault();
	}, []);

	const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		const input = inputRef.current;
		if (!input) return;
		const win = input.ownerDocument.defaultView;
		dragCleanup.current?.();
		const handle = event.currentTarget;
		const pointer = event.pointerId;
		const minHeight = baseMinHeightPx(input, minHeightRem);
		const maxHeight = measureMaxDockInputHeight(rootRef.current, input, minHeight);
		const startY = event.clientY;
		const startHeight = Math.max(minHeight, Math.round(input.getBoundingClientRect().height));
		let latestHeight = startHeight;
		let moved = false;
		setResizing(true);
		setBounds({ min: minHeight, max: maxHeight, now: startHeight });

		const applyMove = (moveEvent: PointerEvent) => {
			if (moveEvent.pointerId !== pointer) return;
			// Dock surfaces are bottom-anchored, so dragging the top edge upward grows height 1:1.
			const deltaY = startY - moveEvent.clientY;
			if (!moved && Math.abs(deltaY) < 1) return;
			moved = true;
			const next = Math.max(minHeight, Math.min(maxHeight, Math.round(startHeight + deltaY)));
			latestHeight = next;
			commit({ mode: "fixed", height: next });
			setBounds({ min: minHeight, max: maxHeight, now: next });
		};
		let finished = false;
		const finish = (endEvent?: PointerEvent) => {
			if (endEvent && endEvent.pointerId !== pointer) return;
			if (finished) return;
			finished = true;
			cleanup();
			setResizing(false);
			if (!moved) return;
			const currentInput = inputRef.current;
			const contentHeight = currentInput ? naturalInputHeight(currentInput) : latestHeight;
			const resolved = resolveManualDockInputHeight(latestHeight, contentHeight, minHeight);
			commit(resolved);
			setBounds({
				min: minHeight,
				max: maxHeight,
				now: resolved ? resolved.height : Math.max(minHeight, Math.min(maxHeight, Math.round(contentHeight))),
			});
		};
		let captured = false;
		try {
			if (typeof handle.setPointerCapture === "function") {
				handle.setPointerCapture(pointer);
				captured = true;
			}
		} catch {
			captured = false;
		}
		const target: EventTarget = captured ? handle : (win ?? handle);
		const cleanup = () => {
			target.removeEventListener("pointermove", applyMove as EventListener);
			target.removeEventListener("pointerup", finish as EventListener);
			target.removeEventListener("pointercancel", finish as EventListener);
			handle.removeEventListener("lostpointercapture", finish as EventListener);
			dragCleanup.current = undefined;
		};
		dragCleanup.current = cleanup;
		target.addEventListener("pointermove", applyMove as EventListener);
		target.addEventListener("pointerup", finish as EventListener);
		target.addEventListener("pointercancel", finish as EventListener);
		handle.addEventListener("lostpointercapture", finish as EventListener);
	}, [commit, inputRef, rootRef, minHeightRem]);

	const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Home") return;
		event.preventDefault();
		event.stopPropagation();
		// Stop native bubble too so document-level row/shortcut listeners (e.g. QuestionDock) stay quiet.
		event.nativeEvent.stopPropagation();
		if (event.key === "Home") {
			reset();
			return;
		}
		const input = inputRef.current;
		if (!input) return;
		const minHeight = baseMinHeightPx(input, minHeightRem);
		const maxHeight = measureMaxDockInputHeight(rootRef.current, input, minHeight);
		const currentHeight = Math.max(minHeight, Math.round(input.getBoundingClientRect().height));
		const delta = event.key === "ArrowUp" ? DOCK_INPUT_KEYBOARD_STEP_PX : -DOCK_INPUT_KEYBOARD_STEP_PX;
		const target = Math.max(minHeight, Math.min(maxHeight, currentHeight + delta));
		const contentHeight = naturalInputHeight(input);
		const resolved = resolveManualDockInputHeight(target, contentHeight, minHeight);
		commit(resolved);
		setBounds({
			min: minHeight,
			max: maxHeight,
			now: resolved ? resolved.height : Math.max(minHeight, Math.min(maxHeight, Math.round(contentHeight))),
		});
	}, [commit, inputRef, rootRef, minHeightRem, reset]);

	return {
		manualHeight,
		style: dockInputResizeStyle(manualHeight, { minHeightRem, autoMaxCss }),
		resizing,
		reset,
		captureRestore,
		handleProps: {
			resizing,
			bounds,
			onMouseDown,
			onPointerDown,
			onDoubleClick: reset,
			onFocus: syncBounds,
			onKeyDown,
		},
	};
}
