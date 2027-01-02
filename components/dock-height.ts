"use client";

import { useCallback, useEffect, useLayoutEffect, type RefObject } from "react";
import { closestThroughShadow, parentThroughShadow } from "@/components/focus-origin";
import { focusKeepsKey } from "@/src/core";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface DockHeightMeasurements {
	columnHeight: number;
	/** Stats/toolbar and block padding, outside the scrolling viewport. */
	outsideHeight: number;
	/** Everything in the viewport except the animated shell. */
	beforeShellHeight: number;
	shellBorderHeight: number;
	/** Natural content and status height, not the shell's animated/clamped height. */
	contentHeight: number;
	/** Null when collapsed, in chat mode, or showing malformed input. */
	questionHeight: number | null;
	/** The region's height that is not scrollable content (regionChrome). */
	questionPaddingHeight: number;
	/** The least content a clipped scroll area must still show (owner:
	 *  about three lines of text); below it the whole content scrolls. */
	questionMinContentHeight?: number;
	/** The question's UNCAPPED height (its scroll areas' hidden overflow
	 *  added back); defaults to questionHeight. */
	questionNaturalHeight?: number;
}

/** Owner (session-appearance-layout): a scroll area showing fewer than about
 *  three lines is useless — the whole question card scrolls instead,
 *  "Your thinking" included, in stacked and two-column cards alike. */
export const MIN_VISIBLE_LINES = 3;

// One icon button (36px) plus the 8px offset above the block. When the
// column is exceptionally short, give usable control space priority.
export const DOCK_FADE_PX = 44;
function dockFade(total: number) { return Math.min(DOCK_FADE_PX, Math.max(0, total - 44)); }

export function dockHeightBudget(m: DockHeightMeasurements) {
	// Include the fade and the fixed toolbar in the total, not just the prose.
	// The learner requested 25% more room than the previous two-thirds cap.
	const total = Math.max(0, Math.floor(m.columnHeight * 5 / 6));
	const fade = dockFade(total);
	const available = total - fade;
	const viewportMaxHeight = Math.max(available - m.outsideHeight, 0);
	const shellMaxHeight = Math.max(viewportMaxHeight - m.beforeShellHeight, 0);
	const naturalHeight = m.beforeShellHeight + m.shellBorderHeight + m.contentHeight;
	const questionMaxHeight = m.questionHeight === null
		? null
		: Math.max(viewportMaxHeight - (naturalHeight - m.questionHeight), 0);
	// A cap that would clip the question down to less than a usable content
	// viewport (its padding plus about three lines) is useless: deliberately
	// uncap the question and scroll the whole content instead. A question
	// that fits under its cap is never affected. Do not confuse a measured
	// zero with an unmeasured CSS fallback.
	const scrollWholeContent = questionMaxHeight === null
		? naturalHeight > viewportMaxHeight
		: questionMaxHeight <= m.questionPaddingHeight
			|| (questionMaxHeight < (m.questionNaturalHeight ?? m.questionHeight!) - 0.5
				&& questionMaxHeight < m.questionPaddingHeight + (m.questionMinContentHeight ?? 0));
	// Even the fixed toolbar can fill an unusually short web viewport. Then
	// scroll it WITH the form rather than collapsing the input viewport to 0.
	const scrollWholeDock = viewportMaxHeight < Math.min(naturalHeight, 44);
	return { available, fade, viewportMaxHeight, shellMaxHeight, questionMaxHeight, scrollWholeContent, scrollWholeDock };
}

interface DockHeightElements {
	column: HTMLElement;
	block: HTMLElement;
	viewport: HTMLElement;
	body: HTMLElement;
	shell: HTMLElement;
	status: HTMLElement | null;
	content: HTMLElement;
}

const pixels = (value: string) => Number.parseFloat(value) || 0;

const SCROLL_AREA = "[data-dock-scroll-area]";

function edges(el: Element): number {
	const cs = getComputedStyle(el);
	return pixels(cs.paddingTop) + pixels(cs.paddingBottom) + pixels(cs.borderTopWidth) + pixels(cs.borderBottomWidth);
}

/** About MIN_VISIBLE_LINES lines of the region's reading text, in px. */
export function minContentHeight(region: HTMLElement): number {
	const prose = region.querySelector(".lh-prose") ?? region;
	const cs = getComputedStyle(prose);
	const line = pixels(cs.lineHeight) || pixels(cs.fontSize) * 1.5;
	return MIN_VISIBLE_LINES * line;
}

