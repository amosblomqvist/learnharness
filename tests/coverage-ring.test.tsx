import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { CoverageRing, ringFill } from "../components/extraction-coverage.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});

const steps = (inGraph: number, total: number) =>
	Array.from({ length: total }, (_, i) => ({ slug: `s${i}`, title: `Step ${i}`, inGraph: i < inGraph }));

async function mount(coverageSteps: ReturnType<typeof steps>, running = false) {
	globalThis.fetch = (async (url: string) =>
		new Response(JSON.stringify(String(url).includes("/api/settings")
			? { settings: null }
			: { coverage: { totalMessages: 1, coveredCount: 1, uncoveredCount: 0, coveredTokens: 1, uncoveredTokens: 0, running, lastFoldedAt: null, steps: coverageSteps } }))) as typeof fetch;
	const host = dom.document.createElement("div");
	dom.document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => { root.render(<InteractionLayersProvider><CoverageRing chatId="c1" /></InteractionLayersProvider>); });
	await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
	return { host, root };
}

test("the ring reads steps in graph out of total, filled by that fraction", async () => {
	const { host, root } = await mount(steps(3, 7));
	const button = host.querySelector('[data-testid="coverage-ring"]') as HTMLElement;
	assert.match(button.textContent ?? "", /3 of 7 in your graph/);
	assert.equal(ringFill(3, 7), 3 / 7);
	assert.ok(host.innerHTML.includes(`stroke-dasharray="${(3 / 7) * 2 * Math.PI * 6} `));
	await act(async () => { root.unmount(); });
});

test("running shows Adding to your graph…", async () => {
	const { host, root } = await mount(steps(3, 7), true);
	assert.match(host.querySelector('[data-testid="coverage-ring"]')?.textContent ?? "", /Adding to your graph…/);
	await act(async () => { root.unmount(); });
});

test("the popover lists steps with a pass-its-check note and Open graph", async () => {
	const { host, root } = await mount(steps(1, 2));
	await act(async () => { (host.querySelector('[data-testid="coverage-ring"]') as HTMLElement).click(); });
	const pop = host.querySelector('[data-testid="coverage-ring-popover"]')?.textContent ?? "";
	assert.match(pop, /In your graph/);
	assert.match(pop, /✓.*Step 0/);
	assert.match(pop, /○.*Step 1.*pass its check to add/);
	assert.equal((pop.match(/pass its check to add/g) ?? []).length, 1);
	assert.match(pop, /Open graph/);
	await act(async () => { root.unmount(); });
});

test("a session with no plan renders no ring", async () => {
	const { host, root } = await mount([]);
	assert.equal(host.querySelector('[data-testid="coverage-ring"]'), null);
	await act(async () => { root.unmount(); });
});
