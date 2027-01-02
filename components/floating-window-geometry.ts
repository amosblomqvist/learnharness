/** Shared viewport geometry for dragged and resized host companions. */
export type FloatingViewport = {
	width: number; height: number;
	/** CSS-coordinate dimensions, already divided by Electron's zoom. */
	trafficLights?: { width: number; height: number };
	/** Right-hand controls in Electron's Window Controls Overlay. */
	windowControls?: { width: number; height: number };
};

export const FLOATING_WINDOW_WIDTH = 416;
export const FLOATING_WINDOW_MIN_HEIGHT = 160;
export const FLOATING_WINDOW_EDGE = 8;

export type FloatingFrame = { x: number; y: number; width: number; height: number };
export type FloatingResizeEdge = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
export interface FloatingPlacement {
	style: { left: number; width: number; top?: number; bottom?: number; height?: number };
	maxHeight: number;
}

/** A full-width panel cannot sit beside the native controls, so leave
 * enough vertical room to fit below them, even after a window shrink. */
export function fitFloatingHeight(height: number, width: number, viewport: FloatingViewport): number {
	const corner = viewport.trafficLights ?? viewport.windowControls, edge = FLOATING_WINDOW_EDGE;
	const top = corner && width > viewport.width - corner.width - edge ? Math.max(edge, corner.height) : edge;
	return Math.max(0, Math.min(height, viewport.height - top - edge));
}

export function clampDragged(at: { x: number; y: number }, size: { width: number; height: number }, viewport: FloatingViewport): { x: number; y: number } {
	if (viewport.windowControls && !viewport.trafficLights) {
		const right = viewport.width - at.x - size.width;
		const mirrored = clampDragged({ x: right, y: at.y }, size, { ...viewport, windowControls: undefined, trafficLights: viewport.windowControls });
		return { x: viewport.width - mirrored.x - size.width, y: mirrored.y };
	}
	const edge = FLOATING_WINDOW_EDGE;
	const maxX = Math.max(edge, viewport.width - size.width - edge);
	const maxY = Math.max(edge, viewport.height - size.height - edge);
	let x = Math.max(edge, Math.min(at.x, maxX));
	let y = Math.max(edge, Math.min(at.y, maxY));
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

export function fitFloatingHeightAt(frame: { x: number; y: number; height: number }, width: number, viewport: FloatingViewport): { x: number; y: number; height: number } {
	const height = fitFloatingHeight(frame.height, width, viewport);
	return { ...clampDragged(frame, { width, height }, viewport), height };
}

/** Viewport bounds win over the preferred minimum in small windows. */
export function fitFloatingFrame(frame: FloatingFrame, viewport: FloatingViewport): FloatingFrame {
	const width = Math.min(Math.max(0, viewport.width - 2 * FLOATING_WINDOW_EDGE), Math.max(FLOATING_WINDOW_WIDTH, frame.width));
	return { ...fitFloatingHeightAt(frame, width, viewport), width };
}

/** Each handle keeps its opposite edge fixed, except when window/native
 * control clearance makes that impossible. Pure horizontal resizing leaves
 * the current height alone; vertical resizing retains the 160px minimum. */
export function resizeFloatingFrame(frame: FloatingFrame, edge: FloatingResizeEdge, travel: { x: number; y: number }, viewport: FloatingViewport): FloatingFrame {
	const start = fitFloatingFrame(frame, viewport);
	const gap = FLOATING_WINDOW_EDGE;
	const minWidth = Math.min(FLOATING_WINDOW_WIDTH, Math.max(0, viewport.width - 2 * gap));
	const minHeight = Math.min(FLOATING_WINDOW_MIN_HEIGHT, Math.max(0, viewport.height - 2 * gap));
	let left = start.x, right = start.x + start.width, top = start.y, bottom = start.y + start.height;
	if (edge.includes("w")) left = Math.max(gap, Math.min(right - minWidth, left + travel.x));
	if (edge.includes("e")) right = Math.min(viewport.width - gap, Math.max(left + minWidth, right + travel.x));
	if (edge.includes("n")) top = Math.max(gap, Math.min(bottom - minHeight, top + travel.y));
	if (edge.includes("s")) bottom = Math.min(viewport.height - gap, Math.max(top + minHeight, bottom + travel.y));
	return fitFloatingFrame({ x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }, viewport);
}
