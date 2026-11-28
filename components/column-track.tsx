"use client";
/**
 * THE COLUMN TRACK (column-layout wave, T4): the board transcript's turns laid
 * left-to-right as panes that pan horizontally. The board is not a setting: it
 * is what the transcript becomes when the learner's measure fits the session
 * area as a pane (components/chat.tsx decides).
 * The dock (composer / question / practice) is NOT a pane: it floats over the
 * bottom of the board, pinned to the window, so it stays reachable wherever the
 * learner has panned to and never scrolls away with the board.
 *
 * The grouping IS the layout's grammar (groupMessagesIntoColumns): one pane
 * per learner exchange — a learner message and the teacher's reply to it —
 * and a pane of its own for scaffolding that is not an exchange (a sub-agent
 * steer delivery, the probe→teach handoff). New turns append on the right and
 * older ones move left; a pane's own content scrolls vertically inside it
 * (globals.css .lh-column-pane).
 *
 * The track follows the newest pane: while it sits at its right end, every new
 * turn and every streamed token pins it there again. A learner who pans back
 * into history stops the follow — the pane being read must not slide away
 * under them — and the "Jump to latest →" pill resumes it.
 *
 * Mouse-wheel vertical-to-horizontal remapping is deliberately NOT here: it is
 * deferred (plan §Rejected alternatives).
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { LhViewMessage } from "@/src/core";
import { isSubagentSteer, isProbeHandoff } from "./transcript-rows";

/** useLayoutEffect that is silent during SSR (client components still render on the server in Next). */
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** How close to the track's right end still counts as following the newest
 *  pane: fractional layout widths and a still-growing pane's first frame must
 *  not read as the learner scrolling into history. */
export const COLUMN_STICK_SLACK = 32;

/** One column pane: a learner exchange, or one piece of standalone
 *  scaffolding (see groupMessagesIntoColumns). */
export interface ColumnGroup {
	/** Stable pane/React identity: the first message's id, or the group's
	 *  position for legacy transcripts whose ids are empty. */
	key: string;
	/** The first message's index in the transcript — rows decide the phase
	 *  seam and the streaming tail from absolute positions. */
	startIndex: number;
	messages: LhViewMessage[];
}

/** A learner's own turn: the message that opens an exchange. Mirrors the
 *  transcript's own branches — scaffolding deliveries (sub-agent steer, the
 *  probe→teach handoff) and marker cards (custom-message data parts, which
 *  render as cards rather than speech) are not learner turns. */
function isLearnerTurn(message: LhViewMessage): boolean {
	return message.role === "user"
		&& !isSubagentSteer(message)
		&& !isProbeHandoff(message)
		&& !(message.parts.length > 0 && message.parts.every((part) => part.type.startsWith("data-")));
}

/** The layout's grouping: every learner exchange is ONE pane (its learner
 *  message plus the teacher's replies and any marker cards that follow it),
 *  while a sub-agent steer delivery or a probe→teach handoff — never part of
 *  an exchange, never a user bubble — is a pane of its own. Messages keep
 *  their transcript order and index (startIndex), so a pane renders exactly
 *  the rows the vertical column would render at that position. */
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

/** The block the learner is reading: the first visible box inside the
 *  leftmost visible column. Repagination moves every block to a new column, so
 *  this is the reference the board keeps in place across a content change (a
 *  click that expands a thinking block, a streamed token, a card that grows). */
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

/** What the stick-to-right controller watches (pure, exported for tests): a
 *  new pane, a new message inside the newest pane, or text arriving in its
 *  last message — streaming appends inside one part, so its length is the
 *  only signal a token produces. */
export function columnTrackSignature(groups: readonly ColumnGroup[]): string {
	const newest = groups.at(-1);
	if (!newest) return "0";
	const last = newest.messages.at(-1);
	const text = last ? last.parts.reduce((total, part) => total + (part.type === "text" ? part.text?.length ?? 0 : 0), 0) : 0;
	return `${groups.length}:${newest.messages.length}:${last?.parts.length ?? 0}:${text}`;
}

/** The scrollLeft that pins the track to its newest (rightmost) pane. */
export function columnStickTarget(track: { scrollWidth: number; clientWidth: number }): number {
	return Math.max(0, track.scrollWidth - track.clientWidth);
}

/** Following = the track sits at its right end. Scrolling left into history
 *  (or a reveal that centred an older pane) stops the follow; reaching the
 *  right end again — by hand or through Jump to latest — resumes it. */
