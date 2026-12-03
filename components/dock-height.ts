"use client";

import { useCallback, useEffect, useLayoutEffect, type RefObject } from "react";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export interface DockHeightMeasurements {
	columnHeight: number;
	/** Stats/toolbar and block padding, outside the scrolling viewport. */
	outsideHeight: number;
	/** Everything in the viewport except the animated shell. */
	beforeShellHeight: number;
	shellBorderHeight: number;
	/** Natural height, not the shell's animated or clamped height. */
	contentHeight: number;
	/** Null when collapsed, in chat mode, or showing malformed input. */
	questionHeight: number | null;
	/** The region's height that is not scrollable content (regionChrome). */
	questionPaddingHeight: number;
	/** Below this much visible content, the whole content scrolls instead. */
	questionMinContentHeight?: number;
	/** Uncapped height (hidden overflow added back); defaults to questionHeight. */
	questionNaturalHeight?: number;
}

// A scroll area showing fewer lines than this is useless, so the whole card scrolls instead.
export const MIN_VISIBLE_LINES = 3;

export function dockHeightBudget(m: DockHeightMeasurements) {
	const available = Math.max(m.columnHeight - 32, 0);
	const viewportMaxHeight = Math.max(available - m.outsideHeight, 0);
	const shellMaxHeight = Math.max(viewportMaxHeight - m.beforeShellHeight, 0);
	const naturalHeight = m.beforeShellHeight + m.shellBorderHeight + m.contentHeight;
	const questionMaxHeight = m.questionHeight === null
		? null
		: Math.max(viewportMaxHeight - (naturalHeight - m.questionHeight), 0);
	// A cap leaving less than a usable viewport uncaps the question and scrolls
	// the whole content. A question that fits under its cap is never affected.
	const scrollWholeContent = questionMaxHeight === null
		? naturalHeight > viewportMaxHeight
		: questionMaxHeight <= m.questionPaddingHeight
			|| (questionMaxHeight < (m.questionNaturalHeight ?? m.questionHeight!) - 0.5
				&& questionMaxHeight < m.questionPaddingHeight + (m.questionMinContentHeight ?? 0));
	return { viewportMaxHeight, shellMaxHeight, questionMaxHeight, scrollWholeContent };
}

interface DockHeightElements {
	column: HTMLElement;
	block: HTMLElement;
	viewport: HTMLElement;
	body: HTMLElement;
	shell: HTMLElement;
	content: HTMLElement;
}

const pixels = (value: string) => Number.parseFloat(value) || 0;

const SCROLL_AREA = "[data-dock-scroll-area]";

function edges(el: Element): number {
	const cs = getComputedStyle(el);
	return pixels(cs.paddingTop) + pixels(cs.paddingBottom) + pixels(cs.borderTopWidth) + pixels(cs.borderBottomWidth);
}

export function minContentHeight(region: HTMLElement): number {
	const prose = region.querySelector(".lh-prose") ?? region;
	const cs = getComputedStyle(prose);
	const line = pixels(cs.lineHeight) || pixels(cs.fontSize) * 1.5;
	return MIN_VISIBLE_LINES * line;
}

export function naturalRegionHeight(region: HTMLElement, height: number): number {
	let hidden = 0;
	const areas = region.matches(SCROLL_AREA) ? [region] : [...region.querySelectorAll<HTMLElement>(SCROLL_AREA)];
	for (const area of areas) hidden = Math.max(hidden, area.scrollHeight - area.clientHeight);
	return height + hidden;
}

// For two columns, the costliest column's scroller padding plus everything
// pinned around it. A cap at or below this leaves a scroller no viewport.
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

// A two-column row (both columns cap at --dock-max-h) or else the single scroll area.
export const DOCK_HEIGHT_REGION = "[data-dock-height-region], [data-dock-scroll-area]";

