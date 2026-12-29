import assert from "node:assert/strict";
import { test } from "node:test";
import { createDockInnerWheel, createDockResistance, createDockReturnIntent, DOCK_WHEEL_RESISTANCE, DOCK_TOUCH_RESISTANCE, DOCK_WHEEL_IDLE_MS, MAX_DOCK_PULL_PX } from "../components/dock-resistance.ts";

test("ordinary wheel notches hold and idle releases the gesture budget", t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const offsets: number[] = [];
	const pull = createDockResistance(offset => offsets.push(offset));
	assert.equal(pull.pull(120, "wheel"), null);
	assert.ok(offsets.at(-1)! > 0 && offsets.at(-1)! < MAX_DOCK_PULL_PX);
	t.mock.timers.tick(DOCK_WHEEL_IDLE_MS);
	assert.equal(offsets.at(-1), 0);
	assert.equal(pull.pull(DOCK_WHEEL_RESISTANCE - 1, "wheel"), null);
	assert.equal(pull.pull(41, "wheel"), 40, "commit is reported separately from the input already consumed");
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

test("a wheel burst reaching the physical bottom stays native until idle", () => {
	const intent = createDockReturnIntent();
	assert.equal(intent.wheel(true, 0), true);
	assert.equal(intent.scroll(16), true);
	assert.equal(intent.wheel(false, 32), true, "tail of the arrival burst cannot reveal");
	intent.keepAlive(190);
	assert.equal(intent.wheel(false, 220), true);
	assert.equal(intent.scroll(240), true);
	assert.equal(intent.wheel(false, 440), false, "fresh deliberate burst can acquire opening resistance");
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
	assert.equal(intent.touch(false, 421), false, "fresh touch at the physical end can pull");
	assert.equal(intent.touch(true, 460), true, "uncancelable or departing movement becomes native");
});
