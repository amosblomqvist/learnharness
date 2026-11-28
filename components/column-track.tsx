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
export function columnAtRightEnd(track: { scrollLeft: number; scrollWidth: number; clientWidth: number }, slack = COLUMN_STICK_SLACK): boolean {
	return columnStickTarget(track) - track.scrollLeft <= slack;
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
	/** Wheel past the right end of the transcript: the learner is asking for
	 *  the waiting question, so the dock pulls it up. */
	/** Wheel back from the right end: they are done with the question. */
}

/** The nearest ancestor of `target` (up to, never including, the track) that
 *  really scrolls vertically — the card under the pointer. Whether it has room
 *  left in this direction, and what happens when it does not, is the caller's
 *  business: a card keeps the wheel while it can move, and stretches when it
 *  cannot (owner, 2026-11-29). */
export interface VerticalScrollerBox {
	scrollTop: number;
	scrollHeight: number;
	clientHeight: number;
	overflowY?: string;
	parentElement: VerticalScrollerBox | null;
}

export function verticalScrollerUnder(
	target: VerticalScrollerBox | null,
	track: VerticalScrollerBox,
	overflowYOf: (el: VerticalScrollerBox) => string = el => el.overflowY ?? "",
): VerticalScrollerBox | null {
	for (let el = target; el && el !== track; el = el.parentElement) {
		// Only a box that really scrolls owns the wheel. Content that merely
		// overflows a visible box (a long paragraph, a tall wrapper) reports
		// scrollHeight over clientHeight with nothing to scroll: counting it made
		// the wheel die on the way down and pass on the way up (owner, 2026-11-29:
		// "weirdly baised towards scrolling up, scrolling down never takes
		// priority").
		if (!/auto|scroll/.test(overflowYOf(el))) continue;
		if (el.scrollHeight <= el.clientHeight + 1) continue;
		return el;
	}
	return null;
}

/** How far a scrolled card's content is pushed past its end, from the wheel the
 *  card could not spend. The saturation is what makes it read as tension: the
 *  first 100px of pull move it most of the way, the next 1000 hardly at all.
 *  `limit` is the ceiling, a fraction of the card's height. */
export function stretchShift(over: number, limit: number): number {
	if (over === 0 || limit <= 0) return 0;
	const pulled = limit * Math.tanh(Math.abs(over) / limit);
	return over > 0 ? -pulled : pulled;
}

/** One wheel step over a card that scrolls vertically. Inside its range the
 *  step is the scroll. Past either end the scroll stops at the edge and the
 *  rest is overscroll, painted as a stretch and let go of when the gesture
 *  stops (owner, 2026-11-29: "if scrolled slowly the window can 'stretch' past
 *  the max scroll ... if stopped the window goes back in place"). Past the
 *  stretch's own ceiling the card has nothing left to give, so the step is
 *  handed to the board: scrolling past a card's bottom still carries on
 *  sideways. */
export function cardWheel(scrollTop: number, delta: number, max: number, limit = 200): { scrollTop: number; over: number; board: number } {
	if (max <= 0) return { scrollTop, over: 0, board: delta };
	const next = scrollTop + delta;
	// The board takes over once the card has yielded twice its stretch: one step
	// of bounce at the edge, and the next step is the board's (owner, 2026-11-29:
	// "requires too much energy to move horizontally").
	const handover = limit * 2;
	if (next < 0) return { scrollTop: 0, over: Math.max(next, -limit * 6), board: Math.abs(next) > handover ? delta : 0 };
	if (next > max) return { scrollTop: max, over: Math.min(next - max, limit * 6), board: next - max > handover ? delta : 0 };
	return { scrollTop: next, over: 0, board: 0 };
}

