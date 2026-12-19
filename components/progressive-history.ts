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

/** Expose the real mounted suffix and its coordinates in the full transcript. */
export function historyWindow<T>(messages: readonly T[], startIndex: number) {
	return { rows: messages.slice(startIndex), startIndex, totalCount: messages.length };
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
function historyViewportAnchor(button: HTMLButtonElement | null, scroller: HTMLElement | null): Element | null {
	const first = button?.nextElementSibling ?? null;
	const top = scroller?.clientHeight && typeof scroller.getBoundingClientRect === "function"
		? scroller.getBoundingClientRect().top + scroller.clientTop
		: null;
	const belowTop = (entry: Element) => top === null || entry.getBoundingClientRect().bottom > top;
	let row = first;
	const rows = button?.parentElement?.children;
	if (row && rows?.item(0) === button && !belowTop(row)) {
		// Rows follow the column's block order. Find the first candidate
		// without measuring every older group when Find is far down.
		let lo = 1, hi = rows.length;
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
	const pending = useRef<{ from: number; anchor: Element | null; contentTop: number; readerInitiated: boolean } | null>(null);
	// The source navigator already requested the target's history range.
	const sourceScroll = useRef<number | null>(null);
	const ignoreScrollEventAt = useCallback((top: number) => { sourceScroll.current = top; }, []);
	const cancelPendingAnchor = useCallback(() => { pending.current = null; }, []);
	useLayoutEffect(() => {
		fromRef.current = renderFrom;
		const saved = pending.current;
		if (!saved || saved.from === renderFrom) return;
		pending.current = null;
		const context = scrollContext.current;
		const scroller = context?.scrollRef.current;
		if (!saved.readerInitiated && context?.isAtBottom) return;
		if (!saved.anchor || !scroller?.contains(saved.anchor)) return;
		const shift = anchorContentTop(scroller, saved.anchor) - saved.contentTop;
		if (Math.abs(shift) > 0.5) scroller.scrollTop += shift;
	}, [renderFrom, scrollContext]);

	const requestOlder = useCallback((readerInitiated: boolean) => {
		const from = fromRef.current;
		if (from === 0 || pending.current?.from === from) return;
		const context = scrollContext.current;
		const scroller = context?.scrollRef.current ?? scrollElement;
		const anchor = historyViewportAnchor(loadButton.current, scroller);
		if (readerInitiated) context?.stopScroll();
		pending.current = {
			from,
			anchor,
			contentTop: scroller && anchor ? anchorContentTop(scroller, anchor) : 0,
			readerInitiated,
		};
		if (readerInitiated) prepend();
		else startTransition(prepend);
	}, [loadButton, scrollContext, scrollElement, prepend]);
	const loadOlder = useCallback(() => requestOlder(false), [requestOlder]);
	const loadOlderFromScroll = useCallback(() => requestOlder(true), [requestOlder]);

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
	return { loadOlder, loadOlderFromScroll, ignoreScrollEventAt, cancelPendingAnchor };
}
