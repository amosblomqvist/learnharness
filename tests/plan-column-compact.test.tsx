/**
 * Compact inline plan card (column-layout wave, T5): in the column layout a
 * transcript pane cannot show a readable DAG, so <PlanBlock compact> renders
 * the miniature card instead — the plan's name + step count behind a magnify
 * icon — and a click opens the SAME centered PlanPopup the full block opens.
 * Vertical mode keeps the full inline diagram untouched.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { PlanBlock } from "../components/plan-block.tsx";
import type { PlanBlockData } from "../src/core/contracts.ts";

const DATA: PlanBlockData = {
	kind: "full",
	at: "2026-09-09T12:00:00Z",
	current: null,
	nodes: [
		{ id: "a", title: "Alpha node", status: "visited" },
		{ id: "b", title: "Beta node", status: "upcoming" },
		{ id: "c", title: "Gamma node", status: "upcoming" },
	],
	edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }],
};

/** A linkedom document with the browser globals the client render needs, and
 *  the undo for it (the repo's component-test pattern). */
function installDom() {
	const dom = parseHTML(`<!doctype html><html><body><div id="root"></div></body></html>`);
	const previous = new Map<string, PropertyDescriptor | undefined>();
	const globals = globalThis as Record<string, unknown>;
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	return {
		document: dom.document,
		restore() {
			for (const [key, descriptor] of previous) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else delete globals[key];
			}
		},
	};
}

describe("PlanBlock compact — the column pane's miniature card", () => {
	it("renders the card instead of the DAG: name, step count and the magnify affordance", () => {
		const html = renderToStaticMarkup(<PlanBlock data={DATA} onOpen={() => {}} compact />);
		assert.match(html, /data-testid="plan-block-compact"/);
		assert.match(html, /aria-label="Open the full plan"/);
		assert.match(html, /The plan/);
		assert.match(html, /3 steps/);
		assert.match(html, /lucide-zoom-in/, "the magnify icon marks the card as the way into the popup");
		// The diagram, its measuring probe and the full block's identity do not
		// ship inside the miniature — the popup owns them. (The one <svg> left is
		// the magnify icon itself.)
		assert.ok(!html.includes('data-testid="plan-node-'), "no diagram nodes in the miniature");
		assert.ok(!html.includes("data-plan-probe"), "no measuring probe in the miniature");
		assert.ok(!html.includes("var(--font-prose)"), "no diagram typography in the miniature");
		assert.ok(!html.includes('data-testid="plan-block-full"'), "not the full block");
	});

	it("counts a single-step plan in the singular", () => {
		const html = renderToStaticMarkup(
			<PlanBlock data={{ ...DATA, nodes: DATA.nodes.slice(0, 1) }} onOpen={() => {}} compact />,
		);
		assert.match(html, /1 step</);
		assert.ok(!html.includes("1 steps"));
	});

	it("a click on the card is the popup's open", async () => {
		const dom = installDom();
		try {
			const { createRoot } = await import("react-dom/client");
			const root = createRoot(dom.document.getElementById("root")!);
			try {
				let opens = 0;
				const onOpenPopup = () => { opens++; };
				await act(async () => root.render(<PlanBlock data={DATA} onOpen={onOpenPopup} compact />));
				const card = dom.document.querySelector<HTMLButtonElement>('[data-testid="plan-block-compact"]')!;
				await act(async () => card.click());
				assert.equal(opens, 1, "compact click opens the plan popup");
				assert.equal(dom.document.querySelector('[data-testid="plan-block-full"]'), null);
			} finally {
				await act(async () => root.unmount());
			}
		} finally {
			dom.restore();
		}
	});
});

describe("PlanBlock full — vertical mode is untouched", () => {
	it("compact={false} keeps the full inline DAG", () => {
		const html = renderToStaticMarkup(<PlanBlock data={DATA} onOpen={() => {}} compact={false} />);
		assert.match(html, /data-testid="plan-block-full"/);
		assert.match(html, /<svg/);
		assert.ok(html.includes('data-testid="plan-node-a" data-status="visited"'));
		assert.ok(html.includes('data-testid="plan-node-c" data-status="upcoming"'));
		assert.ok(!html.includes('data-testid="plan-block-compact"'), "no miniature card");
	});

	it("an absent compact prop is the full block (every existing caller)", () => {
		const html = renderToStaticMarkup(<PlanBlock data={DATA} onOpen={() => {}} />);
		assert.match(html, /data-testid="plan-block-full"/);
		assert.ok(!html.includes('data-testid="plan-block-compact"'));
	});
});