export function columnAtRightEnd(track: { scrollLeft: number; scrollWidth: number; clientWidth: number }, slack = COLUMN_STICK_SLACK): boolean {
	return columnStickTarget(track) - track.scrollLeft <= slack;
}

/** The horizontal layout needs room for at least two panes to be a layout at
 *  all; below that the transcript falls back to vertical reading. */
export const COLUMN_MIN_FIT = 2;

/** How many panes of `columnWidth` fit side by side in `availableWidth`, with
 *  `gap` between neighbours. Negative slack clamps to zero. */
export function columnsThatFit(availableWidth: number, columnWidth: number, gap: number): number {
	if (!(columnWidth > 0)) return 0;
	return Math.max(0, Math.floor((availableWidth + gap) / (columnWidth + gap)));
}

/** Slack between a pane and the session area that still counts as "the pane
 *  fits": the two layouts measure the area a few pixels apart (the vertical
 *  tree carries its own scrollbar), and that difference must not flip the
 *  decision back and forth. */
export const COLUMN_FIT_SLACK = 24;

/** How far past the exact two-pane width the session area must move before
 *  the layout switches. The two layouts measure the area differently, so at the
 *  knife edge an unlatched test flips board ↔ vertical column on every observer
 *  callback: a full-screen blink. */
export const COLUMN_FIT_HYSTERESIS = 0.04;

/** The latched fit decision (pure, exported for tests): the width a board needs
 *  for COLUMN_MIN_FIT panes, widened by the hysteresis in the direction that
 *  keeps the current layout. */
export function switchLayoutDecision(
	current: boolean | null,
	availableWidth: number,
	columnWidth: number,
	gap: number,
	padding: number,
	minimum = COLUMN_MIN_FIT,
): boolean {
	const inner = availableWidth - padding;
	const needed = minimum * columnWidth + (minimum - 1) * gap;
	if (!(columnWidth > 0) || !(needed > 0)) return false;
	if (current === true) return inner >= needed * (1 - COLUMN_FIT_HYSTERESIS);
	if (current === false) return inner >= needed * (1 + COLUMN_FIT_HYSTERESIS);
	return inner >= needed;
}

/** Whether the session area is wide enough to lay turns out as columns. */
export function trackFitsColumns(availableWidth: number, columnWidth: number, gap: number, minimum = COLUMN_MIN_FIT): boolean {
	return columnsThatFit(availableWidth, columnWidth, gap) >= minimum;
}

export interface ColumnTrackProps {
	/** One pane per group, in transcript order (groupMessagesIntoColumns). */
	groups: readonly ColumnGroup[];
	/** One pane's rows; the caller owns what a row is. */
	renderGroup: (group: ColumnGroup) => React.ReactNode;
	/** The live tail of the newest turn (placeholder, compaction, errors) —
	 *  the last pane's, since that is where the newest turn is. */
	tail?: React.ReactNode;
	/** Reports the track as the session's transcript scope (citation reveal
	 *  and the selection toolbar read it). */
	onTrackElement?: (element: HTMLDivElement | null) => void;
	/** The measure the board actually uses, in px, when the learner's
	 *  transcript width has to be clamped to keep two panes on screen. Unset
	 *  = the stylesheet's --lh-column-width. */
	columnWidthPx?: number;
	/** Wheel past the right end of the transcript: the learner is asking for
	 *  the waiting question, so the dock pulls it up. */
	onPullQuestion?: () => void;
	/** Wheel back from the right end: they are done with the question. */
	onRetireQuestion?: () => void;
}

