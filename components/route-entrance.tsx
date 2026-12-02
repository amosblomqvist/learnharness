"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/** How long a page takes to fade in after a page change. */
export const ROUTE_ENTRANCE_MS = 200;

/**
 * Every page change plays the same entrance (owner, 2026-12-02: "make this
 * consistent so the app is as smooth as possible … keep the transition"):
 * the new page fades in over 200 ms on the house ease-out curve, whichever
 * page it is and however fast it loaded. Only the path counts: the first
 * load, a hash or a search change don't replay it, and nothing remounts, so
 * pages keep their state.
 *
 * Opacity only: a transform would make this box the containing block of
 * every position: fixed popover and dialog on the page while it plays.
 */
export function RouteEntrance({ pathname, children }: { pathname: string | null; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	const shown = useRef<string | null>(null);
	const running = useRef<Animation | null>(null);
	// Before paint, so the new page's first frame is already the faded one.
	useLayoutEffect(() => {
		const previous = shown.current;
		shown.current = pathname;
		const element = ref.current;
		if (!element || previous === null || previous === pathname || typeof element.animate !== "function") return;
		running.current?.cancel();
		const easing = getComputedStyle(element).getPropertyValue("--jlt-ease-out").trim() || "ease-out";
		running.current = element.animate({ opacity: [0, 1] }, { duration: ROUTE_ENTRANCE_MS, easing });
	}, [pathname]);
	return (
		<div ref={ref} data-testid="route-entrance">
			{children}
		</div>
	);
}
