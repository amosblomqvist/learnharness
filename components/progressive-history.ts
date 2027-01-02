"use client";

import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { StickToBottomContext } from "use-stick-to-bottom";

/**
 * Open with the latest messages. Older messages are added in batches on
 * demand as the learner reads or searches. A link to a specific message
 * opens the needed range immediately.
 *
 * Budgets count parts: a teacher view message can hold many text blocks,
 * quizzes and visuals, so its render work varies with the number of parts.
 */
export const INITIAL_RECENT_PARTS = 40;
export const FILL_BATCH_PARTS = 10;

type Weighted = { parts: readonly unknown[] } | { weight: number };
const weight = (message: Weighted) => "weight" in message ? message.weight : Math.max(1, message.parts.length);

/** Walk back until the budget is covered, keeping each render unit whole. */
function walkBack(messages: readonly Weighted[], end: number, budget: number): number {
	let from = end;
	let covered = 0;
	while (from > 0 && covered < budget) covered += weight(messages[--from]!);
	return from;
}

/** The initial window agrees across the server render and hydration. */
export function initialRenderFrom(messages: readonly Weighted[]): number {
	return walkBack(messages, messages.length, INITIAL_RECENT_PARTS);
}

export function nextRenderFrom(messages: readonly Weighted[], from: number): number {
	return walkBack(messages, Math.min(from, messages.length), FILL_BATCH_PARTS);
}

export function retainDemoRow(row: { message: { id: string }; replayAnchor?: true; liveDemo?: true }, restored: ReadonlySet<string>): boolean {
	return !!(row.replayAnchor || row.liveDemo || restored.has(row.message.id));
}

/** Use canonical message indexes, not positions in the demo replay projection. */
export function historyWindow<T extends { message: { id: string }; index?: number; replayAnchor?: true; liveDemo?: true }>(
	projected: readonly T[], startIndex: number, totalCount: number, restored: ReadonlySet<string>,
) {
	const rows = startIndex === 0 ? projected : projected.filter(row => row.index === undefined || row.index >= startIndex || retainDemoRow(row, restored));
	return { rows, startIndex, totalCount };
}

type Window = { from: number; gap?: { start: number; end: number } };
const includes = (w: Window, i: number) => i >= w.from && (!w.gap || i < w.gap.start || i >= w.gap.end);

function walkForward(units: readonly Weighted[], start: number, budget: number): number {
	let end = start, covered = 0;
	while (end < units.length && covered < budget) covered += weight(units[end++]!);
	return end;
}

/** Release Find-only mounts. Preserve the reader's actual viewport, not
 * just the first hit: the learner may have navigated or scrolled since. */
export function afterFind(units: readonly Weighted[], before: Window, first: number, last: number): Window {
	if (first < 0 || last < first || (includes(before, first) && includes(before, last)
		&& !(before.gap && first < before.gap.start && last >= before.gap.end))) return before;
	const tail = before.gap?.end ?? before.from;
	const start = walkBack(units, first, FILL_BATCH_PARTS);
	const stop = walkForward(units, last + 1, FILL_BATCH_PARTS);
	// If this viewport overlaps the saved older island, extend it rather
	// than evicting rows which were already mounted before Find.
	const join = before.gap && start <= before.gap.start && stop >= before.from ? before.gap : undefined;
	const from = join ? Math.min(start, before.from) : start;
	const end = join ? Math.max(stop, join.start) : stop;
	return end < tail ? { from, gap: { start: end, end: tail } } : { from: Math.min(from, tail) };
}

export function useProgressiveHistory(messages: readonly Weighted[]) {
	const [window, setWindow] = useState<Window>(() => ({ from: initialRenderFrom(messages) }));
	const renderFrom = window.from < messages.length ? window.from : initialRenderFrom(messages);
	const list = useRef(messages);
	list.current = messages;
	const checkpoint = useRef<Window | null>(null);
	const current = useRef<Window>(window);
	current.current = window;
	const loadOlder = useCallback(() => {
		setWindow(w => ({ ...w, from: nextRenderFrom(list.current, w.from < list.current.length ? w.from : initialRenderFrom(list.current)) }));
	}, []);
	const revealMessage = useCallback((index: number) => {
		if (index >= 0) setWindow(w => {
			if (includes(w, index)) return w;
			if (w.gap && index >= w.gap.start) return afterFind(list.current, { from: w.gap.end }, index, index);
			return { ...w, from: Math.min(w.from, index) };
		});
	}, []);
	const loadFollowing = useCallback(() => setWindow(w => {
		if (!w.gap) return w;
		const start = walkForward(list.current, w.gap.start, FILL_BATCH_PARTS);
		return start < w.gap.end ? { ...w, gap: { ...w.gap, start } } : { from: w.from };
	}), []);
	const beginFind = useCallback(() => {
		if (checkpoint.current) return;
		checkpoint.current = current.current;
	}, []);
	const finishFind = useCallback((first: number, last: number) => {
		const before = checkpoint.current;
		checkpoint.current = null;
		if (before) setWindow(afterFind(list.current, before, first, last));
	}, []);
	return { renderFrom, gap: window.gap, loadOlder, loadFollowing, revealMessage, beginFind, finishFind };
}

