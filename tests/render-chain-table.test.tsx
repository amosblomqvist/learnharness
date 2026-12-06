/**
 * THE CHAIN TABLE — SSR render pins (the render-suite discipline: pure
 * bodies, renderToStaticMarkup, testids). The owner redesign
 * (2026-09-29 evening): full-bleed table (blur + translucency IS the
 * surface), cluster → chain → statement hierarchy (a chain lives in its
 * CONCLUSION's birth cluster; expanding a chain reveals statements
 * directly — names live in the line, never twice), proposition CHIPS +
 * ∧/⟹ LaTeX connectives (premises join by land, the conclusion
 * separates by implication — REAL KaTeX renders, prominent white; a
 * lonely chip = a standalone proposition; the "(no
 * premises)" annotation is dead), rotating chevrons, folder/waypoints
 * icons, a floating bottom selection bar that never shifts layout, and
 * a fuzzy search that auto-expands matching clusters.
 *
 * ROUND 2 (owner refinements, 2026-09-29 late): the top bar is THE
 * shared TopBar (h-15, lh-drag + select-none, sidebar reopen, standard
 * title size); PROMINENT indentation carries the hierarchy — the ONLY
 * lines left are the separators between cluster groups (vertical column
 * hairlines and per-row lines are gone); statement rows are PLAIN (no
 * conclusion marker); ALL THREE columns sort (Props too — consistency)
 * with a SMALL chevron on the active header.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { katexMatrixRows } from "./katex-html-fixture.ts";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
const renderToStaticMarkup = (node: React.ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
import { describe, it } from "node:test";
import { ChainTableBody, ChainTableOverlay } from "../components/chain-table.tsx";
import type { ChainSort } from "../components/chain-table.tsx";
import type { GraphChain, GraphNode } from "../src/core/contracts.ts";
import { ServerEventsProvider } from "../components/server-events.tsx";

/** The fixture graph — two follows-chains + one standalone:
 *  a → c1 ← b  (chain one, conclusion born chat1), d → e (chain two,
 *  conclusion born notes1), solo (singleton born chat1). b is born
 *  chat2 — a PREMISE-only birth: no chain concludes there, so chat2
 *  never appears as a group (the conclusion's-cluster law). */
function node(id: string, name: string, statement: string, chatId: string | null): GraphNode {
	return {
		id,
		name,
		statement,
		aliases: [] as string[],
		state: "new",
		createdAt: "2026-09-20T10:00:00.000Z",
		provenance: chatId === null ? [] : [{ chatId, messageId: `m_${id}` }],
	} as unknown as GraphNode;
}

const NODES: GraphNode[] = [
	node("a", "Premise one", "Statement A.", "chat1"),
	node("b", "Premise two", "Statement B.", "chat2"),
	node("c1", "Conclusion", "Statement C.", "chat1"),
	node("d", "Support", "Statement D.", null),
	node("e", "Follow-up", "Statement E with keyword zebra.", "notes1"),
	node("solo", "Standalone", "Statement S.", "chat1"),
	node("orphan", "Orphan", "Statement O.", null),
];

const CHAINS: GraphChain[] = [
	{ id: "c1", premises: ["a", "b"], conclusion: "c1", provenance: [], createdAt: "2026-09-20T10:00:00.000Z" },
	{ id: "e", premises: ["d"], conclusion: "e", provenance: [], createdAt: "2026-09-20T10:00:00.000Z" },
];

const BASE = {
	nodes: NODES,
	chains: CHAINS,
	sessions: { chat1: "Ethics lesson", chat2: "Second chat" },
	fileSources: { notes1: "notes/raw/ethics.md" },
	query: "",
	onQuery: () => {},
	sort: { col: "name", dir: 1 } as ChainSort,
	onSort: () => {},
	selection: new Set<string>(),
	selectedSources: new Set<string>(),
	selectMode: false,
	expandedClusters: new Set<string>(),
	expandedChains: new Set<string>(),
	onToggleCluster: () => {},
	onToggleChain: () => {},
	onToggleNodes: () => {},
	onClear: () => {},
	onGenerate: () => {},
	onDelete: () => {},
	onClose: () => {},
};

function render(props: Partial<React.ComponentProps<typeof ChainTableBody>> = {}) {
	return renderToStaticMarkup(React.createElement(ChainTableBody, { ...BASE, ...props }));
}

