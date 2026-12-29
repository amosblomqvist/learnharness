/** Analog intent and physical distance from the bottom are different:
 * wheel notches can be 100–120 CSS pixels, whereas a finger moves the screen
 * directly. Keep the existing position fallback for non-gesture navigation. */
export const DOCK_COLLAPSE_DIST = 96;
export const DOCK_WHEEL_RESISTANCE = 240;
export const DOCK_TOUCH_RESISTANCE = 144;
export const DOCK_WHEEL_IDLE_MS = 200;
export const MAX_DOCK_PULL_PX = 24;
export const DOCK_FOLD_DURATION = 320;

export function createDockResistance(preview: (offset: number) => void) {
	let distance = 0;
	let origin: "wheel" | "touch" | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const reset = (snapBack = true) => {
		clearTimeout(timer);
		timer = undefined;
		if (origin !== null && snapBack) preview(0);
		distance = 0;
		origin = null;
	};
	return {
		/** A committed pull keeps its visual offset until the fold begins. */
		pull(pixels: number, source: "wheel" | "touch"): number | null {
			if (origin !== source) reset();
			if (!(pixels > 0) || !Number.isFinite(pixels)) { reset(); return null; }
			origin = source;
			distance += pixels;
			const threshold = source === "wheel" ? DOCK_WHEEL_RESISTANCE : DOCK_TOUCH_RESISTANCE;
			const progress = Math.min(1, distance / threshold);
			preview(MAX_DOCK_PULL_PX * (1 - (1 - progress) ** 2));
			if (progress === 1) {
				const excess = distance - threshold;
				reset(false);
				return excess;
			}
			clearTimeout(timer);
			if (source === "wheel") timer = setTimeout(reset, DOCK_WHEEL_IDLE_MS);
			return null;
		},
		active: () => origin !== null,
		reset: () => reset(),
	};
}

/** An internally scrolling dock owns the rest of the same directional wheel
 * burst, including inertia after it reaches an edge. A fresh burst at the
 * edge may pull the dock, but cannot reuse any inner-scroll pixels. */
export function createDockInnerWheel() {
	let direction = 0;
	let last = -Infinity;
	const reset = () => { direction = 0; last = -Infinity; };
	return {
		owns(delta: number, canScroll: boolean, now: number) {
			const sign = Math.sign(delta);
			if (!sign) return false;
			const owned = canScroll || (direction === sign && now - last < DOCK_WHEEL_IDLE_MS);
			if (owned) { direction = sign; last = now; }
			else reset();
			return owned;
		},
		keepAlive(now: number) {
			if (direction && now - last < DOCK_WHEEL_IDLE_MS) last = now;
			else reset();
		},
		reset,
	};
}

/** A physical return burst that began away from the latest input owns its
 * native scrolling and momentum. Only a fresh gesture at the actual end
 * may spend the reveal resistance. Scrollbar/keyboard/click reset it. */
export function createDockReturnIntent() {
	let lastWheel = -Infinity;
	let nativeAt = -Infinity;
	let wheelArrival = false;
	let touchArrival = false;
	let touching = false;
	const reset = () => { lastWheel = nativeAt = -Infinity; wheelArrival = touchArrival = touching = false; };
	return {
		wheel(away: boolean, now: number) {
			const owns = away || (wheelArrival && now - lastWheel < DOCK_WHEEL_IDLE_MS);
			wheelArrival = owns;
			if (owns) lastWheel = nativeAt = now;
			else lastWheel = -Infinity;
			return owns;
		},
		keepAlive(now: number) {
			if (wheelArrival && now - lastWheel < DOCK_WHEEL_IDLE_MS) lastWheel = nativeAt = now;
		},
		startTouch(away: boolean) { reset(); touching = true; touchArrival = away; },
		touch(away: boolean, now: number) {
			if (away || touchArrival) { touchArrival = true; nativeAt = now; return true; }
			return false;
		},
		endTouch(now: number) {
			if (touching && touchArrival) nativeAt = now;
			touching = touchArrival = false;
		},
		scroll(now: number) {
			if (touching && touchArrival || now - nativeAt < DOCK_WHEEL_IDLE_MS) {
				nativeAt = now;
				return true;
			}
			return false;
		},
		reset,
	};
}
