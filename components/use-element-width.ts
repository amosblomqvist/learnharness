"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

/** An element's rendered width, kept current as it resizes (0 until it is
 *  measured, which happens before the first paint on the client). Layouts
 *  that change shape with the space they get read this instead of the
 *  window size, so an open sidebar counts. */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		const measure = () => setWidth(element.getBoundingClientRect().width);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref]);
	return width;
}
