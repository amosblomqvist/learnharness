/** Keyboard/scrollbar navigation keeps its physical position threshold. */
export const DOCK_COLLAPSE_DIST = 96;

// How long inertial scroll events (not wheel gestures) still belong to the
// native scrollport rather than to scrollbar/keyboard navigation.
export const DOCK_WHEEL_IDLE_MS = 200;

type Input = { source: "wheel" | "touch" };
type Action = "fold" | "open";
type WheelSample = { deltaY: number; deltaMode: number; momentum?: boolean };
type Burst = {
	input: Input; direction: Action; time: number; last: number; prev: number; peak: number;
	trough: number | null; firstAt: number; isolated: boolean; momentum: boolean; previousGap: number; declines: number;
};

const tinyDrift = (size: number, peak: number) => size <= Math.min(2, peak / 8);

// A WheelEvent has no portable contact ID. Recognize spaced notches and a
// new acceleration after a swipe has faded, rather than waiting for its last
// pixel (or counting every event in a swipe). Times are original event times.
function beginsWheelInput(burst: Burst, direction: Action, sample: WheelSample, now: number) {
	if (sample.momentum) return false;
	const gap = now - burst.time, size = Math.abs(sample.deltaY);
	if (burst.momentum || direction !== burst.direction || gap >= DOCK_WHEEL_IDLE_MS) return true;
	// Line/page deltas have units, not necessarily whole detents. Equal
	// isolated steps can be recognized quickly; a decreasing stream cannot.
	if (sample.deltaMode !== 0 && burst.isolated && size === burst.peak && gap >= 16) return true;
	// A few unmarked pixels can be the lead-in to a stroke or quantized
	// jitter at the end of one, not a second action. OS line/page steps
	// and the explicit return from marked inertia keep their own rules.
	if (sample.deltaMode === 0 && Math.min(size, burst.peak) < 4) return false;
	// When the first packet after a real pause is weaker than the old
	// stroke, its next packet can confirm a renewed, substantial push.
	// A small rebound in an unmarked tail still has to stay native.
	const renewed = size >= Math.max(8, burst.peak * 2 / 3, burst.last * 1.5);
	// A lone early dip can be part of a first swipe. Accelerate only after
	// two consecutive decelerating packets below the recorded peak.
	const slowing = burst.declines >= 2;
	if (gap < 64 && renewed && (burst.previousGap >= 100 || (burst.previousGap >= 50 && slowing))) return true;
	// Strong isolated equal wheel detents may arrive in half the time. A
	// low-amplitude equal pixel stream at display-frame spacing is still
	// ambiguous, so keep its original conservative interval.
	if (burst.isolated && size === burst.peak && now - burst.firstAt >= (size >= 32 ? 28 : 56)) return true;
	// Faster confirmation also needs a prior slowing and a substantial
	// renewed increase. A slowly accelerating first stroke or a weak bump
	// in its tail is not a second input just because a frame was delayed.
	if (gap >= 32 && slowing && renewed) return true;
	// Sparse, steadily shrinking packets are still one flick. An unmarked
	// device can deliver a new swipe's first (weak) sample in that tail;
	// its next rise confirms the new input.
	if (burst.trough === null) return gap >= 64 && size >= burst.last;
	// A lone irregular packet in a decaying tail isn't a second flick.
	// Without a pause, require two adjacent rises starting in the low tail.
	// An early dip during a still-growing stroke is not a permanent vote.
	return size >= Math.max(2 * burst.trough, burst.trough + 1)
		&& (gap >= 64 ? size >= burst.last
			: size > burst.last && burst.last > burst.prev && burst.prev <= burst.peak / 4);
}

/** The first input arms this edge until the user actually leaves it, not
 * until a double-click timer expires. The same input cannot vote twice. */
