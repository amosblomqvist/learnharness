"use client";

import { useEffect, useState } from "react";

// Fetches a lazily split chunk once the page is idle, so it stays off the startup path yet opens without a wait.
export function preloadWhenIdle(load: () => Promise<unknown>): () => void {
	const run = () => void load().catch(() => { /* loaded again when needed */ });
	if (typeof window.requestIdleCallback === "function") {
		const id = window.requestIdleCallback(run, { timeout: 2000 });
		return () => window.cancelIdleCallback(id);
	}
	const id = window.setTimeout(run, 500);
	return () => window.clearTimeout(id);
}

/** A component split into its own chunk, preloaded when idle. Not React.lazy: a lazy component suspends on its first
 *  render even when already loaded, and Suspense then holds the reveal back for ~300 ms. */
export function lazyComponent<C>(load: () => Promise<C>) {
	let loaded: C | null = null;
	let pending: Promise<C> | null = null;
	const preload = () => (pending ??= load().then((c) => (loaded = c), (error: unknown) => { pending = null; throw error; }));
	/** null until loaded; `needed` loads it now instead of at the next idle moment. */
	function useLazy(needed: boolean): C | null {
		const [component, setComponent] = useState<C | null>(() => loaded);
		useEffect(() => {
			if (component) return;
			let live = true;
			const settle = () => preload().then((c) => { if (live) setComponent(() => c); });
			const cancel = needed ? (void settle().catch(() => {}), undefined) : preloadWhenIdle(settle);
			return () => { live = false; cancel?.(); };
		}, [component, needed]);
		return component;
	}
	return { preload, useLazy };
}
