import React, { act } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StatsBar } from "../components/stats-bar.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import type { ModelCatalogResponse, SessionPricing, TurnUsage } from "../src/core/index.ts";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });

test("prompt-from-cache share appears only inside expanded session stats, follows the session log, and needs no pricing", async () => {
	const originalFetch = globalThis.fetch;
	const catalog: ModelCatalogResponse = { models: [], providers: [], defaults: null,
		slots: { strong: null, cheap: null, vision: null }, rolePins: {} as ModelCatalogResponse["rolePins"] };
	globalThis.fetch = async (input) => {
		if (input === "/api/models") return Response.json(catalog);
		if (input === "/api/settings") return Response.json({ settings: { models: {} } });
		if (input === "/api/chats/fixture") return Response.json({ settings: {} });
		throw new Error(`unexpected fixture request ${String(input)}`);
	};
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const turn = (read: number | undefined, write: number | undefined = 0): TurnUsage => ({
		id: "turn", messageId: "message", at: "2026-10-30T00:00:00Z", model: "unknown:unpriced",
		steps: [{ inputTokens: 100, outputTokens: 100_000, cacheReadTokens: read,
			cacheWriteTokens: write, reasoningTokens: 90_000 }],
	});
	const render = (turns: TurnUsage[]) => root.render(<InteractionLayersProvider><StatsBar chatId="fixture" turns={turns} contextTokens={42_000} /></InteractionLayersProvider>);
	const cacheRow = () => host.querySelector('[data-testid="stats-cache-read-share"]');
	const summary = () => host.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!;
	try {
		await act(async () => render([turn(900)]));
		const collapsedSummary = summary().textContent;
		assert.equal(collapsedSummary, "42k·—");
		assert.equal(cacheRow(), null);
		assert(!host.textContent?.includes("Prompt from cache"), "no new chip in the collapsed bar");

		await act(async () => summary().click());
		const detail = host.querySelector('[data-testid="stats-detail"]')!;
		assert.equal(cacheRow()?.textContent, "Prompt from cache90.0%");
		assert(detail.contains(cacheRow()));
		const labels = [...detail.querySelectorAll(".flex.justify-between > span:first-child")].map((el) => el.textContent);
		assert.deepEqual(labels.slice(0, 3), ["Context (last call)", "Total cost", "Prompt from cache"]);
		assert.equal(summary().textContent, collapsedSummary);

		await act(async () => render([turn(900), { ...turn(0), id: "second", messageId: "second" }]));
		assert.equal(cacheRow()?.textContent, "Prompt from cache81.8%", "session totals, not the last request or mean percentages");
		assert.equal(summary().textContent, collapsedSummary);

		for (const turns of [[], [turn(undefined, undefined)], [turn(0)], [turn(0, 900)]]) {
			await act(async () => render(turns));
			assert.equal(cacheRow(), null, "unknown, empty, all-zero and write-only records stay hidden even while expanded");
		}
		await act(async () => render([turn(900)]));
		assert.equal(cacheRow()?.textContent, "Prompt from cache90.0%");
		await act(async () => summary().click());
		assert.equal(host.querySelector('[data-testid="stats-detail"]'), null);
		assert.equal(cacheRow(), null);
		assert.equal(summary().textContent, collapsedSummary);
	} finally {
		await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch;
	}
});

