import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bayerMatrix } from "../src/core/dither.ts";

describe("bayerMatrix", () => {
	it("builds the standard 2x2 and 4x4 index matrices", () => {
		assert.deepEqual(bayerMatrix(2), [[0, 2], [3, 1]]);
		assert.deepEqual(bayerMatrix(4), [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]);
	});

	it("8x8 is a permutation of 0..63", () => {
		const values = bayerMatrix(8).flat().sort((a, b) => a - b);
		assert.deepEqual(values, Array.from({ length: 64 }, (_, i) => i));
	});
});

