import assert from "node:assert/strict";
import { test } from "node:test";
import { createDockGestureGate, createDockInnerWheel, createDockReturnIntent, DOCK_REPEAT_WINDOW_MS, DOCK_WHEEL_IDLE_MS } from "../components/dock-gestures.ts";

for (const action of ["fold", "open"] as const) {
	test(`${action}: one wheel burst cannot toggle, no matter how many deltas reach the edge`, () => {
		const gate = createDockGestureGate(), region = {};
		assert.equal(gate.visit(gate.wheel(0, action), action, region, true, 0), false);
		for (const time of [12, 35, 101, 202, 300]) {
			assert.equal(gate.visit(gate.wheel(time, action), action, region, true, time), false);
		}
		const second = gate.wheel(300 + DOCK_WHEEL_IDLE_MS, action);
		assert.equal(gate.visit(second, action, region, true, 500), true);
		assert.equal(gate.consumed(gate.wheel(510, action)), true);
		assert.equal(gate.visit(second, action, region, true, 510), false);
	});
	test(`${action}: reversing a committed wheel burst releases its direction without waiting for idle`, () => {
		const gate = createDockGestureGate(), region = {}, reverse = action === "fold" ? "open" : "fold";
		gate.visit(gate.wheel(0, action), action, region, true, 0);
		assert.equal(gate.visit(gate.wheel(250, action), action, region, true, 250), true);
		assert.equal(gate.consumed(gate.wheel(300, action)), true);
		for (const now of [350, 400, 450, 500, 550]) {
			const input = gate.wheel(now, reverse);
			assert.equal(gate.consumed(input), false);
			assert.equal(gate.visit(input, reverse, region, true, now), false);
		}
		assert.equal(gate.visit(gate.wheel(750, reverse), reverse, region, true, 750), true);
	});
	test(`${action}: native arrival counts as the first, but not the committing gesture`, () => {
		const gate = createDockGestureGate(), region = {};
		assert.equal(gate.visit(gate.wheel(10, action), action, region, false, 10), false);
		gate.keepWheelAlive(170); // diagonal tail of the same approach
		assert.equal(gate.visit(gate.wheel(260, action), action, region, true, 260), false);
		assert.equal(gate.visit(gate.wheel(500, action), action, region, true, 500), true);
	});
	test(`${action}: each touch contact counts once even across long pauses`, () => {
		const gate = createDockGestureGate(), region = {}, finger = gate.touch();
		assert.equal(gate.visit(finger, action, region, true, 0), false);
		assert.equal(gate.visit(finger, action, region, true, 3100), false);
		assert.equal(gate.visit(gate.touch(), action, region, true, 3200), true);
	});
}

test("unrelated direction, surface, input source, explicit cancellation or stale arm cannot toggle", () => {
	const region = {}, other = {}, gate = createDockGestureGate();
	const vote = (now: number, owner = region, action: "fold" | "open" = "fold") => gate.visit(gate.wheel(now, action), action, owner, true, now);
	assert.equal(vote(0), false);
	assert.equal(vote(250, other), false);
	assert.equal(vote(500, other, "open"), false);
	assert.equal(gate.visit(gate.touch(), "open", other, true, 510), false);
	assert.equal(vote(800), false);
	gate.disarm();
	assert.equal(vote(1200), false);
	assert.equal(vote(1200 + DOCK_REPEAT_WINDOW_MS), false);
	gate.reset();
	assert.equal(vote(5000), false);
});

test("inner scroll owns a continuing wheel burst through its edge", () => {
	const gesture = createDockInnerWheel();
	assert.equal(gesture.owns(-120, true, 0), true);
	assert.equal(gesture.owns(0, false, 8), false, "stationary sample leaves ownership alone");
	assert.equal(gesture.owns(-120, false, 16), true);
	assert.equal(gesture.owns(-120, false, 170), true, "momentum renews inner ownership");
	assert.equal(gesture.owns(-120, false, 170 + DOCK_WHEEL_IDLE_MS), false, "fresh intent can operate the edge");
	assert.equal(gesture.owns(-60, true, 400), true);
	assert.equal(gesture.owns(30, true, 416), true, "reverse movement stays native while the region can scroll");
	assert.equal(gesture.owns(30, false, 430), true);
	gesture.reset();
	assert.equal(gesture.owns(30, false, 431), false);
});

test("small intervening samples renew a live inner burst, not an expired one", () => {
	const gesture = createDockInnerWheel();
	assert.equal(gesture.owns(-120, true, 0), true);
	gesture.keepAlive(150); // minor diagonal sample
	gesture.keepAlive(190); // stationary sample
	assert.equal(gesture.owns(-120, false, 210), true);
	assert.equal(gesture.owns(-120, false, 240), true);
	gesture.keepAlive(440); // real 200ms idle, cannot revive the old gesture
	assert.equal(gesture.owns(-120, false, 450), false);
});

test("a wheel burst reaching the physical bottom stays native until idle", () => {
	const intent = createDockReturnIntent();
	assert.equal(intent.wheel(true, 0), true);
	assert.equal(intent.scroll(16), true);
	assert.equal(intent.wheel(false, 32), true, "tail of the arrival burst cannot reveal");
	intent.keepAlive(190);
	assert.equal(intent.wheel(false, 220), true);
	assert.equal(intent.scroll(240), true);
	assert.equal(intent.wheel(false, 440), false, "fresh deliberate burst is eligible to open");
	intent.reset();
	assert.equal(intent.scroll(441), false, "explicit navigation bypass");
});

test("touch arrival and inertial return do not acquire a new opening pull", () => {
	const intent = createDockReturnIntent();
	intent.startTouch(true);
	assert.equal(intent.touch(true, 0), true);
	assert.equal(intent.touch(false, 30), true);
	intent.endTouch(40);
	assert.equal(intent.scroll(140), true);
	assert.equal(intent.scroll(200), true, "inertial scroll renews native ownership");
	assert.equal(intent.scroll(420), false);
	intent.startTouch(false);
	assert.equal(intent.touch(false, 421), false, "fresh touch at the physical end is eligible");
	assert.equal(intent.touch(true, 460), true, "uncancelable or departing movement becomes native");
});
