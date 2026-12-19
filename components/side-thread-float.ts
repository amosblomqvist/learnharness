/** Default opening geometry; shared floating chrome handles drag, resize and restore. */
import { FLOATING_WINDOW_EDGE as EDGE, FLOATING_WINDOW_MIN_HEIGHT as MIN_HEIGHT, FLOATING_WINDOW_WIDTH as WIDTH, type FloatingViewport } from "./floating-window-geometry";

const CAP_VH = 0.6;

/** Anchor to the session, not the selected passage or the window's right edge. */
export function placeSideThread(viewport: FloatingViewport, body?: Pick<DOMRect, "top" | "right">,
	dock?: Pick<DOMRect, "top" | "left" | "right">) {
	const right = Math.min(viewport.width, body?.right || viewport.width);
	// A split can leave just 128px of transcript. Keep the input usable
	// by allowing the float to extend over the sidebar, as when dragged.
	const width = Math.max(0, Math.min(WIDTH, right - 2 * EDGE));
	const left = Math.max(EDGE, right - width - EDGE);
	const nativeBottom = viewport.trafficLights && left < viewport.trafficLights.width ? viewport.trafficLights.height : 0;
	const top = Math.max(EDGE, nativeBottom, (body?.top ?? 0) + EDGE);
	// Leave room for the main input on short windows. If the dock fills
	// the view, keep the floating conversation usable rather than hiding it.
	const room = dock && dock.right > dock.left && dock.left < left + width && dock.right > left
		? Math.max(MIN_HEIGHT, dock.top - top - EDGE) : viewport.height;
	return {
		style: { left, top, width },
		maxHeight: Math.max(0, Math.min(CAP_VH * viewport.height, viewport.height - top - EDGE, room)),
	};
}
