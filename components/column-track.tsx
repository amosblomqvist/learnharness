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
/** What counts as an expression for the column-jump pass: the things that read as
 *  one picture and are ruined by a cut. Display math and pictures are the owner's
 *  list; a code block and a table are the same kind of object.
 *
 *  Inline formulas are in the list too (owner, 2026-11-29: "find one instance of
 *  normal text flowing from one column to the next with math cutout ... try changing
 *  things until it jumps as a whole to the next column"). They are the case that
 *  actually happens: prose flows, the column edge lands in the middle of a formula
 *  that is inline-block, and the browser clips it. `break-before` only applies to
 *  block-level boxes, so marking one is not enough — the mark also turns it into a
 *  block, which is what lets it start the next column. */
export const COLUMN_JUMP_SELECTOR = '.katex, .katex-display, img, svg, pre, [data-testid="md-table"]';

/** The box that actually gets moved when an expression is cut.
 *
 *  `break-before` is a block-level property: put it on a formula inside a paragraph
 *  and the browser ignores it, because that formula is an anonymous block within the
 *  paragraph's flow (measured: a marked formula kept its place until its own
 *  paragraph was marked, then the paragraph started the next column). So the mark
 *  climbs out of the inline run — spans, `<strong>`, KaTeX's own tags — to the first
 *  block that can carry the break, which is the paragraph or list item the prose
 *  around the formula is flowing in. */
const INLINE_TAGS = new Set([
	"span", "strong", "em", "b", "i", "a", "code", "sub", "sup", "mark", "small", "u", "s",
	"del", "ins", "kbd", "var", "time", "cite", "q", "abbr", "label", "bdi", "bdo", "ruby",
	"math", "semantics", "mtext", "mrow", "mi", "mn", "mo", "msup", "msub", "msubsup",
	"mfrac", "msqrt", "mroot", "mtable", "mtr", "mtd", "mpadded", "mphantom", "menclose",
	"mstyle", "mspace", "merror", "none", "mprescripts",
]);

export function jumpTarget(el: Element): HTMLElement | null {
	let node: Element | null = el;
	while (node && INLINE_TAGS.has(node.tagName.toLowerCase())) node = node.parentElement;
	return (node as HTMLElement | null) ?? null;
}

/** Does this box get cut in two by the bottom edge of a column? Owner, 2026-11-29:
 *  "when an expression gets split, make it jump to next column instead". A box whose
 *  top is above the edge and whose bottom is below it is being cut. A box taller than
 *  a whole column also satisfies this and is marked all the same; it can only sit at
 *  the top of its own column then, which is as close to "whole" as a column allows. */
export function crossesColumnBottom(rect: { top: number; bottom: number }, columnBottom: number): boolean {
	return rect.top < columnBottom - 1 && rect.bottom > columnBottom + 1;
}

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

	// An expression is never cut by a column edge: it jumps to the next column instead
	// (owner, 2026-11-29: "when an expression gets split, make it jump to next column
	// instead. ... add this and test it").
	//
	// This is a measurement, not a rule CSS can express: `break-inside: avoid` asks
	// the browser to keep a box whole, and a box that is monolithic (a scroll
	// container — display math is one) is placed where it falls and clipped by the
	// fragment. So the pass finds the boxes the column edge actually cuts and marks
	// them; the marked box starts the next column, which is the jump. Marks are only
	// ever added: a box that no longer crosses keeps its `break-before` harmlessly,
	// and an unmarked box that still crosses after moving (taller than a column)
	// cannot be helped by moving it again.
	useEffect(() => {
		const track = trackRef.current;
		if (!track || typeof getComputedStyle !== "function") return;
		let frame = 0;
		const sweep = () => {
			frame = 0;
			const style = getComputedStyle(track);
			const box = track.getBoundingClientRect();
			// The column's own bottom edge: the client box (which already leaves out the
			// board's own horizontal scrollbar) less the track's bottom padding.
			// Measured with offsetHeight first, this sat exactly one scrollbar too low —
			// 8px at the current bar width — so every cut up to 8px went unseen.
			const columnBottom = box.top + track.clientHeight - (parseFloat(style.paddingBottom) || 0);
			let marked = false;
			for (const el of track.querySelectorAll<HTMLElement>(COLUMN_JUMP_SELECTOR)) {
				const rect = el.getBoundingClientRect();
				if (!rect.height || !rect.width) continue;
				if (!crossesColumnBottom(rect, columnBottom)) continue;
				// The paragraph around an inline formula is what can actually jump.
				const target = jumpTarget(el) ?? el;
				if (target === track || target.classList.contains("lh-column-board")) continue;
				if (target.hasAttribute("data-column-jump")) continue;
				target.setAttribute("data-column-jump", "");
				marked = true;
			}
			// Marking one box re-paginates the board, so the next sweep sees the new
			// layout; a frame later, and once per frame until the board settles.
			if (marked) frame = requestAnimationFrame(sweep);
		};
		frame = requestAnimationFrame(sweep);
		// Content keeps arriving after the first paint (a streaming turn, KaTeX,
		// an expanding block), and each arrival re-paginates the board: sweep again
		// whenever the board's own box changes, not only on a new signature.
		let observer: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined") {
			observer = new ResizeObserver(() => {
				if (frame) return;
				frame = requestAnimationFrame(sweep);
			});
			observer.observe(track);
		}
		return () => {
			observer?.disconnect();
			if (frame) cancelAnimationFrame(frame);
		};
		// No dependency list: a mark lives on a DOM node, and React replaces nodes
		// whenever it re-renders that part of the transcript — the marks went with
		// them. Sweeping on every render keeps the board marked; setting an attribute
		// does not re-render anything, so this cannot loop.
	});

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