describe("ChainTableBody — clusters (the outermost layer)", () => {
	it("collapsed by default: cluster rows render, chain rows do not", () => {
		const html = render();
		assert.ok(html.includes('data-testid="cluster-group-chat1"'), "the chat cluster");
		assert.ok(html.includes('data-testid="cluster-group-notes1"'), "the notes cluster");
		assert.ok(html.includes("Ethics lesson"), "chat label");
		assert.ok(html.includes("ethics"), "exact basename minus extension");
		assert.ok(!html.includes("notes/raw/ethics.md"), "import path is not a display name");
		assert.ok(html.includes("lucide-book"), "the closed book icon");
		assert.ok(!html.includes('data-testid="chain-row-c1"'), "no chain row when collapsed");
		assert.ok(!html.includes("Premise one"), "no chips when collapsed");
	});

	it("a premise-only birth never becomes a group — chains live in their CONCLUSION's cluster", () => {
		const html = render();
		assert.ok(!html.includes("cluster-group-chat2"), "chat2 births only a premise");
		assert.ok(!html.includes("Second chat"), "its label never renders");
	});

	it("an unnameable CONCLUSION birth forms one honest muted unlabeled group", () => {
		const html = render();
		assert.ok(html.includes("unlabeled"), "the muted label");
		// orphan (birth null) concludes its own singleton chain → the group exists;
		// d (also birth null) is a premise of e and never forms one
		assert.ok(html.includes('data-testid="chain-row-orphan"') === false, "collapsed, like every group");
	});

	it("cluster rows carry checkbox + counts + newest date; notes kind marked", () => {
		const html = render();
		assert.ok(html.includes('data-testid="cluster-checkbox-chat1"'));
		// chat1: chains c1 (a, b, c1) + solo (solo) → 4 member ids
		assert.ok(html.includes(">4</span>"), "chat1's proposition count");
		assert.ok(html.includes("2026-09-20"), "the newest-member date");
		assert.ok(html.includes(">notes</span>"), "the notes kind tag");
	});
});

