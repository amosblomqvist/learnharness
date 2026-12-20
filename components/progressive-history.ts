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

type Weighted = { parts: readonly unknown[] };
const weight = (message: Weighted | undefined) => Math.max(1, message?.parts.length ?? 1);

/** Walk back until the budget is covered, keeping each message whole. */
function walkBack(messages: readonly Weighted[], end: number, budget: number): number {
	let from = end;
	let covered = 0;
	while (from > 0 && covered < budget) covered += weight(messages[--from]);
	return from;
}

/** The initial window agrees across the server render and hydration. */
export function initialRenderFrom(messages: readonly Weighted[]): number {
	return walkBack(messages, messages.length, INITIAL_RECENT_PARTS);
}

export function nextRenderFrom(messages: readonly Weighted[], from: number): number {
	return walkBack(messages, Math.min(from, messages.length), FILL_BATCH_PARTS);
}

/** Use canonical message indexes, not positions in the demo replay projection.
 * Keep live replay anchors and the owners of restored demo tabs mounted. */
export function historyWindow<T extends { message: { id: string }; index?: number; replayAnchor?: true }>(
	projected: readonly T[], startIndex: number, totalCount: number, restored: ReadonlySet<string>,
) {
	const rows = startIndex === 0 ? projected : projected.filter(row => row.index === undefined || row.index >= startIndex || row.replayAnchor || restored.has(row.message.id));
	return { rows, startIndex, totalCount };
}

export function useProgressiveHistory(messages: readonly Weighted[]) {
	const [from, setFrom] = useState(() => initialRenderFrom(messages));
	const renderFrom = from < messages.length ? from : initialRenderFrom(messages);
	const messagesRef = useRef(messages);
	messagesRef.current = messages;
	const loadOlder = useCallback(() => {
		setFrom((current) => {
			const list = messagesRef.current;
			return nextRenderFrom(list, current < list.length ? current : initialRenderFrom(list));
		});
	}, []);
	const revealMessage = useCallback((index: number) => {
		if (index >= 0) setFrom((current) => Math.min(current, index));
	}, []);
	return { renderFrom, loadOlder, revealMessage };
}

const LOAD_OLDER_DISTANCE = 160;

const HISTORY_DECORATION = '[data-transcript-anchor], .lh-transcript-space, [data-testid="transcript-prose-rule"]';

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

/** Measure just the new prefix before using its height as a scroll delta.
 * An unseen upstream row would otherwise contribute an 800px estimate. */
function pinHistoryPrefix(column: Element | null, retainedFirst: Element | null): () => void {
	const release: Array<() => void> = [];
	if (column && retainedFirst?.parentElement === column) {
		for (let row = column.firstElementChild; row && row !== retainedFirst; row = row.nextElementSibling) {
			if (row instanceof HTMLElement && row.hasAttribute("data-older-transcript-row")) {
				release.push(markPrependLayout(row, "measure"));
			}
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

/** Keep an existing row at the same viewport position when older rows
 * are prepended. At the live end, retain the normal bottom-follow behavior. */
export function useHistoryViewport({
	scrollElement, scrollContext, loadButton, renderFrom, prepend,
}: {
	scrollElement: HTMLElement | null;
	scrollContext: RefObject<StickToBottomContext | null>;
	loadButton: RefObject<HTMLButtonElement | null>;
	renderFrom: number;
	prepend: () => void;
}) {
	const fromRef = useRef(renderFrom);
	const pending = useRef<{
		from: number;
		anchor: Element | null;
		contentTop: number;
		readerInitiated: boolean;
		focusedButton: HTMLButtonElement | null;
		column: Element | null;
		retainedFirst: Element | null;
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
	const restoreLoadFocus = useCallback(() => {
		const scroller = scrollContext.current?.scrollRef.current ?? scrollElement;
		const column = scroller?.querySelector("[data-session-find-transcript]") ?? null;
		focusHistoryEntry(historyViewportAnchor(column, scroller, loadButton.current ? 1 : 0));
	}, [loadButton, scrollContext, scrollElement]);
	useLayoutEffect(() => {
		fromRef.current = renderFrom;
		const saved = pending.current;
		if (!saved || saved.from === renderFrom) return;
		pending.current = null;
		const context = scrollContext.current;
		const scroller = context?.scrollRef.current ?? scrollElement;
		if (!saved.readerInitiated && context?.isAtBottom) { releaseLayout(); return; }
		const retained = saved.anchor && scroller?.contains(saved.anchor) ? saved.anchor : null;
		if (retained && scroller) {
			const unpin = pinHistoryPrefix(saved.column, saved.retainedFirst);
			const restoreNative = layoutLease.current;
			const shift = anchorContentTop(scroller, retained) - saved.contentTop;
			if (Math.abs(shift) > 0.5) scroller.scrollTop += shift;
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
	}, [renderFrom, scrollContext, restoreLoadFocus, releaseLayout, scrollElement]);

	const requestOlder = useCallback((readerInitiated: boolean, preserveControlFocus = false) => {
		const from = fromRef.current;
		if (from === 0 || pending.current?.from === from) return;
		const context = scrollContext.current;
		const scroller = context?.scrollRef.current ?? scrollElement;
		const button = loadButton.current;
		const column = button?.parentElement ?? null;
		const anchor = historyViewportAnchor(column, scroller, 1);
		if (readerInitiated) context?.stopScroll();
		releaseLayout();
		// Native anchoring and our explicit offset must not both apply
		// the same prepend delta.
		if (anchor && scroller) layoutLease.current = markPrependLayout(scroller, "anchor");
		pending.current = {
			from,
			anchor,
			contentTop: scroller && anchor ? anchorContentTop(scroller, anchor) : 0,
			readerInitiated,
			focusedButton: preserveControlFocus && button?.ownerDocument.activeElement === button ? button : null,
			column,
			retainedFirst: button?.nextElementSibling ?? null,
		};
		if (readerInitiated) prepend();
		else startTransition(prepend);
	}, [loadButton, scrollContext, scrollElement, prepend, releaseLayout]);
	const loadOlder = useCallback(() => requestOlder(false), [requestOlder]);
	const loadOlderFromScroll = useCallback(() => requestOlder(true), [requestOlder]);
	const loadOlderFromButton = useCallback(() => requestOlder(true, true), [requestOlder]);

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
	return { loadOlder, loadOlderFromScroll, loadOlderFromButton, ignoreScrollEventAt, cancelPendingAnchor, restoreLoadFocus };
}
