import assert from "node:assert/strict";
import { test } from "node:test";
import { createDockResistance, DOCK_WHEEL_RESISTANCE, DOCK_TOUCH_RESISTANCE, DOCK_WHEEL_IDLE_MS, MAX_DOCK_PULL_PX, dockScrollStep } from "../components/dock-resistance.ts";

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