/** The region's height without the current cap: a capped scroll area hides
 *  the rest of its content as overflow. */
export function naturalRegionHeight(region: HTMLElement, height: number): number {
	let hidden = 0;
	const areas = region.matches(SCROLL_AREA) ? [region] : [...region.querySelectorAll<HTMLElement>(SCROLL_AREA)];
	for (const area of areas) hidden = Math.max(hidden, area.scrollHeight - area.clientHeight);
	return height + hidden;
}

/** The part of the height region that is never scrollable content: a single
 * scroll area's own padding, or — two columns, whose row has no padding —
 * the costliest column's: its scroller's padding plus everything around the
 * scroller inside the column (wrapper padding, rows pinned beside it). A cap
 * at or below this leaves some scroller no content viewport at all. */
export function regionChrome(region: HTMLElement): number {
	if (region.matches(SCROLL_AREA)) return edges(region);
	let chrome = 0;
	for (const scroller of region.querySelectorAll<HTMLElement>(SCROLL_AREA)) {
		let fixed = edges(scroller);
		for (let el: HTMLElement = scroller; el.parentElement && el.parentElement !== region; el = el.parentElement) {
			const parent = el.parentElement;
			fixed += edges(parent);
			for (const sibling of parent.children) if (sibling !== el) fixed += sibling.getBoundingClientRect().height;
		}
		chrome = Math.max(chrome, fixed);
	}
	return chrome + edges(region);
}

/** The dock's height-variable region: a two-column question's column row
 * (both columns cap at --dock-max-h and scroll on their own) or, first in
 * document order otherwise, the single question/problem scroll area. */
export const DOCK_HEIGHT_REGION = "[data-dock-height-region], [data-dock-scroll-area]";

function caretScrollDelta(field: HTMLElement, caret: Range): number | undefined {
	const rect = caret.getBoundingClientRect();
	if (rect.height <= 0) return;
	const top = field.getBoundingClientRect().top + field.clientTop;
	const bottom = top + field.clientHeight;
	if (rect.top < top - 0.5) return rect.top - top;
	if (rect.bottom > bottom + 0.5) return rect.bottom - bottom;
	return 0;
}

function visibleThinkingCaret(field: HTMLElement): Range | null {
	const doc = field.ownerDocument;
	if (doc.activeElement !== field) return null;
	const selection = doc.getSelection?.();
	if (!selection?.isCollapsed || !selection.rangeCount) return null;
	const caret = selection.getRangeAt(0);
	return field.contains(caret.startContainer) && caretScrollDelta(field, caret) === 0 ? caret : null;
}

/** Read natural geometry before writing any constraints. Cancel the shell's
 * animated height out of both ancestor measurements, then substitute its
 * natural content and borders. This stays valid during a WAAPI height morph
 * and when the outer viewport is already capped. */
