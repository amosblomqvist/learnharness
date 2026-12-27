"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useStickToBottomContext, type StickToBottomContext } from "use-stick-to-bottom";
import { messageAnchorId, messageIdFromHash } from "@/src/core";
import type { VirtualTranscriptHandle } from "./virtual-transcript";
import type { OverviewDestination } from "./session-overview-model";
import { ARRIVAL_MS } from "./arrival-flash";

export type SessionScrollContext = Pick<StickToBottomContext, "scrollRef" | "stopScroll">;

/** Scroll only the session's own containers (including tall question/code
 * areas), never sidebar/chrome. Inner containers move first, then the main
 * transcript. stopScroll releases the sticky-bottom animation BEFORE jumping. */
export function scrollSessionTarget(target: Range | HTMLElement, scope: HTMLElement, context: SessionScrollContext | null, { revealMathX = false }: { revealMathX?: boolean } = {}): void {
	const isRange = "startContainer" in target;
	const node = isRange ? target.startContainer : target;
	const main = context?.scrollRef.current;
	if (main?.contains(node)) context!.stopScroll();
	for (let element = node.parentElement; element && scope.contains(element); element = element.parentElement) {
		const view = element.ownerDocument.defaultView;
		const style = typeof view?.getComputedStyle === "function" ? view.getComputedStyle(element) : null;
		const scrollY = element === main || (!!style && /^(auto|scroll)$/.test(style.overflowY) && element.scrollHeight > element.clientHeight);
		// Find opts into revealing a highlight within an overwide formula.
		// Citation ranges and message jumps leave the learner's X position alone.
		const scrollMathX = revealMathX && isRange && element !== main && !!style && /^(auto|scroll)$/.test(style.overflowX) &&
			element.scrollWidth > element.clientWidth && element.matches(".katex, .katex-display, .lh-nobreak:has(.katex)");
		if (!scrollY && !scrollMathX) continue;
		const rect = target.getBoundingClientRect();
		const container = element.getBoundingClientRect();
		const options: ScrollToOptions = { behavior: "instant" };
		if (scrollY) options.top = element.scrollTop + rect.top - container.top - 16;
		if (scrollMathX) {
			const left = container.left + element.clientLeft;
			const right = left + element.clientWidth;
			// If the match itself is wider than the viewport, favor its start.
			const shift = rect.left < left ? rect.left - left : Math.max(0, Math.min(rect.right - right, rect.left - left));
			if (shift) options.left = element.scrollLeft + shift;
		}
		if (options.top !== undefined || options.left !== undefined) element.scrollTo(options);
	}
}

const flashes = new WeakMap<HTMLElement, { target: HTMLElement; band: HTMLElement; timer: number }>();
function clearSourceHighlight(scope: HTMLElement) {
	const flash = flashes.get(scope);
	if (!flash) return;
	scope.ownerDocument.defaultView?.clearTimeout(flash.timer);
	flash.target.removeAttribute("data-source-arrival");
	flash.band.remove();
	flashes.delete(scope);
}

export function jumpToSessionTarget(target: HTMLElement, scope: HTMLElement, context: SessionScrollContext | null): void {
	if (!scope.contains(target)) return;
	scrollSessionTarget(target, scope, context);
	const scroller = context?.scrollRef.current ?? scope;
	const view = scroller.ownerDocument.defaultView;
	if (!view || !scroller.contains(target)) return;
	clearSourceHighlight(scroller);
	// Paint in the scroller, not in the destination's box. Centered reading
	// columns, inset cards, and content-visibility must not clip the band.
	const rect = target.getBoundingClientRect();
	const top = rect.top - scroller.getBoundingClientRect().top + scroller.scrollTop - scroller.clientTop;
	const band = scroller.ownerDocument.createElement("div");
	band.className = "lh-source-highlight";
	band.setAttribute("aria-hidden", "true");
	band.style.top = `${Math.max(0, top)}px`;
	band.style.height = `${Math.max(2, rect.height)}px`;
	band.style.animationDuration = `${ARRIVAL_MS}ms`;
	target.setAttribute("data-source-arrival", "");
	scroller.append(band);
	flashes.set(scroller, { target, band, timer: view.setTimeout(() => clearSourceHighlight(scroller), ARRIVAL_MS) });
}

/** Resolve an exact occurrence in this transcript, never a repeated heading
 * by its label or a reused provider ID. Live Markdown may not have painted
 * its heading yet; in that case the owning passage is still a valid jump. */
export function resolveOverviewTarget(scope: HTMLElement, target: OverviewDestination): HTMLElement | null {
	const row = Array.from(scope.querySelectorAll<HTMLElement>("[data-session-overview-entry]"))
		.find(entry => entry.getAttribute("data-session-overview-entry") === target.id) ?? null;
	if (!row || !target.heading) return row;
	const prose = row.querySelector(".lh-source-passage > .lh-prose");
	const heading = prose?.querySelectorAll<HTMLElement>(":scope > :is(h1,h2,h3,h4,h5,h6), :scope > [data-streamdown-block] > :is(h1,h2,h3,h4,h5,h6)")[target.heading.index];
	return heading?.tagName === `H${target.heading.depth}` ? heading : row;
}