/** Read layout only when closing an actual search. Both binary searches
 * use the ordered painted entries; do not measure the whole lesson. */
export function findReadingPosition(column: Element | null, scroller: HTMLElement | null) {
	if (!scroller || !column || !scroller.clientHeight) return null;
	const rows = column.querySelectorAll<HTMLElement>("[data-history-unit]");
	const rect = scroller.getBoundingClientRect();
	const top = rect.top + scroller.clientTop, bottom = top + scroller.clientHeight;
	const firstAt = (past: (r: DOMRect) => boolean) => {
		let lo = 0, hi = rows.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (past(rows[mid]!.getBoundingClientRect())) hi = mid;
			else lo = mid + 1;
		}
		return lo;
	};
	const start = firstAt(r => r.bottom > top);
	const anchor = rows[start];
	if (!anchor || anchor.getBoundingClientRect().top >= bottom) return null;
	const end = Math.max(start, firstAt(r => r.top >= bottom) - 1);
	return { anchor, top: anchor.getBoundingClientRect().top, first: Number(anchor.dataset.historyUnit),
		last: Number(rows[end]!.dataset.historyUnit) };
}

const LOAD_OLDER_DISTANCE = 160;
// StickToBottom targets one pixel before the physical end.
export const TRANSCRIPT_TAIL_TOLERANCE = 1;
export const transcriptScrollEnd = (scroller: HTMLElement) => Math.max(0, scroller.scrollHeight - scroller.clientHeight);

const HISTORY_DECORATION = '[data-transcript-anchor], [data-history-load], .lh-transcript-space, [data-testid="transcript-prose-rule"]';

/** Anchor a painted transcript entry, not a group that may gain a seam
 * before its first entry when older context is mounted. */
function historyViewportAnchor(column: Element | null, scroller: HTMLElement | null, start: number): Element | null {
	const rows = column?.children;
	const first = rows?.item(start) ?? null;
	const top = scroller?.clientHeight && typeof scroller.getBoundingClientRect === "function"
		? scroller.getBoundingClientRect().top + scroller.clientTop
		: null;
	const belowTop = (entry: Element) => top === null || entry.getBoundingClientRect().bottom > top;
	let row = first;
	if (row && rows && !belowTop(row)) {
		// Rows follow the column's block order. Find the first candidate
		// without measuring every older group when Find is far down.
		let lo = start, hi = rows.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (belowTop(rows.item(mid)!)) hi = mid;
			else lo = mid + 1;
		}
		row = rows.item(lo);
	}
	for (; row; row = row.nextElementSibling) {
		if (row.matches(HISTORY_DECORATION) || !belowTop(row)) continue;
		const group = row.matches(".lh-transcript-assistant") ? row.firstElementChild : null;
		if (!group) return row;
		for (const entry of group.children) {
			if (!entry.matches(HISTORY_DECORATION) && belowTop(entry)) return entry;
		}
	}
	return first;
}

/** These layout-only changes don't alter searchable text. Dedicated markers
 * keep them separate from real style changes observed by Session Find. */
function markPrependLayout(element: Element, mode: "anchor" | "measure"): () => void {
	const name = "data-history-prepend";
	const previous = element.getAttribute(name);
	element.setAttribute(name, mode);
	return () => {
		if (element.getAttribute(name) !== mode) return;
		if (previous === null) element.removeAttribute(name);
		else element.setAttribute(name, previous);
	};
}

/** Measure just the inserted interval before using its height as a scroll delta.
 * An unseen upstream row would otherwise contribute an 800px estimate. */
function pinHistoryInterval(column: Element | null, after: Element | null, before: Element | null): () => void {
	const release: Array<() => void> = [];
	if (column && before?.parentElement === column) {
		for (let row = after?.parentElement === column ? after.nextElementSibling : column.firstElementChild;
			row && row !== before; row = row.nextElementSibling) {
			const painted = row.matches(".lh-transcript-action-entry") ? row.firstElementChild : row;
			if (painted?.hasAttribute("data-older-transcript-row")) release.push(markPrependLayout(painted, "measure"));
		}
	}
	return () => { for (const restore of release) restore(); };
}

