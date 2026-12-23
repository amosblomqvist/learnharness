/** Two-finger zoom for the plan and media viewports, which otherwise zoom by
 *  wheel. Reports the scale change since the last move, around the midpoint
 *  of the fingers in viewport coordinates. Returns the cleanup. */
export function attachPinchZoom(viewport: HTMLElement, handlers: {
	start(): void;
	zoom(factor: number, anchor: { x: number; y: number }): void;
	end(): void;
}): () => void {
	let distance = 0;
	const spread = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
	const onStart = (e: TouchEvent) => {
		if (e.touches.length !== 2) return;
		distance = spread(e.touches[0]!, e.touches[1]!);
		handlers.start();
	};
	const onMove = (e: TouchEvent) => {
		if (!distance || e.touches.length !== 2) return;
		e.preventDefault();
		const [a, b] = [e.touches[0]!, e.touches[1]!];
		const next = spread(a, b);
		if (!next) return;
		const rect = viewport.getBoundingClientRect();
		handlers.zoom(next / distance, { x: (a.clientX + b.clientX) / 2 - rect.left, y: (a.clientY + b.clientY) / 2 - rect.top });
		distance = next;
	};
	const onEnd = (e: TouchEvent) => {
		if (!distance || e.touches.length >= 2) return;
		distance = 0;
		handlers.end();
	};
	viewport.addEventListener("touchstart", onStart, { passive: true });
	viewport.addEventListener("touchmove", onMove, { passive: false });
	viewport.addEventListener("touchend", onEnd);
	viewport.addEventListener("touchcancel", onEnd);
	return () => {
		viewport.removeEventListener("touchstart", onStart);
		viewport.removeEventListener("touchmove", onMove);
		viewport.removeEventListener("touchend", onEnd);
		viewport.removeEventListener("touchcancel", onEnd);
	};
}
