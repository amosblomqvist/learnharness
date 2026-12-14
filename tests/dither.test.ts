import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bayerMatrix, ditherCssVars, ditherTileDataUri } from "../src/core/dither.ts";

const svgOf = (uri: string) => decodeURIComponent(uri.slice('url("data:image/svg+xml,'.length, -2));
const countRects = (level: number) => svgOf(ditherTileDataUri(level)).match(/<rect /g)?.length ?? 0;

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

describe("dither tile", () => {
	it("level 0 has no pixels and level 1 has every pixel", () => {
		assert.equal(countRects(0), 0);
		assert.equal(countRects(1), 16);
	});

	it("level 0.5 fills half of a 4x4 tile", () => {
		assert.equal(countRects(0.5), 8);
	});

	it("clamps levels outside [0,1]", () => {
		assert.equal(countRects(-3), 0);
		assert.equal(countRects(7), 16);
	});

	it("declares the tile size and crisp edges", () => {
		const svg = svgOf(ditherTileDataUri(0.5));
		assert.match(svg, /width="4" height="4"/);
		assert.match(svg, /shape-rendering="crispEdges"/);
	});
});

describe("ditherTileDataUri", () => {
	it("is a CSS url() of an encoded svg data URI", () => {
		const uri = ditherTileDataUri(0.5);
		assert.ok(uri.startsWith('url("data:image/svg+xml,'));
		assert.ok(uri.endsWith('")'));
		assert.ok(!uri.includes("<"), "markup must be percent-encoded");
	});
});

describe("ditherCssVars", () => {
	it("maps each level to a 4x4 tile custom property", () => {
		const vars = ditherCssVars();
		assert.deepEqual(Object.keys(vars), ["--lh-dither-12", "--lh-dither-25", "--lh-dither-50", "--lh-dither-75"]);
		assert.equal(vars["--lh-dither-50"], ditherTileDataUri(0.5));
	});
});
