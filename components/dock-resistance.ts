/** A short upward gesture is a pull on the open dock, not a transcript scroll.
 * Keep the old 96px collapse distance as input resistance (not scrollTop).
 * Wheel events have no release event, so an idle pause ends that gesture. */
export const DOCK_COLLAPSE_DIST = 96;
export const DOCK_WHEEL_IDLE_MS = 180;
const MAX_PULL_PX = 12;

export function createDockResistance(preview: (offset: number) => void) {
	let distance = 0;
	let origin: "wheel" | "touch" | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const reset = () => {
		clearTimeout(timer);
		timer = undefined;
		if (origin !== null) preview(0);
		distance = 0;
		origin = null;
	};
	return {
		/** Return only the excess beyond the threshold, or null while held. */
		pull(pixels: number, source: "wheel" | "touch"): number | null {
			if (origin !== source) reset();
			if (!(pixels > 0) || !Number.isFinite(pixels)) { reset(); return null; }
			origin = source;
			distance += pixels;
			if (distance >= DOCK_COLLAPSE_DIST) {
				const excess = distance - DOCK_COLLAPSE_DIST;
				reset();
				return excess;
			}
			preview(MAX_PULL_PX * distance / DOCK_COLLAPSE_DIST);
			clearTimeout(timer);
			if (source === "wheel") timer = setTimeout(reset, DOCK_WHEEL_IDLE_MS);
			return null;
		},
		reset,
	};
}
