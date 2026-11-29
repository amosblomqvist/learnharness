"use client";
/**
 * THE COLUMN TRACK (column-layout wave, T4): the board transcript's turns laid
 * left-to-right as panes that pan horizontally. The board is not a setting: it
 * is what the transcript becomes when the learner's measure fits the session
 * area as a pane (components/chat.tsx decides).
 * The dock is NOT a pane: the composer and the practice dock float over the
 * bottom of the board, pinned to the window, so they stay reachable wherever
 * the learner has panned to and never scroll away with the board. A waiting
 * question is the exception — it is the document's own last blocks,
 * portalled in by components/chat.tsx.
 *
 * The grouping IS the layout's grammar (groupMessagesIntoColumns): one pane
 * per learner exchange — a learner message and the teacher's reply to it —
 * and a pane of its own for scaffolding that is not an exchange (a sub-agent
 * steer delivery, the probe→teach handoff). New turns append on the right and
 * older ones move left; the TRACK is the vertical scroller as well as the
 * horizontal one (globals.css .lh-column-track), because a two-axis multicol
 * cannot scroll one column on its own.
 *
 * The track follows the newest pane: while it sits at its right end, every new
 * turn and every streamed token pins it there again. A learner who pans back
 * into history stops the follow — the pane being read must not slide away
 * under them — and the "Jump to latest →" pill resumes it.
 *
 * A vertical wheel pans the board. Two things come first: a wheel ON a
 * scrollbar moves that bar (the mechanism is scrollbarAxisAt), and a card under
 * the pointer that can still move vertically takes the whole step
 * (verticalScrollerAt). Only when neither applies does the step pan the board.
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

/** The box's scrollbar gutters, from the difference between its border box and
 *  its content box: an 8px bar reads as 8 (the app styles one, app/globals.css).
 *  Overlay scrollbars read as 0 and take no pointer room, so there is nothing
 *  to hit — correctly. */
export interface ScrollbarBox {
	clientWidth: number;
	clientHeight: number;
	offsetWidth: number;
	offsetHeight: number;
	scrollWidth: number;
	scrollHeight: number;
	getBoundingClientRect(): { left: number; top: number };
}

/** Which of `el`'s scrollbars the pointer sits ON, if any: "y" for the
 *  vertical bar, "x" for the horizontal one, null for the content.
 *
 *  Wheeling on a bar moves THAT bar, either axis (owner, 2026-11-28: "if mouse
 *  is on a scrollbar, scrolling scrolls that bar" — "should work for
 *  horizontal bars as well"). The axis matters because a vertical wheel over a
 *  horizontal bar does nothing natively, so the handler must translate it. */
export function scrollbarAxisAt(el: ScrollbarBox, clientX: number, clientY: number): "x" | "y" | null {
	const rect = el.getBoundingClientRect();
	const inWidth = clientX >= rect.left && clientX <= rect.left + el.offsetWidth;
	const inHeight = clientY >= rect.top && clientY <= rect.top + el.offsetHeight;
	if (!inWidth || !inHeight) return null;
	// A gutter exists only where there is something to scroll.
	const vGutter = el.offsetWidth - el.clientWidth;
	if (vGutter > 0 && el.scrollHeight > el.clientHeight + 1
		&& clientX >= rect.left + el.clientWidth) return "y";
	const hGutter = el.offsetHeight - el.clientHeight;
	if (hGutter > 0 && el.scrollWidth > el.clientWidth + 1
		&& clientY >= rect.top + el.clientHeight) return "x";
	return null;
}

/** The scrollLeft that pins the track to its newest (rightmost) pane. */
export function columnStickTarget(track: { scrollWidth: number; clientWidth: number }): number {
	return Math.max(0, track.scrollWidth - track.clientWidth);
}

/** Following = the track sits at its right end. Scrolling left into history
 *  (or a reveal that centred an older pane) stops the follow; reaching the
 *  right end again — by hand or through Jump to latest — resumes it. */
export function columnAtRightEnd(
	track: { scrollLeft: number; scrollWidth: number; clientWidth: number },
	slack = COLUMN_STICK_SLACK,
	limit = columnStickTarget(track),
): boolean {
	return limit - track.scrollLeft <= slack;
}

/** The narrowest column the board will draw (owner, 2026-11-28). */
export const COLUMN_MIN_WIDTH = 200;

