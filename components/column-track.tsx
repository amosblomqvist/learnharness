"use client";
/**
 * Horizontal multi-column transcript track. Layout mode is derived in
 * `components/chat.tsx` from window width and the learner's transcript measure.
 *
 * Turns are grouped by learner exchange (`groupMessagesIntoColumns`) and flow
 * left-to-right across CSS multi-column panes, with new turns appending on the
 * right. The composer and question dock float outside the track so they stay
 * fixed while history pans underneath.
 *
 * The track pins to its right end as turns stream in, pauses auto-follow when
 * the learner scrolls left into history, and routes vertical wheel input through
 * hovered scrollbars and vertically scrollable cards before panning horizontally.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { LhViewMessage } from "@/src/core";
import { isSubagentSteer, isProbeHandoff } from "./transcript-rows";

/** `useLayoutEffect` that falls back to `useEffect` during SSR. */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Pixel tolerance from `scrollWidth - clientWidth` that still counts as pinned
 *  to the right end: streamed content grows mid-frame faster than a scroll event
 *  arrives, and sub-pixel layout rounding can leave `scrollLeft` a few pixels short. */
export const COLUMN_STICK_SLACK = 32;

/** One pane in the board: a learner exchange or standalone scaffolding message. */
export interface ColumnGroup {
	/** Stable React key: first message id, or `col-${startIndex}` when ids are empty. */
	key: string;
	/** Absolute transcript index of `messages[0]`, used for phase seams and tail state. */
	startIndex: number;
	messages: LhViewMessage[];
}

/** True for a learner-authored message that opens a new exchange (excludes
 *  sub-agent steers, probe→teach handoffs, and data-only marker cards). */
function isLearnerTurn(message: LhViewMessage): boolean {
	return message.role === "user"
		&& !isSubagentSteer(message)
		&& !isProbeHandoff(message)
		&& !(message.parts.length > 0 && message.parts.every((part) => part.type.startsWith("data-")));
}

/** Groups transcript messages into panes: each learner turn starts a pane that
 *  collects subsequent assistant replies and marker cards, while sub-agent steers
 *  and probe→teach handoffs get standalone panes. Preserves transcript order and
 *  starting indices. */
export function groupMessagesIntoColumns(messages: readonly LhViewMessage[]): ColumnGroup[] {
	const groups: ColumnGroup[] = [];
	const open = (message: LhViewMessage, index: number): ColumnGroup => {
		const group: ColumnGroup = { key: message.id || `col-${index}`, startIndex: index, messages: [message] };
		groups.push(group);
		return group;
	};
	for (const [index, message] of messages.entries()) {
		const current = groups.at(-1);
		const standalone = isSubagentSteer(message) || isProbeHandoff(message);
		if (standalone || !current || isLearnerTurn(message)) open(message, index);
		else current.messages.push(message);
	}
	return groups;
}

/** Returns the first visible block in the leftmost visible column so `ColumnTrack`
 *  can restore its horizontal viewport offset after multi-column repagination. */
export function columnAnchor(track: HTMLElement): { el: HTMLElement; left: number } | null {
	const bounds = track.getBoundingClientRect();
	for (const row of track.querySelectorAll<HTMLElement>(".lh-column-pane > *")) {
		const rect = row.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) continue;
		if (rect.right < bounds.left + 8) continue;
		return { el: row, left: rect.left };
	}
	return null;
}

/** Content fingerprint for follow-mode updates: changes when a pane is added,
 *  a message is appended to the newest pane, or streamed text grows in its last part. */
export function columnTrackSignature(groups: readonly ColumnGroup[]): string {
	const newest = groups.at(-1);
	if (!newest) return "0";
	const last = newest.messages.at(-1);
	const text = last ? last.parts.reduce((total, part) => total + (part.type === "text" ? part.text?.length ?? 0 : 0), 0) : 0;
	return `${groups.length}:${newest.messages.length}:${last?.parts.length ?? 0}:${text}`;
}

/** Minimal layout box metrics used to detect pointer hits on classic scrollbar gutters. */
export interface ScrollbarBox {
	clientWidth: number;
	clientHeight: number;
	offsetWidth: number;
	offsetHeight: number;
	scrollWidth: number;
	scrollHeight: number;
	getBoundingClientRect(): { left: number; top: number };
	/** Fragment boxes, when the caller has them. A multicol-fragmented element
	 *  has no single scrollport (see `scrollbarAxisAt`). */
	getClientRects?: () => ArrayLike<unknown>;
}

