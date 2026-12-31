import assert from "node:assert/strict";
import { test } from "node:test";
import { createDockGestureGate, createDockInnerWheel, createDockReturnIntent } from "../components/dock-gestures.ts";

type Action = "open" | "fold";
const wheel = (gate: ReturnType<typeof createDockGestureGate>, action: Action, now: number,
	size = 100, deltaMode = 0, momentum = false) =>
	gate.wheel(now, action, { deltaY: action === "open" ? size : -size, deltaMode, momentum });

for (const action of ["fold", "open"] as const) {
	test(`${action}: two rapid detents work on the second step, not the fifth`, () => {
		for (const [gap, size, mode] of [[56, 100, 0], [65, 120, 0], [90, 8, 0], [120, 3, 1], [150, 1, 2]] as const) {
			const gate = createDockGestureGate(), region = {};
			assert.equal(gate.visit(wheel(gate, action, 0, size, mode), action, region, true), false);
			const second = wheel(gate, action, gap, size, mode);
			assert.equal(gate.visit(second, action, region, true), true);
			assert.equal(gate.consumed(second), true);
			assert.equal(gate.visit(second, action, region, true), false);
		}
	});

	test(`${action}: tiny vertical drift cannot hide the next notch, even on a native approach`, () => {
		const gate = createDockGestureGate(), region = {};
		const inner = createDockInnerWheel(), arrival = createDockReturnIntent();
		const vote = (t: number, size: number, scrollable: boolean) => {
			const input = wheel(gate, action, t, size);
			const owned = action === "open" ? arrival.wheel(input, scrollable, t) : inner.owns(input, scrollable);
			return gate.visit(input, action, region, !owned);
		};
		assert.equal(vote(0, 100, true), false);
		assert.equal(vote(75, 1, false), false, "tiny drift is not the second gesture");
		assert.equal(vote(90, 100, false), true, "second notch counts even with drift just 15 ms ago");
	});

	test(`${action}: one noisy flick stays one gesture; a renewed flick can overlap its tail`, () => {
		const gate = createDockGestureGate(), region = {};
		let time = 0;
		const vote = (size: number) => gate.visit(wheel(gate, action, time += 12, size), action, region, true);
		for (const size of [6, 18, 40, 31, 23, 26, 18, 12, 8, 9, 5, 3, 2, 1]) assert.equal(vote(size), false);
		assert.equal(vote(3), false, "a lone uptick is not a new gesture");
		assert.equal(vote(7), true, "renewed acceleration, without waiting to go quiet");
	});

	test(`${action}: a substantial second stroke can restart before the first faded to a trickle`, () => {
		for (const sizes of [[40, 60, 40, 35, 80, 60], [20, 40, 35, 20, 40, 35], [60, 40, 25, 30, 45, 25]]) {
			const gate = createDockGestureGate(), region = {};
			const times = [0, 24, 49, 164, 188, 216];
			const decisions = times.map((time, idx) => gate.visit(wheel(gate, action, time, sizes[idx]), action, region, true));
			assert.deepEqual(decisions, [false, false, false, false, true, false]);
		}
	});

	test(`${action}: a tagged OS tail cannot vote, even after a gap or a spike`, () => {
		const gate = createDockGestureGate(), region = {};
		const first = wheel(gate, action, 0);
		assert.equal(gate.visit(first, action, region, true), false);
		for (const [t, size] of [[80, 72], [200, 21], [550, 94]] as const) {
			const tail = wheel(gate, action, t, size, 0, true);
			assert.equal(tail, first);
			assert.equal(gate.visit(tail, action, region, true), false);
		}
		assert.equal(gate.visit(wheel(gate, action, 555, 1), action, region, true), true);
	});

	test(`${action}: pausing to read at the same edge doesn't discard the first gesture`, () => {
		const gate = createDockGestureGate(), region = {};
		assert.equal(gate.visit(wheel(gate, action, 0), action, region, true), false);
		assert.equal(gate.visit(wheel(gate, action, 20000, 1), action, region, true), true);
	});

	test(`${action}: physical touch contact, not timing or move count, defines the gesture`, () => {
		const gate = createDockGestureGate(), region = {}, finger = gate.touch();
		assert.equal(gate.visit(finger, action, region, false), false);
		assert.equal(gate.visit(finger, action, region, true), false);
		assert.equal(gate.visit(gate.touch(), action, region, true), true);
	});
}

