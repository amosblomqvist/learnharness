import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StatsBar as StatsBarBase } from "../components/stats-bar.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import type { ModelCatalogEntry, ModelCatalogResponse, TurnUsage } from "../src/core/index.ts";
import type { AntigravityUsageGroup } from "../src/core/contracts/antigravity.ts";

function StatsBar(props: React.ComponentProps<typeof StatsBarBase>) { return <InteractionLayersProvider><StatsBarBase {...props} /></InteractionLayersProvider>; }

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; globalThis.fetch = originalFetch; });

const model = (id: string, name: string): ModelCatalogEntry => ({
	id, name, provider: "antigravity", reasoning: true, input: ["text"], supportedLevels: [], cost: null, contextWindow: null, maxTokens: null,
});

test("session stats re-read Antigravity usage on every open and show only the selected model's quota group", async () => {
	const catalog: ModelCatalogResponse = {
		models: [model("gemini-4-neon", "Gemini 4 Neon"), model("claude-opus-5-5", "Claude Opus 5.5")], providers: [],
		slots: { strong: null, cheap: null, vision: null }, defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
	};
	let gemini5h = 0.05;
	const usage = (): AntigravityUsageGroup[] => [
		{ name: "Gemini Models", models: ["Gemini 4 Neon", "Gemini 4 Carbon"], buckets: [
			{ id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remainingFraction: 0.12, resetAt: null },
			{ id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remainingFraction: gemini5h, resetAt: null },
		] },
		{ name: "Claude and GPT models", models: ["Claude Opus 5.5"], buckets: [
			{ id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remainingFraction: 1, resetAt: null },
		] },
	];
	const refreshes: (string | null)[] = [];
	globalThis.fetch = (async (url, init) => {
		if (url === "/api/models") return Response.json(catalog);
		if (url === "/api/settings") return Response.json({ settings: { models: {} } });
		if (url === "/api/chats/agy-session") return Response.json({ settings: { model: { provider: "antigravity", id: "gemini-4-neon" } } });
		if (url === "/api/antigravity") {
			refreshes.push(new Headers(init?.headers).get("x-learnharness-antigravity-refresh"));
			return Response.json({ usage: usage() });
		}
		throw new Error(`unexpected request ${url}`);
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	const turn: TurnUsage = { id: "t", messageId: "m", model: "antigravity:gemini-4-neon", at: "2026-12-10T00:00:00Z", steps: [] };
	await act(async () => root!.render(<StatsBar chatId="agy-session" turns={[turn]} />));
	assert.deepEqual(refreshes, [], "closed stats must not probe the CLI");

	const summary = document.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!;
	const usageRow = () => document.querySelector('[data-testid="stats-antigravity-usage"]')?.textContent;
	await act(async () => summary.click());
	assert.deepEqual(refreshes, ["1"]);
	assert.equal(usageRow(), "Remaining usage5h 5% · week 12%");

	await act(async () => summary.click());
	gemini5h = 0.5;
	await act(async () => summary.click());
	assert.deepEqual(refreshes, ["1", "1"], "each open refreshes the quota");
	assert.equal(usageRow(), "Remaining usage5h 50% · week 12%");
});
