"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { rootRem } from "./question-layout";

/** The scroller's visible part, in its own scroll coordinates. `inset` is what
 *  an arrow and its fade cover on one side. */
export interface RowView { left: number; width: number; content: number; inset: number }
export interface RowSpan { left: number; right: number }

const EDGE = 1; // sub-pixel scroll positions
const clamp = (view: RowView, left: number) => Math.max(0, Math.min(left, view.content - view.width));

/** Which sides have more to show. */
export function rowOverflow(view: RowView): { left: boolean; right: boolean } {
	return { left: view.left > EDGE, right: view.content - view.width - view.left > EDGE };
}

/** The nearest scroll position that shows a segment clear of both arrows. One
 *  too wide for that shows its start. A move that ends just short of either end
 *  goes all the way, so that no arrow is left covering the last segment. */
export function revealSegment(view: RowView, span: RowSpan): number {
	const start = span.left - view.inset, end = span.right + view.inset - view.width;
	const target = clamp(view, Math.min(start, Math.max(view.left, end)));
	if (target === view.left) return target;
	const last = view.content - view.width;
	if (last - target < view.inset && span.left >= last + view.inset) return last;
	if (target < view.inset && span.right <= view.width - view.inset) return 0;
	return target;
}

/** Where an arrow scrolls to: the first segment it covers or hides moves to the
 *  opposite edge. One too wide for the row is read a view at a time. */
export function pageSegments(view: RowView, spans: readonly RowSpan[], direction: "left" | "right"): number {
	const step = Math.max(view.inset, view.width - 2 * view.inset);
	if (direction === "right") {
		const next = spans.find((span) => span.right > view.left + view.width - view.inset + EDGE);
		if (!next) return clamp(view, view.content);
		const start = next.left - view.inset;
		return clamp(view, start > view.left + EDGE ? start : Math.min(view.left + step, next.right + view.inset - view.width));
	}
	const next = spans.findLast((span) => span.left < view.left + view.inset - EDGE);
	if (!next) return 0;
	const end = next.right + view.inset - view.width;
	return clamp(view, end < view.left - EDGE ? end : Math.max(view.left - step, next.left - view.inset));
}

function readRow(row: HTMLElement): { view: RowView; spans: RowSpan[] } {
	const origin = row.getBoundingClientRect().left + row.clientLeft - row.scrollLeft;
	return {
		// 2rem: the arrow (w-5) and its fade (w-3).
		view: { left: row.scrollLeft, width: row.clientWidth, content: row.scrollWidth, inset: 2 * rootRem(row.ownerDocument) },
		spans: Array.from(row.children, (child) => { const rect = child.getBoundingClientRect(); return { left: rect.left - origin, right: rect.right - origin }; }),
	};
}

function scrollRow(row: HTMLElement, left: number, smooth: boolean) {
	if (!(Math.abs(left - row.scrollLeft) >= EDGE)) return; // or not laid out
	const still = !smooth || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
	row.scrollTo({ left, behavior: still ? "instant" : "smooth" });
}

/** One row of choices, each as wide as its label. When they don't fit, the row
 *  scrolls sideways, and an arrow sits over each side that has more. */