test("steady frame-spaced samples and an isolated bump in a tail are not another swipe", () => {
	for (const trace of [
		[[0, 12], [33, 12], [66, 12], [99, 12]],
		// One early dip in an accelerating stroke must not turn later
		// jitter above half its peak into a fresh gesture.
		[[0, 6], [12, 12], [24, 24], [36, 11], [48, 25], [60, 21], [72, 28], [84, 48]],
		// A lone sharp drop followed by a quiet plateau is the same tail.
		[[0, 100], [20, 4], [100, 4]],
		// Rounding noise at either end of a single pixel-mode movement.
		[[0, 100], [16, 20], [32, 1], [48, 2], [64, 3]],
		[[0, 100], [20, 1], [85, 2]],
		[[0, 1], [64, 100]],
		// A quiet gap followed by a weak or gradual rebound is not proof.
		[[0, 100], [16, 18], [32, 8], [147, 4], [171, 8], [199, 7]],
		[[0, 60], [24, 57], [49, 51], [164, 39], [188, 50], [216, 45]],
		[[0, 72], [70, 58], [143, 43], [216, 30], [310, 18], [380, 9]],
		[[0, 6], [8, 18], [16, 40], [24, 27], [32, 17], [40, 9], [48, 4], [56, 2], [96, 5], [104, 2], [112, 1]],
	] as const) {
		const gate = createDockGestureGate(), region = {};
		for (const [t, size] of trace) assert.equal(gate.visit(wheel(gate, "open", t, size), "open", region, true), false);
	}
});

test("unrelated direction, surface, input source or explicit cancellation cannot complete a pair", () => {
	const gate = createDockGestureGate(), region = {}, other = {};
	const vote = (n: number, action: Action, owner = region) => gate.visit(wheel(gate, action, n), action, owner, true);
	assert.equal(vote(0, "fold"), false);
	assert.equal(vote(90, "fold", other), false);
	assert.equal(vote(180, "open", other), false);
	assert.equal(gate.visit(gate.touch(), "open", other, true), false);
	assert.equal(vote(500, "open", other), false);
	gate.disarm();
	assert.equal(vote(600, "open", other), false);
	gate.reset();
	assert.equal(vote(700, "open", other), false);
	assert.equal(vote(800, "open", other), true);
	assert.equal(gate.consumed(wheel(gate, "fold", 805)), false, "immediate reversal releases committed input");
});

test("a contained native edge may finish an armed fold, never start one from a tail", () => {
	const gate = createDockGestureGate(), region = {}, other = {};
	const first = wheel(gate, "fold", 0);
	assert.equal(gate.finish(first, "fold", region), false);
	const arrival = wheel(gate, "fold", 90);
	assert.equal(gate.finish(arrival, "fold", region), false, "finish did not create an initial vote");
	assert.equal(gate.visit(arrival, "fold", region, false), false);
	assert.equal(gate.finish(wheel(gate, "fold", 110, 75, 0, true), "fold", region), false);
	const second = wheel(gate, "fold", 180);
	assert.equal(gate.finish(second, "fold", other), false);
	assert.equal(gate.finish(second, "fold", region), true);
	assert.equal(gate.finish(second, "fold", region), false);
});

test("inner scroll contains the entire native arrival, but not the next quick notch", () => {
	const gate = createDockGestureGate(), region = {}, inner = createDockInnerWheel();
	const first = wheel(gate, "fold", 0);
	assert.ok(inner.owns(first, true));
	assert.equal(gate.visit(first, "fold", region, false), false);
	const tail = wheel(gate, "fold", 16, 68);
	assert.ok(inner.owns(tail, false), "the tail stays in the panel even at its top edge");
	assert.equal(gate.visit(tail, "fold", region, false), false);
	const second = wheel(gate, "fold", 100, 100);
	assert.equal(inner.owns(second, false), false);
	assert.equal(gate.visit(second, "fold", region, true), true);
	inner.reset();
	assert.equal(inner.owns(first, false), false);
});

test("native transcript arrival arms but cannot open until the next direct impulse", () => {
	const gate = createDockGestureGate(), region = {}, intent = createDockReturnIntent();
	const first = wheel(gate, "open", 0);
	assert.ok(intent.wheel(first, true, 0));
	assert.equal(gate.visit(first, "open", region, false), false);
	const tail = wheel(gate, "open", 16, 40);
	assert.ok(intent.wheel(tail, false, 16));
	assert.ok(intent.scroll(25), "native scroll event cannot take the keyboard reveal path");
	const second = wheel(gate, "open", 100, 100);
	assert.equal(intent.wheel(second, false, 100), false);
	assert.equal(gate.visit(second, "open", region, true), true);
	intent.reset();
	assert.equal(intent.scroll(101), false);
});

