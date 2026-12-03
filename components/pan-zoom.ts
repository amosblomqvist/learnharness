// Fully zoomed out is the fit (whichever axis binds); at that floor panning is locked.

export const ZOOM_MAX = 4;
export const FIT_PAD = 16;
// The fit never zooms in past this, so a tiny diagram doesn't blow up.
export const FIT_ZOOM_MAX = 1.5;

export interface Viewport {
	zoom: number;
	x: number;
	y: number;
}

/** Never below a true fit (the epsilon only guards degenerate viewports), never above FIT_ZOOM_MAX. */
export function fitZoomFor(box: { w: number; h: number }, viewport: { w: number; h: number }): number {
	if (!viewport.w || !viewport.h || box.w === 0) return 1;
	return Math.max(0.02, Math.min((viewport.w - FIT_PAD) / box.w, (viewport.h - FIT_PAD) / box.h, FIT_ZOOM_MAX));
}

export function fitGraphView(box: { w: number; h: number }, viewport: { w: number; h: number }, zoom: number): Viewport {
	return { zoom, x: (viewport.w - box.w * zoom) / 2, y: (viewport.h - box.h * zoom) / 2 };
}

/** Keeps `focus` (viewport coords) fixed, clamped to [floor, ZOOM_MAX]. At the floor the view re-fits and re-centers. */
export function zoomedGraphView(
	view: Viewport,
	factor: number,
	floor: number,
	focus: { x: number; y: number },
	box: { w: number; h: number },
	viewport: { w: number; h: number },
): Viewport {
	const zoom = Math.min(Math.max(view.zoom * factor, floor), ZOOM_MAX);
	if (zoom === view.zoom) return view;
	if (zoom <= floor) return fitGraphView(box, viewport, floor);
	const k = zoom / view.zoom;
	return { zoom, x: focus.x - (focus.x - view.x) * k, y: focus.y - (focus.y - view.y) * k };
}