function focusHistoryEntry(entry: Element | null): void {
	if (!(entry instanceof HTMLElement)) return;
	const temporary = entry.tabIndex < 0 && !entry.hasAttribute("tabindex");
	if (temporary) entry.setAttribute("tabindex", "-1");
	entry.focus({ preventScroll: true });
	if (!temporary) return;
	const release = () => { if (entry.getAttribute("tabindex") === "-1") entry.removeAttribute("tabindex"); };
	if (entry.ownerDocument.activeElement === entry) entry.addEventListener("blur", release, { once: true });
	else release();
}

function anchorContentTop(scroller: Element, anchor: Element): number {
	const scrollerTop = typeof scroller.getBoundingClientRect === "function" ? scroller.getBoundingClientRect().top : 0;
	return anchor.getBoundingClientRect().top - scrollerTop + scroller.scrollTop;
}

/** Keep an existing row at the same viewport position when older rows are
 * prepended or a middle gap is filled. At the live end, retain bottom-follow. */
export function useHistoryViewport({
	scrollElement, scrollContext, loadButton, renderFrom, prepend, historyStart, followingButton, gapMarker, gapStart, fillFollowing,
}: {
	scrollElement: HTMLElement | null;
	scrollContext: RefObject<StickToBottomContext | null>;
	loadButton: RefObject<HTMLButtonElement | null>;
	renderFrom: number;
	prepend: () => void;
	historyStart?: RefObject<HTMLElement | null>;
	followingButton?: RefObject<HTMLButtonElement | null>;
	gapMarker?: RefObject<HTMLElement | null>;
	gapStart?: number;
	fillFollowing?: () => void;
}) {
	const committed = useRef({ renderFrom, gapStart });
	const pending = useRef<{
		window: typeof committed.current;
		anchor: Element | null;
		contentTop: number;
		readerInitiated: boolean;
		findTail: { top: number; escaped: boolean } | null;
		button: HTMLButtonElement | null;
		focusedButton: HTMLButtonElement | null;
		column: Element | null;
		measureAfter: Element | null;
		measureBefore: Element | null;
	} | null>(null);
	const layoutLease = useRef<(() => void) | null>(null);
	const releaseLayout = useCallback(() => {
		const release = layoutLease.current;
		layoutLease.current = null;
		release?.();
	}, []);
	useEffect(() => releaseLayout, [releaseLayout]);
	// The source navigator already requested the target's history range.
	const sourceScroll = useRef<number | null>(null);
	const ignoreScrollEventAt = useCallback((top: number) => { sourceScroll.current = top; }, []);
	const cancelPendingAnchor = useCallback(() => { pending.current = null; releaseLayout(); }, [releaseLayout]);
	const rememberLoadFocus = useCallback((event: { currentTarget: HTMLButtonElement }) => {
		const load = pending.current;
		if (load?.button === event.currentTarget) load.focusedButton = event.currentTarget;
	}, []);
	const restoreLoadFocus = useCallback(() => {
		const scroller = scrollContext.current?.scrollRef.current ?? scrollElement;
		const column = scroller?.querySelector("[data-session-find-transcript]") ?? null;
		focusHistoryEntry(historyViewportAnchor(column, scroller, loadButton.current ? 1 : 0));
	}, [loadButton, scrollContext, scrollElement]);
	useLayoutEffect(() => {
		committed.current = { renderFrom, gapStart };
		const saved = pending.current;
		if (!saved || (saved.window.renderFrom === renderFrom && saved.window.gapStart === gapStart)) return;
		pending.current = null;
		const context = scrollContext.current;
		const scroller = context?.scrollRef.current ?? scrollElement;
		const retained = saved.anchor && scroller?.contains(saved.anchor) ? saved.anchor : null;
		if (retained && scroller) {
			const sticky = context?.state;
			const currentTop = scroller.scrollTop;
			const unpin = pinHistoryInterval(saved.column, saved.measureAfter, saved.measureBefore);
			const restoreNative = layoutLease.current;
			const anchored = currentTop + anchorContentTop(scroller, retained) - saved.contentTop;
			let top = anchored;
			if (!saved.readerInitiated) {
				// Prepare each Find batch before paint, even at the tail. A smooth
				// resize must not move this viewport before the actual Find jump.
				const end = transcriptScrollEnd(scroller);
				const tail = saved.findTail;
				const keptTail = tail && Math.abs(currentTop - tail.top) <= 0.5
					&& (!sticky?.escapedFromLock || tail.escaped) && Math.abs(end - anchored) <= TRANSCRIPT_TAIL_TOLERANCE;
				if (keptTail) top = end;
				else if (sticky?.isAtBottom) context?.stopScroll();
			}
			if (Math.abs(top - currentTop) > 0.5) {
				// Let the library recognize the Find compensation as an owned scroll,
				// not a user gesture that might release or reacquire its lock.
				if (!saved.readerInitiated && sticky) sticky.scrollTop = top;
				else scroller.scrollTop = top;
				ignoreScrollEventAt(scroller.scrollTop);
			}
			// Give the measured prefix one paint. Re-enable the browser's
			// own anchoring before returning the rows to normal visibility.
			let frame: number | undefined;
			const finish = () => {
				if (frame !== undefined) window.cancelAnimationFrame(frame);
				restoreNative?.();
				unpin();
			};
			layoutLease.current = finish;
			if (typeof window.requestAnimationFrame === "function") {
				frame = window.requestAnimationFrame(() => {
					restoreNative?.();
					frame = window.requestAnimationFrame(releaseLayout);
				});
			} else releaseLayout();
		} else releaseLayout();
		const trigger = saved.focusedButton;
		if (trigger && !trigger.isConnected) {
			const doc = trigger.ownerDocument;
			if (!doc.activeElement || doc.activeElement === doc.body) {
				if (retained) focusHistoryEntry(retained);
				else restoreLoadFocus();
			}
		}
	}, [renderFrom, gapStart, scrollContext, restoreLoadFocus, ignoreScrollEventAt, releaseLayout, scrollElement]);

	const request = useCallback((following: boolean, readerInitiated: boolean) => {
		const position = committed.current;
		const advance = following ? fillFollowing : prepend;
		if (!advance || (following ? position.gapStart === undefined : position.renderFrom === 0) || pending.current) return;
		const context = scrollContext.current;
		const scroller = context?.scrollRef.current ?? scrollElement;
		const button = following ? followingButton?.current : loadButton.current;
		const column = button?.parentElement ?? null;
		const anchor = historyViewportAnchor(column, scroller, loadButton.current ? 1 : 0);
		if (readerInitiated) context?.stopScroll();
		releaseLayout();
		// Native anchoring and our explicit offset must not both apply the same delta.
		if (anchor && scroller) layoutLease.current = markPrependLayout(scroller, "anchor");
		let before = (following ? button : historyStart?.current ?? button)?.nextElementSibling ?? null;
		let after = following ? (gapMarker?.current ?? button)?.previousElementSibling ?? null : null;
		// Seams may themselves be replaced when a range appears.
		while (before?.matches(HISTORY_DECORATION)) before = before.nextElementSibling;
		while (after?.matches(HISTORY_DECORATION)) after = after.previousElementSibling;
		pending.current = {
			window: position,
			anchor,
			contentTop: scroller && anchor ? anchorContentTop(scroller, anchor) : 0,
			readerInitiated,
			findTail: !readerInitiated && scroller && Math.abs(transcriptScrollEnd(scroller) - scroller.scrollTop) <= TRANSCRIPT_TAIL_TOLERANCE
				? { top: scroller.scrollTop, escaped: context?.state?.escapedFromLock ?? false } : null,
			button: button ?? null,
			focusedButton: button && button.ownerDocument.activeElement === button ? button : null,
			column,
			measureAfter: after,
			measureBefore: before,
		};
		if (readerInitiated) advance();
		else startTransition(advance);
	}, [loadButton, historyStart, followingButton, gapMarker, scrollContext, scrollElement, prepend, fillFollowing, releaseLayout]);
	const loadSearchBatch = useCallback(() => request(committed.current.gapStart !== undefined, false), [request]);
	const loadOlderFromScroll = useCallback(() => request(false, true), [request]);
	const loadOlderFromButton = loadOlderFromScroll;
	const loadFollowingFromButton = useCallback(() => request(true, true), [request]);

	useEffect(() => {
		if (!scrollElement || renderFrom === 0) return;
		let previous = scrollElement.scrollTop;
		const onScroll = () => {
			const top = scrollElement.scrollTop;
			const fromSourceLink = sourceScroll.current !== null && Math.abs(top - sourceScroll.current) <= 1;
			sourceScroll.current = null;
			const approachingStart = !fromSourceLink && top < previous && top <= LOAD_OLDER_DISTANCE;
			previous = top;
			if (approachingStart) loadOlderFromScroll();
		};
		const onWheel = (event: WheelEvent) => {
			// Short windows have nothing to scroll, so an upward gesture
			// over the transcript cannot generate a scroll event.
			if (event.deltaY < 0 && !event.ctrlKey && scrollElement.scrollHeight <= scrollElement.clientHeight + 1) {
				loadOlderFromScroll();
			}
		};
		scrollElement.addEventListener("scroll", onScroll, { passive: true });
		scrollElement.addEventListener("wheel", onWheel, { passive: true });
		return () => {
			scrollElement.removeEventListener("scroll", onScroll);
			scrollElement.removeEventListener("wheel", onWheel);
		};
	}, [loadOlderFromScroll, renderFrom, scrollElement]);
	return { loadOlder: loadSearchBatch, loadOlderFromScroll, loadOlderFromButton, loadFollowingFromButton, rememberLoadFocus, ignoreScrollEventAt, cancelPendingAnchor, restoreLoadFocus };
}