export function ColumnTrack({ groups, renderGroup, tail, onTrackElement, columnWidthPx }: ColumnTrackProps) {
	const trackRef = useRef<HTMLDivElement | null>(null);
	const newestPaneRef = useRef<HTMLDivElement | null>(null);
	// The card being stretched, one at a time: the wheel is one pointer, so only
	// one card can be pulled at once.
	const strainRef = useRef<{ el: HTMLElement | null; side: "start" | "end" | null; frame: number | null; timer: number | null }>({
		el: null,
		side: null,
		frame: null,
		timer: null,
	});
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

	const paintCard = useCallback((root: HTMLElement, px: number) => {
		// A relative offset, not a transform. The card sits inside a multicol
		// fragment, and a transformed (or layer-promoted) box there makes Chromium
		// drop the paint of the other fragments: the board went white (owner,
		// 2026-11-29). A relative offset moves the box on screen without creating
		// a compositing layer or re-fragmenting the column.
		if (px === 0) {
			root.style.top = "";
			root.style.position = "";
			return;
		}
		root.style.position = "relative";
		root.style.top = `${px}px`;
	}, []);

	const stepCard = useCallback(
		(card: HTMLElement, delta: number) => {
			const track = trackRef.current;
			// A short, firm band rather than a long elastic one (owner,
			// 2026-11-29: "too much stretchiness"): at most 64px of give.
			const limit = Math.min(64, Math.max(24, Math.round(card.clientHeight * 0.08)));
			const pan = cardWheel(card.scrollTop, delta, card.scrollHeight - card.clientHeight, limit);
			card.scrollTop = pan.scrollTop;
			// The whole card moves, not just the box that happens to scroll in it:
			// its surface, its header, its scroll bar and its content are one thing
			// under the pointer (owner, 2026-11-29: "the only part of the card
			// rendering as stretchy is the scroll bar and your thinking ... the rest
			// of the card is static"). The card is the outermost box the board gave
			// this pane, and its own children are often `display: contents`, where a
			// transform paints nothing at all.
			// The card's surface is painted by the column, so the moving part is the
			// box inside it: the content slides within a frame that keeps its colour
			// instead of dragging a white hole across the board.
			let root = card;
			while (root.parentElement && root.parentElement !== track && root.parentElement.dataset.testid !== "column-pane" && root.dataset.testid !== "board-question-card") {
				root = root.parentElement;
			}
			// A card is a box the board gave one column. If the walk did not land on
			// one (an unmarked wrapper, a card that is its own column), there is
			// nothing coherent to move — moving whatever it found instead pulled a
			// whole fragment and left the board white (owner, 2026-11-29). Then the
			// card simply scrolls.
			const isCardBox = root.dataset.testid === "board-question-card" || (root.parentElement !== null && root.parentElement.dataset.testid === "column-pane");
			if (!isCardBox) root = card;
			if (pan.board !== 0 && track && track.scrollWidth > track.clientWidth) track.scrollLeft += pan.board;
			const strain = strainRef.current;
			if (strain.el && strain.el !== root) {
				paintCard(strain.el, 0);
				if (strain.frame !== null) cancelAnimationFrame(strain.frame);
				if (strain.timer !== null) window.clearTimeout(strain.timer);
				strain.frame = null;
				strain.timer = null;
			}
			strain.el = root;
			strain.side = pan.over > 0 ? "end" : pan.over < 0 ? "start" : null;
			if (strain.frame !== null) {
				cancelAnimationFrame(strain.frame);
				strain.frame = null;
			}
			if (strain.timer !== null) window.clearTimeout(strain.timer);
			if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
				paintCard(root, 0);
				return;
			}
			const from = Math.round(stretchShift(pan.over, limit));
			paintCard(root, from);
			strain.timer = window.setTimeout(() => {
				strain.timer = null;
				if (from === 0) return;
				const side = strain.side;
				const started = performance.now();
				const spring = (now: number) => {
					const t = Math.min(1, (now - started) / 380);
					const eased = 1 - Math.pow(1 - t, 3);
					paintCard(root, Math.round(from * (1 - eased)));
					if (t < 1) {
						// Stretched content is shorter content, so the card's scroll range
						// shrinks with the pull and the browser drags scrollTop in behind
						// us. Following the edge each frame is what brings both back.
						if (side === "end") card.scrollTop = card.scrollHeight - card.clientHeight;
						else if (side === "start") card.scrollTop = 0;
						strain.frame = requestAnimationFrame(spring);
						return;
					}
					strain.frame = null;
					paintCard(root, 0);
					if (side === "end") card.scrollTop = card.scrollHeight - card.clientHeight;
					else if (side === "start") card.scrollTop = 0;
				};
				strain.frame = requestAnimationFrame(spring);
			}, 140);
		},
		[paintCard],
	);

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
			const card = verticalScrollerUnder(
				event.target instanceof HTMLElement ? event.target : null,
				track,
				el => getComputedStyle(el as unknown as Element).overflowY,
			) as unknown as HTMLElement | null;
			if (card) {
				stepCard(card, delta);
				event.preventDefault();
				return;
			}
			if (track.scrollWidth <= track.clientWidth) return;
			if (delta === 0) return;
			track.scrollLeft += delta;
			event.preventDefault();
		};
		track.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			track.removeEventListener("wheel", onWheel);
			const strain = strainRef.current;
			if (strain.frame !== null) cancelAnimationFrame(strain.frame);
			if (strain.timer !== null) window.clearTimeout(strain.timer);
			if (strain.el) paintCard(strain.el, 0);
			strain.el = null;
		};
	}, [paintCard, stepCard]);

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
