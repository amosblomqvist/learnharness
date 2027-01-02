/** Native Side Question placement beside the exact transcript/composer anchor. */
import { computeMenuPlacement } from "./menu-shell";
import { clampDragged, fitFloatingHeight, FLOATING_WINDOW_EDGE as EDGE, FLOATING_WINDOW_MIN_HEIGHT as MIN_HEIGHT, FLOATING_WINDOW_WIDTH as WIDTH, type FloatingPlacement, type FloatingViewport } from "./floating-window-geometry";

type Rect = { left: number; right: number; top: number; bottom: number };
const GAP = 8;
const CAP_VH = 0.6;

function clearTrafficLights(placement: FloatingPlacement, contentHeight: number, viewport: FloatingViewport): FloatingPlacement {
	if (!viewport.trafficLights) return placement;
	const { style } = placement;
	const maxHeight = fitFloatingHeight(placement.maxHeight, style.width, viewport);
	const height = Math.min(Math.max(0, contentHeight), maxHeight);
	const top = style.top ?? viewport.height - (style.bottom ?? 0) - height;
	const at = clampDragged({ x: style.left, y: top }, { width: style.width, height }, viewport);
	if (at.x === style.left && at.y === top) return { style, maxHeight };
	return { style: { left: at.x, top: at.y, width: style.width }, maxHeight: Math.min(maxHeight, viewport.height - at.y - EDGE) };
}

/** At the top right of the page, below its controls and clear of a right panel. */
export function placeBelowControls(viewport: FloatingViewport, area: { top: number; right: number }): FloatingPlacement {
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

export function placeSideThread({ kind, rect, viewport, contentHeight }: {
	kind: "composer" | "dock" | "rect";
	rect: Rect;
	viewport: FloatingViewport;
	contentHeight: number;
}): FloatingPlacement {
	if (kind === "composer" || kind === "dock") {
		const cap = CAP_VH * viewport.height;
		const above = rect.top - GAP - EDGE;
		// An expanded dock can take nearly the whole session height. Overlap
		// it only as much as needed to leave usable room for the side editor.
		const minimum = Math.min(MIN_HEIGHT, cap, Math.max(0, viewport.height - 2 * EDGE));
		const maxHeight = Math.min(cap, kind === "dock" ? Math.max(above, minimum) : above);
		const bottom = viewport.height - rect.top + GAP;
		return clearTrafficLights({
			style: { left: rect.left, width: rect.right - rect.left, bottom: kind === "dock" ? Math.min(bottom, viewport.height - EDGE - maxHeight) : bottom },
			maxHeight,
		}, contentHeight, viewport);
	}
	const width = Math.min(WIDTH, viewport.width - 2 * EDGE);
	const placed = computeMenuPlacement(rect, viewport, contentHeight, "down", "right");
	const right = (placed.style.right as number | undefined) ?? 0;
	const left = Math.max(EDGE, Math.min(viewport.width - right - width, viewport.width - width - EDGE));
	return clearTrafficLights({
		style: {
			left,
			width,
			...(placed.side === "down" ? { top: placed.style.top as number } : { bottom: placed.style.bottom as number }),
		},
		maxHeight: placed.maxHeight,
	}, contentHeight, viewport);
}