describe("ChainTableBody — chain rows (chips + connectors)", () => {
	it("names render as outlined chips; premises join by ∧, the conclusion by ⟹ — REAL KaTeX glyphs in the foreground", () => {
		const html = render({ expandedClusters: new Set(["chat1"]) });
		assert.ok(html.includes('data-testid="chain-row-c1"'));
		assert.ok(html.includes('data-testid="prop-chip-a"'), "premise chip");
		assert.ok(html.includes('data-testid="prop-chip-c1"'), "conclusion chip");
		assert.ok(html.includes("Premise one"), "chip text");
		// the connectives (owner ruling, 2026-09-30): premises ∧, conclusion
		// ⟹ — KaTeX renders (class katex present), PROMINENT foreground
		assert.ok(html.includes('data-testid="chain-and-c1-1"'), "the land between premises");
		assert.ok(html.includes('data-testid="chain-implies-c1"'), "the implication before the conclusion");
		const and = html.match(/data-testid="chain-and-c1-1"[^>]*>/)?.[0] ?? "";
		assert.match(and, /text-foreground/, "prominent — the theme's white, not dim gray");
		assert.ok(html.includes("katex"), "a REAL KaTeX render, not a unicode arrow");
		// the old arrow is dead as a VISIBLE connector — it survives only in
		// the row's aria-label (formatChainLine, the plain-text form)
		assert.doesNotMatch(html, />\s*→\s*</, "no textual arrow connector remains");
		// owner ruling (round 3): the chain waypoints icons are GONE — the
		// chips + connectors already read as chains; only folders keep icons
		assert.ok(!html.includes("lucide-waypoints"), "no chain icon");
	});

	it("a singleton renders ONE lonely chip, no connector; the annotation survives only for screen readers", () => {
		const html = render({ expandedClusters: new Set(["chat1"]) });
		assert.ok(html.includes('data-testid="chain-row-solo"'));
		assert.ok(html.includes('data-testid="prop-chip-solo"'));
		assert.ok(!html.includes('data-testid="chain-arrow-solo-1"'), "no connector on a singleton");
		// the visible line is the chip alone; "(no premises)" exists ONLY as the
		// row's aria-label (the a11y one-liner) — exactly one occurrence
		assert.equal(html.split("no premises").length - 1, 1, "aria-label only, never visible text");
		assert.ok(html.includes('aria-label="Standalone (no premises)"'));
	});

	it("renders Markdown, code and math only in expanded proposition statements", () => {
		const statement = "**Statement** " + String.raw`$\nu$` + " with `literal`.\n\n$$\n" +
			String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}` + '\n$$\n\n```js\nconst text = "\\n";\n```\n\n' +
			"| Value | Meaning |\n| --- | --- |\n| x | Variable |\n\n![untrusted](https://example.invalid/image.png)";
		const nodes = NODES.map(n => n.id === "a" ? { ...n, name: "**Name** $x$", statement } : n);
		const before = structuredClone(nodes);
		const sourceName = "**Source** $x$ `raw`";
		const { document } = parseHTML(render({ nodes, sessions: { ...BASE.sessions, chat1: sourceName },
			expandedClusters: new Set(["chat1"]), expandedChains: new Set(["c1"]) }));
		const row = document.querySelector('[data-testid="prop-row-a"]')!;
		assert.equal(row.querySelector("strong")?.textContent, "Statement");
		assert.equal(row.querySelectorAll(".katex").length, 2);
		assert.equal(row.querySelectorAll(".katex-display").length, 1);
		assert.equal(katexMatrixRows(row), 2);
		assert.equal(row.querySelectorAll(".katex-error").length, 0);
		assert.equal(row.querySelector('[data-streamdown="inline-code"]')?.textContent, "literal");
		assert.ok(row.querySelector('[aria-label="Copy code"]'));
		assert.ok(row.querySelector('[data-testid="md-code"]')?.textContent?.includes('const text = "\\n";'));
		assert.ok(row.querySelector("table"));
		assert.equal(row.querySelector("img"), null);
		assert.ok(row.innerHTML.includes("[Image blocked: untrusted]"));
		const prose = row.querySelector(".lh-prose")!;
		for (const token of ["[--font-prose:var(--font-ui)]", "[--lh-prose-size:var(--text-xs)]",
			"[--lh-prose-leading:1.625]", "text-muted-foreground", "[&_[data-streamdown=inline-code]]:[font-size:inherit]",
			"[&_[data-streamdown=inline-code]]:[color:inherit]"]) assert.ok(prose.classList.contains(token));
		const chip = document.querySelector('[data-testid="prop-chip-a"]')!;
		assert.equal(chip.textContent, "**Name** $x$");
		assert.equal(chip.children.length, 0, "proposition-name chips remain literal");
		assert.ok([...document.querySelectorAll("span")].some(span => span.textContent === sourceName && span.children.length === 0), "source names remain literal");
		assert.deepEqual(nodes, before, "rendering never rewrites stored fields");
	});
});

describe("ChainTableBody — the sortable table headers", () => {
	it("descending state shows on the active header only", () => {
		const html = render({ sort: { col: "created", dir: -1 } });
		assert.ok(html.includes('data-testid="sort-created"'));
		assert.ok(html.includes('aria-sort="descending"'));
		assert.ok(html.includes('aria-sort="none"'), "the inactive column");
		assert.ok(html.includes('lucide-chevron-down size-3'), "small down chevron");
	});

	it("Props sort orders cluster rows AND chains within (largest-first by default)", () => {
		const html = render({ sort: { col: "props", dir: 1 }, expandedClusters: new Set(["chat1"]) }); // ascending: smallest first
		const unlabeled = html.indexOf("cluster-group-\0unlabeled");
		const notes = html.indexOf('data-testid="cluster-group-notes1"');
		const chat = html.indexOf('data-testid="cluster-group-chat1"');
		assert.ok(unlabeled > 0 && notes > 0 && chat > 0, "all three groups render");
		assert.ok(unlabeled < notes && notes < chat, "1 < 2 < 4 member ids ascending");
		// within chat1: the singleton (1) sorts before the three-member chain
		const soloRow = html.indexOf('data-testid="chain-row-solo"');
		const c1Row = html.indexOf('data-testid="chain-row-c1"');
		assert.ok(soloRow > 0 && c1Row > 0 && soloRow < c1Row, "chain sizes ascending within the cluster");
	});
});

describe("ChainTableBody — the floating selection bar (never shifts layout)", () => {
	it("absent when nothing is selected", () => {
		const html = render({ expandedClusters: new Set(["chat1"]) });
		assert.ok(!html.includes('data-testid="chain-selection-bar"'));
	});

	it("counts selected sources with Clear and a fenced source-only Delete", () => {
		const html = render({ selectedSources: new Set(["chat1", "notes1"]) });
		assert.ok(html.includes('data-testid="chain-selection-bar"'));
		assert.ok(html.includes('data-testid="chain-selected-summary"'));
		assert.ok(html.includes("2 sources"));
		assert.ok(html.includes('data-testid="chain-clear"'));
		// The danger fence (owner, 2026-09-29 night): a divider quarantines
		// the destructive action at the bar's right end, red + trash icon,
		// opening a source-contribution confirmation, not global node deletion.
		assert.ok(html.includes('data-testid="chain-danger-divider"'));
		const del = html.match(/<button[^>]*data-testid="chain-delete"[^>]*>/)?.[0] ?? "";
		assert.match(del, /border-destructive\/50/); // the destructive pair
		assert.match(del, /aria-label="Delete selected sources and folders"/);
		assert.ok(html.includes("lucide-trash-2"), "the trash icon");
		// the fence is before Delete in the DOM (right end of the bar)
		assert.ok(html.indexOf('chain-danger-divider"') < html.indexOf('chain-delete"'));
	});

	it("the Delete rides ONLY with a selection — no bar, no kill switch", () => {
		const html = render({ expandedClusters: new Set(["chat1"]) });
		assert.ok(!html.includes('data-testid="chain-delete"'));
		assert.ok(!html.includes('data-testid="chain-danger-divider"'));
	});

	it("a premise WITHOUT its conclusion derives as the singleton it becomes", () => {
		const html = render({ selectMode: true, selection: new Set(["a", "d"]) });
		assert.ok(html.includes("2 nodes → 2 chains"), "no follows-edge survives inside the selection");
	});
});

describe("ChainTableBody — the fuzzy search (grouped + auto-expand)", () => {
	it("matching clusters auto-expand to reveal their chains; others hide; the bar is unaffected", () => {
		const aliased = NODES.map((n) => (n.id === "b" ? { ...n, aliases: ["zebra alias"] } : n));
		const html = render({
			nodes: aliased,
			selectMode: true,
			query: "zebra",
			selection: new Set(["a", "b", "c1"]), // selection spans BOTH chains
		});
		// zebra hits: chain e (statement) + chain c1 (alias on b)
		assert.ok(html.includes('data-testid="chain-row-c1"'), "auto-expanded cluster reveals the chain");
		assert.ok(html.includes('data-testid="chain-row-e"'), "statement match");
		assert.ok(!html.includes('data-testid="chain-row-solo"'), "non-matching chain hidden");
		assert.ok(!html.includes("cluster-group-notes1") === false, "notes1 still renders (it has a match)");
		assert.ok(!html.includes("Ethics lesson") === false, "chat1 still renders (it has a match)");
		// the floating bar is never search-filtered
		assert.ok(html.includes("3 nodes → 1 chain"));
	});

	it("no matches: the honest empty line", () => {
		const html = render({ query: "qqqq" });
		assert.ok(html.includes('data-testid="chain-table-nomatch"'));
		assert.ok(html.includes("No matching chains."));
	});
});

describe("ChainTableOverlay — the lifted practice pick (owner vision, 2026-10-04)", () => {
	function overlay(extra: Record<string, unknown> = {}) {
		return renderToStaticMarkup(
			React.createElement(ServerEventsProvider, { children: React.createElement(ChainTableOverlay, {
				open: true,
				nodes: NODES,
				chains: CHAINS,
				sessions: { chat1: "Ethics lesson", chat2: "Follow-up", notes1: "Notes" },
				fileSources: {},
				onClose: () => {},
				...extra,
			} as never) }),
		);
	}

	it("CONTROLLED selection renders the caller's set — the bar counts it live", () => {
		const html = overlay({ selectMode: true, controlledSelection: new Set(["a", "b", "c1"]) });
		assert.ok(html.includes("3 nodes → 1 chain"), "the bar reflects the lifted set, not internal state");
	});

	it("select mode: Done replaces the delete fence — no way to delete while picking", () => {
		const html = overlay({
			selectMode: true,
			controlledSelection: new Set(["a", "b"]),
		});
		assert.ok(html.includes('data-testid="chain-practice-done"'));
		assert.ok(html.includes("Done"));
		assert.ok(!html.includes('data-testid="chain-delete"'), "no delete while picking");
		assert.ok(!html.includes('data-testid="chain-danger-divider"'));
	});

	it("browse mode cannot accidentally delete a lifted graph-node selection", () => {
		const html = overlay({ controlledSelection: new Set(["a"]) });
		assert.ok(!html.includes('data-testid="chain-delete"'));
		assert.ok(!html.includes('data-testid="chain-practice-done"'));
	});
});

describe("ChainTableBody — Sources vs Topics view modes", () => {
	const sampleTopicOrg = {
		topics: [
			{
				id: "t-ethics",
				label: "Ethics & Responsibility",
				members: ["c1", "a", "b"],
				locked: false,
				overriddenAt: null,
				createdAt: "2026-09-20T10:00:00.000Z",
				updatedAt: "2026-09-20T10:00:00.000Z",
			},
			{
				id: "t-logic",
				label: "Logic Foundations",
				members: ["e", "d"],
				locked: false,
				overriddenAt: null,
				createdAt: "2026-09-20T10:00:00.000Z",
				updatedAt: "2026-09-20T10:00:00.000Z",
			},
		],
		unassigned: [],
		lastAutoRunAt: null,
		version: 1 as const,
	};

	it("renders topic badge on chain rows in Sources mode when topicOrg is provided", () => {
		const html = render({
			expandedClusters: new Set(["chat1"]),
			topicOrg: sampleTopicOrg,
		});
		assert.ok(html.includes('data-testid="chain-topic-badge-c1"'));
		assert.ok(html.includes("Ethics &amp; Responsibility") || html.includes("Ethics & Responsibility"));
	});

	it("renders topic clusters and source badges when grouped by Topics", () => {
		const html = render({
			initialGroupBy: "topics",
			topicOrg: sampleTopicOrg,
			expandedClusters: new Set(["topic-t-ethics"]),
		});
		assert.ok(html.includes('data-testid="cluster-group-topic-t-ethics"'));
		assert.ok(html.includes("Ethics &amp; Responsibility") || html.includes("Ethics & Responsibility"));
		assert.ok(html.includes('data-testid="chain-row-c1"'));
		assert.ok(html.includes('data-testid="chain-source-badge-c1"'));
		assert.ok(html.includes("Ethics lesson"));
		assert.ok(html.includes('data-testid="chains-auto-organize"'));
		assert.ok(html.includes('data-testid="chains-add-topic"'));
		assert.ok(html.includes('data-testid="chains-topic-settings"'));
		assert.ok(html.includes('data-testid="delete-topic-t-ethics"'));
	});

	it("renders new-topic-row when creatingTopic is active in Topics mode", () => {
		const html = render({
			initialGroupBy: "topics",
			topicOrg: sampleTopicOrg,
			initialCreatingTopic: true,
		});
		assert.ok(html.includes('data-testid="new-topic-row"'));
		assert.ok(html.includes('placeholder="Topic name"'));
	});

	it("filters out dead node IDs and omits empty auto topics in Topics mode", () => {
		const orgWithDead = {
			topics: [
				{
					id: "t-dead",
					label: "Dead Topic",
					members: ["non-existent-1", "non-existent-2"],
					locked: false,
					overriddenAt: null,
					createdAt: "2026-09-20T10:00:00.000Z",
					updatedAt: "2026-09-20T10:00:00.000Z",
				},
				{
					id: "t-partial",
					label: "Partial Topic",
					members: ["c1", "non-existent-3"],
					locked: false,
					overriddenAt: null,
					createdAt: "2026-09-20T10:00:00.000Z",
					updatedAt: "2026-09-20T10:00:00.000Z",
				},
			],
			unassigned: ["non-existent-4"],
			lastAutoRunAt: null,
			version: 1 as const,
		};
		const html = render({
			initialGroupBy: "topics",
			topicOrg: orgWithDead,
			expandedClusters: new Set(["topic-t-partial"]),
		});
		assert.ok(!html.includes('data-testid="cluster-group-topic-t-dead"'));
		assert.ok(html.includes('data-testid="cluster-group-topic-t-partial"'));
	});
});

