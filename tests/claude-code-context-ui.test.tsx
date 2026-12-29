import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StatsBar as StatsBarBase } from "../components/stats-bar.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
function StatsBar(props: React.ComponentProps<typeof StatsBarBase>) { return <InteractionLayersProvider><StatsBarBase {...props} /></InteractionLayersProvider>; }
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { createClaudeCodeProvider } from "../src/agent/claude-code/provider.ts";
import { parseInitializeModels, setClaudeModels } from "../src/agent/claude-code/model-info.ts";
import initializeModels from "./fixtures/claude-code/initialize-models.json" with { type: "json" };
import { modelFromAntigravityOffer } from "../src/agent/antigravity/catalog.ts";
import { toModelDto } from "../src/server/model-catalog.ts";
import type { ModelCatalogResponse, TurnUsage } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0), cancelAnimationFrame: clearTimeout, getComputedStyle: () => ({}) });
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; globalThis.fetch = originalFetch; });

test("compact CLI context is numeric only; effective-window explanation appears only in expanded session metadata", async () => {
	const catalog: ModelCatalogResponse = { models: CLAUDE_CODE_MODELS.map(toModelDto), providers: [],
		slots: { strong: null, cheap: null, vision: null }, defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null } };
	globalThis.fetch = (async (url) => {
		if (url === "/api/models") return Response.json(catalog);
		if (url === "/api/settings") return Response.json({ settings: { models: {} } });
		if (url === "/api/chats/cli-session") return Response.json({ settings: { model: { provider: "claude-code", id: "opus" } } });
		throw new Error(`unexpected request ${url}`);
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	const turn: TurnUsage = { id: "cli-turn", messageId: "cli-message", model: "claude-code:opus", at: "2026-10-28T00:00:00Z", steps: [{ inputTokens: 42000, outputTokens: 1, cacheReadTokens: undefined, cacheWriteTokens: undefined, reasoningTokens: undefined }] };
	const render = (window: { model: string; tokens: number } | null) => root!.render(<StatsBar chatId="cli-session" turns={[turn]} contextTokens={42000} cliContextWindow={window} />);
	await act(async () => render({ model: "claude-code:opus", tokens: 200000 }));
	assert.equal(document.querySelector('[data-testid="stats-context"]')?.textContent, "42k / 200k");
	assert(!document.body.textContent?.includes("auto-compaction"));
	assert.equal(document.querySelector('[data-testid="stats-cost"]')?.textContent, "CLI");
	const summary = document.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!;
	assert(!summary.textContent?.includes("window")); assert(!summary.textContent?.includes("budget"));
	await act(async () => summary.click());
	assert.match(document.querySelector('[data-testid="stats-detail"]')?.textContent ?? "", /Window reported by Claude Code; may be lower for auto-compaction\./);
	assert.equal(document.querySelector('[data-testid="stats-detail"] li > span:last-child > span:last-child')?.textContent, "CLI");
	assert.equal(document.querySelector('[data-testid="stats-context"]')?.textContent, "42k / 200k");
	await act(async () => render(null));
	assert.equal(document.querySelector('[data-testid="stats-context"]')?.textContent, "42k");
	await act(async () => render({ model: "claude-code:sonnet", tokens: 1000000 }));
	assert.equal(document.querySelector('[data-testid="stats-context"]')?.textContent, "42k", "another alias cannot supply this session's denominator");
});

test("Antigravity context labels the native CLI, not Claude Code", async () => {
	const model = modelFromAntigravityOffer({ id: "fixture", name: "Fixture" });
	const catalog: ModelCatalogResponse = { models: [toModelDto(model)], providers: [],
		slots: { strong: null, cheap: null, vision: null }, defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null } };
	globalThis.fetch = (async (url) => {
		if (url === "/api/models") return Response.json(catalog);
		if (url === "/api/settings") return Response.json({ settings: { models: {} } });
		if (url === "/api/chats/agy-session") return Response.json({ settings: { model: { provider: model.provider, id: model.id } } });
		throw new Error(`unexpected request ${url}`);
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<StatsBar chatId="agy-session" turns={[]} contextTokens={1000} cliContextWindow={{ model: "antigravity:fixture", tokens: 4000 }} />));
	await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!.click());
	assert.match(document.querySelector('[data-testid="stats-detail"]')?.textContent ?? "", /Window reported by Antigravity\./);
	assert(!document.querySelector('[data-testid="stats-detail"]')?.textContent?.includes("Claude Code"));
});

test("the composer, menu and turn list show Claude versions, with older models last", async () => {
	setClaudeModels(parseInitializeModels({ models: initializeModels["2.1.358"] }));
	const provider = createClaudeCodeProvider(() => { throw new Error("no model runs here"); });
	const catalog: ModelCatalogResponse = { models: provider.getModels().map(toModelDto), providers: [],
		slots: { strong: null, cheap: null, vision: null }, defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null } };
	setClaudeModels([]);
	let settings: unknown = { model: { provider: "claude-code", id: "opus" }, thinkingLevel: "high" };
	globalThis.fetch = (async (url, init) => {
		if (url === "/api/models") return Response.json(catalog);
		if (url === "/api/settings") return Response.json({ settings: { models: {} } });
		if (init?.method === "PUT") settings = JSON.parse(String(init.body));
		return Response.json({ settings });
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	const turn = (id: string, cliModel?: string): TurnUsage => ({ id, messageId: id, model: "claude-code:opus", ...(cliModel ? { cliModel } : {}), at: "2026-12-29T00:00:00Z",
		steps: [{ inputTokens: 1, outputTokens: 1, cacheReadTokens: undefined, cacheWriteTokens: undefined, reasoningTokens: undefined }] });
	await act(async () => root!.render(<StatsBar chatId="versions" turns={[turn("a"), turn("b", "claude-opus-5-5"), turn("c", "claude-opus-5-6")]} />));
	const click = (testid: string) => act(async () => document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)!.click());
	const text = (testid: string) => document.querySelector(`[data-testid="${testid}"]`)?.textContent ?? "";

	assert.match(text("stats-model"), /^Opus 5\.6/);
	await click("stats-summary");
	assert.deepEqual([...document.querySelectorAll('[data-testid="stats-detail"] li > span:first-child')].map((row) => row.textContent),
		["#1 · opus · claude-code", "#2 · Opus 5.5 · claude-code", "#3 · Opus 5.6 · claude-code"]);

	await click("stats-model");
	assert.deepEqual([...document.querySelectorAll('[data-testid="model-list"] li span.truncate.text-card-foreground')].map((row) => row.textContent),
		["Claude Fable 5.2", "Claude Haiku 5.5", "Claude Opus 5.6", "Claude Sonnet 5.6", "Claude Haiku 4.5", "Claude Opus 4.6", "Claude Opus 5.5"]);

	await click("model-option-claude-haiku-4-5-20251001");
	assert.match(text("stats-model"), /^Haiku 4\.5/);
	assert.match(text("stats-thinking"), /^—/, "the stored level isn't shown for a model without levels");
	await click("stats-thinking");
	assert.match(text("thinking-menu"), /Haiku 4\.5 has no thinking levels\./);
	assert.deepEqual(settings, { model: { provider: "claude-code", id: "claude-haiku-4-5-20251001" }, thinkingLevel: "high" });
});
