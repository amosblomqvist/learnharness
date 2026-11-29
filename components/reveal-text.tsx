"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { MessageResponse } from "@/components/ai-elements/message";

/**
 * A teacher message that arrives while you watch eases in instead of
 * landing whole (Just Learn Things): it fades in and reveals at a quick
 * reading pace, and the view follows it only until its first line reaches
 * the top, so you read from the start instead of being dropped at its end.
 * A click or any key shows everything at once. History renders as is.
 */

export const REVEAL = {
	/** Characters per second at the steady pace (about 80 words a second). */
	charsPerSecond: 480,
	/** A long message never takes longer than this to finish. */
	maxMs: 3500,
	tickMs: 40,
	/** Stop following once the message's top is this close to the view's top. */
	topMarginPx: 24,
};

/** How far to show: at least `want` characters, moved to the end of a word
 *  and never inside `$…$` or `$$…$$` math (half a formula can't render).
 *  Pure, for tests. */
export function revealCut(text: string, want: number): number {
	if (want >= text.length) return text.length;
	let cut = Math.max(0, want);
	while (cut < text.length && !/\s/.test(text[cut]!)) cut++;
	// Walk the shown part; if it ends inside math, extend to the closing delimiter.
	let i = 0;
	let open: "$" | "$$" | null = null;
	while (i < cut) {
		if (text[i] === "\\") { i += 2; continue; }
		if (text[i] === "$") {
			const delim = text[i + 1] === "$" ? "$$" : "$";
			if (open === null) open = delim;
			else if (open === delim) open = null;
			i += delim.length;
			continue;
		}
		i++;
	}
	if (open === null) return Math.min(cut, text.length);
	let j = i;
	while (j < text.length) {
		if (text[j] === "\\") { j += 2; continue; }
		if (text.startsWith(open, j)) return Math.min(text.length, j + open.length);
		j++;
	}
	return text.length; // unclosed math: show it all rather than a broken half
}

/** Characters to add per tick for a message of this length. Pure, for tests. */
export function revealStep(length: number): number {
	const steady = (REVEAL.charsPerSecond * REVEAL.tickMs) / 1000;
	const capped = (length * REVEAL.tickMs) / REVEAL.maxMs;
	return Math.max(1, Math.ceil(Math.max(steady, capped)));
}

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function RevealText({ text, animate }: { text: string; animate: boolean }) {
	const live = animate && !reducedMotion();
	const [shown, setShown] = useState(live ? 0 : text.length);
	const [done, setDone] = useState(!live);
	const ref = useRef<HTMLDivElement>(null);
	const scroll = useStickToBottomContext();
	const following = useRef(false);

	// The text can keep growing (a streaming provider): reveal catches up.
	useEffect(() => {
		if (done) { setShown(text.length); return; }
		if (shown >= text.length) return;
		const t = window.setTimeout(() => setShown((s) => revealCut(text, s + revealStep(text.length))), REVEAL.tickMs);
		return () => window.clearTimeout(t);
	}, [shown, text, done]);

	// Click or any key: show everything.
	useEffect(() => {
		if (done || !live) return;
		const finish = () => setDone(true);
		window.addEventListener("pointerdown", finish, true);
		window.addEventListener("keydown", finish, true);
		return () => {
			window.removeEventListener("pointerdown", finish, true);
			window.removeEventListener("keydown", finish, true);
		};
	}, [done, live]);

	// Follow the new message only while you were already at the bottom, and
	// only until its first line reaches the top of the view.
	// Read once, at arrival: were you at the bottom when it came in?
	const arrival = useRef(false);
	useLayoutEffect(() => {
		if (arrival.current) return;
		arrival.current = true;
		if (live) following.current = scroll.isAtBottom;
	}, [live, scroll.isAtBottom]);
	useLayoutEffect(() => {
		if (!following.current) return;
		const el = ref.current;
		const scroller = scroll.scrollRef.current;
		if (!el || !scroller) return;
		if (el.getBoundingClientRect().top - scroller.getBoundingClientRect().top <= REVEAL.topMarginPx) {
			following.current = false;
			scroll.stopScroll();
		}
	});

	return (
		<div ref={ref} className={live ? "jlt-reveal-in" : undefined}>
			<MessageResponse isAnimating={live && shown < text.length}>{text.slice(0, done ? text.length : shown)}</MessageResponse>
		</div>
	);
}
