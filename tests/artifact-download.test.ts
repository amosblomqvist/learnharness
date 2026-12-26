import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { slugFilename } from "../components/artifacts/download.ts";

describe("slugFilename trailing-hyphen trimming", () => {
	it("strips a trailing hyphen left by the 64-character cut", () => {
		assert.equal(slugFilename(`${"a".repeat(63)} b`), "a".repeat(63));
	});

	it("keeps a full 64-character slug when the cut lands inside the next word", () => {
		assert.equal(slugFilename(`${"a".repeat(62)} bc`), `${"a".repeat(62)}-b`);
	});

	it("trims leading separators before the 64-character cap so they do not eat the budget", () => {
		assert.equal(slugFilename(`   ${"a".repeat(64)}`), "a".repeat(64));
		assert.equal(slugFilename(`!!! ${"a".repeat(64)}`), "a".repeat(64));
	});
});