// Measures with the shell's animated height cancelled out, so it stays valid
// mid-morph and when the viewport is already capped.
export function syncDockHeight(elements: DockHeightElements, expanded: boolean) {
	const { column, block, viewport, body, shell, content } = elements;
	// A collapsed dock may keep its form laid out in an invisible h-0 wrapper; ignore it.
	const question = expanded ? content.querySelector<HTMLElement>(DOCK_HEIGHT_REGION) : null;
	const height = (el: HTMLElement) => el.getBoundingClientRect().height;
	const shellStyle = getComputedStyle(shell);
	const budget = dockHeightBudget({
		columnHeight: column.clientHeight,
		outsideHeight: Math.max(height(block) - height(viewport), 0),
		beforeShellHeight: Math.max(height(body) - height(shell), 0),
		shellBorderHeight: pixels(shellStyle.borderTopWidth) + pixels(shellStyle.borderBottomWidth),
		contentHeight: height(content),
		questionHeight: question ? height(question) : null,
		questionPaddingHeight: question ? regionChrome(question) : 0,
		questionMinContentHeight: question ? minContentHeight(question) : 0,
		...(question ? { questionNaturalHeight: naturalRegionHeight(question, height(question)) } : {}),
	});
	if (budget.questionMaxHeight === null) block.style.removeProperty("--dock-max-h");
	else block.style.setProperty("--dock-max-h", budget.scrollWholeContent ? "none" : `${budget.questionMaxHeight}px`);
	viewport.style.maxHeight = `${budget.viewportMaxHeight}px`;
	// Overflow stays visible in normal layouts so the shell's shadow isn't clipped.
	viewport.style.overflowY = budget.scrollWholeContent ? "auto" : "visible";
	// Clamp animated starting heights so a previous tall variant can't paint above the column.
	shell.style.maxHeight = budget.scrollWholeContent ? "none" : `${budget.shellMaxHeight}px`;
	return budget;
}

interface DockHeightRefs {
	scrollRef: RefObject<HTMLElement | null>;
	blockRef: RefObject<HTMLDivElement | null>;
	viewportRef: RefObject<HTMLDivElement | null>;
	bodyRef: RefObject<HTMLDivElement | null>;
	shellRef: RefObject<HTMLDivElement | null>;
	contentRef: RefObject<HTMLDivElement | null>;
}

export function useDockHeight({
	scrollRef, blockRef, viewportRef, bodyRef, shellRef, contentRef,
	expanded, enabled, mode, onScrollbarInset, onHeight, onLayout,
}: DockHeightRefs & {
	expanded: boolean;
	enabled: boolean;
	/** Observers reconnect when this changes. */
	mode: string;
	onScrollbarInset: (inset: number) => void;
	/** Settled height only, never mid-morph. */
	onHeight: (height: number) => void;
	onLayout?: () => void;
}) {
	const measure = useCallback(() => {
		const column = scrollRef.current;
		const block = blockRef.current;
		const viewport = viewportRef.current;
		const body = bodyRef.current;
		const shell = shellRef.current;
		const content = contentRef.current;
		if (!column || !block || !viewport || !body || !shell || !content) return;
		onScrollbarInset(Math.round((column.offsetWidth - column.clientWidth) / 2));
		if (enabled) syncDockHeight({ column, block, viewport, body, shell, content }, expanded);
		else {
			block.style.removeProperty("--dock-max-h");
			viewport.style.removeProperty("max-height");
			viewport.style.removeProperty("overflow-y");
			shell.style.removeProperty("max-height");
		}
		onLayout?.();
		// Also runs when only a child changed without a rerender; never report a mid-morph height.
		if (shell.getAnimations().length === 0) onHeight(block.getBoundingClientRect().height);
	}, [scrollRef, blockRef, viewportRef, bodyRef, shellRef, contentRef, expanded, enabled, onScrollbarInset, onHeight, onLayout]);

	// Must land before the overlay's later layout effect measures its morph target, and before paint.
	useIsoLayoutEffect(measure);
	useIsoLayoutEffect(() => {
		// Queued deliveries from old observers must never retarget a newer height animation.
		let active = true;
		const observedMeasure = () => { if (active) measure(); };
		const observer = new ResizeObserver(observedMeasure);
		for (const el of [scrollRef.current, blockRef.current, viewportRef.current, bodyRef.current, contentRef.current]) {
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
	}, [measure, mode, expanded, scrollRef, blockRef, viewportRef, bodyRef, contentRef]);
}

// The overlay and transcript are siblings, so the wheel doesn't bubble to the transcript.
// Let real scroll containers scroll natively and forward only at their edge.
export function forwardDockWheel(event: WheelEvent, root: HTMLElement, transcript: HTMLElement) {
	if (event.deltaY === 0) return;
	for (let n = event.target as HTMLElement | null; n && n !== root; n = n.parentElement) {
		if (!(n instanceof HTMLElement) || !/^(auto|scroll)$/.test(getComputedStyle(n).overflowY)) continue;
		if (n.scrollHeight - n.clientHeight < 2) continue;
		if (event.deltaY < 0 ? n.scrollTop > 0 : n.scrollTop < n.scrollHeight - n.clientHeight - 0.5) return;
	}
	event.preventDefault();
	transcript.scrollTop += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? transcript.clientHeight : 1);
}