/** Mount the exact virtual row before resolving its heading or pending anchor.
 * Never fall back to another occurrence of the same label. */
export async function revealOverviewTarget(scope: HTMLElement, target: OverviewDestination, rows: ReadonlyMap<string, number>, virtual: Pick<VirtualTranscriptHandle, "revealRow"> | null): Promise<HTMLElement | null> {
	const mounted = resolveOverviewTarget(scope, target);
	if (mounted) return mounted;
	const index = rows.get(target.id);
	if (index === undefined || !virtual) return null;
	await virtual.revealRow(index);
	return resolveOverviewTarget(scope, target);
}

/** React owns message markup; this controller adds no messages or content.
 * Arrival on a full load is the browser's own hash scroll; this watcher owns
 * SPA arrivals (graph links) and later hash changes. The mount path polls on
 * a short interval ON PURPOSE: the transcript scroller's ref is attached by a
 * LATER SIBLING (StickToBottom.Content), hydration orderings vary, and a
 * frame-chained rAF proved cancellable mid-flight in dev (the owner's
 * every-link-lands-at-bottom report, 2026-10-13) — a synchronous tick that
 * retries until both elements exist has no cancellation window. */
export function SessionMessageNavigation({ virtualTranscriptRef }: { virtualTranscriptRef?: RefObject<VirtualTranscriptHandle | null> }) {
	const context = useStickToBottomContext();
	// ABSORB IDENTITY CHURN (the 2026-10-13 heisenbug): use-stick-to-bottom
	// re-creates stopScroll (and thus this context) while its initial scroll
	// settles. Reading it through a ref keeps `jump`'s identity STABLE, so the
	// effects below run once — a dep-churned cleanup used to cancel the queued
	// jump / strip the flash mid-flight, which is exactly the owner's
	// every-link-lands-at-bottom report (it only reproduced WITHOUT debug
	// logging shifting the timing).
	const contextRef = useRef(context);
	contextRef.current = context;
	const lastJump = useRef<{ hash: string; target: HTMLElement } | null>(null);
	const mounting = useRef<string | null>(null);
	const jumpRef = useRef<() => boolean>(() => false);
	/** Synchronous arrival: release the bottom-follow lock, scroll every
	 * session container so the passage sits near the top, flash it. Returns
	 * true when this hash is (now) jumped-to. */
	const jump = useCallback((): boolean => {
		const { scrollRef, stopScroll } = contextRef.current;
		const hash = window.location.hash;
		if (virtualTranscriptRef?.current && lastJump.current?.hash === hash) return true;
		const messageId = messageIdFromHash(hash);
		const main = scrollRef.current;
		const target = messageId ? document.getElementById(messageAnchorId(messageId)) : null;
		if (!target && messageId && virtualTranscriptRef?.current && mounting.current !== messageId) {
			mounting.current = messageId;
			void virtualTranscriptRef.current.revealMessage(messageId).then(element => {
				mounting.current = null;
				if (element && document.getElementById(messageAnchorId(messageId)) && window.location.hash === hash) jumpRef.current();
			});
		}
		if (!main || !target || !main.contains(target)) return false;
		if (lastJump.current?.hash === hash && lastJump.current.target === target) return true;
		jumpToSessionTarget(target, main, { scrollRef, stopScroll });
		lastJump.current = { hash, target };
		return true;
	}, [virtualTranscriptRef]);
	jumpRef.current = jump;

	// Arrival on mount (a graph link opened this session, or a full load
	// carried the hash): retry on a short interval until the scroller and the
	// anchor both exist, then stop. The ~4s watchdog covers a never-arriving
	// anchor (a deleted message) — the session simply opens where it opens.
	useEffect(() => {
		if (!window.location.hash) return;
		let ticks = 0;
		const id = window.setInterval(() => {
			// Keep watching PAST the first success: hydration / record adoption
			// can REPLACE the node that was just jumped to (observed on cold
			// dev loads, 2026-10-13) — jump() re-targets the fresh node and
			// re-flashes it, while steady-state ticks are no-ops via the
			// lastJump guard. ~20s watchdog covers a cold compile (observed
			// 6.8s SSR flush) or slow first load; a deleted-message anchor
			// gives up and the session opens as-is.
			if (++ticks > 300) window.clearInterval(id);
			else jump();
		}, 64);
		return () => window.clearInterval(id);
	}, [jump]);

	useEffect(() => {
		const onHash = () => {
			lastJump.current = null;
			const main = contextRef.current.scrollRef.current;
			if (main) clearSourceHighlight(main);
			jump();
		};
		window.addEventListener("hashchange", onHash);
		window.addEventListener("popstate", onHash);
		// Cleanup removes LISTENERS ONLY: never clearFlash/lastJump here — a
	// dep-churned re-run must not strip a live flash (see the note above).
		return () => {
			window.removeEventListener("hashchange", onHash);
			window.removeEventListener("popstate", onHash);
		};
	}, [jump]);
	return null;
}