/** Returns `"y"` or `"x"` if `(clientX, clientY)` lies over `el`'s classic
 *  scrollbar gutter (`offset - client`), or `null` over content. Used by the
 *  wheel handler so vertical wheel gestures over a horizontal scrollbar scroll
 *  that bar rather than panning the track.
 *
 *  A block fragmented across board columns is never a scrollbar host, whatever
 *  its metrics say: Blink reports `offsetWidth` as the width of ALL fragments
 *  (2784 for a 896px column) while `clientWidth` is one column, so the
 *  difference looks like a 1888px gutter. Grabbing it scrolled nothing and
 *  swallowed the wheel, freezing the board over any full-height message. */
export function scrollbarAxisAt(el: ScrollbarBox, clientX: number, clientY: number): "x" | "y" | null {
	if ((el.getClientRects?.().length ?? 1) > 1) return null;
	const rect = el.getBoundingClientRect();
	const inWidth = clientX >= rect.left && clientX <= rect.left + el.offsetWidth;
	const inHeight = clientY >= rect.top && clientY <= rect.top + el.offsetHeight;
	if (!inWidth || !inHeight) return null;
	// Only treat the gutter as active when the axis actually overflows.
	const vGutter = el.offsetWidth - el.clientWidth;
	if (vGutter > 0 && el.scrollHeight > el.clientHeight + 1
		&& clientX >= rect.left + el.clientWidth) return "y";
	const hGutter = el.offsetHeight - el.clientHeight;
	if (hGutter > 0 && el.scrollWidth > el.clientWidth + 1
		&& clientY >= rect.top + el.clientHeight) return "x";
	return null;
}

/** Maximum `scrollLeft` pinning the track to its rightmost content. */
export function columnStickTarget(track: { scrollWidth: number; clientWidth: number }): number {
	return Math.max(0, track.scrollWidth - track.clientWidth);
}

/** True when `scrollLeft` is within `slack` pixels of the track's right end. */
export function columnAtRightEnd(
	track: { scrollLeft: number; scrollWidth: number; clientWidth: number },
	slack = COLUMN_STICK_SLACK,
	limit = columnStickTarget(track),
): boolean {
	return limit - track.scrollLeft <= slack;
}

/** Floor width (px) for a single board column. */
export const COLUMN_MIN_WIDTH = 200;

/** Minimum visible columns required to activate board mode so adjacent columns
 *  peek into view and establish horizontal flow. */
export const COLUMN_FIT_RATIO = 2.5;

/** Converts a Transcript-width setting (`rem`, or `null` for Full) into a board
 *  column width in px, floored at `COLUMN_MIN_WIDTH`.
 *
 *  Vertical mode renders `.lh-transcript-column` at `(setting + 1)rem` with `3rem`
 *  of horizontal padding (`px-6`), leaving `(setting - 2)rem` for message content.
 *  Using `(setting - 2)rem` as the board column width keeps line lengths identical
 *  across vertical and board layouts. Returns `null` when Transcript width is `Full`. */
export function boardColumnWidth(setting: number | null, rem: number): number | null {
	if (setting === null) return null;
	return Math.max(COLUMN_MIN_WIDTH, (setting - 2) * rem);
}

/** True when `availableWidth - padding` fits at least `COLUMN_FIT_RATIO` columns. */
export function boardFits(availableWidth: number, columnWidth: number, padding: number): boolean {
	if (!(columnWidth > 0)) return false;
	return availableWidth - padding >= COLUMN_FIT_RATIO * columnWidth;
}

export interface ColumnTrackProps {
	/** Exchange panes in transcript order (`groupMessagesIntoColumns`). */
	groups: readonly ColumnGroup[];
	/** Renders a single pane's rows. */
	renderGroup: (group: ColumnGroup) => React.ReactNode;
	/** Live streaming/pending tail appended to the newest pane. */
	tail?: React.ReactNode;
	/** Registers the track element as the transcript root for find-in-session and citations. */
	onTrackElement?: (element: HTMLDivElement | null) => void;
	/** Computed column width in px (`boardColumnWidth`); falls back to CSS `--lh-column-width`. */
	columnWidthPx?: number;
	/** Disables horizontal panning (wheel and scrollbar) while a question overlay is open.
	 * A subscribe/get pair rather than a boolean so the lock can change without
	 * re-rendering the board: the panes re-render markdown and repaginate the
	 * multicol, which is far too expensive to run on a wheel notch (2026-12-02). */
	lock?: { get: () => boolean; subscribe: (listener: () => void) => () => void };
}

/** Minimal layout box metrics for vertical scroll containment checks. */
export interface VerticalScrollerBox {
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
	overflowY?: string;
	parentElement: VerticalScrollerBox | null;
}