test("a native sideways alignment or touch arrival is not a scrollbar reveal", () => {
	const intent = createDockReturnIntent();
	intent.nativeScroll(0);
	assert.ok(intent.scroll(16));
	intent.startTouch(true);
	assert.ok(intent.touch(true, 20));
	assert.ok(intent.touch(false, 30));
	intent.endTouch(40);
	assert.ok(intent.scroll(140));
	assert.ok(intent.scroll(200), "inertia renews native ownership");
	assert.equal(intent.scroll(420), false);
	intent.startTouch(false);
	assert.equal(intent.touch(false, 421), false);
	assert.equal(intent.touch(true, 460), true, "departing movement becomes native");
});

// Shorter recognition is tied to strong fresh-input evidence. Pixel-mode
// packets have no contact ID; equal small samples and weak rebounds keep the
// conservative guard rather than voting twice on one physical swipe.
for (const action of ["fold", "open"] as const) {
	test(`${action}: isolated quantified and strong pixel notches need half the former interval`, () => {
		for (const [size, mode, tooSoon, enough] of [[3, 1, 15, 16], [1, 2, 15, 16], [100, 0, 27, 28]] as const) {
			for (const [gap, expected] of [[tooSoon, false], [enough, true]] as const) {
				const gate = createDockGestureGate(), region = {};
				assert.equal(gate.visit(wheel(gate, action, 0, size, mode), action, region, true), false);
				assert.equal(gate.visit(wheel(gate, action, gap, size, mode), action, region, true), expected);
			}
		}
	});
	test(`${action}: a substantial rise after 32ms or a renewed stroke after a 50ms pause confirms a second input`, () => {
		for (const [times, sizes, decisions] of [
			[[0, 12, 24, 36, 67], [40, 60, 40, 25, 90], [false, false, false, false, false]],
			[[0, 12, 24, 36, 68], [40, 60, 40, 25, 90], [false, false, false, false, true]],
			[[0, 12, 24, 73, 97], [40, 60, 40, 35, 80], [false, false, false, false, false]],
			[[0, 12, 24, 74, 98], [40, 60, 40, 35, 80], [false, false, false, false, true]],
		] as const) {
			const gate = createDockGestureGate(), region = {};
			assert.deepEqual(times.map((time, i) => gate.visit(wheel(gate, action, time, sizes[i]!), action, region, true)), decisions);
		}
	});
	test(`${action}: a native approach retains its tail but releases a strong new notch at 28ms`, () => {
		const gate = createDockGestureGate(), region = {};
		const inner = createDockInnerWheel(), arrival = createDockReturnIntent();
		const vote = (t: number, size: number, scrollable: boolean) => {
			const input = wheel(gate, action, t, size);
			const owned = action === "open" ? arrival.wheel(input, scrollable, t) : inner.owns(input, scrollable);
			return gate.visit(input, action, region, !owned);
		};
		assert.equal(vote(0, 100, true), false);
		assert.equal(vote(12, 1, false), false, "tiny native packet is not the next input");
		assert.equal(vote(28, 100, false), true);
	});
}
test("a fast strong packet does not turn marked momentum, small evenly spaced samples or a weak rebound into a second gesture", () => {
	for (const trace of [
		[[0, 12], [33, 12], [66, 12], [99, 12]],
		[[0, 100], [12, 20], [48, 23], [60, 18], [72, 10]],
		[[0, 100], [12, 50], [125, 50], [137, 40]],
		[[0, 36], [28, 38], [43, 42], [58, 45]],
		[[0, 32], [33, 50], [66, 65], [99, 80], [115, 60]],
		// Independent review: one delayed packet in a growing stroke
		// and a lone early dip followed by renewed acceleration.
		[[0, 22], [56, 35], [112, 55], [168, 72], [224, 100], [280, 120]],
		[[0, 6], [12, 12], [24, 24], [36, 11], [68, 25], [80, 21], [92, 28], [104, 48]],
		[[0, 42], [12, 28], [44, 60], [56, 72]],
		[[0, 40], [50, 31], [62, 49], [74, 60]],
		[[0, 72], [70, 58], [143, 43], [216, 30], [335, 18], [405, 9]],
	] as const) {
		const gate = createDockGestureGate(), region = {};
		for (const [time, size] of trace) assert.equal(gate.visit(wheel(gate, "open", time, size), "open", region, true), false);
	}
	const gate = createDockGestureGate(), region = {};
	assert.equal(gate.visit(wheel(gate, "open", 0), "open", region, true), false);
	for (const [time, size] of [[16, 110], [28, 100], [32, 180], [50, 180], [100, 180]] as const) {
		assert.equal(gate.visit(wheel(gate, "open", time, size, 0, true), "open", region, true), false);
	}
});

