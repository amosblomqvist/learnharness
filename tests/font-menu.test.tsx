/**
 * The appearance wave's font dropdown (2026-09-26): the pure row-set
 * (fontMenuResults — the DEFAULT row is a fuzzy candidate, so Enter can
 * never pick a row that isn't on screen), the pick composer (null = the
 * factory Source Sans 3), the curated dev-browser fallback roster, the
 * FontMenuList SSR shape, and the emphasis-ink factory ruling (globals.css
 * no longer ships #ee928c/#6fa9d6 — unset inks are the text color).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { customFamilyFor, fontMenuResults } from "../components/settings/model-menu";
import {
	composeFontFamily,
} from "../components/settings/appearance-section";

describe("fontMenuResults — the DEFAULT row is a candidate, never a ghost pick", () => {
	const families = ["Arial", "CMU Serif", "Georgia", "Helvetica Neue", "Menlo"];

	it("empty query → the DEFAULT row first, then every family", () => {
		assert.deepEqual(fontMenuResults("", families), [null, "Arial", "CMU Serif", "Georgia", "Helvetica Neue", "Menlo"]);
	});

	it("the default row matches its own identity (source/sans/default), not everything", () => {
		assert.deepEqual(fontMenuResults("georgia", families), ["Georgia"]);
		assert.deepEqual(fontMenuResults("menlo", families), ["Menlo"]);
		// the default row is reachable by search…
		assert.deepEqual(fontMenuResults("source", families)[0], null);
		assert.ok(fontMenuResults("default", families).includes(null));
		// …and drops out of unrelated queries
		assert.ok(!fontMenuResults("georgia", families).includes(null));
	});

	it("a query matching nothing yields an empty list (the custom input is the escape)", () => {
		assert.deepEqual(fontMenuResults("zzzz", families), []);
	});
});

describe("composeFontFamily — null/blank = the factory family, otherwise verbatim", () => {
	it("null → fontFamily null (Source Sans 3 semantics preserved)", () => {
		assert.equal(composeFontFamily({ background: "#101010" }, null).fontFamily, null);
	});
	it("blank/whitespace → null too", () => {
		assert.equal(composeFontFamily(undefined, "  ").fontFamily, null);
	});
	it("a family commits verbatim (trimmed)", () => {
		assert.equal(composeFontFamily(undefined, " Georgia ").fontFamily, "Georgia");
	});
	it("the rest of the section rides along", () => {
		const next = composeFontFamily({ background: "#101010" }, "Menlo");
		assert.equal(next.background, "#101010");
	});
});

describe("customFamilyFor — the single-field custom escape (2026-09-26)", () => {
	const families = ["Arial", "CMU Serif", "Georgia", "Menlo"];

	it("a query matching nothing becomes the custom pick", () => {
		assert.equal(customFamilyFor("Baskerville", families), "Baskerville");
		assert.equal(customFamilyFor("  zzz  ", families), "zzz");
	});

	it("a matching family is the better pick — no action row", () => {
		assert.equal(customFamilyFor("georgia", families), null);
		// the default row matches too — "source"/"sans"/"default" queries pick it
		assert.equal(customFamilyFor("source", families), null);
	});

	it("an empty query is never a custom pick", () => {
		assert.equal(customFamilyFor("", families), null);
		assert.equal(customFamilyFor("   ", families), null);
	});
});
