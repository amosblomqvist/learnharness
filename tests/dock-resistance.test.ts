import assert from "node:assert/strict";
import { test } from "node:test";
import { createDockInnerWheel, createDockResistance, DOCK_WHEEL_RESISTANCE, DOCK_TOUCH_RESISTANCE, DOCK_WHEEL_IDLE_MS, MAX_DOCK_PULL_PX, dockScrollStep } from "../components/dock-resistance.ts";

test("ordinary wheel notches hold and idle releases the gesture budget", t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const offsets: number[] = [];
	const pull = createDockResistance(offset => offsets.push(offset));
	assert.equal(pull.pull(120, "wheel"), null);
	assert.ok(offsets.at(-1)! > 0 && offsets.at(-1)! < MAX_DOCK_PULL_PX);
	t.mock.timers.tick(DOCK_WHEEL_IDLE_MS);
	assert.equal(offsets.at(-1), 0);
	assert.equal(pull.pull(DOCK_WHEEL_RESISTANCE - 1, "wheel"), null);
	assert.equal(pull.pull(41, "wheel"), 40, "only the excess may reach the transcript");
	assert.equal(offsets.at(-1), MAX_DOCK_PULL_PX, "the preview stays at the held edge through commitment");
});

test("reversal, source changes and cancellation reset the distance", () => {
	const pull = createDockResistance(() => {});
	assert.equal(pull.pull(175, "wheel"), null);
	pull.reset();
	assert.equal(pull.pull(120, "wheel"), null);
	assert.equal(pull.pull(DOCK_TOUCH_RESISTANCE - 1, "touch"), null);
	pull.reset();
	assert.equal(pull.pull(DOCK_TOUCH_RESISTANCE, "touch"), 0);
	assert.equal(pull.pull(2 * DOCK_WHEEL_RESISTANCE, "wheel"), DOCK_WHEEL_RESISTANCE);
});

test("a continuing finger holds its resistance until release, not a wheel timeout", t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const offsets: number[] = [];
	const pull = createDockResistance(offset => offsets.push(offset));
	assert.equal(pull.pull(DOCK_TOUCH_RESISTANCE - 24, "touch"), null);
	t.mock.timers.tick(2 * DOCK_WHEEL_IDLE_MS);
	assert.equal(pull.pull(32, "touch"), 8);
	assert.equal(offsets.at(-1), MAX_DOCK_PULL_PX);
});

test("scroll surplus drains monotonically and exactly instead of jumping", () => {
	let remaining = 200;
	for (let i = 0; i < 40 && remaining > 0; i++) {
		const step = dockScrollStep(remaining, 16, false);
		assert.ok(step > 0 && step <= remaining && step < 50);
		remaining -= step;
	}
	assert.equal(remaining, 0);
	assert.equal(dockScrollStep(200, 16, true), 200);
});

test("inner scroll owns a continuing wheel burst through its edge", () => {
	const gesture = createDockInnerWheel();
	assert.equal(gesture.owns(-120, true, 0), true);
	assert.equal(gesture.owns(0, false, 8), false, "stationary sample leaves ownership alone");
	assert.equal(gesture.owns(-120, false, 16), true);
	assert.equal(gesture.owns(-120, false, 170), true, "momentum renews inner ownership");
	assert.equal(gesture.owns(-120, false, 170 + DOCK_WHEEL_IDLE_MS), false, "fresh intent uses its full resistance");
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
