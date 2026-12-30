/** Keyboard/scrollbar navigation keeps its physical position threshold. */
export const DOCK_COLLAPSE_DIST = 96;
export const DOCK_FOLD_DURATION = 320;

// Browsers expose a stream of WheelEvents, not a portable wheel-end event.
// A touch contact, in contrast, has an explicit start and end.
export const DOCK_WHEEL_IDLE_MS = 200;
export const DOCK_REPEAT_WINDOW_MS = 3000;
type Input = { source: "wheel" | "touch" };
type Action = "fold" | "open";

/** The first physical gesture only arms the edge. Distance and the number
 * of samples in a burst/contact have no bearing on the decision. */
export function createDockGestureGate() {
	let wheel: Input | null = null;
	let lastWheel = -Infinity;
	let armed: { input: Input; action: Action; owner: object; at: number } | null = null;
	let committed: { input: Input; action: Action } | null = null;
	return {
		wheel(now: number, direction: Action): Input {
			// Only the continuing direction of a committed burst is consumed.
			// Turning the wheel back must not require waiting for a quiet gap.
			const reversed = committed?.input === wheel && committed.action !== direction;
			if (!wheel || now - lastWheel >= DOCK_WHEEL_IDLE_MS || reversed) wheel = { source: "wheel" };
			lastWheel = now;
			return wheel;
		},
		keepWheelAlive(now: number) {
			if (wheel && now - lastWheel < DOCK_WHEEL_IDLE_MS) lastWheel = now;
		},
		touch(): Input {
			wheel = null;
			return { source: "touch" };
		},
		/** A native approach records its gesture but can never perform the
		 * transition. A second gesture must actually start at the edge. */
		visit(input: Input, action: Action, owner: object, atEdge: boolean, now: number) {
			if (committed?.input === input) return false;
			const repeat = atEdge && armed !== null && armed.input !== input
				&& armed.input.source === input.source && armed.action === action
				&& armed.owner === owner && now - armed.at < DOCK_REPEAT_WINDOW_MS;
			if (repeat) { armed = null; committed = { input, action }; return true; }
			armed = { input, action, owner, at: now };
			return false;
		},
		consumed: (input: Input) => committed?.input === input,
		disarm() { armed = null; },
		reset() { armed = null; committed = wheel = null; lastWheel = -Infinity; },
	};
}

/** An internally scrolling dock owns the rest of the same directional wheel
 * burst, including inertia after it reaches an edge. A fresh burst at the
 * edge may operate the dock, but cannot reuse any inner-scroll pixels. */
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
 * may request a reveal. Scrollbar/keyboard/click reset it. */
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