export function syncDockHeight(elements: DockHeightElements, expanded: boolean) {
	const { column, block, viewport, body, shell, status, content } = elements;
	// Hidden forms are not height inputs. Only the Practice host field opts
	// into sharing the column's measured height with its problem statement.
	const question = expanded ? content.querySelector<HTMLElement>(DOCK_HEIGHT_REGION) : null;
	const thinking = question ? content.querySelector<HTMLElement>("[data-dock-thinking-height]") : null;
	const problemLabel = thinking ? question?.querySelector<HTMLElement>("[data-dock-problem-label]") : null;
	const height = (el: HTMLElement) => el.getBoundingClientRect().height;
	const shellStyle = getComputedStyle(shell);
	// The Problem label scrolls with the statement, but still occupies space
	// above its first line. Keep it outside the three-line reading allowance.
	const labelStyle = problemLabel ? getComputedStyle(problemLabel) : null;
	const labelHeight = problemLabel && labelStyle
		? height(problemLabel) + pixels(labelStyle.marginTop) + pixels(labelStyle.marginBottom)
		: 0;
	const measure = (): DockHeightMeasurements => ({
		columnHeight: column.clientHeight,
		outsideHeight: Math.max((block.style.overflowY === "auto" ? Math.max(block.scrollHeight, height(block)) : height(block)) - height(viewport), 0),
		beforeShellHeight: Math.max(height(body) - height(shell), 0),
		shellBorderHeight: pixels(shellStyle.borderTopWidth) + pixels(shellStyle.borderBottomWidth),
		contentHeight: height(content) + (status ? height(status) : 0),
		questionHeight: question ? height(question) : null,
		questionPaddingHeight: question ? regionChrome(question) + labelHeight : 0,
		questionMinContentHeight: question ? minContentHeight(question) : 0,
		...(question ? { questionNaturalHeight: naturalRegionHeight(question, height(question)) } : {}),
	});
	const measured = measure();
	let budget = dockHeightBudget(measured);
	if (thinking && measured.questionHeight !== null) {
		// Use the same natural geometry as the problem cap: leave room for a
		// short statement or about three reading lines, the submit row, and
		// any other live chrome. Remove both variable heights before budgeting.
		const fixed = measured.beforeShellHeight + measured.shellBorderHeight + measured.contentHeight
			- measured.questionHeight - height(thinking);
		const problem = Math.min(measured.questionNaturalHeight ?? measured.questionHeight,
			measured.questionPaddingHeight + (measured.questionMinContentHeight ?? 0));
		const cap = Math.floor(Math.max(0, Math.min(measured.columnHeight / 2, budget.viewportMaxHeight - fixed - problem)));
		const maxHeight = `${cap}px`;
		if (block.style.getPropertyValue("--dock-thinking-max-h") !== maxHeight) {
			const previousHeight = thinking.clientHeight;
			const caret = cap < previousHeight ? visibleThinkingCaret(thinking) : null;
			block.style.setProperty("--dock-thinking-max-h", maxHeight);
			// Account for the new field height before picking the scroll mode.
			// If even its CSS minimum won't fit, the whole dock still scrolls.
			budget = dockHeightBudget(measure());
			// A smaller viewport can clip a stationary caret without moving the
			// selection. Keep the line in view only if it was in view before.
			if (caret && thinking.clientHeight < previousHeight) {
				const delta = caretScrollDelta(thinking, caret);
				if (delta) thinking.scrollTop += delta;
			}
		}
	} else block.style.removeProperty("--dock-thinking-max-h");
	const { scrollWholeDock, scrollWholeContent } = budget;
	const fade = block.previousElementSibling;
	if (fade instanceof HTMLElement && fade.hasAttribute("data-dock-fade")) fade.style.height = `${budget.fade}px`;
	block.style.maxHeight = scrollWholeDock ? `${budget.available}px` : "";
	block.style.overflowY = scrollWholeDock ? "auto" : "";
	block.style.overscrollBehaviorY = scrollWholeDock ? "contain" : "";
	block.toggleAttribute("data-dock-contained-questions", !!question && !scrollWholeContent && !scrollWholeDock);
	block.style.pointerEvents = scrollWholeDock ? "auto" : "";
	if (budget.questionMaxHeight === null) block.style.removeProperty("--dock-max-h");
	else block.style.setProperty("--dock-max-h", scrollWholeContent || scrollWholeDock ? "none" : `${budget.questionMaxHeight}px`);
	viewport.style.maxHeight = scrollWholeDock ? "none" : `${budget.viewportMaxHeight}px`;
	viewport.style.overflowY = !scrollWholeDock && scrollWholeContent ? "auto" : "visible";
	viewport.style.overscrollBehaviorY = !scrollWholeDock && scrollWholeContent ? "contain" : "";
	// Keep the stats toolbar fixed when room permits; avoid a nested scroller
	// and keep all controls keyboard reachable when the entire dock scrolls.
	for (const el of [block, viewport]) {
		if (el === (scrollWholeDock ? block : scrollWholeContent ? viewport : null)) {
			el.tabIndex = 0;
			el.setAttribute("role", "region");
			el.setAttribute("aria-label", "Session controls");
		} else if (el.hasAttribute("tabindex")) {
			el.removeAttribute("tabindex");
			el.removeAttribute("role");
			el.removeAttribute("aria-label");
		}
	}
	shell.style.maxHeight = scrollWholeContent || scrollWholeDock ? "none" : `${budget.shellMaxHeight}px`;
	return budget;
}

interface DockHeightRefs {
	scrollRef: RefObject<HTMLElement | null>;
	blockRef: RefObject<HTMLDivElement | null>;
	viewportRef: RefObject<HTMLDivElement | null>;
	bodyRef: RefObject<HTMLDivElement | null>;
	shellRef: RefObject<HTMLDivElement | null>;
	statusRef: RefObject<HTMLDivElement | null>;
	contentRef: RefObject<HTMLDivElement | null>;
}

