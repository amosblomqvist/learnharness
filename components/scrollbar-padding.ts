"use client";

import { useCallback, useRef } from "react";

/** A classic scrollbar consumes part of the existing right inset; an
 * overlay scrollbar consumes none. Use on a scroller without side borders. */
export function useScrollbarPadding<T extends HTMLElement>() {
	const ref = useRef<T | null>(null);
	const attach = useCallback((element: T | null) => {
		ref.current = element;
		if (!element || typeof ResizeObserver === "undefined") return;
		const measure = () => {
			const width = `${Math.max(0, element.offsetWidth - element.clientWidth)}px`;
			if (element.style.getPropertyValue("--lh-scrollbar-width") !== width) element.style.setProperty("--lh-scrollbar-width", width);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => { observer.disconnect(); ref.current = null; };
	}, []);
	return [attach, ref] as const;
}