/** Nearest ancestor of `target` inside `track` that has `overflow-y: auto|scroll`
 *  and remaining scroll room in `delta`'s direction, or `null` if the wheel
 *  gesture should fall through to horizontal track panning. */
export function verticalScrollerAt(
	target: VerticalScrollerBox | null,
	track: VerticalScrollerBox,
	delta: number,
	overflowYOf: (el: VerticalScrollerBox) => string = el => el.overflowY ?? "",
): VerticalScrollerBox | null {
	if (delta === 0) return null;
	for (let el = target; el && el !== track; el = el.parentElement) {
		// Require explicit vertical scroll overflow: elements with `overflow-y: visible`
		// can report `scrollHeight > clientHeight` with `scrollTop === 0`, which would
		// falsely intercept downward wheel events at scroll boundaries.
		if (!/auto|scroll/.test(overflowYOf(el))) continue;
		if (el.scrollHeight <= el.clientHeight + 1) continue;
		const room = delta > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0;
		if (room) return el;
	}
	return null;
}

export function ColumnTrack({ groups, renderGroup, tail, onTrackElement, columnWidthPx, lock }: ColumnTrackProps) {
	const trackRef = useRef<HTMLDivElement | null>(null);
	const newestPaneRef = useRef<HTMLDivElement | null>(null);
	const endAirRef = useRef<HTMLDivElement | null>(null);
	const [following, setFollowing] = useState(true);
	const followingRef = useRef(following);
	followingRef.current = following;
	const signature = columnTrackSignature(groups);
	// Null on mount so the initial layout pins to the newest pane.
	const lastSignatureRef = useRef<string | null>(null);
	// Tracks the first visible block in the leftmost visible column so horizontal
	// scroll position can be compensated when multi-column flow repaginates.
	const anchorRef = useRef<{ el: HTMLElement; left: number } | null>(null);

	const pinToLatest = useCallback(() => {
		const track = trackRef.current;
		if (track) track.scrollLeft = columnStickTarget(track);
	}, []);

	// Positions `[data-testid="column-end-air"]` at the right edge of the last column
	// so the track's native scroll range includes half a column of trailing breathing room.
	const syncEndAir = useCallback(() => {
		const track = trackRef.current;
		const air = endAirRef.current;
		if (!track || !air || typeof getComputedStyle !== "function") return;
		// Measure `track.scrollWidth` with the spacer temporarily hidden so a previous
		// spacer position cannot inflate the reading during resizes. Save and restore
		// `scrollLeft` so Chromium does not clamp scroll position backward while hidden.
		const inline = air.style.display;
		const scrollLeft = track.scrollLeft;
		air.style.display = "none";
		const contentRight = track.scrollWidth - (Number.parseFloat(getComputedStyle(track).paddingInlineEnd) || 0);
		air.style.display = inline;
		if (track.scrollLeft !== scrollLeft) track.scrollLeft = scrollLeft;
		const next = Math.max(0, Math.round(contentRight));
		if ((Number.parseFloat(air.style.left) || 0) !== next) air.style.left = `${next}px`;
	}, []);

	// Restore the reading anchor's viewport offset when content changes repaginate
	// older columns while auto-follow is paused, then resync the trailing spacer.
	useIsoLayoutEffect(() => {
		const track = trackRef.current;
		if (!track) return;
		const previous = anchorRef.current;
		if (previous && previous.el.isConnected && !followingRef.current) {
			const delta = previous.el.getBoundingClientRect().left - previous.left;
			if (Math.abs(delta) > 1) track.scrollLeft += delta;
		}
		anchorRef.current = columnAnchor(track);
		syncEndAir();
		// Keyed on `signature` and `following` (not every render) because `syncEndAir`
		// forces synchronous layout reads when hiding and restoring the spacer.
	}, [signature, following]);

	// Shared pane wrapper for both empty sessions (tail-only) and message groups.
	const pane = (key: string, rows: React.ReactNode, newest: boolean) => (
		<div
			key={key}
			ref={newest ? newestPaneRef : undefined}
			data-testid="column-pane"
			data-session-find-root=""
			className="lh-column-pane space-y-4 pb-6"
		>
			{rows}
			{newest ? tail : null}
		</div>
	);

	// Pin to the right end on new turns or streamed tokens unless the learner scrolled left.
	useIsoLayoutEffect(() => {
		if (signature === lastSignatureRef.current) return;
		lastSignatureRef.current = signature;
		if (followingRef.current) pinToLatest();
	}, [signature, pinToLatest]);

	// Reposition trailing air and maintain right-end pin as async content (fonts,
	// KaTeX, diagrams, expanded blocks) or window resizes change layout dimensions.
	useEffect(() => {
		if (typeof ResizeObserver === "undefined") return;
		const track = trackRef.current;
		const observer = new ResizeObserver(() => {
			// Run `syncEndAir` before `pinToLatest` so `scrollWidth` includes the updated
			// spacer offset; pinning first would leave `scrollLeft` short and drop follow mode.
			syncEndAir();
			if (followingRef.current) pinToLatest();
		});
		if (track) observer.observe(track);
		const newest = newestPaneRef.current;
		if (newest) observer.observe(newest);
		return () => observer.disconnect();
	}, [pinToLatest, signature, syncEndAir]);

	// Update follow state and reading anchor from native scroll events without overriding `scrollLeft`.
	useEffect(() => {
		const track = trackRef.current;
		if (!track) return;
		const onScroll = () => {
			setFollowing(columnAtRightEnd(track));
			anchorRef.current = columnAnchor(track);
		};
		track.addEventListener("scroll", onScroll, { passive: true });
		return () => track.removeEventListener("scroll", onScroll);
	}, []);

	useEffect(() => {
		onTrackElement?.(trackRef.current);
		return () => onTrackElement?.(null);
	}, [onTrackElement]);

	// Route wheel gestures through hovered scrollbars and nested vertical scrollers
	// before panning the board horizontally (non-passive so `preventDefault` works).
	const lockRef = useRef(false);
	// The lock is applied from its source, not from render: `overflow-x` on the
	// scroller is what keeps the browser from panning under an open question, and
	// any prop change here would re-render every pane.
	useEffect(() => {
		if (!lock) return;
		const apply = () => {
			const locked = lock.get();
			lockRef.current = locked;
			trackRef.current?.classList.toggle("overflow-x-hidden", locked);
		};
		apply();
		return lock.subscribe(apply);
	}, [lock]);
	useEffect(() => {
		const track = trackRef.current;
		if (!track) return;
		const onWheel = (event: WheelEvent) => {
			const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
			// 1. A wheel directly over a scrollbar moves that scrollbar along its own axis
			//    (translating vertical wheel delta for horizontal bars).
			for (let el = event.target instanceof HTMLElement ? event.target : null; el && el !== track; el = el.parentElement) {
				const axis = scrollbarAxisAt(el, event.clientX, event.clientY);
				if (!axis) continue;
				if (delta !== 0) {
					if (axis === "y") el.scrollTop += delta;
					else el.scrollLeft += delta;
					event.preventDefault();
				}
				return;
			}
			// 2. Otherwise, let the nearest nested vertical scroller consume the full step
			//    until it hits its boundary, then hand off cleanly to horizontal panning.
			const nested = verticalScrollerAt(
				event.target instanceof HTMLElement ? event.target : null,
				track,
				delta,
				el => getComputedStyle(el as unknown as Element).overflowY,
			);
			if (nested) {
				nested.scrollTop += delta;
				event.preventDefault();
				return;
			}
			// 3. Pan the board horizontally unless locked by an open question overlay.
			if (lockRef.current) return;
			if (delta === 0 || track.scrollWidth <= track.clientWidth) return;
			track.scrollLeft += delta;
			event.preventDefault();
		};
		track.addEventListener("wheel", onWheel, { passive: false });
		return () => track.removeEventListener("wheel", onWheel);
	}, []);

	return (
		<div className="relative h-full min-h-0 w-full min-w-0">
			<div
				ref={trackRef}
				data-testid="column-track"
				role="log"
				aria-label="Transcript"
				className="lh-column-track"
				style={columnWidthPx ? ({ "--lh-column-width": `${Math.round(columnWidthPx)}px` } as CSSProperties) : undefined}
			>
				{/* Sized to one column width so `column-width` resolves to the learner's
					measure and additional columns spill horizontally into the track. */}
				<div data-testid="column-board" className="lh-column-board">
					{groups.length === 0
						? pane("empty", null, true)
						: groups.map((group, index) => pane(group.key, renderGroup(group), index === groups.length - 1))}
				</div>
				{/* Trailing half-column spacer positioned at `scrollWidth - paddingInlineEnd`
				    by `syncEndAir` (not a pane rect, which lags during resizes). */}
				<div data-testid="column-end-air" ref={endAirRef} aria-hidden="true" />
			</div>
			{/* Right-edge fade dissolving the trailing column into the background;
				`overflow-hidden` clips the shifted gradient box so it cannot extend body scroll. */}
			<div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
				<div
					className="absolute inset-y-0 right-0"
					style={{
						width: "calc(var(--lh-column-width, 68ch) * 0.45 + 10rem)",
						transform: "translateX(50%)",
						background: "linear-gradient(to left, var(--background) 45%, transparent)",
					}}
				/>
			</div>
		</div>
	);
}