for (const action of ["fold", "open"] as const) {
	test(`${action}: decaying line and page deltas are one input, even on native arrival`, () => {
		for (const mode of [1, 2]) {
			const gate = createDockGestureGate(), region = {};
			const inner = createDockInnerWheel(), arrival = createDockReturnIntent();
			for (const [i, size] of [4, 3.8, 3.3, 2.4, 1.3, 0.7].entries()) {
				const t = i * 16;
				const input = wheel(gate, action, t, size, mode);
				const native = action === "open" ? arrival.wheel(input, i === 0, t) : inner.owns(input, i === 0);
				assert.ok(native, "the weaker packet still belongs to the native approach");
				assert.equal(gate.visit(input, action, region, !native), false);
			}
			const direct = wheel(gate, action, 350, 4, mode);
			assert.equal(gate.visit(direct, action, region, true), true);
			gate.reset();
			assert.equal(gate.visit(wheel(gate, action, 0, 0.75, mode), action, region, true), false);
			assert.equal(gate.visit(wheel(gate, action, 16, 0.75, mode), action, region, true), true,
				"equal isolated fractional detents still qualify at 16 ms");
		}
	});
	test(`${action}: a new acceleration must follow consecutive decreases, not an old peak`, () => {
		for (const times of [[0, 12, 24, 36, 68], [0, 12, 24, 74, 98]]) {
			const gate = createDockGestureGate(), region = {};
			const sizes = [100, 70, 90, 80, 130];
			for (const [i, t] of times.entries()) {
				assert.equal(gate.visit(wheel(gate, action, t, sizes[i]!), action, region, true), false);
			}
		}
	});
}

test("one eligible edge gesture commits immediately, but the same input or its momentum cannot toggle twice", () => {
	for (const action of ["open", "fold"] as const) {
		const gate = createDockGestureGate();
		const momentum = wheel(gate, action, 0, 100, 0, true);
		assert.equal(gate.commit(momentum), false);
		const direct = wheel(gate, action, 12, 100);
		assert.equal(gate.commit(direct), true);
		assert.equal(gate.commit(wheel(gate, action, 24, 80)), false);
		assert.equal(gate.commit(wheel(gate, action, 40, 35, 0, true)), false);
		const finger = gate.touch();
		assert.equal(gate.commit(finger), true);
		assert.equal(gate.commit(finger), false);
	}
});

test("a tiny opposite drift after the committing wheel cannot immediately undo the fold", () => {
	const gate = createDockGestureGate(), region = {};
	assert.equal(gate.visit(wheel(gate, "fold", 0), "fold", region, true), false);
	assert.equal(gate.visit(wheel(gate, "fold", 300), "fold", region, true), true);
	assert.ok(gate.consumed(wheel(gate, "open", 445, 1)), "one pixel is still the committing input");
	assert.equal(gate.commit(wheel(gate, "open", 450, 1)), false);
	assert.equal(gate.commit(wheel(gate, "open", 460, 2)), false);
	assert.equal(gate.commit(wheel(gate, "open", 468, 32)), true, "a deliberate reverse impulse remains immediate");
	assert.equal(gate.commit(wheel(gate, "fold", 480, 1)), false, "closing direction has the same drift guard");
	assert.equal(gate.commit(wheel(gate, "fold", 488, 1, 1)), true, "a real one-line reverse notch is immediate");
});

for (const action of ["fold", "open"] as const) {
	test(`${action}: a frame hitch and shallow dips alone are not new inputs`, () => {
		for (const trace of [
			[[0, 40], [16, 60], [32, 40], [82, 39], [98, 60]],
			[[0, 50], [12, 49], [24, 48], [56, 72]],
			[[0, 20], [64, 35]],
		] as const) {
			const gate = createDockGestureGate();
			const first = wheel(gate, action, trace[0][0], trace[0][1]);
			for (const [t, size] of trace.slice(1)) assert.equal(wheel(gate, action, t, size), first);
		}
		const gate = createDockGestureGate();
		const first = wheel(gate, action, 0, 40);
		for (const [t, size] of [[12, 60], [24, 40], [36, 25], [48, 18], [98, 20]] as const) {
			assert.equal(wheel(gate, action, t, size), first);
		}
		assert.notEqual(wheel(gate, action, 114, 80), first, "small post-pause lead-in retains pre-pause deceleration");
	});
	test(`${action}: a native line/page arrival keeps its 60Hz plateau, not the next spaced notch`, () => {
		for (const mode of [1, 2]) {
			const gate = createDockGestureGate(), inner = createDockInnerWheel(), arrival = createDockReturnIntent();
			const first = wheel(gate, action, 0, 3, mode);
			if (action === "open") arrival.wheel(first, true, 0);
			else inner.owns(first, true);
			for (const t of [17, 34, 51, 68, 85, 102, 119, 136]) assert.equal(wheel(gate, action, t, 3, mode), first);
			assert.notEqual(wheel(gate, action, 164, 3, mode), first);
		}
	});
}
