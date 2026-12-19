import type { createSessionFindIndex } from "./session-find-dom";

/** Yield between slices for typing/paint. Coalesce invalidations, and never
 * publish a discarded scan after the query or the mounted window changes. */
export function scheduleSessionFindScan(
	index: ReturnType<typeof createSessionFindIndex>, query: string, publish: (ranges: Range[]) => void,
) {
	let stopped = false;
	let scan: ReturnType<typeof index.scan> | null = null;
	let frame: number | undefined;
	let timer: number | undefined;
	let rescan = false;

	function queue() {
		frame = window.requestAnimationFrame(() => {
			frame = undefined;
			if (!stopped) timer = window.setTimeout(tick, 0);
		});
	}

	function tick() {
		timer = undefined;
		if (!scan || stopped) return;
		const deadline = performance.now() + 7;
		do {
			const slice = scan.next();
			if (slice.done) {
				scan = null;
				if (slice.value) publish(slice.value);
				if (!slice.value || rescan) {
					rescan = false;
					start();
				}
				return;
			}
		} while (performance.now() < deadline);
		queue();
	}

	function start() {
		if (stopped) return;
		if (scan) { rescan = true; return; }
		scan = index.scan(query);
		queue();
	}

	function stop() {
		stopped = true;
		if (frame !== undefined) window.cancelAnimationFrame(frame);
		if (timer !== undefined) window.clearTimeout(timer);
		scan = null;
	}

	return { start, stop };
}
