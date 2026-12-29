import assert from "node:assert/strict";
import { test } from "node:test";
import { createDockResistance, DOCK_COLLAPSE_DIST, DOCK_WHEEL_IDLE_MS } from "../components/dock-resistance.ts";

test("small wheel pulls return to zero without spending the next gesture's budget", t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const offsets: number[] = [];
	const pull = createDockResistance(offset => offsets.push(offset));
	assert.equal(pull.pull(24, "wheel"), null);
	assert.equal(pull.pull(24, "wheel"), null);
	assert.deepEqual(offsets, [3, 6]);
	t.mock.timers.tick(DOCK_WHEEL_IDLE_MS);
	assert.equal(offsets.at(-1), 0);
	assert.equal(pull.pull(60, "wheel"), null);
	assert.equal(pull.pull(40, "wheel"), 4, "only the excess may reach the transcript");
	assert.equal(offsets.at(-1), 0);
});

test("reversal, source changes and cancellation reset the distance", () => {
	const pull = createDockResistance(() => {});
	assert.equal(pull.pull(75, "wheel"), null);
	pull.reset();
	assert.equal(pull.pull(60, "wheel"), null);
	assert.equal(pull.pull(90, "touch"), null);
	pull.reset();
	assert.equal(pull.pull(DOCK_COLLAPSE_DIST, "touch"), 0);
	assert.equal(pull.pull(2 * DOCK_COLLAPSE_DIST, "wheel"), DOCK_COLLAPSE_DIST);
});

test("a continuing finger holds its resistance until release, not a wheel timeout", t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const offsets: number[] = [];
	const pull = createDockResistance(offset => offsets.push(offset));
	assert.equal(pull.pull(64, "touch"), null);
	t.mock.timers.tick(2 * DOCK_WHEEL_IDLE_MS);
	assert.equal(pull.pull(40, "touch"), 8);
	assert.equal(offsets.at(-1), 0);
});
