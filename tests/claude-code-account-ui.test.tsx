import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { ModelMenuList } from "../components/settings/model-menu.tsx";
import { ClaudeCodeInstallationStatus } from "../components/settings/claude-code-status.tsx";
import type { ClaudeCodeAccount, ModelCatalogEntry } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
dom.window.HTMLElement.prototype.focus = () => {};
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
async function mount(node: React.ReactNode) {
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(node));
}
afterEach(async () => {
	await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined;
	globalThis.fetch = originalFetch;
});

const status = (account?: unknown) => ({ state: "meets-minimum", version: "2.1.310", minimumVersion: "2.1.259", account });
const model = (provider: string, id: string): ModelCatalogEntry => ({ id, provider, name: id, contextWindow: null, maxTokens: 32_000,
	cost: null, input: ["text"], reasoning: true, supportedLevels: ["high"] });
const menu = (...models: ModelCatalogEntry[]) => <ModelMenuList models={models} effectiveId={undefined} onPick={() => {}} />;
const row = (id: string) => document.querySelector(`[data-testid="model-option-${id}"]`)?.textContent ?? "";

for (const [account, label] of [
	[{ source: "plan", plan: "pro" }, "Claude plan"],
	[{ source: "api-key" }, "API key"],
	[{ source: "api-key-helper" }, "API key"],
	[{ source: "cloud" }, "CLI billing"],
	[{ source: "token" }, "CLI billing"],
	[{ source: "signed-out" }, "CLI billing"],
	[{ source: "unknown" }, "CLI billing"],
] as [ClaudeCodeAccount, string][]) test(`model menu: ${account.source} shows ${label}`, async () => {
	globalThis.fetch = (async () => Response.json(status(account))) as typeof fetch;
	await mount(menu(model("claude-code", "sonnet"), model("antigravity", "gemini")));
	assert(row("sonnet").includes(label));
	assert(row("gemini").includes("CLI billing"), "Antigravity is unaffected");
});

test("the menu lists models with neutral billing while the check runs and after it fails", async () => {
	let fail!: (error: Error) => void;
	globalThis.fetch = (() => new Promise((_, reject) => { fail = reject; })) as typeof fetch;
	await mount(menu(model("claude-code", "sonnet")));
	assert(row("sonnet").includes("CLI billing"));
	await act(async () => fail(new Error("offline")));
	assert(row("sonnet").includes("CLI billing"));
});

test("a menu without Claude Code models never checks the account", async () => {
	globalThis.fetch = (async () => assert.fail("must not check")) as typeof fetch;
	await mount(menu(model("antigravity", "gemini")));
	assert(row("gemini"));
});

const settingsFetch = (account: unknown) => (async (url: string) => url === "/api/settings"
	? Response.json({ settings: { version: 1, claudeCode: { enabled: true } } }) : Response.json(status(account))) as typeof fetch;
const line = () => document.querySelector('[data-testid="claude-code-account"]')?.textContent;

for (const [account, text] of [
	[{ source: "plan", plan: "max" }, "Using your Claude plan (Max)"],
	[{ source: "api-key" }, "Using an API key. Usage is billed to that key, not a Claude plan."],
	[{ source: "token" }, "Signed in with a token. Can't tell if it's a plan or API billing."],
	[{ source: "unknown" }, "Couldn't determine the account"],
] as [ClaudeCodeAccount, string][]) test(`Settings: ${text}`, async () => {
	globalThis.fetch = settingsFetch(account);
	await mount(<ClaudeCodeInstallationStatus />);
	assert.equal(line(), text);
});

test("Settings rejects an account shape it does not know", async () => {
	globalThis.fetch = settingsFetch({ source: "plan", plan: "secret" });
	await mount(<ClaudeCodeInstallationStatus />);
	assert.equal(line(), undefined);
	assert.equal(document.querySelector('[role="status"]')?.textContent, "Version could not be checked");
});
