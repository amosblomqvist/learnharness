/**
 * WHEN AND WHERE A SELECTION TOOLBAR SHOWS (2026-10-31; semantics follow
 * T3 Code's selection actions, MIT). A pointer gesture reports after the
 * mouse is released — 300 ms later for double clicks, so a triple click can
 * still grow the selection — and a frame after that, once layout has
 * settled. Keyboard selection reports on selectionchange. Escape, blur,
 * resize, a new press and scrolling dismiss; with restoreAfterScroll the
 * toolbar comes back once scrolling settles.
 */


export type SelectionActionPoint = { x: number; y: number };
export type RectLike = { left: number; top: number; right: number; bottom: number };
export type SelectionDismissReason = "interaction" | "cancel";

export interface SelectionActionObserverOptions {
	element: HTMLElement;
	getActionElement: () => HTMLElement | null;
	restoreAfterScroll: boolean;
	onSelection: (pointer: SelectionActionPoint | null) => boolean;
	onDismiss: (reason: SelectionDismissReason) => void;
	/** When mounted in a native page, its interaction controller owns Escape. */
	onKeyDown?: (event: KeyboardEvent) => void;
}

const EDGE = 8;
const DOUBLE_CLICK_SETTLE_MS = 300;
const SCROLL_SETTLE_MS = 150;
const INTERACTIVE_TARGET = "button, [role=button], a, summary, input, textarea, select";

interface SelectionSnapshot {
	startContainer: Node;
	startOffset: number;
	endContainer: Node;
	endOffset: number;
}

function readSelectionSnapshot(view: Window, document: Document): SelectionSnapshot | null {
	const selection = view.getSelection?.() ?? document.getSelection?.() ?? null;
	if (!selection || selection.rangeCount === 0 || selection.isCollapsed || typeof selection.getRangeAt !== "function") return null;
	const range = selection.getRangeAt(0);
	if (!range || range.collapsed) return null;
	return {
		startContainer: range.startContainer,
		startOffset: range.startOffset,
		endContainer: range.endContainer,
		endOffset: range.endOffset,
	};
}

function sameSelection(a: SelectionSnapshot | null, b: SelectionSnapshot | null): boolean {
	return a !== null && b !== null
		&& a.startContainer === b.startContainer
		&& a.startOffset === b.startOffset
		&& a.endContainer === b.endContainer
		&& a.endOffset === b.endOffset;
}

export function resolveSelectionActionPosition({ bounds, selectionRect, pointer, viewport }: {
	bounds: RectLike;
	selectionRect: RectLike | null;
	pointer: SelectionActionPoint | null;
	viewport: { width: number; height: number };
}): SelectionActionPoint {
	const preferred = pointer
		?? (selectionRect ? { x: selectionRect.right, y: selectionRect.bottom + 4 } : { x: bounds.right - 140, y: bounds.top + 12 });
	const minX = Math.max(bounds.left, 0) + EDGE;
	const maxX = Math.min(bounds.right, viewport.width) - EDGE;
	const minY = Math.max(bounds.top, 0) + EDGE;
	const maxY = Math.min(bounds.bottom, viewport.height) - EDGE;
	return {
		x: Math.min(Math.max(preferred.x, minX), Math.max(minX, maxX)),
		y: Math.min(Math.max(preferred.y, minY), Math.max(minY, maxY)),
	};
}

export function isSelectionRectVisible(rect: RectLike, clips: readonly RectLike[]): boolean {
	let { left, top, right, bottom } = rect;
	for (const clip of clips) {
		left = Math.max(left, clip.left);
		top = Math.max(top, clip.top);
		right = Math.min(right, clip.right);
		bottom = Math.min(bottom, clip.bottom);
	}
	return right > left && bottom > top;
}