/** The board appears once the session area holds this many columns of the
 *  learner's measure: at 2.5 the next column is already on screen, so the
 *  turns visibly continue to the right instead of sitting in one wide column
 *  that happens to be panned (owner, 2026-11-28). */
export const COLUMN_FIT_RATIO = 2.5;

/** The board column for a Transcript-width setting: the same text measure the
 *  vertical transcript gives at that setting, floored at COLUMN_MIN_WIDTH.
 *
 *  Vertical, the transcript box is (setting + 1)rem wide and its text is that
 *  minus 3rem of column padding minus the message's own ~34px — 82px in, and
 *  16px per setting step. A board column is the box the text sits in, and the
 *  pane adds that same ~34px, so the column is (setting - 2)rem: one setting,
 *  one line length, whether the turns read down or across (owner,
 *  2026-11-28 — the switch must not resize the text).
 *
 *  null = Full, which has no measure and therefore no board — it reads as the
 *  plain vertical transcript. */
export function boardColumnWidth(setting: number | null, rem: number): number | null {
	if (setting === null) return null;
	return Math.max(COLUMN_MIN_WIDTH, (setting - 2) * rem);
}

/** The board takes over when the session area (minus the track's own padding)
 *  is at least COLUMN_FIT_RATIO columns wide. */
export function boardFits(availableWidth: number, columnWidth: number, padding: number): boolean {
	if (!(columnWidth > 0)) return false;
	return availableWidth - padding >= COLUMN_FIT_RATIO * columnWidth;
}

/** The boxes the column edge must not cut in two: an expression (inline or
 *  display), a picture, a code block, a table. */
export const COLUMN_JUMP_SELECTOR = '.katex, .katex-display, img, svg, pre, [data-testid="md-table"]';

/** Tags that cannot take a forced column break, so a mark on one would do
 *  nothing: it has to climb to the block that owns the line. */
const INLINE_TAGS = new Set([
	"SPAN", "STRONG", "EM", "B", "I", "A", "CODE", "SUB", "SUP", "SMALL", "MARK", "U", "S",
	"KBD", "ABBR", "CITE", "Q", "TIME", "VAR", "DFN", "LABEL", "TD", "TH", "MATH", "MI",
	"MROW", "MTEXT", "MN", "MO", "MSUP", "MSUB", "MFRAC", "MSQRT", "MTABLE", "MTR", "MTD",
]);

/** A box that crosses the column's bottom edge: its top is above the edge and
 *  its bottom below it. Touching the edge exactly (within a pixel) is a fit. */
export function crossesColumnBottom(rect: { top: number; bottom: number }, columnBottom: number): boolean {
	return rect.top < columnBottom - 1 && rect.bottom > columnBottom + 1;
}

interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

function overlaps(a: Box, b: Box, slack = 2): boolean {
	return a.left < b.right - slack && a.right > b.left + slack && a.top < b.bottom - slack && a.bottom > b.top + slack;
}

/** The bug this guards against, in the owner's words (2026-11-29): "text moves
 *  to next column with holes where inline math should be and inline math is
 *  displayed at bottom of previous column". Blink pushed the line's WORDS into
 *  the next column and painted the atomic inline that was on that line at the
 *  bottom of the column it left, so the box is not crossing the edge at all — it
 *  sits entirely inside the wrong column. The block's own fragments are the
 *  truth: a box that overlaps none of them has been left behind by its own
 *  paragraph. */
export function leftBehind(rect: Box, fragments: readonly Box[]): boolean {
	if (!fragments.length) return false;
	return !fragments.some(fragment => overlaps(rect, fragment));
}

/** True when something between `el` and `stopAt` is a scroll container: a
 *  forced break cannot reach inside one, so the mark would be a no-op. */
export function insideScroller(el: HTMLElement, stopAt: HTMLElement): boolean {
	if (typeof getComputedStyle !== "function") return false;
	for (let node = el.parentElement; node && node !== stopAt; node = node.parentElement) {
		const overflow = getComputedStyle(node).overflowY;
		if (overflow !== "visible" && overflow !== "clip") return true;
	}
	return false;
}

/** The block that carries the break for a cut box: the nearest ancestor a
 *  forced column break applies to. An inline formula sits in the paragraph
 *  that must move, not in a span. */
