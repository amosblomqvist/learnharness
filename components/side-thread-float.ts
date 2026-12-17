export type SideThreadViewport = {
	width: number; height: number;
	/** CSS-coordinate dimensions, already divided by Electron's zoom. */
	trafficLights?: { width: number; height: number };
};

/** 26rem, the popover's preferred width. */
export const SIDE_THREAD_WIDTH = 416;
/** Preferred minimum when resizing or opening above a tall dock, when it fits. */
export const SIDE_THREAD_MIN_HEIGHT = 160;
const EDGE = 8;
const CAP_VH = 0.6;

export interface SideThreadPlacement {
	style: { left: number; width: number; top: number };
	maxHeight: number;
}

/** A full-width panel cannot sit beside the native controls, so leave
 * enough vertical room to fit below them, even after a window shrink. */
function fitHeight(height: number, width: number, viewport: SideThreadViewport): number {
	const corner = viewport.trafficLights;
	const top = corner && width > viewport.width - corner.width - EDGE ? Math.max(EDGE, corner.height) : EDGE;
	return Math.max(0, Math.min(height, viewport.height - top - EDGE));
}

export function clampDragged(at: { x: number; y: number }, size: { width: number; height: number }, viewport: SideThreadViewport): { x: number; y: number } {
	const maxX = Math.max(EDGE, viewport.width - size.width - EDGE);
	const maxY = Math.max(EDGE, viewport.height - size.height - EDGE);
	let x = Math.max(EDGE, Math.min(at.x, maxX));
	let y = Math.max(EDGE, Math.min(at.y, maxY));
	const corner = viewport.trafficLights;
	if (corner && x < corner.width && y < corner.height) {
		// The closest valid edge wins; never reserve an entire top strip.
		const canRight = corner.width <= maxX;
		const canBelow = corner.height <= maxY;
		if (canRight && (!canBelow || corner.width - x < corner.height - y)) x = corner.width;
		else if (canBelow) y = corner.height;
	}
	return { x, y };
}

export function fitSideThreadFrame(frame: { x: number; y: number; height: number }, width: number, viewport: SideThreadViewport): { x: number; y: number; height: number } {
	const height = fitHeight(frame.height, width, viewport);
	return { ...clampDragged(frame, { width, height }, viewport), height };
}

/** Anchor to the session, not the selected passage or the window's right edge. */
export function placeSideThread(viewport: SideThreadViewport, body?: Pick<DOMRect, "top" | "right">,
	dock?: Pick<DOMRect, "top" | "left" | "right">): SideThreadPlacement {
	const right = Math.min(viewport.width, body?.right || viewport.width);
	// A split can leave just 128px of transcript. Keep the input usable
	// by allowing the float to extend over the sidebar, as when dragged.
	const width = Math.max(0, Math.min(SIDE_THREAD_WIDTH, right - 2 * EDGE));
	const left = Math.max(EDGE, right - width - EDGE);
	const nativeBottom = viewport.trafficLights && left < viewport.trafficLights.width ? viewport.trafficLights.height : 0;
	const top = Math.max(EDGE, nativeBottom, (body?.top ?? 0) + EDGE);
	// Leave room for the main input on short windows. If the dock fills
	// the view, keep the floating conversation usable rather than hiding it.
	const room = dock && dock.right > dock.left && dock.left < left + width && dock.right > left
		? Math.max(SIDE_THREAD_MIN_HEIGHT, dock.top - top - EDGE) : viewport.height;
	return {
		style: { left, top, width },
		maxHeight: Math.max(0, Math.min(CAP_VH * viewport.height, viewport.height - top - EDGE, room)),
	};
}

export type SideThreadFrame = { x: number; y: number; width: number; height: number };
export type SideThreadResizeEdge = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

/** Viewport bounds win over the preferred minimum in small windows. */
export function fitResizableSideThreadFrame(frame: SideThreadFrame, viewport: SideThreadViewport): SideThreadFrame {
	const width = Math.min(Math.max(0, viewport.width - 2 * EDGE), Math.max(SIDE_THREAD_WIDTH, frame.width));
	return { ...fitSideThreadFrame(frame, width, viewport), width };
}

/** Each handle keeps its opposite edge fixed, except when window/native
 * control clearance makes that impossible. Pure horizontal resizing leaves
 * the current height alone; vertical resizing retains the 160px minimum. */
export function resizeSideThread(frame: SideThreadFrame, edge: SideThreadResizeEdge, travel: { x: number; y: number }, viewport: SideThreadViewport): SideThreadFrame {
	const start = fitResizableSideThreadFrame(frame, viewport);
	const minWidth = Math.min(SIDE_THREAD_WIDTH, Math.max(0, viewport.width - 2 * EDGE));
	const minHeight = Math.min(SIDE_THREAD_MIN_HEIGHT, Math.max(0, viewport.height - 2 * EDGE));
	let left = start.x, right = start.x + start.width, top = start.y, bottom = start.y + start.height;
	if (edge.includes("w")) left = Math.max(EDGE, Math.min(right - minWidth, left + travel.x));
	if (edge.includes("e")) right = Math.min(viewport.width - EDGE, Math.max(left + minWidth, right + travel.x));
	if (edge.includes("n")) top = Math.max(EDGE, Math.min(bottom - minHeight, top + travel.y));
	if (edge.includes("s")) bottom = Math.min(viewport.height - EDGE, Math.max(top + minHeight, bottom + travel.y));
	return fitResizableSideThreadFrame({ x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }, viewport);
}
