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

test("session stats read the shared Antigravity usage cache on open (stale refresh) and show only the selected model's quota group", async () => {
	const catalog: ModelCatalogResponse = {
		models: [model("gemini-4-neon", "Gemini 4 Neon"), model("claude-opus-5-5", "Claude Opus 5.5")], providers: [],
		slots: { strong: null, cheap: null, vision: null }, defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null },
	};
	let gemini5h = 0.05;
	let respondToUsage: ((response: Response) => void) | undefined;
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
			return new Promise<Response>((resolve) => { respondToUsage = resolve; });
		}
		throw new Error(`unexpected request ${url}`);
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	const turn: TurnUsage = { id: "t", messageId: "m", model: "antigravity:gemini-4-neon", at: "2026-12-10T00:00:00Z", steps: [] };
	await act(async () => root!.render(<StatsBar chatId="agy-session" turns={[turn]} />));
	assert.deepEqual(refreshes, [], "closed stats must not probe the CLI");

	const summary = document.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!;
	const usageRow = () => document.querySelector('[data-testid="stats-antigravity-usage"]')?.textContent;
	const finishUsage = (response: Response) => act(async () => {
		const respond = respondToUsage;
		assert.ok(respond, "expected the existing quota request to be pending");
		respondToUsage = undefined;
		respond(response);
	});
	const expectChecking = () => {
		assert.equal(usageRow(), "Remaining usageChecking");
		assert.match(document.querySelector('[data-testid="stats-antigravity-usage"] span:last-child')!.className, /text-muted-foreground/);
	};
	await act(async () => summary.click());
	assert.deepEqual(refreshes, ["stale"]);
	expectChecking();
	await finishUsage(Response.json({ usage: usage() }));
	assert.equal(usageRow(), "Remaining usage5h 5% · week 12%");

	await act(async () => summary.click());
	gemini5h = 0.5;
	await act(async () => summary.click());
	assert.deepEqual(refreshes, ["stale", "stale"], "each open asks the server cache, which re-reads only after 5 minutes");
	expectChecking();
	await finishUsage(Response.json({ usage: usage() }));
	assert.equal(usageRow(), "Remaining usage5h 50% · week 12%");

	await act(async () => summary.click());
	await act(async () => summary.click());
	expectChecking();
	await finishUsage(Response.json({ usage: null }));
	assert.equal(usageRow(), "Remaining usage5h ?? · week ??", "a settled missing snapshot is not still checking");

	await act(async () => summary.click());
	await act(async () => summary.click());
	expectChecking();
	await finishUsage(new Response(null, { status: 503 }));
	assert.equal(usageRow(), "Remaining usage5h ?? · week ??", "a failed response is not still checking");
	await act(async () => summary.click());
	await act(async () => summary.click());
	expectChecking();
	await finishUsage(Response.json({ usage: null, usageUnavailableReason: "cli-version" }));
	assert.equal(usageRow(), "Remaining usageRequires CLI 1.5.28+");
	assert.deepEqual(refreshes, ["stale", "stale", "stale", "stale", "stale"], "loading text does not issue extra requests");
	assert.match(document.querySelector('[data-testid="stats-antigravity-usage"] span:last-child')!.className, /text-muted-foreground/);
});
