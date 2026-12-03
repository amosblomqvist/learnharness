"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

export const ROUTE_ENTRANCE_MS = 200;

// Opacity only: a transform would make this box the containing block of every fixed popover and dialog while it plays.
// Only path changes replay it, and nothing remounts, so pages keep their state.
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
