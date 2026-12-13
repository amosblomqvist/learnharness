import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GLASS_BEZEL_PX, GLASS_REFRACT_SCALE, glassChannelScales, glassDisplacementMapHref, glassDisplacementMapSvg, refractionProfile } from "../src/core/glass-refraction.ts";

describe("glass refraction map", () => {
	it("bends rays most at the edge and not at all in the flat centre", () => {
		assert.ok(refractionProfile(0.02) > refractionProfile(0.5));
		assert.ok(refractionProfile(0.5) > refractionProfile(0.99));
		assert.ok(refractionProfile(1) < 1e-3);
	});

	it("is neutral (128) in the centre and uses the full range at the edges", () => {
		const svg = glassDisplacementMapSvg();
		assert.ok(svg.includes('fill="rgb(128,0,0)"') && svg.includes('fill="rgb(0,128,0)"'));
		assert.ok(svg.includes("rgb(255,0,0)") && svg.includes("rgb(1,0,0)"));
		assert.ok(svg.includes("rgb(0,255,0)") && svg.includes("rgb(0,1,0)"));
	});

	it("sizes the bezel in px and encodes as a data URL", () => {
		assert.ok(glassDisplacementMapSvg(10).includes('width="10"'));
		assert.ok(glassDisplacementMapSvg().includes(`width="${GLASS_BEZEL_PX}"`));
		assert.ok(glassDisplacementMapHref().startsWith("data:image/svg+xml,%3Csvg"));
	});

	it("bends red least and blue most, green at the base scale", () => {
		const [r, g, b] = glassChannelScales();
		assert.equal(g, GLASS_REFRACT_SCALE);
		assert.ok(r < g && g < b);
		assert.deepEqual(glassChannelScales(10, 0), [10, 10, 10]);
	});
});