export function SegmentRow<Id extends string>({ segments, selected, onSelect, testId, segmentTestId, compact = false }: {
	segments: readonly { id: Id; label: string; icon?: ReactNode }[];
	selected: Id;
	onSelect: (id: Id) => void;
	testId: string;
	segmentTestId: (id: Id) => string;
	/** Shorter, to sit in a row of 28px controls. */
	compact?: boolean;
}) {
	const frameRef = useRef<HTMLDivElement>(null);
	const rowRef = useRef<HTMLDivElement>(null);
	const [more, setMore] = useState({ left: false, right: false });
	// Set by a click, whose own scroll is animated.
	const clicked = useRef<Id | null>(null);
	const signature = JSON.stringify(segments.map(({ id, label }) => [id, label]));

	const measure = useCallback(() => {
		const row = rowRef.current;
		if (!row || !(row.clientWidth > 0)) return;
		const next = rowOverflow(readRow(row).view);
		setMore((old) => old.left === next.left && old.right === next.right ? old : next);
	}, []);
	const reveal = useCallback((index: number, smooth: boolean) => {
		const row = rowRef.current;
		if (!row || !(row.clientWidth > 0)) return;
		const { view, spans } = readRow(row), span = spans[index];
		if (span) scrollRow(row, revealSegment(view, span), smooth);
	}, []);

	// The selected segment is in view on load, when the selection or the
	// segments change, and when sizes do (a font loading).
	const index = segments.findIndex((segment) => segment.id === selected);
	useLayoutEffect(() => {
		const row = rowRef.current;
		if (!row) return;
		const byClick = clicked.current === selected;
		clicked.current = null;
		if (!byClick) reveal(index, false);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		let first = true; // observing reports the current sizes once
		const observer = new ResizeObserver(() => {
			if (!first) reveal(index, false);
			first = false;
			measure();
		});
		observer.observe(row);
		for (const child of row.children) observer.observe(child);
		return () => observer.disconnect();
	}, [selected, index, signature, measure, reveal]);

	// Chromium sometimes sent the row a sideways wheel that couldn't be cancelled,
	// and didn't scroll it. The cause isn't known (crbug.com/598261008 looks similar,
	// no more), so the row is overflow-hidden and all its wheel scrolling is here.
	// Cancelled at the ends too, where a swipe could go back a page. On the frame,
	// so that a wheel over an arrow counts as well.
	useEffect(() => {
		const frame = frameRef.current, row = rowRef.current;
		if (!frame || !row) return;
		const onWheel = (event: WheelEvent) => {
			// Shift turns an ordinary mouse's wheel sideways. Only macOS says so in deltaX.
			const shifted = event.shiftKey && event.deltaX === 0;
			if (event.ctrlKey || (!shifted && Math.abs(event.deltaX) <= Math.abs(event.deltaY))) return;
			const last = row.scrollWidth - row.clientWidth;
			if (!(last > EDGE)) return;
			if (event.cancelable) event.preventDefault();
			const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1; // lines, pages, pixels
			const by = (shifted ? event.deltaY : event.deltaX) * unit;
			row.scrollTo({ left: Math.max(0, Math.min(row.scrollLeft + by, last)), behavior: "instant" });
		};
		frame.addEventListener("wheel", onWheel, { passive: false }); // React's onWheel can't cancel
		return () => frame.removeEventListener("wheel", onWheel);
	}, []);

	const page = (direction: "left" | "right") => {
		const row = rowRef.current;
		if (!row) return;
		const { view, spans } = readRow(row);
		scrollRow(row, pageSegments(view, spans, direction), true);
	};
	return (
		<div ref={frameRef} className="relative w-fit max-w-full overflow-hidden rounded-md border border-border/60 bg-background">
			<div ref={rowRef} data-testid={testId} onScroll={measure} className="flex items-center gap-0.5 overflow-hidden overscroll-x-contain p-0.5">
				{segments.map(({ id, label, icon }, i) => (
					<button
						key={id}
						type="button"
						data-testid={segmentTestId(id)}
						aria-pressed={id === selected}
						// Not for focus from a press: scrolling would move the segment
						// out from under the pointer.
						onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) reveal(i, false); }}
						onClick={() => {
							if (id !== selected) clicked.current = id;
							onSelect(id);
							reveal(i, true);
						}}
						className={cn(
							"shrink-0 whitespace-nowrap rounded-sm px-2 text-[11px] uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50",
							compact ? "py-0.5" : "py-1",
							icon && "flex items-center gap-1",
							id === selected ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
						)}
					>
						{icon}
						{label}
					</button>
				))}
			</div>
			{more.left && <RowArrow side="left" onPage={() => page("left")} />}
			{more.right && <RowArrow side="right" onPage={() => page("right")} />}
		</div>
	);
}

/** For the pointer only: focusing a segment scrolls it into view by itself. */
function RowArrow({ side, onPage }: { side: "left" | "right"; onPage: () => void }) {
	const left = side === "left", Icon = left ? ChevronLeftIcon : ChevronRightIcon;
	return (
		<div aria-hidden="true" className={cn("pointer-events-none absolute inset-y-0 flex", left ? "left-0" : "right-0 flex-row-reverse")}>
			<button
				type="button"
				tabIndex={-1}
				data-testid={`segment-row-${side}`}
				// Keep focus where it is; the arrow goes away at the end of the row.
				onMouseDown={(event) => event.preventDefault()}
				onClick={onPage}
				className="pointer-events-auto flex w-5 items-center justify-center bg-background text-muted-foreground transition-colors hover:text-foreground"
			>
				<Icon className="size-3.5" />
			</button>
			<span className={cn("w-3 from-background to-transparent", left ? "bg-gradient-to-r" : "bg-gradient-to-l")} />
		</div>
	);
}
