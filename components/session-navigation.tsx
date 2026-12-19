"use client";

import { useCallback, useEffect, useRef } from "react";
import { useStickToBottomContext, type StickToBottomContext } from "use-stick-to-bottom";
import { messageAnchorId, messageIdFromHash, sourceTextJumpId, type LhViewMessage } from "@/src/core";

/** Mirror both anchor kinds rendered by Chat: individual prose blocks,
 * including later Plan targets, and legacy steps without any prose. */
export function historyTargetIndex(messages: readonly LhViewMessage[], first: ReadonlyMap<string, string>, target: string): number {
	return messages.findIndex(message => message.role === "assistant" && message.parts.some(part =>
		part.type === "text" ? sourceTextJumpId(part, first) === target
			: part.type === "step-start" && part.sourceMessageId === target && !first.has(target)));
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
	const flash = useRef<{ target: HTMLElement; timer: number } | null>(null);
	const clearFlash = useCallback(() => {
		if (!flash.current) return;
		window.clearTimeout(flash.current.timer);
		flash.current.target.classList.remove("lh-source-highlight");
		flash.current = null;
	}, []);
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
		stopScroll();
		const previousTop = main.scrollTop;
		scrollSessionTarget(target, main, { scrollRef, stopScroll });
		if (main.scrollTop !== previousTop) onJumpScroll(main.scrollTop);
		clearFlash();
		target.classList.add("lh-source-highlight");
		flash.current = { target, timer: window.setTimeout(clearFlash, 2_000) };
		lastJump.current = { hash, target };
		return true;
	}, [clearFlash, onJumpScroll]);

	useEffect(() => {
		let retry: number | undefined;
		const onHash = () => {
			window.clearInterval(retry);
			lastJump.current = null;
			clearFlash();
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
	}, [jump, clearFlash]);
	return null;
}