export function jumpTarget(el: HTMLElement, stopAt?: HTMLElement): HTMLElement | null {
	let node: HTMLElement | null = el;
	while (node && INLINE_TAGS.has(node.tagName)) node = node.parentElement;
	if (!node) return null;
	if (stopAt && (node === stopAt || node.contains(stopAt))) return null;
	if (node.hasAttribute("data-testid") && ["column-board", "column-track", "column-pane"].includes(node.getAttribute("data-testid") ?? "")) return null;
	return node;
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
}

/** The box a vertical wheel should scroll instead of the board: the nearest
 *  ancestor of `target` (up to, never including, the track) that can still
 *  move vertically in the wheel's direction. A card that scrolls itself takes
 *  the gesture, and so does the question card (owner, 2026-11-29: "scrolling on
 *  a card that can be scrolled vertically should scroll through it vertically
 *  instead of global horizontal scroll"). At its end the board pans again, so
 *  the gesture is never swallowed. */
export interface VerticalScrollerBox {
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
	overflowY?: string;
	parentElement: VerticalScrollerBox | null;
}

export function verticalScrollerAt(
	target: VerticalScrollerBox | null,
	track: VerticalScrollerBox,
	delta: number,
	overflowYOf: (el: VerticalScrollerBox) => string = el => el.overflowY ?? "",
): VerticalScrollerBox | null {
	if (delta === 0) return null;
	for (let el = target; el && el !== track; el = el.parentElement) {
		// Only a box that really scrolls owns the wheel. Content that merely
		// overflows a visible box (a long paragraph, a tall wrapper) reports
		// scrollHeight over clientHeight and scrollTop pinned at 0: counting it
		// made the wheel die on the way down and pass on the way up, which is
		// the asymmetry this rule exists to remove (owner, 2026-11-29:
		// "weirdly baised towards scrolling up, scrolling down never takes
		// priority").
		if (!/auto|scroll/.test(overflowYOf(el))) continue;
		if (el.scrollHeight <= el.clientHeight + 1) continue;
		const room = delta > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0;
		if (room) return el;
	}
	return null;
}

