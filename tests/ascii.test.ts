import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { asciiFrameDue, bayer4Glsl } from "../src/core/ascii.ts";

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
