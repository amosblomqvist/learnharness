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
import { GraphChromeRow, combineNodeVisibility } from "../components/graph-view.tsx";
import { GraphFilterEmptyState, GraphFilterSection, sinceForDays, toggleInList } from "../components/graph-filter-panel.tsx";
import type { GraphFilterControls } from "../components/graph-filter-panel.tsx";
import type { GraphRenderSettings } from "../components/graph-canvas.ts";
import { EMPTY_GRAPH_FILTER, GRAPH_FILTER_NOTES_FOLDER_ID } from "../src/core/graph-filter.ts";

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

describe("GraphFilterSection", () => {
	it("renders every criterion section and no active chrome when inactive", () => {
		const html = render(createElement(GraphFilterSection, BASE));
		for (const t of ["Folders", "Chats", "Topics", "Source", "Node kind", "Created"]) assert.ok(html.includes(t), t);
		assert.ok(!html.includes("Clear filters"));
		assert.ok(!html.includes("nodes shown"));
		assert.ok(!html.includes('data-testid="graph-filter-count"'));
	});

	it("shows count badges, the shown/total line and the clear action when active", () => {
		const filter = { ...EMPTY_GRAPH_FILTER, folders: ["f1", GRAPH_FILTER_NOTES_FOLDER_ID], nodeKinds: ["proposition" as const] };
		const html = render(createElement(GraphFilterSection, { ...BASE, filter, shown: 2, total: 9 }));
		assert.equal(html.split('data-testid="graph-filter-count"').length - 1, 2);
		assert.ok(html.includes("2 of 9 nodes shown") || html.replace(/<!-- -->/g, "").includes("2 of 9 nodes shown"));
		assert.ok(html.includes("Clear filters"));
		assert.ok(!html.includes('data-testid="graph-filter-empty"'));
	});

	it("explains an all-hidden result and still offers Clear filters", () => {
		const filter = { ...EMPTY_GRAPH_FILTER, chats: ["c1"] };
		const html = render(createElement(GraphFilterSection, { ...BASE, filter, shown: 0 }));
		assert.ok(html.includes('data-testid="graph-filter-empty"'));
		assert.ok(html.includes("Clear filters"));
		assert.ok(render(createElement(GraphFilterEmptyState, { onClear: noop })).includes("No nodes match"));
	});
});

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

	it("wires aria-controls, a radio fieldset legend and hides the funnel icon", () => {
		const html = render(createElement(GraphFilterSection, BASE));
		const ids = [...html.matchAll(/aria-controls="([^"]+)"/g)].map((m) => m[1]!);
		assert.equal(ids.length, 6);
		for (const id of ids) assert.ok(html.includes(`id="${id}"`), id);
		assert.ok(/<svg[^>]*lucide-funnel[^>]*>/.test(html));
		assert.ok(/<svg(?=[^>]*lucide-funnel)[^>]*aria-hidden="true"/.test(html));
	});
});

describe("gear indicator", () => {
	const props = {
		isEmpty: false,
		query: "",
		onQuery: noop,
		noMatch: false,
		importing: false,
		searchInputRef: { current: null },
		onImportFiles: noop,
		settings: {} as GraphRenderSettings,
		changeSettings: noop,
		onOpenChains: noop,
	};
	const controls = (active: boolean): GraphFilterControls => ({
		filter: active ? { ...EMPTY_GRAPH_FILTER, nodeKinds: ["implication"] } : EMPTY_GRAPH_FILTER,
		onChange: noop,
		onClear: noop,
		data: {
			folders: [], chats: [], topics: [], placements: {}, topicOrg: null,
			orgLoaded: false, topicsLoaded: false, orgTried: false, topicsTried: false, settled: false,
			retryOrg: noop, retryTopics: noop,
		},
		shown: 1,
		total: 2,
		onOpen: noop,
	});
	it("marks the gear only while the filter is active", () => {
		assert.ok(render(createElement(GraphChromeRow, { ...props, filterControls: controls(true) })).includes("graph-filter-indicator"));
		assert.ok(!render(createElement(GraphChromeRow, { ...props, filterControls: controls(false) })).includes("graph-filter-indicator"));
		assert.ok(!render(createElement(GraphChromeRow, props)).includes("graph-filter-indicator"));
	});
});

describe("helpers", () => {
	it("toggleInList adds and removes", () => {
		assert.deepEqual(toggleInList(["a"], "b"), ["a", "b"]);
		assert.deepEqual(toggleInList(["a", "b"], "a"), ["b"]);
	});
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