export function createDockGestureGate() {
	let wheel: Burst | null = null;
	let armed: { input: Input; action: Action; owner: object } | null = null;
	let committed: Input | null = null;
	const mayVote = (input: Input) => committed !== input && !(wheel?.input === input && wheel.momentum);
	// Native arrival is filtered by the caller. A fresh edge action commits
	// at most once regardless of how many wheel/touch packets it emits.
	const commit = (input: Input) => {
		if (!mayVote(input)) return false;
		armed = null; committed = input; return true;
	};
	// A non-cancelable packet at a contained native edge may finish a pair,
	// not manufacture a first vote from a tail already in flight.
	const finish = (input: Input, action: Action, owner: object) => {
		if (!armed || armed.input === input || armed.input.source !== input.source
			|| armed.action !== action || armed.owner !== owner) return false;
		return commit(input);
	};
	return {
		commit, finish,
		wheel(now: number, direction: Action, sample: WheelSample): Input {
			const size = Math.abs(sample.deltaY);
			// A just-consumed swipe can rebound by a pixel in the opposite
			// direction after the morph. Keep that tail with its input; a real
			// reversal, a quantified notch or a fresh input after idle is free.
			const rebound = wheel && wheel.input === committed && direction !== wheel.direction
				&& sample.deltaMode === 0 && now - wheel.time < DOCK_WHEEL_IDLE_MS && tinyDrift(size, wheel.peak);
			if (!wheel || (!rebound && beginsWheelInput(wheel, direction, sample, now))) {
				wheel = { input: { source: "wheel" }, direction, time: now, last: size, prev: size,
					peak: size, trough: null, firstAt: now, isolated: true, momentum: !!sample.momentum, previousGap: 0, declines: 0 };
			} else {
				// Tiny vertical drift is still owned and contained, but does not
				// erase an otherwise isolated notch between two real wheel steps.
				wheel.isolated &&= sample.deltaMode === 0 && tinyDrift(size, wheel.peak);
				wheel.peak = Math.max(wheel.peak, size);
				if (size <= wheel.peak / 2) wheel.trough = Math.min(wheel.trough ?? size, size);
				wheel.previousGap = now - wheel.time;
				wheel.time = now;
				wheel.declines = size < wheel.last ? wheel.declines + 1 : 0;
				wheel.prev = wheel.last;
				wheel.last = size;
				wheel.momentum = !!sample.momentum;
			}
			return wheel.input;
		},
		touch(): Input {
			wheel = null;
			return { source: "touch" };
		},
		/** A native approach can arm, but only a new direct input at the
		 * same edge can commit. Marked OS inertia never casts a vote. */
		visit(input: Input, action: Action, owner: object, atEdge: boolean) {
			if (!mayVote(input)) return false;
			if (atEdge && finish(input, action, owner)) return true;
			armed = { input, action, owner };
			return false;
		},
		consumed: (input: Input) => committed === input,
		disarm() { armed = null; },
		reset() { armed = wheel = committed = null; },
	};
}

/** The native scroller and the edge gate use the same gesture identity.
 * Its remaining packets stay in the inner region, but a new impulse at
 * that edge is immediately eligible; there is no second idle timer. */
export function createDockInnerWheel() {
	let native: Input | null = null;
	return {
		owns(input: Input, canScroll: boolean) {
			if (canScroll) native = input;
			return native === input;
		},
		reset() { native = null; },
	};
}

/** A physical return that began away from the latest input owns its native
 * scrolling and momentum. Scroll events lack an input ID, so their quiet
 * window stays separate from the wheel classifier. */
export function createDockReturnIntent() {
	let wheelArrival: Input | null = null;
	let nativeAt = -Infinity;
	let touchArrival = false;
	let touching = false;
	const reset = () => { nativeAt = -Infinity; wheelArrival = null; touchArrival = touching = false; };
	return {
		wheel(input: Input, away: boolean, now: number) {
			if (away) wheelArrival = input;
			if (wheelArrival !== input) return false;
			nativeAt = now;
			return true;
		},
		nativeScroll(now: number) { nativeAt = now; },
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
