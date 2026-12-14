import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GLASS_BEZEL_PX, GLASS_REFRACT_SCALE, glassHighlightPixels, glassLensFor, glassLensKey, glassLensPixels, lensMagnitude, refractionProfile } from "../src/core/glass-refraction.ts";

function px(lens: ReturnType<typeof glassLensFor>, data: Uint8ClampedArray, x: number, y: number): [number, number] {
	const o = (y * lens.width + x) * 4;
	return [data[o] ?? -1, data[o + 1] ?? -1];
}

describe("glass refraction map", () => {
	it("bends rays most at the edge and not at all in the flat centre", () => {
		assert.ok(refractionProfile(0.02) > refractionProfile(0.5));
		assert.ok(refractionProfile(0.5) > refractionProfile(0.99));
		assert.ok(refractionProfile(1) < 1e-3);
		assert.equal(lensMagnitude(0), 1);
		assert.equal(lensMagnitude(1), 0);
		assert.ok(lensMagnitude(0.2) > lensMagnitude(0.6));
	});

	it("sizes the bezel to the surface: half the short side, at most the full bezel", () => {
		const pill = glassLensFor(120, 32, 9999);
		assert.deepEqual([pill.radius, pill.bezel], [16, 16]);
		assert.equal(pill.scale, Math.round((GLASS_REFRACT_SCALE * 16) / GLASS_BEZEL_PX));
		const panel = glassLensFor(800, 200, 24);
		assert.deepEqual([panel.radius, panel.bezel, panel.scale], [24, GLASS_BEZEL_PX, GLASS_REFRACT_SCALE]);
	});

	it("snaps sizes so small resizes share one map", () => {
		assert.equal(glassLensKey(glassLensFor(121, 33, 16)), glassLensKey(glassLensFor(119, 31, 16)));
	});

	it("samples inward at each edge and is neutral in the centre", () => {
		const lens = glassLensFor(200, 80, 16);
		const data = glassLensPixels(lens);
		assert.equal(data.length, 200 * 80 * 4);
		assert.deepEqual(px(lens, data, 100, 40), [128, 128]);
		assert.ok(px(lens, data, 0, 40)[0] > 200, "left edge samples right");
		assert.ok(px(lens, data, 199, 40)[0] < 56, "right edge samples left");
		assert.ok(px(lens, data, 100, 0)[1] > 200, "top edge samples down");
		assert.ok(px(lens, data, 100, 79)[1] < 56, "bottom edge samples up");
	});

	it("follows the rounded corner: diagonal inside the arc, neutral outside it", () => {
		const lens = glassLensFor(200, 80, 32);
		const data = glassLensPixels(lens);
		assert.deepEqual(px(lens, data, 0, 0), [128, 128]);
		const [r, g] = px(lens, data, 10, 10);
		assert.ok(r > 128 && g > 128 && Math.abs(r - g) <= 1, "corner pixel samples along the diagonal");
	});
});

describe("glass specular highlight", () => {
	it("lights only the edge stretch that faces the top-left light", () => {
		const lens = glassLensFor(200, 40, 20);
		const data = glassHighlightPixels(lens);
		const alpha = (x: number, y: number) => data[(y * lens.width + x) * 4 + 3] ?? -1;
		assert.ok(alpha(100, 0) > 100, "top edge is lit");
		assert.ok(alpha(0, 20) > 100, "left edge is lit");
		assert.equal(alpha(100, 39), 0, "bottom edge is dark");
		assert.equal(alpha(199, 20), 0, "right edge is dark");
		assert.equal(alpha(100, 20), 0, "centre is clear");
		assert.ok(alpha(100, 0) > alpha(100, 3), "the highlight is a thin band");
	});
});
