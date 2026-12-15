"use client";

import { useEffect, useSyncExternalStore } from "react";

/** Phone browser layout. A native desktop window keeps its own layout, including
 * when it is zoomed or resized below the phone breakpoint. */
const QUERY = "(max-width: 767px), (pointer: coarse) and (max-width: 1023px)";

const subscribe = (callback: () => void) => {
	if (typeof window.matchMedia !== "function") return () => {};
	const query = window.matchMedia(QUERY);
	query.addEventListener("change", callback);
	return () => query.removeEventListener("change", callback);
};

const snapshot = () => !window.lh?.platform && typeof window.matchMedia === "function" && window.matchMedia(QUERY).matches;
const serverSnapshot = () => false;

export function useMobileLayout() {
	return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}

/** Marks the document and tracks the visual viewport so the on-screen keyboard
 * and safe areas size the shell instead of the layout viewport. */
export function MobileRuntime() {
	const mobile = useMobileLayout();
	useEffect(() => {
		const root = document.documentElement;
		root.toggleAttribute("data-lh-mobile", mobile);
		if (!mobile) return;
		const viewport = window.visualViewport;
		const fit = () => {
			// Preserve pinch zoom; only the unzoomed keyboard changes the frame.
			if (viewport && viewport.scale !== 1) return;
			root.style.setProperty("--lh-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
			root.style.setProperty("--lh-viewport-top", `${viewport?.offsetTop ?? 0}px`);
		};
		fit();
		viewport?.addEventListener("resize", fit);
		viewport?.addEventListener("scroll", fit);
		window.addEventListener("resize", fit);
		return () => {
			root.removeAttribute("data-lh-mobile");
			root.style.removeProperty("--lh-viewport-height");
			root.style.removeProperty("--lh-viewport-top");
			viewport?.removeEventListener("resize", fit);
			viewport?.removeEventListener("scroll", fit);
			window.removeEventListener("resize", fit);
		};
	}, [mobile]);
	return null;
}