export function useDockHeight({
	scrollRef, blockRef, viewportRef, bodyRef, shellRef, statusRef, contentRef,
	expanded, mode, onScrollbarInset, onHeight, onLayout,
}: DockHeightRefs & {
	expanded: boolean;
	/** Reconnect observers when the keyed content node/scroll area changes. */
	mode: string;
	onScrollbarInset: (inset: number) => void;
	/** Settled visible block height, fed through the existing reserve policy. */
	onHeight: (height: number) => void;
	/** Constraints are applied before notifying an active opening morph. */
	onLayout?: () => void;
}) {
	const measure = useCallback(() => {
		const column = scrollRef.current;
		const block = blockRef.current;
		const viewport = viewportRef.current;
		const body = bodyRef.current;
		const shell = shellRef.current;
		const status = statusRef.current;
		const content = contentRef.current;
		if (!column || !block || !viewport || !body || !shell || !content) return;
		onScrollbarInset(Math.round((column.offsetWidth - column.clientWidth) / 2));
		syncDockHeight({ column, block, viewport, body, shell, status, content }, expanded);
		onLayout?.();
		// ResizeObserver runs even when only a child field changed and React
		// did not rerender DockOverlay. Keep its transcript reserve current,
		// but never report a mid-morph height.
		if (shell.getAnimations().length === 0) onHeight(block.getBoundingClientRect().height);
	}, [scrollRef, blockRef, viewportRef, bodyRef, shellRef, statusRef, contentRef, expanded, onScrollbarInset, onHeight, onLayout]);

	// Imperative constraints land before the overlay's later layout effect
	// measures its morph target/reserve, and before paint (including reveal).
	useIsoLayoutEffect(measure);
	useIsoLayoutEffect(() => {
		// Ignore already-queued deliveries after variant replacement or Activity
		// cleanup: old observers must never retarget a newer height animation.
		let active = true;
		const observedMeasure = () => { if (active) measure(); };
		const observer = new ResizeObserver(observedMeasure);
		for (const el of [scrollRef.current, blockRef.current, viewportRef.current, bodyRef.current, statusRef.current, contentRef.current]) {
			if (el) observer.observe(el);
		}
		const question = expanded ? contentRef.current?.querySelector(DOCK_HEIGHT_REGION) : null;
		if (question) observer.observe(question);
		window.addEventListener("resize", observedMeasure);
		return () => {
			active = false;
			observer.disconnect();
			window.removeEventListener("resize", observedMeasure);
		};
	}, [measure, mode, expanded, scrollRef, blockRef, viewportRef, bodyRef, statusRef, contentRef]);
}

/** Include text-node targets and the real control inside an open plugin shadow root. */
export function dockEventTarget(event: Event): Element | null {
	const target = event.composedPath?.()[0] ?? event.target;
	return target instanceof Element ? target : target && "parentElement" in target ? target.parentElement as Element | null : null;
}

export function verticalDockWheel(event: WheelEvent): boolean {
	return !event.defaultPrevented && !event.ctrlKey && !event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX ?? 0);
}

/** A control's own navigation must not accidentally open the dock. */
export function isDockScrollKey(event: KeyboardEvent, direction: "up" | "down" = "down"): boolean {
	if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey) return false;
	const scrollKey = direction === "up"
		? (event.shiftKey ? event.key === " " : ["ArrowUp", "PageUp", "Home"].includes(event.key))
		: !event.shiftKey && ["ArrowDown", "PageDown", "End", " "].includes(event.key);
	if (!scrollKey || focusKeepsKey(event)) return false;
	const target = dockEventTarget(event);
	return !!target && !closestThroughShadow(target, "button, a, input, textarea, select, summary, [contenteditable]:not([contenteditable=false]), [role=button], [role=checkbox], [role=radio], [role=switch], [role=slider], [role=spinbutton], [role=textbox], [role=combobox], [role=listbox], [role=option], [role=tab], [role=treeitem], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio]");
}

/** Only a single continuing finger moving mainly up indicates scrolling down.
 * In particular, lifting one finger after a pinch must not arm a new gesture. */
