"use client";

import { useCallback, useEffect, useRef } from "react";
import { useStickToBottomContext, type StickToBottomContext } from "use-stick-to-bottom";
import { messageAnchorId, messageIdFromHash, sourceTextJumpId, type LhViewMessage } from "@/src/core";
import type { OverviewDestination } from "./session-overview-model";
import { ARRIVAL_MS } from "./arrival-flash";

/** Mirror both anchor kinds rendered by Chat: individual prose blocks,
 * including later Plan targets, and legacy steps without any prose. */
export function historyTarget(messages: readonly LhViewMessage[], first: ReadonlyMap<string, string>, target: string) {
	for (const [index, message] of messages.entries()) {
		if (message.role !== "assistant") continue;
		const part = message.parts.findIndex(p => p.type === "text" ? sourceTextJumpId(p, first) === target
			: p.type === "step-start" && p.sourceMessageId === target && !first.has(target));
		if (part >= 0) return { index, part };
	}
	return null;
}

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

export function jumpToSessionTarget(target: HTMLElement, scope: HTMLElement, context: SessionScrollContext | null, onJumpScroll?: (top: number) => void): void {
	if (!scope.contains(target)) return;
	const scroller = context?.scrollRef.current ?? scope;
	const previousTop = scroller.scrollTop;
	scrollSessionTarget(target, scope, context);
	if (scroller.scrollTop !== previousTop) onJumpScroll?.(scroller.scrollTop);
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

/** A source link may target a message outside the mounted transcript.
 * Request that range and retry as hydration or record adoption replaces
 * the anchor. StickToBottom.Content attaches the scroller as a sibling. */
export function SessionMessageNavigation({ onMissingTarget, onJumpScroll }: {
	onMissingTarget: (messageId: string) => void;
	onJumpScroll: (scrollTop: number) => void;
}) {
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
	const onMissingTargetRef = useRef(onMissingTarget);
	onMissingTargetRef.current = onMissingTarget;
	const lastJump = useRef<{ hash: string; target: HTMLElement } | null>(null);
	/** Synchronous arrival: release the bottom-follow lock, scroll every
	 * session container so the passage sits near the top, flash it. Returns
	 * true when this hash is (now) jumped-to. */
	const jump = useCallback((): boolean => {
		const { scrollRef, stopScroll } = contextRef.current;
		const hash = window.location.hash;
		const messageId = messageIdFromHash(hash);
		if (!messageId) return false;
		const main = scrollRef.current;
		if (!main) return false;
		const target = document.getElementById(messageAnchorId(messageId));
		if (!target || !main.contains(target)) {
			onMissingTargetRef.current(messageId);
			return false;
		}
		if (lastJump.current?.hash === hash && lastJump.current.target === target) return true;
		jumpToSessionTarget(target, main, { scrollRef, stopScroll }, onJumpScroll);
		lastJump.current = { hash, target };
		return true;
	}, [onJumpScroll]);

	useEffect(() => {
		let retry: number | undefined;
		const onHash = () => {
			window.clearInterval(retry);
			lastJump.current = null;
			const main = contextRef.current.scrollRef.current;
			if (main) clearSourceHighlight(main);
			if (!messageIdFromHash(window.location.hash)) return;
			jump();
			// Keep watching after a jump: hydration may replace its anchor.
			// The lastJump guard makes steady-state ticks no-ops.
			let ticks = 0;
			retry = window.setInterval(() => {
				if (++ticks > 300) window.clearInterval(retry);
				else jump();
			}, 64);
		};
		onHash();
		window.addEventListener("hashchange", onHash);
		window.addEventListener("popstate", onHash);
		return () => {
			window.clearInterval(retry);
			window.removeEventListener("hashchange", onHash);
			window.removeEventListener("popstate", onHash);
		};
	}, [jump]);
	return null;
}
