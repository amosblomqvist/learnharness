import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortAgo } from "../components/session-time.ts";
import { workLabel } from "../components/work-label.ts";

describe("shortAgo — the sidebar's compact time", () => {
	const now = new Date("2026-11-29T12:00:00");
	it("counts up through minutes, hours and days", () => {
		assert.equal(shortAgo("2026-11-29T11:59:40", now), "now");
		assert.equal(shortAgo("2026-11-29T11:55:00", now), "5m");
		assert.equal(shortAgo("2026-11-29T09:00:00", now), "3h");
		assert.equal(shortAgo("2026-11-27T12:00:00", now), "2d");
	});
	it("falls back to a short date, adding the year only when it differs", () => {
		assert.equal(shortAgo("2026-10-08T12:00:00", now), "Oct 8");
		assert.equal(shortAgo("2025-10-08T12:00:00", now), "Oct 8, 2025");
	});
});

describe("workLabel — background work in plain words", () => {
	it("names each kind", () => {
		assert.equal(workLabel({ kind: "research" }), "Researching");
		assert.equal(workLabel({ kind: "pdf" }), "Reading a PDF");
		assert.equal(workLabel({ kind: "demo" }), "Building a demo");
		assert.equal(workLabel({ kind: "visual" }), "Making a diagram");
		assert.equal(workLabel({ kind: "extraction" }), "Updating the graph");
		assert.equal(workLabel({ kind: "plugin" }), "Running a plugin");
	});
	it("adds what it is for", () => {
		assert.equal(workLabel({ kind: "visual", title: "step 4" }), "Making a diagram for step 4");
		assert.equal(workLabel({ kind: "plugin", title: "Flashcards" }), "Flashcards");
	});
});
