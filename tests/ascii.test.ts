import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ASCII_RAMP, asciiFrameDue, asciiGrid, bayer4Glsl, glyphIndex, luminance } from "../src/core/ascii.ts";

describe("luminance", () => {
	it("weights channels by Rec. 709 and is 0..1", () => {
		assert.equal(luminance(0, 0, 0), 0);
		assert.ok(Math.abs(luminance(1, 1, 1) - 1) < 1e-9);
		assert.ok(luminance(0, 1, 0) > luminance(1, 0, 0));
		assert.ok(luminance(1, 0, 0) > luminance(0, 0, 1));
	});
});

describe("glyphIndex", () => {
	it("maps black to the darkest glyph and white to the brightest", () => {
		for (let y = 0; y < 4; y++) {
			for (let x = 0; x < 4; x++) {
				assert.equal(glyphIndex(0, x, y), 0);
				assert.equal(glyphIndex(1, x, y), ASCII_RAMP.length - 1);
			}
		}
	});

	it("stays in range and is monotonic in average over a 4x4 cell", () => {
		const average = (l: number) => {
			let sum = 0;
			for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) sum += glyphIndex(l, x, y);
			return sum / 16;
		};
		let previous = -1;
		for (const l of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
			const avg = average(l);
			assert.ok(avg >= previous, `average at ${l} dropped`);
			previous = avg;
		}
		assert.equal(glyphIndex(2, 0, 0), ASCII_RAMP.length - 1);
	});
});

describe("asciiGrid", () => {
	it("floors the cell counts", () => {
		assert.deepEqual(asciiGrid(100, 50, 10, 10), { cols: 10, rows: 5 });
		assert.deepEqual(asciiGrid(109, 59, 10, 10), { cols: 10, rows: 5 });
	});

	it("never returns fewer than one row or column", () => {
		assert.deepEqual(asciiGrid(3, 2, 10, 10), { cols: 1, rows: 1 });
	});
});

describe("asciiFrameDue", () => {
	it("allows a frame once the interval has passed, not before", () => {
		assert.equal(asciiFrameDue(1000, 1000), false);
		assert.equal(asciiFrameDue(1020, 1000), false);
		assert.equal(asciiFrameDue(1041, 1000), true);
		assert.equal(asciiFrameDue(1100, 1000, 10), true);
	});
});

describe("bayer4Glsl", () => {
	it("lists the 16 Bayer values glyphIndex thresholds against", () => {
		const values = bayer4Glsl().match(/\d+\.0/g)?.map((v) => parseInt(v, 10)) ?? [];
		assert.equal(values.length, 16);
		assert.deepEqual([...values].sort((a, b) => a - b), Array.from({ length: 16 }, (_, i) => i));
		assert.equal(values[0], 0);
		assert.equal(values[1], 8);
	});
});
