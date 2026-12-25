import React, { act, useRef } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StatsBar } from "../components/stats-bar.tsx";
import { InteractionLayersProvider, useInteractionLayer } from "../components/interaction-layers.tsx";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { INTERACTION_LAYER_Z_BASE } from "../components/host-dialog.tsx";
import type { ModelCatalogResponse, TurnUsage } from "../src/core/index.ts";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });

function NewerView() {
	const ref = useRef<HTMLDivElement>(null);
	const layer = useInteractionLayer({ kind: "view", enabled: true, rootRef: ref });
	return <div ref={ref} data-testid="newer-view" style={{ zIndex: INTERACTION_LAYER_Z_BASE + layer.order }}>Newer session view</div>;
}

function SessionStatsFixture({ turns, view }: { turns: TurnUsage[]; view: boolean }) {
	const bodyRef = useRef<HTMLDivElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: "fixture", bodyRef });
	return <div ref={bodyRef} data-testid="session-body">
		<div data-testid="native-body"><StatsBar chatId="fixture" turns={turns} contextTokens={42_000} portalHostRef={bodyRef} /></div>
		<SurfaceRegion target={target}>{view && <NewerView />}</SurfaceRegion>
	</div>;
}

test("cache hit rate appears only inside expanded session stats, follows the session log, and needs no pricing", async () => {
	const originalFetch = globalThis.fetch;
	const catalog: ModelCatalogResponse = { models: [], providers: [], defaults: null,
		slots: { strong: null, cheap: null, vision: null }, rolePins: {} as ModelCatalogResponse["rolePins"] };
	globalThis.fetch = async (input) => {
		if (input === "/api/models") return Response.json(catalog);
		if (input === "/api/settings") return Response.json({ settings: { models: {} } });
		if (input === "/api/chats/fixture/settings") return Response.json({ settings: {} });
		throw new Error(`unexpected fixture request ${String(input)}`);
	};
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const turn = (read: number | undefined, write: number | undefined = 0): TurnUsage => ({
		id: "turn", messageId: "message", at: "2026-10-30T00:00:00Z", model: "unknown:unpriced",
		steps: [{ inputTokens: 100, outputTokens: 100_000, cacheReadTokens: read,
			cacheWriteTokens: write, reasoningTokens: 90_000 }],
	});
	const render = (turns: TurnUsage[], view = false) => root.render(<InteractionLayersProvider><SessionStatsFixture turns={turns} view={view} /></InteractionLayersProvider>);
	const statsDetail = () => document.querySelector('[data-testid="stats-detail"]');
	const cacheRow = () => statsDetail()?.querySelector('[data-testid="stats-cache-hit-rate"]') ?? null;
	const summary = () => host.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!;
	const figures = () => summary().querySelector(".lh-composer-stats-full")?.textContent;
	try {
		await act(async () => render([turn(900)]));
		const collapsedSummary = figures();
		assert.equal(collapsedSummary, "42k·—");
		assert.equal(cacheRow(), null);
		assert(!host.textContent?.includes("Cache hit rate"), "no new chip in the collapsed bar");

		await act(async () => summary().click());
		const detail = statsDetail()!;
		assert.equal(cacheRow()?.textContent, "Cache hit rate90.0%");
		assert(detail.contains(cacheRow()));
		assert.equal(detail.parentElement, host.querySelector('[data-testid="session-body"]'), "portal stays in the session's local paint stratum");
		await act(async () => cacheRow()!.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
		assert.equal(statsDetail(), detail, "pointerdown inside the portaled panel stays open");
		const labels = [...detail.querySelectorAll(".flex.justify-between > span:first-child")].map((el) => el.textContent);
		assert.deepEqual(labels.slice(0, 3), ["Context (last call)", "Total cost", "Cache hit rate"]);
		assert.equal(figures(), collapsedSummary);

		// A view may open asynchronously with no outside pointerdown. It must
		// cover the stats portal as well as its originating native controls.
		await act(async () => render([turn(900)], true));
		assert.equal(statsDetail(), detail);
		assert(detail.hasAttribute("inert"));
		assert.equal(detail.getAttribute("aria-hidden"), "true");
		assert(summary().closest('[inert]'));
		const foreground = host.querySelector<HTMLElement>('[data-testid="newer-view"]')!;
		assert(Number(foreground.style.zIndex) > Number((detail as HTMLElement).style.zIndex));
		await act(async () => render([turn(900)]));
		assert.equal(statsDetail(), detail);
		assert(!detail.hasAttribute("inert"));
		assert(!detail.hasAttribute("aria-hidden"));

		await act(async () => render([turn(900), { ...turn(0), id: "second", messageId: "second" }]));
		assert.equal(cacheRow()?.textContent, "Cache hit rate81.8%", "session totals, not the last request or mean percentages");
		assert.equal(figures(), collapsedSummary);

		for (const turns of [[], [turn(undefined, undefined)], [turn(0)], [turn(0, 900)]]) {
			await act(async () => render(turns));
			assert.equal(cacheRow(), null, "unknown, empty, all-zero and write-only records stay hidden even while expanded");
		}
		await act(async () => render([turn(900)]));
		assert.equal(cacheRow()?.textContent, "Cache hit rate90.0%");
		await act(async () => summary().click());
		assert.equal(statsDetail(), null);
		assert.equal(cacheRow(), null);
		assert.equal(figures(), collapsedSummary);

		await act(async () => summary().click());
		await act(async () => summary().dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
		assert(statsDetail(), "pointerdown on the toggle stays inside");
		await act(async () => host.querySelector('[data-testid="stats-model"]')!.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
		assert.equal(statsDetail(), null, "the sibling model control counts as outside");
		assert.equal(summary().getAttribute("aria-expanded"), "false");

		await act(async () => summary().click());
		await act(async () => document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
		assert.equal(statsDetail(), null, "outside pointer closes the portal");

		await act(async () => summary().click());
		const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(escape, { key: "Escape" });
		await act(async () => summary().dispatchEvent(escape));
		assert.equal(statsDetail(), null, "Escape closes the portal via the interaction layer");
		assert(escape.defaultPrevented);
		assert.equal(summary().getAttribute("aria-expanded"), "false");
	} finally {
		await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch;
	}
});