export function observeSelectionActions({ element, getActionElement, restoreAfterScroll, onSelection, onDismiss, onKeyDown }: SelectionActionObserverOptions): { selectionChanged: () => void; cancel: () => void; dispose: () => void } {
	const view = element.ownerDocument.defaultView!;
	const document = element.ownerDocument;
	let pointerDown = false;
	let activePointerId: number | undefined;
	let gesture = false;
	let downSelection: SelectionSnapshot | null = null;
	let selectionChangedDuringGesture = false;
	let hadPendingSelection = false;
	let shown = false;
	let timer: number | undefined;
	let frame: number | undefined;
	let scrollTimer: number | undefined;
	let restoreOnScrollEnd = false;

	const clearPointerState = () => {
		pointerDown = false;
		activePointerId = undefined;
		gesture = false;
		downSelection = null;
		selectionChangedDuringGesture = false;
		hadPendingSelection = false;
	};
	const clearScrollTimer = () => {
		if (scrollTimer !== undefined) view.clearTimeout(scrollTimer);
		scrollTimer = undefined;
	};
	const clearPending = () => {
		if (timer !== undefined) view.clearTimeout(timer);
		if (frame !== undefined) view.cancelAnimationFrame(frame);
		timer = frame = undefined;
		clearScrollTimer();
		restoreOnScrollEnd = false;
	};
	const isActive = () => shown || timer !== undefined || frame !== undefined || scrollTimer !== undefined;
	const dismiss = (reason: SelectionDismissReason) => {
		clearPending();
		shown = false;
		onDismiss(reason);
	};
	const schedule = (delay: number, pointer: SelectionActionPoint | null) => {
		clearPending();
		timer = view.setTimeout(() => {
			timer = undefined;
			frame = view.requestAnimationFrame(() => {
				frame = undefined;
				restoreOnScrollEnd = false;
				shown = onSelection(pointer);
			});
		}, delay);
	};
	const finishGesture = (delay: number, point: SelectionActionPoint) => {
		const upSelection = readSelectionSnapshot(view, document);
		const unchangedExisting =
			!hadPendingSelection &&
			downSelection !== null &&
			!selectionChangedDuringGesture &&
			sameSelection(downSelection, upSelection);
		clearPointerState();
		if (unchangedExisting) return;
		schedule(delay, point);
	};
	const onAction = (target: EventTarget | null) => {
		const action = getActionElement();
		return !!action && target instanceof view.Node && action.contains(target);
	};

	const pointerDownCapture = (event: PointerEvent) => {
		if (onAction(event.target)) { clearPointerState(); clearPending(); return; }
		const pendingBeforeDown = timer !== undefined || frame !== undefined;
		if (isActive()) dismiss("interaction");
		pointerDown = true;
		activePointerId = event.pointerId;
		const raw = event.target;
		const target = raw instanceof view.Element ? raw : raw instanceof view.Node ? raw.parentElement : null;
		gesture = event.button === 0 && !event.defaultPrevented && !!target && element.contains(target) && !target.closest(INTERACTIVE_TARGET);
		hadPendingSelection = gesture && pendingBeforeDown;
		downSelection = gesture ? readSelectionSnapshot(view, document) : null;
		selectionChangedDuringGesture = false;
	};
	const pointerUpCapture = (event: PointerEvent) => {
		if (!pointerDown || activePointerId !== event.pointerId) return;
		pointerDown = false;
		activePointerId = undefined;
		if (!event.pointerType || event.pointerType === "mouse") return;
		if (!gesture) { clearPointerState(); return; }
		finishGesture(0, { x: event.clientX, y: event.clientY });
	};
	const mouseUp = (event: MouseEvent) => {
		if (event.button === 0 || !gesture) {
			pointerDown = false;
			activePointerId = undefined;
		}
		if (!gesture || event.button !== 0) return;
		finishGesture(event.detail === 2 ? DOUBLE_CLICK_SETTLE_MS : 0, { x: event.clientX, y: event.clientY });
	};
	const keyDown = (event: KeyboardEvent) => {
		if (event.key === "Escape" && !onKeyDown) {
			if (event.isComposing || event.defaultPrevented) return;
			if (shown) {
				event.preventDefault();
				event.stopPropagation();
				dismiss("cancel");
			} else if (isActive()) {
				dismiss("cancel");
			}
			return;
		}
		pointerDown = false;
		activePointerId = undefined;
		onKeyDown?.(event);
	};
	const cancel = () => { if (isActive()) dismiss("cancel"); };
	const cancelPointer = (event: Event) => {
		if (event.type === "pointercancel") {
			const pointerId = (event as PointerEvent).pointerId;
			if (activePointerId !== undefined && pointerId !== undefined && pointerId !== activePointerId) return;
		}
		clearPointerState();
		if (isActive()) dismiss("cancel");
	};
	const contextMenu = () => { clearPointerState(); if (isActive()) dismiss("interaction"); };
	const focusIn = (event: FocusEvent) => { if (isActive() && !onAction(event.target)) dismiss("interaction"); };
	const scroll = () => {
		if (pointerDown) return; // autoscroll while dragging keeps the gesture
		const shouldRestore = restoreAfterScroll && (shown || restoreOnScrollEnd);
		if (shown || timer !== undefined || frame !== undefined) {
			dismiss("cancel");
		} else {
			clearScrollTimer();
		}
		if (!shouldRestore) return;
		restoreOnScrollEnd = true;
		scrollTimer = view.setTimeout(() => {
			scrollTimer = undefined;
			schedule(0, null);
			restoreOnScrollEnd = true;
		}, SCROLL_SETTLE_MS);
	};

	document.addEventListener("pointerdown", pointerDownCapture, true);
	document.addEventListener("pointerup", pointerUpCapture, true);
	document.addEventListener("mouseup", mouseUp, true);
	document.addEventListener("keydown", keyDown, true);
	document.addEventListener("focusin", focusIn, true);
	element.addEventListener("contextmenu", contextMenu);
	element.addEventListener("scroll", scroll, true);
	view.addEventListener("pointercancel", cancelPointer, true);
	view.addEventListener("blur", cancelPointer);
	view.addEventListener("resize", cancel);

	return {
		selectionChanged() {
			if (pointerDown) {
				selectionChangedDuringGesture = true;
				if (isActive()) dismiss("cancel");
				return;
			}
			if (timer === undefined && frame === undefined && scrollTimer === undefined) schedule(0, null);
		},
		cancel() { clearPending(); shown = false; },
		dispose() {
			clearPointerState();
			clearPending();
			shown = false;
			document.removeEventListener("pointerdown", pointerDownCapture, true);
			document.removeEventListener("pointerup", pointerUpCapture, true);
			document.removeEventListener("mouseup", mouseUp, true);
			document.removeEventListener("keydown", keyDown, true);
			document.removeEventListener("focusin", focusIn, true);
			element.removeEventListener("contextmenu", contextMenu);
			element.removeEventListener("scroll", scroll, true);
			view.removeEventListener("pointercancel", cancelPointer, true);
			view.removeEventListener("blur", cancelPointer);
			view.removeEventListener("resize", cancel);
		},
	};
}