export function dockTouchGesture() {
	let start: { identifier: number; x: number; y: number; lastX: number; lastY: number; vertical: boolean } | null = null;
	const reset = () => { start = null; };
	const current = (event: TouchEvent) => {
		const touch = event.touches[0];
		if (event.defaultPrevented || event.touches.length !== 1 || !touch || touch.identifier !== start?.identifier) {
			reset();
			return null;
		}
		return { touch, start };
	};
	return {
		start(event: TouchEvent) {
			const touch = event.touches[0];
			start = !event.defaultPrevented && event.touches.length === 1 && touch
				? { identifier: touch.identifier, x: touch.clientX, y: touch.clientY, lastX: touch.clientX, lastY: touch.clientY, vertical: false } : null;
		},
		move(event: TouchEvent) {
			const sample = current(event);
			if (!sample) return null;
			const { touch, start } = sample;
			const deltaY = start.lastY - touch.clientY;
			const deltaX = start.lastX - touch.clientX;
			start.lastX = touch.clientX;
			start.lastY = touch.clientY;
			const verticalSample = Math.abs(deltaY) > Math.abs(deltaX);
			// Acquire the vertical axis once. A stationary or sideways sample
			// within the same contact is not another deliberate scroll.
			if (verticalSample && Math.abs(start.y - touch.clientY) > Math.abs(start.x - touch.clientX)) start.vertical = true;
			return { deltaY: verticalSample ? deltaY : 0, vertical: start.vertical };
		},
		reset,
	};
}

function scrollsVertically(el: HTMLElement) {
	if (el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight) return false;
	const { overflowY, visibility } = getComputedStyle(el);
	if (!/^(auto|scroll)$/.test(overflowY) || visibility === "hidden" || visibility === "collapse") return false;
	if (el.scrollHeight - el.clientHeight > 1) return true;
	// CSSOM rounds both heights. A reported 1px can be a real range or
	// a hard stop; don't probe by writing the learner's scroll position.
	const gecko = el as HTMLElement & { scrollTopMin?: number; scrollTopMax?: number };
	if (typeof gecko.scrollTopMax === "number") return gecko.scrollTopMax > (gecko.scrollTopMin ?? 0);
	const view = el.ownerDocument.defaultView as (Window & {
		ScrollTimeline?: new (options: { source: Element; axis: "y" }) => AnimationTimeline;
	}) | null;
	if (!view?.ScrollTimeline) return true; // No non-mutating range API: preserve possible real overflow.
	try { return new view.ScrollTimeline({ source: el, axis: "y" }).currentTime !== null; }
	catch { return true; }
}

/** Count actual dock overflow, including the other question column and the
 * short-window outer viewport. A stable gutter alone is not a scrollbar. */
export function hasDockScrollbar(block: HTMLElement) {
	if (scrollsVertically(block)) return true;
	// Plugin editors may scroll a wrapper rather than the editable node.
	for (const area of block.querySelectorAll<HTMLElement>(`[data-dock-viewport], ${SCROLL_AREA}, textarea, [contenteditable]`)) {
		if (isInsideScrollContainer(area, block)) return true;
	}
	return false;
}

/** Overlay and transcript are siblings. Keep native scrolling in an actual
 * scroll container (including the short-window viewport), then forward only
 * at its edge. overflow:hidden/visible boxes cannot consume the wheel. */
function* scrollContainers(target: EventTarget | null, boundary: HTMLElement | null) {
	const element = target instanceof Element ? target : target && "parentElement" in target ? target.parentElement as Element | null : null;
	for (let n = element; n && n !== boundary; n = parentThroughShadow(n)) {
		if (!(n instanceof HTMLElement) || !scrollsVertically(n)) continue;
		yield n;
	}
}

export function canScrollInside(target: EventTarget | null, boundary: HTMLElement | null, deltaY: number) {
	for (const n of scrollContainers(target, boundary)) {
		if (deltaY < 0 ? n.scrollTop > 0 : n.scrollTop < n.scrollHeight - n.clientHeight - 0.5) return true;
	}
	return false;
}

/** Distinct scroll surfaces must not share an armed edge gesture. */
export function dockScrollOwner(target: EventTarget | null, boundary: HTMLElement | null) {
	return scrollContainers(target, boundary).next().value ?? null;
}

export function isInsideScrollContainer(target: EventTarget | null, boundary: HTMLElement | null) {
	return dockScrollOwner(target, boundary) !== null;
}

export function dockWheelPixels(event: WheelEvent, pageHeight: number) {
	return event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pageHeight : 1);
}

export function forwardDockWheel(event: WheelEvent, root: HTMLElement, transcript: HTMLElement) {
	if (!event.cancelable || !verticalDockWheel(event) || isInsideScrollContainer(dockEventTarget(event), root.parentElement)) return false;
	event.preventDefault();
	transcript.scrollTop += dockWheelPixels(event, transcript.clientHeight);
	return true;
}