test("console-style cache rows: Write amort., Expired rewrites (0 shown) and Keep-warm pings, which stay out of the numbered Turns", async () => {
	const originalFetch = globalThis.fetch;
	const catalog: ModelCatalogResponse = { models: [], providers: [], defaults: null,
		slots: { strong: null, cheap: null, vision: null }, rolePins: {} as ModelCatalogResponse["rolePins"] };
	globalThis.fetch = async (input) => {
		if (input === "/api/models") return Response.json(catalog);
		if (input === "/api/settings") return Response.json({ settings: { models: {} } });
		if (input === "/api/chats/fixture") return Response.json({ settings: {} });
		throw new Error(`unexpected fixture request ${String(input)}`);
	};
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const entry = (id: string, read: number, write: number, kind?: string): TurnUsage => ({
		id, ...(kind ? { kind } : {}), messageId: `m-${id}`, at: "2026-12-02T00:00:00Z", model: "anthropic:claude-fable-5-2",
		steps: [{ inputTokens: 2, outputTokens: 1, cacheReadTokens: read, cacheWriteTokens: write, reasoningTokens: 0 }],
	});
	const turns = [entry("t1", 0, 1000), entry("ping1", 1000, 0, "keep-warm"), entry("t2", 1000, 200), entry("ping2", 1200, 0, "keep-warm")];
	const pricing: SessionPricing = { cost: 0.5, unpriced: 0, turnCosts: { t1: 0.3, ping1: 0.001, t2: 0.197, ping2: 0.002 } };
	const render = (props: Partial<React.ComponentProps<typeof StatsBar>>) => root.render(<InteractionLayersProvider><StatsBar chatId="fixture" turns={turns} pricing={pricing} {...props} /></InteractionLayersProvider>);
	const row = (testid: string) => host.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	try {
		await act(async () => render({ cacheExpiry: { count: 0, tokens: 0, inFlightCount: 0, inFlightTokens: 0 } }));
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!.click());
		const detail = host.querySelector('[data-testid="stats-detail"]')!;
		const labels = [...detail.querySelectorAll(".flex.justify-between > span:first-child")].map((el) => el.textContent);
		assert.deepEqual(labels.slice(0, 6), ["Context (last call)", "Total cost", "Prompt from cache", "Write amort.", "Expired rewrites", "Keep-warm pings"]);
		assert.equal(row("stats-cache-read-share")?.textContent, `Prompt from cache${(3200 / 4408 * 100).toFixed(1)}%`, "pings included (plan 3.11)");
		assert.match(row("stats-cache-read-share")!.title, /cache reads ÷ \(fresh input \+ cache reads \+ cache writes\)\. Not the console's Read ratio\. Covers only this session's conversation, side-chat, compaction and keep-warm calls\./);
		assert.equal(row("stats-write-amortization")?.textContent, "Write amort.2.67×");
		assert.match(row("stats-write-amortization")!.title, /as in the Anthropic console/);
		assert.equal(row("stats-expired-rewrites")?.textContent, "Expired rewrites0", "0 is shown once there is data");
		assert.equal(row("stats-keep-warm")?.textContent, "Keep-warm pings2 · $0.0030");
		assert.equal(row("stats-cost")?.textContent, "$0.5000", "totals include pings");
		const listed = [...detail.querySelectorAll("li")].map((li) => li.textContent);
		assert.equal(listed.length, 2, "pings are not numbered turns");
		assert.match(listed[1]!, /^#2 · /);

		await act(async () => render({ cacheExpiry: { count: 7, tokens: 584_966, inFlightCount: 1, inFlightTokens: 41_500 } }));
		assert.equal(row("stats-expired-rewrites")?.textContent, "Expired rewrites7");
		assert.match(row("stats-expired-rewrites")!.title, /expired between turns.*585k tokens rewritten\. Not counted: 1 that expired during a single long response \(41\.5k tokens\)\./);

		await act(async () => render({ cacheExpiry: null, turns: turns.filter((turn) => !turn.kind), pricing: { ...pricing, unpriced: 1, turnCosts: { t1: null, t2: 0.197 } } }));
		assert.equal(row("stats-expired-rewrites"), null, "hidden without data (draft surfaces, < 2 cached calls)");
		assert.equal(row("stats-keep-warm"), null, "hidden without pings");
		assert.match(detail.textContent ?? "", /Unpriced turns1/);

		await act(async () => render({ pricing: { ...pricing, unpriced: 1, turnCosts: { ...pricing.turnCosts, ping2: null } } }));
		assert.equal(row("stats-keep-warm")?.textContent, "Keep-warm pings2 · —", "an unpriced ping folds into its row");
		assert.doesNotMatch(detail.textContent ?? "", /Unpriced turns/, "and is not an unpriced turn");
	} finally {
		await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch;
	}
});

test("a title call is listed in the Turns with its kind label; keep-warm pings stay out", async () => {
	const originalFetch = globalThis.fetch;
	const catalog: ModelCatalogResponse = { models: [], providers: [], defaults: null,
		slots: { strong: null, cheap: null, vision: null }, rolePins: {} as ModelCatalogResponse["rolePins"] };
	globalThis.fetch = async (input) => {
		if (input === "/api/models") return Response.json(catalog);
		if (input === "/api/settings") return Response.json({ settings: { models: {} } });
		if (input === "/api/chats/fixture") return Response.json({ settings: {} });
		throw new Error(`unexpected fixture request ${String(input)}`);
	};
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const entry = (id: string, kind?: string): TurnUsage => ({
		id, ...(kind ? { kind } : {}), messageId: `m-${id}`, at: "2026-12-02T00:00:00Z", model: "anthropic:claude-fable-5-2",
		steps: [{ inputTokens: 2, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }],
	});
	const turns = [entry("t1"), entry("title1", "title"), entry("ping1", "keep-warm")];
	const pricing: SessionPricing = { cost: 0.3, unpriced: 0, turnCosts: { t1: 0.1, title1: 0.1, ping1: 0.1 } };
	try {
		await act(async () => root.render(<InteractionLayersProvider><StatsBar chatId="fixture" turns={turns} pricing={pricing} /></InteractionLayersProvider>));
		await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!.click());
		const listed = [...host.querySelectorAll('[data-testid="stats-detail"] li')].map((li) => li.textContent ?? "");
		assert.equal(listed.length, 2, "the ping is not a listed turn");
		assert.match(listed[1]!, /^#2 · title · /);
		assert.doesNotMatch(listed[0]!, /title|keep-warm/);
	} finally {
		await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch;
	}
});
