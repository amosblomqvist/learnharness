import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	ASCII_RIPPLES, ASCII_TRAIL_LIFE, ASCII_TRAIL_POINTS, asciiEnergy, asciiFrameDue, bayer4Glsl, bumpEnergy, createAsciiInput, packMarks, pushRipple, pushTrail,
} from "../src/core/ascii.ts";

describe("asciiFrameDue", () => {
	it("allows a frame once the interval has passed, not before", () => {
		assert.equal(asciiFrameDue(1000, 1000), false);
		assert.equal(asciiFrameDue(1020, 1000), false);
		assert.equal(asciiFrameDue(1041, 1000), true);
	});
});

describe("bayer4Glsl", () => {
	it("lists the 16 values of the 4x4 Bayer matrix", () => {
		const values = bayer4Glsl().match(/\d+\.0/g)?.map((v) => parseInt(v, 10)) ?? [];
		assert.equal(values.length, 16);
		assert.deepEqual([...values].sort((a, b) => a - b), Array.from({ length: 16 }, (_, i) => i));
		assert.equal(values[0], 0);
		assert.equal(values[1], 8);
	});
});

describe("ascii input", () => {
	it("adds a trail point only after the pointer travels far enough", () => {
		const input = createAsciiInput();
		pushTrail(input, 0, 0, 0);
		pushTrail(input, 2, 2, 10);
		pushTrail(input, 20, 0, 20);
		assert.deepEqual(input.trail.map((m) => m.x), [0, 20]);
	});

	it("keeps only the newest trail points and ripples", () => {
		const input = createAsciiInput();
		for (let i = 0; i < ASCII_TRAIL_POINTS + 5; i++) pushTrail(input, i * 10, 0, i);
		assert.equal(input.trail.length, ASCII_TRAIL_POINTS);
		assert.equal(input.trail[0]?.x, 50);
		for (let i = 0; i < ASCII_RIPPLES + 2; i++) pushRipple(input, i, 0, i);
		assert.deepEqual(input.ripples.map((m) => m.x), [2, 3, 4, 5]);
	});

	it("typing energy grows per keystroke, caps at 1 and decays", () => {
		const input = createAsciiInput();
		bumpEnergy(input, 0);
		assert.equal(asciiEnergy(input, 0), 0.2);
		for (let i = 0; i < 10; i++) bumpEnergy(input, 0);
		assert.equal(asciiEnergy(input, 0), 1);
		assert.ok(asciiEnergy(input, 3000) < 0.2);
	});

	it("packs live marks as scaled vec4s and zeroes expired slots", () => {
		const out = new Float32Array(8);
		packMarks([{ x: 10, y: 20, t: 0 }, { x: 5, y: 5, t: 900 }], 2, ASCII_TRAIL_LIFE, 1000, 2, out);
		assert.deepEqual([...out], [0, 0, 0, 0, 10, 10, Math.fround(0.1), 1]);
	});
});
