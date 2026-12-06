/**
 * Graph filter panel pins: SSR of the Filter section and the gear
 * indicator, plus the combined (text query AND filter) visibility seam.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderWithInteractionLayers as render } from "./interaction-layer-render.tsx";
import { combineNodeVisibility } from "../components/graph-view.tsx";
import { GraphFilterSection, sinceForDays } from "../components/graph-filter-panel.tsx";
import { EMPTY_GRAPH_FILTER } from "../src/core/graph-filter.ts";

const noop = () => {};
const BASE = {
	filter: EMPTY_GRAPH_FILTER,
	onChange: noop,
	onClear: noop,
	folders: [{ id: "f1", name: "Math", parentId: null, createdAt: "" }],
	chats: [{ id: "c1", title: "Calc chat", folderId: "f1" }],
	topics: [{ id: "tp_1", label: "Derivatives" }],
	shown: 5,
	total: 5,
	now: Date.UTC(2026, 5, 15, 12),
};

describe("GraphFilterSection availability + a11y", () => {
	const ready = { org: "ready" as const, topics: "ready" as const };
	it("shows a retry notice only for an active criterion whose list failed", () => {
		const filter = { ...EMPTY_GRAPH_FILTER, topics: ["tp_1"] };
		const failed = render(createElement(GraphFilterSection, { ...BASE, filter, status: { org: "failed", topics: "failed" } }));
		assert.ok(failed.includes('data-testid="graph-filter-unavailable-topics"'));
		assert.ok(!failed.includes('data-testid="graph-filter-unavailable-org"'));
		assert.ok(failed.includes("Retry") && failed.includes("filter not applied"));
		const loading = render(createElement(GraphFilterSection, { ...BASE, filter, status: { org: "ready", topics: "loading" } }));
		assert.ok(loading.includes("Loading topics") && !loading.includes("Retry"));
		const ok = render(createElement(GraphFilterSection, { ...BASE, filter, status: ready }));
		assert.ok(!ok.includes("graph-filter-unavailable"));
	});

});

describe("helpers", () => {
	it("sinceForDays is local midnight, stable within a day", () => {
		const a = sinceForDays(7, Date.UTC(2026, 5, 15, 3));
		const b = sinceForDays(7, Date.UTC(2026, 5, 15, 9));
		assert.equal(a, b);
		assert.equal(new Date(a).getHours(), 0);
	});
});

describe("combineNodeVisibility", () => {
	const nodes = [
		{ id: "a", name: "Alpha", statement: "first" },
		{ id: "b", name: "Beta", statement: "second" },
		{ id: "c", name: "Alpha two", statement: "third" },
	];
	it("passes everything with empty query and inactive filter", () => {
		assert.deepEqual([...combineNodeVisibility(nodes, "", null)], ["a", "b", "c"]);
	});
	it("applies the filter alone", () => {
		assert.deepEqual([...combineNodeVisibility(nodes, "", new Set(["b", "c"]))], ["b", "c"]);
	});
	it("applies the text query alone", () => {
		assert.deepEqual([...combineNodeVisibility(nodes, "alpha", null)], ["a", "c"]);
	});
	it("intersects query and filter", () => {
		assert.deepEqual([...combineNodeVisibility(nodes, "alpha", new Set(["b", "c"]))], ["c"]);
		assert.equal(combineNodeVisibility(nodes, "alpha", new Set(["b"])).size, 0);
	});
});
