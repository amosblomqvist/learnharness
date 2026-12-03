"use client";

import { useCallback, useEffect, useState } from "react";
import { loadDemoRuntimes, peekDemoRuntimes, type DemoRenderer, type DemoRuntimes } from "@/src/core";

/** Cards waiting on (or failed by) the shared lazy runtimes. Any successful load wakes them
 *  all, so one card's "Try again" recovers every card on the page. */
const runtimeWaiters = new Set<() => void>();

/** The runtimes this demo needs: synchronous when already loaded (legacy demos
 *  need none), otherwise undefined until the lazy chunk arrives. */
export function useDemoRuntimes(
	html: string,
	renderer?: DemoRenderer,
): { runtimes?: DemoRuntimes; failed: boolean; retry: () => void } {
	const runtimes = peekDemoRuntimes(html, renderer);
	const [, setLoaded] = useState(0);
	const [failed, setFailed] = useState(false);
	// Bumped by retry(): a failed load is forgotten by loadDemoRuntimes, so a new attempt really refetches.
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		if (runtimes) return;
		let live = true;
		const wake = () => {
			// Another card's load may have brought a different subset (d3 but not lucide):
			// recover only when this card's own runtimes are now available.
			if (!live || !peekDemoRuntimes(html, renderer)) return;
			setFailed(false);
			setLoaded((n) => n + 1);
		};
		runtimeWaiters.add(wake);
		loadDemoRuntimes(html, renderer).then(
			() => {
				for (const waiter of [...runtimeWaiters]) waiter();
			},
			() => {
				if (live) setFailed(true);
			},
		);
		return () => {
			live = false;
			runtimeWaiters.delete(wake);
		};
	}, [html, renderer, runtimes, attempt]);
	const retry = useCallback(() => {
		setFailed(false);
		setAttempt((n) => n + 1);
	}, []);
	return { runtimes, failed: failed && !runtimes, retry };
}
