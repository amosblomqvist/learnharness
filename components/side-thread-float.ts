/** Default opening geometry; shared floating chrome handles drag, resize and restore. */
import { FLOATING_WINDOW_EDGE as EDGE, FLOATING_WINDOW_MIN_HEIGHT as MIN_HEIGHT, FLOATING_WINDOW_WIDTH as WIDTH, type FloatingViewport } from "./floating-window-geometry";

const CAP_VH = 0.6;

/** At the top right of the page, below its controls and clear of a right panel. */
export function placeBelowControls(viewport: FloatingViewport, area: { top: number; right: number }) {
	const { trafficLights, windowControls } = viewport;
	const right = Math.min(viewport.width, area.right || viewport.width);
	// Beside a wide right panel the window may extend over the sidebar, as when dragged.
	const width = Math.max(0, Math.min(WIDTH, right - 2 * EDGE));
	const left = Math.max(EDGE, right - width - EDGE);
	const nativeBottom = trafficLights && left < trafficLights.width ? trafficLights.height
		: windowControls && left + width > viewport.width - windowControls.width ? windowControls.height : 0;
	const top = Math.max(EDGE, nativeBottom, area.top + EDGE);
	return { style: { left, width, top }, maxHeight: Math.max(0, Math.min(CAP_VH * viewport.height, viewport.height - top - EDGE)) };
}

/** Anchor to the session, not the selected passage or the window's right edge. */
export function placeSideThread(viewport: FloatingViewport, body?: Pick<DOMRect, "top" | "right">,
	dock?: Pick<DOMRect, "top" | "left" | "right">) {
	const placement = placeBelowControls(viewport, { top: body?.top ?? 0, right: body?.right ?? viewport.width });
	const { left, top, width } = placement.style;
	// Leave room for an overlapping dock, but keep the editor usable if the dock fills the view.
	if (!dock || dock.right <= dock.left || dock.left >= left + width || dock.right <= left) return placement;
	return { style: placement.style, maxHeight: Math.min(placement.maxHeight, Math.max(MIN_HEIGHT, dock.top - top - EDGE)) };
}