export function ColumnTrack({ groups, renderGroup, tail, onTrackElement, columnWidthPx }: ColumnTrackProps) {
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
	// The blocks moved off a cut line, and the board the marks were decided on.
	const jumpStateRef = useRef<{ signature: string; sizeKey: string; marks: Set<HTMLElement> }>({
		signature: "",
		sizeKey: "",
		marks: new Set(),
	});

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

	// One pane, whichever shape it takes: the empty-session pane (which holds
	// nothing but the live tail) and a group's pane share every attribute, so
	// they are built here rather than twice in the markup.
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
			// Nothing here writes the scroll position back: a held bar stays exactly
			// where the browser put it, which is the whole point.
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

	// A vertical wheel pans the board horizontally. Native listener: React's
	// onWheel is passive and could not prevent the page from scrolling instead.
	useEffect(() => {
		const track = trackRef.current;
		if (!track) return;
		const onWheel = (event: WheelEvent) => {
			const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
			// A wheel ON a scrollbar is that bar's own gesture, at any depth: a
			// card's vertical bar, a formula's horizontal one. Scroll THAT bar,
			// on ITS axis, instead of panning the board under the pointer. The
			// vertical wheel is translated for a horizontal bar, because a
			// vertical wheel over one does nothing on its own.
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
			// One rule, both directions, same speed: while a card under the pointer
			// can still move vertically, the whole step goes to it; the moment it
			// cannot, the whole step pans the board. No share of the step is
			// carved off by how much room the card had left, so a slow gesture and
			// a fast one behave the same (owner, 2026-11-29: "not sure im a fan of
			// speed here we are not doing tactile"). The gesture is consumed
			// either way, so nothing scrolls twice.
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
			if (delta === 0 || track.scrollWidth <= track.clientWidth) return;
			// The board's end is the scroller's own end: no limit, no snap, no
			// transform, nothing to fight the scrollbar over (owner, 2026-11-29: "the
			// scroll horizontal overscroll is bad", "holding the scroll bard at end
			// still causes it to freak out"). The air at the end is padding inside
			// the last column, which costs no scroll range.
			track.scrollLeft += delta;
			event.preventDefault();
		};
		track.addEventListener("wheel", onWheel, { passive: false });
		return () => track.removeEventListener("wheel", onWheel);
	}, []);

	// THE COLUMN EDGE DOES NOT CUT AN EXPRESSION (owner, 2026-11-29: "text moves
	// to next column with holes where inline math should be and inline math is
	// displayed at bottom of previous column"). Blink does not move the line when
	// an atomic inline is taller than the room left in the column: it breaks the
	// line AROUND the box, leaving the formula hanging on the previous column and
	// the words in the next one. break-inside: avoid does not stop it; a forced
	// break on the block that owns the line does, and the line moves with the
	// formula.
	//
	// A mark STAYS once it is set. Once the break has happened the box no longer
	// crosses the edge, so re-testing would unmark it, the line would drop back
	// and cross again — a mark that clears itself is a flicker. Marks are dropped
	// only when the board is re-laid out (new content, a resize), which is the
	// one moment the geometry is worth re-deciding. The pass runs after every
	// render because streamed turns and KaTeX replace nodes.
	useIsoLayoutEffect(() => {
		const track = trackRef.current;
		const board = track?.querySelector<HTMLElement>('[data-testid="column-board"]');
		// Layout API only exists in a browser; a test renderer has none.
		if (!track || !board || typeof getComputedStyle !== "function") return;
		const state = jumpStateRef.current;
		const sizeKey = `${track.clientWidth}x${track.clientHeight}`;
		if (state.signature !== signature || state.sizeKey !== sizeKey) {
			for (const el of state.marks) el.removeAttribute("data-column-jump");
			state.marks = new Set([...state.marks].filter(el => el.isConnected));
			state.signature = signature;
			state.sizeKey = sizeKey;
		}
		const paddingBottom = Number.parseFloat(getComputedStyle(track).paddingBottom || "0");
		// clientHeight, not offsetHeight: the track's horizontal scrollbar is part
		// of its box but not of its content, and an 8px error let every cut of 8px
		// or less through unnoticed.
		const columnBottom = board.getBoundingClientRect().top + track.clientHeight - paddingBottom;
		for (const el of track.querySelectorAll<HTMLElement>(COLUMN_JUMP_SELECTOR)) {
			const target = jumpTarget(el, board);
			if (!target || state.marks.has(target) || insideScroller(el, track)) continue;
			const rect = el.getBoundingClientRect();
			if (!rect.width || !rect.height) continue;
			// Two ways the edge ruins a line: the box straddles the edge, or the
			// box was left behind in the previous column while the line's words
			// moved on (see leftBehind).
			const cut =
				crossesColumnBottom(rect, columnBottom) ||
				leftBehind(rect, [...target.getClientRects()] as unknown as Box[]);
			if (!cut) continue;
			target.setAttribute("data-column-jump", "");
			state.marks.add(target);
		}
	});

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
					{groups.length === 0
						? pane("empty", null, true)
						: groups.map((group, index) => pane(group.key, renderGroup(group), index === groups.length - 1))}
				</div>
			</div>
			{/* The end of the board fades in from the right (owner, 2026-11-29:
			    "gradient emanating from spacer to last last column horizontally
			    towards left"): the breathing column and the last slices of the final
			    text column dissolve into the page instead of being cut by the edge.
			    The width is the end column's kept third plus a generous tail, and it
			    passes pointer events straight through so the scrollbar still works. */}
			<div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
				{/* Clipped by the wrapper above: half of the gradient hangs past the
				    board's edge, and a transform outside a box counts in the page's own
				    scrollable overflow — it put a horizontal scrollbar on the window
				    (owner, 2026-11-29: "I now have two horizontal scroll bars and a
				    vertical one for the entire board"). */}
				<div
					className="absolute inset-y-0 right-0"
					style={{
						/* The box is the whole fade, gentle enough to read as air, but half
						   of it hangs past the board's edge (owner, 2026-11-29: "move grad
						   to right instead of dividing it"): only the tail is on screen, so
						   the page whitens at the very edge instead of half way across the
						   last column. */
						width: "calc(var(--lh-column-width, 68ch) * 0.45 + 10rem)",
						transform: "translateX(50%)",
						background: "linear-gradient(to left, var(--background) 45%, transparent)",
					}}
				/>
			</div>
			{/* No "Jump to latest" pill at the bottom of the screen (owner,
			    2026-11-29: "remove jump to latest at bottom of screen please"): the
			    board's way back is the disc at the middle of the right edge, in the
			    direction the board actually grows. */}
		</div>
	);
}
