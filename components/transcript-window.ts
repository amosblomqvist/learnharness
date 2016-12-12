import { textPartMessageId, type LhViewMessage } from "@/src/core";

/** Number of trailing projected view messages rendered on initial session mount.
 *  Short sessions (<= 30 view messages) render in full with zero overhead; long
 *  sessions avoid mounting hundreds of KaTeX/SVG/iframe subtrees in one frame. */
export const INITIAL_VISIBLE_MESSAGES = 30;

/** Number of additional older view messages prepended per upward-scroll batch or click. */
export const LOAD_EARLIER_STEP = 30;

/** Distance from the top of the transcript scroller (px) at which scrolling
 *  upward automatically prepends the next batch of earlier messages. */
export const AUTO_LOAD_TOP_THRESHOLD_PX = 320;

/** Compute the inclusive start index into `messages` for a trailing window of
 *  `visibleCount` items. */
export function computeVisibleStart(total: number, visibleCount: number): number {
	if (total <= 0) return 0;
	const clamped = Number.isFinite(visibleCount) ? Math.max(0, Math.floor(visibleCount)) : total;
	return Math.max(0, total - clamped);
}

/** Find the projected view-message index that owns a native `messageId`
 *  (matching either the view group's id, a part's `sourceMessageId`, or the
 *  source message encoded in a text part's id). Returns -1 if not found. */
export function findViewMessageIndexForSourceId(
	messages: readonly LhViewMessage[],
	messageId: string,
): number {
	if (!messageId) return -1;
	for (let i = 0; i < messages.length; i++) {
		const m = messages[i]!;
		if (m.id === messageId) return i;
		for (const part of m.parts) {
			if (part.sourceMessageId === messageId) return i;
			if (part.type === "text" && textPartMessageId(part.id) === messageId) return i;
		}
	}
	return -1;
}

/** Minimum `visibleCount` required so `targetIndex` (plus `contextAbove` earlier
 *  messages) is inside the rendered tail window. Never shrinks `currentVisibleCount`. */
export function visibleCountToIncludeIndex(
	total: number,
	targetIndex: number,
	currentVisibleCount: number,
	contextAbove = 2,
): number {
	if (targetIndex < 0 || targetIndex >= total) return currentVisibleCount;
	const desiredStart = Math.max(0, targetIndex - Math.max(0, contextAbove));
	const needed = total - desiredStart;
	return Math.max(currentVisibleCount, needed);
}

/** True only when the learner is actively scrolling UPWARD toward the top of a
 *  tall scroller while earlier messages remain hidden. Guards against triggering
 *  cascading loads during initial mount / stick-to-bottom jumps. */
export function shouldAutoLoadEarlier(input: {
	hiddenCount: number;
	scrollTop: number;
	prevScrollTop: number;
	scrollHeight: number;
	clientHeight: number;
	threshold?: number;
}): boolean {
	const {
		hiddenCount,
		scrollTop,
		prevScrollTop,
		scrollHeight,
		clientHeight,
		threshold = AUTO_LOAD_TOP_THRESHOLD_PX,
	} = input;
	if (hiddenCount <= 0) return false;
	if (scrollHeight <= clientHeight + 80) return false;
	if (scrollTop >= prevScrollTop) return false;
	return scrollTop <= threshold;
}