export function ColumnTrack({ groups, renderGroup, tail, onTrackElement, onPullQuestion, onRetireQuestion, columnWidthPx }: ColumnTrackProps) {
	const trackRef = useRef<HTMLDivElement | null>(null);
	const newestPaneRef = useRef<HTMLDivElement | null>(null);
	const [following, setFollowing] = useState(true);
	const followingRef = useRef(following);
	followingRef.current = following;
	const signature = columnTrackSignature(groups);
	// Null on mount: the first run pins the freshly laid-out track to its newest
	// pane (a session opens on the latest turn, exactly like the vertical column).
	const lastSignatureRef = useRef<string | null>(null);
	// The block the learner is reading, and where it sat. Multi-column flow
	// re-paginates the WHOLE board whenever any block changes height, so a click
	// in the newest rows silently moves every older block to another column: the
	// reader stays at the same scrollLeft and their history is gone. This anchor
	// is scrolled back into place after every render.
	const anchorRef = useRef<{ el: HTMLElement; left: number } | null>(null);

	const pinToLatest = useCallback(() => {
		const track = trackRef.current;
		if (track) track.scrollLeft = columnStickTarget(track);
	}, []);

	// Keep the anchor where the learner left it. Reading the previous anchor's
	// new position and correcting scrollLeft by that delta restores the view even
	// though the fragment moved to a different column (or a different scroll
	// range entirely). Following the newest pane takes precedence: while the
	// track sits at its right end the board is meant to move.
	useIsoLayoutEffect(() => {
		const track = trackRef.current;
		if (!track) return;
		const previous = anchorRef.current;
		if (previous && previous.el.isConnected && !followingRef.current) {
			const delta = previous.el.getBoundingClientRect().left - previous.left;
			if (Math.abs(delta) > 1) track.scrollLeft += delta;
		}
		anchorRef.current = columnAnchor(track);
	});

	const jumpToLatest = useCallback(() => {
		pinToLatest();
		setFollowing(true);
	}, [pinToLatest]);

	// New/streaming content pins the track to its right end — unless the
	// learner panned back into history, in which case their pane stays put.
	useIsoLayoutEffect(() => {
		if (signature === lastSignatureRef.current) return;
		lastSignatureRef.current = signature;
		if (followingRef.current) pinToLatest();
	}, [signature, pinToLatest]);

	// The transcript keeps growing after the first paint (fonts, KaTeX, diagrams,
	// a streamed turn) and that growth happens without a signature change — a
	// click that expands a thinking block is the same thing: the newest pane gets
	// taller and the board has to follow it, or the new content lands off-screen.
	// The track's own box never changes size in that case, so observe the newest
	// pane (and the track, for window resizes).
	useEffect(() => {
		if (typeof ResizeObserver === "undefined") return;
		const track = trackRef.current;
		const observer = new ResizeObserver(() => {
			if (followingRef.current) pinToLatest();
		});
		if (track) observer.observe(track);
		const newest = newestPaneRef.current;
		if (newest) observer.observe(newest);
		return () => observer.disconnect();
	}, [pinToLatest, signature]);

	// The scroll position IS the follow state: a scroll event that leaves the
	// right end is the learner (or a reveal) moving into history.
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

	// Vertical wheel moves the track horizontally (this layout has no vertical
	// scroll of its own). Native listener: React's onWheel is passive and could
	// not prevent the page from scrolling instead.
	//
	// The ends of the board are the dock's wheel gestures (owner, 2026-11-28):
	// past the newest pane a wheel FORWARD pulls the waiting question up, and a
	// wheel BACK from that end puts it away again.
	const pullRef = useRef(onPullQuestion);
	pullRef.current = onPullQuestion;
	const retireRef = useRef(onRetireQuestion);
	retireRef.current = onRetireQuestion;
	useEffect(() => {
		const track = trackRef.current;
		if (!track) return;
		const onWheel = (event: WheelEvent) => {
			if (track.scrollWidth <= track.clientWidth) return;
			const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
			if (delta === 0) return;
			const max = track.scrollWidth - track.clientWidth;
			const atEnd = track.scrollLeft >= max - 1;
			// Overscroll at the newest pane: the gesture belongs to the dock, not
			// the board, so it never pans (and never rubber-bands) past the end.
			if (atEnd && delta > 0) {
				pullRef.current?.();
				event.preventDefault();
				return;
			}
			if (atEnd && delta < 0) retireRef.current?.();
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
				{/* The fragmented box is exactly ONE column wide, so the browser's
				 * used column width IS the learner's measure; every further column
				 * is an overflow column spilling to the right inside the track. A
				 * multicol as wide as the whole track would resolve to a single
				 * column of track width — cards laid out 1350px wide in a 650px
				 * pane (owner's report, 2026-11-28). */}
				<div data-testid="column-board" className="lh-column-board">
				{groups.length === 0 && (
					<div data-testid="column-pane" data-session-find-root="" className="lh-column-pane space-y-4 pb-6">
						{tail}
					</div>
				)}
				{groups.map((group, index) => (
					<div
						key={group.key}
						ref={index === groups.length - 1 ? newestPaneRef : undefined}
						data-testid="column-pane"
						data-session-find-root=""
						className="lh-column-pane space-y-4 pb-6"
					>
						{renderGroup(group)}
						{index === groups.length - 1 ? tail : null}
					</div>
				))}
				</div>
			</div>
			{!following && (
				<button
					type="button"
					data-testid="column-jump-latest"
					onClick={jumpToLatest}
				className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 cursor-pointer rounded-full border bg-background px-3 py-1 font-ui text-xs text-foreground shadow-sm transition-colors hover:bg-accent"
				>
					Jump to latest →
				</button>
			)}
		</div>
	);
}
