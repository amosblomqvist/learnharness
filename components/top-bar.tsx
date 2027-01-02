"use client";

/**
 * THE TOP BAR (owner standardization ruling, 2026-09-29): one element,
 * every surface — the same mechanics ALWAYS. Born from the chains-overlay
 * incident: its hand-rolled bar broke every rule at once (wrong height,
 * wrong title size, whole-bar no-drag so window drags fell through to
 * text selection, no sidebar reopen, traffic lights over content). The
 * law: whenever a surface has a top bar, it renders THIS component —
 * never a bespoke header.
 *
 * Mechanics baked in (the chat-session bar's proven pattern):
 * - h-15 (60px) — matches the sidebar's wordmark band, one border line.
 * - lh-drag — the window-drag band. NATIVE interactive children
 *   (button/input/a/…) carve out AUTOMATICALLY via the globals.css auto
 *   carve-out rule (owner standardization ruling, 2026-09-29 night) —
 *   "draggable anywhere that is not a clickable element" is structural,
 *   not per-child discipline; manual lh-no-drag is only for clickable
 *   non-natives (spans/divs with onClick).
 * - select-none — dragging never highlights the title.
 * - SidebarToggle FIRST — the sidebar reopen when closed, with its
 *   Electron traffic-light gutter (lh-closed-toggle). Host knowledge
 *   pickers omit the action and reserve only the overlapping native gutter.
 * - border-b border-border px-3, gap-3 rhythm.
 *
 * The consumer brings the title (font-title text-2xl tracking-tight capped
 * at 28rem so long CJK/Latin titles truncate) and any right-side controls.
 * THE TITLE LAW (owner round 11, 2026-10-05):
 * the serif title names a session or a registered plugin view (plugin UI
 * ruling, 2026-11-01); chrome-less creation surfaces (home, both /chat/new
 * drafts) and the chain table render NO title.
 * `drag={false}` is the one escape hatch —
 * chat's rename mode (app-region:drag would eat the mousedown that
 * exits the input; owner ask).
 *
 * THE OVERLAY TWIN OF THE MASK LAW (owner, 2026-09-29 night): app-region
 * subtraction resolves by DOM order, not z-index — a surface containing
 * a TopBar that COVERS other content (a full-bleed overlay) must be the
 * LAST child of its container, or later no-drag elements punch dead
 * zones through the bar (the chains-overlay bug: the graph chrome's
 * no-drag column killed drag over the counts/search/close area).
 */

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { SidebarToggle } from "@/components/sidebar";

export function TopBar({
	drag = true,
	onMouseDown,
	children,
	sidebarToggle = true,
	companionReveal,
}: {
	drag?: boolean;
	onMouseDown?: React.MouseEventHandler<HTMLElement>;
	children?: ReactNode;
	/** Picker/companion chrome: native clearance without another sidebar toggle. */
	sidebarToggle?: boolean;
	/** Optional host reveal, kept reachable ahead of overflowing main controls. */
	companionReveal?: ReactNode;
}) {
	const header = useRef<HTMLElement>(null);
	const flow = useRef<HTMLDivElement>(null);
	const hasCompanionReveal = !!companionReveal;
	useLayoutEffect(() => {
		if (!header.current) return;
		const element = header.current;
		const rail = flow.current;
		let previousLeft: number | undefined, previousRight: number | undefined;
		const measure = () => {
			// Only an actually scrollable rail needs a native no-drag island.
			// Ordinary-width blank chrome remains a window drag strip.
			if (rail) rail.toggleAttribute("data-top-bar-overflow", rail.clientWidth > 0 && rail.scrollWidth > rail.clientWidth);
			const { left, right } = element.getBoundingClientRect();
			if (left === previousLeft && right === previousRight) return;
			previousLeft = left; previousRight = right;
			element.style.setProperty("--lh-header-left", `${left}px`);
			element.style.setProperty("--lh-header-right", `${right}px`);
		};
		measure();
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		observer?.observe(element);
		const observedChildren = new Set<Element>();
		const observeRailChildren = () => {
			if (!rail || !observer) return;
			for (const child of observedChildren) if (child.parentElement !== rail) { observer.unobserve?.(child); observedChildren.delete(child); }
			for (const child of rail.children) if (!observedChildren.has(child)) { observer.observe(child); observedChildren.add(child); }
		};
		if (rail) observer?.observe(rail);
		observeRailChildren();
		const Mutation = element.ownerDocument.defaultView?.MutationObserver;
		const mutations = rail && Mutation ? new Mutation(() => { observeRailChildren(); measure(); }) : null;
		if (rail) mutations?.observe(rail, { childList: true });
		window.addEventListener("resize", measure);
		window.addEventListener("scroll", measure, true);
		const offZoom = window.lh?.onZoom?.(measure);
		return () => {
			observer?.disconnect(); mutations?.disconnect(); offZoom?.();
			window.removeEventListener("resize", measure);
			window.removeEventListener("scroll", measure, true);
		};
	}, [sidebarToggle, hasCompanionReveal]);
	return (
		<header
			ref={header}
			onMouseDown={onMouseDown}
			className={`${drag ? "lh-drag " : ""}${sidebarToggle ? "" : "lh-native-window-clearance "}lh-wco-gutter flex h-15 shrink-0 select-none items-center gap-3 border-b border-border px-3${companionReveal ? " w-full min-w-0 max-w-full" : ""}`}
		>
			{companionReveal ? <>
				<div ref={flow} data-top-bar-flow="" className="contents">{sidebarToggle && <SidebarToggle />}{children}</div>
				{companionReveal}
			</> : <>{sidebarToggle && <SidebarToggle />}{children}</>}
		</header>
	);
}
