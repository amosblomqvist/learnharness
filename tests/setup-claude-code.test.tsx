import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import { SetupDialog } from "../components/setup-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import type { ClaudeCodeStatus } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
});
after(installModalDom(dom));
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLElement | undefined;

const missing: ClaudeCodeStatus = { state: "not-found", version: null, minimumVersion: "2.1.259" };
const outdated: ClaudeCodeStatus = { state: "update-required", version: "2.1.258", minimumVersion: "2.1.259" };
const unchecked: ClaudeCodeStatus = { state: "version-unchecked", version: null, minimumVersion: "2.1.259" };
const good: ClaudeCodeStatus = { state: "meets-minimum", version: "2.1.310", minimumVersion: "2.1.259" };

/** A server double: like the real catalog, any installed `claude` counts as
 * connected once enabled, whatever its version. */
interface Server {
	enabled: boolean;
	cli: ClaudeCodeStatus;
	otherProvider?: boolean;
	slotsSaved?: boolean;
	probe?: Promise<void>;
	settingsFail?: boolean;
}
async function mount(server: Server, onClose = () => {}) {
	globalThis.fetch = (async (input, init) => {
		switch (String(input)) {
			case "/api/keys": return Response.json({ providers: [], keys: [] });
			case "/api/settings": return server.settingsFail ? new Response(null, { status: 500 }) : Response.json({ settings: { version: 1, claudeCode: { enabled: server.enabled } } });
			case "/api/settings/claudeCode":
				server.enabled = JSON.parse(String(init?.body)).enabled;
				return Response.json({ settings: { version: 1, claudeCode: { enabled: server.enabled } } });
			case "/api/claude-code": await server.probe; return Response.json(server.cli);
			case "/api/models": {
				const pin = server.slotsSaved ? { model: { provider: "claude-code", id: "sonnet" } } : null;
				return Response.json({
					models: [], defaults: null, rolePins: {}, slots: { strong: pin, cheap: pin, vision: pin },
					providers: [
						{ id: "claude-code", envVar: "", keyPresent: server.enabled && server.cli.state !== "not-found" },
						{ id: "other", envVar: "OTHER_KEY", keyPresent: server.otherProvider === true },
					],
				});
			}
			default: throw new Error(`Unexpected request ${String(input)}`);
		}
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<InteractionLayersProvider><SetupDialog open onClose={onClose} onDone={() => {}} /></InteractionLayersProvider>));
}
const find = (testid: string) => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
const stage = () => document.querySelector<HTMLElement>('[data-testid^="setup-stage-"]')?.dataset.testid;
const message = () => find("setup-claude-code-status")?.textContent ?? "";
const click = (element: HTMLElement | null) => { assert.ok(element); return act(async () => element.click()); };
const toggle = () => find("setup-claude-code")!.querySelector<HTMLElement>('[role="switch"]');

afterEach(async () => {
	await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined;
	globalThis.fetch = originalFetch;
});

test("off by default in its own group; turning on a supported install leads to the model pickers", async () => {
	const server: Server = { enabled: false, cli: good };
	await mount(server);
	assert.equal(stage(), "setup-stage-keys");
	assert.ok(find("setup-external-cli")?.contains(toggle()));
	assert.equal(toggle()?.getAttribute("aria-checked"), "false");
	assert.equal(find("setup-claude-code-check-again"), null);
	await click(toggle());
	assert.equal(server.enabled, true);
	assert.equal(stage(), "setup-stage-pickers");
	assert.match(find("setup-claude-code-sign-in")?.textContent ?? "", /can't check whether Claude Code is signed in/);
});

for (const [cli, text] of [
	[missing, /can't find Claude Code\. Install it and sign in/],
	[outdated, /Version 2\.1\.258 is too old\. LearnHarness needs 2\.1\.259 or newer/],
	[unchecked, /couldn't check the Claude Code version/],
] as const) test(`${cli.state}: setup holds with instructions, then Check again moves on once fixed`, async () => {
	const server: Server = { enabled: false, cli };
	await mount(server);
	await click(toggle());
	assert.equal(stage(), "setup-stage-keys"); assert.match(message(), text);
	assert.equal(!!find("setup-claude-code-status")?.querySelector("a"), cli === missing, "only a missing install links to the setup guide");
	await click(find("setup-claude-code-check-again"));
	assert.equal(stage(), "setup-stage-keys"); assert.match(message(), text);
	server.cli = good;
	await click(find("setup-claude-code-check-again"));
	assert.equal(stage(), "setup-stage-pickers");
});

test("reopening with a supported install stays on loading until the check answers, never the provider screen", async () => {
	let release!: () => void;
	await mount({ enabled: true, cli: good, probe: new Promise((resolve) => { release = resolve; }) });
	assert.equal(stage(), "setup-stage-loading");
	await act(async () => release());
	assert.equal(stage(), "setup-stage-pickers");
});

test("a settings read failure shows the provider screen instead of loading forever", async () => {
	await mount({ enabled: true, cli: good, settingsFail: true });
	assert.equal(stage(), "setup-stage-keys");
	assert.match(find("setup-claude-code")?.querySelector('[role="alert"]')?.textContent ?? "", /Could not load/);
});

test("another connected provider opens the pickers whatever the Claude Code version", async () => {
	await mount({ enabled: true, cli: outdated, otherProvider: true });
	assert.equal(stage(), "setup-stage-pickers");
});

test("no sign-in note when Claude Code is off", async () => {
	await mount({ enabled: false, cli: good, otherProvider: true });
	assert.equal(stage(), "setup-stage-pickers"); assert.equal(find("setup-claude-code-sign-in"), null);
});

test("with models already saved, setup closes only after the version check passes", async () => {
	let closed = 0;
	const server: Server = { enabled: false, cli: outdated, slotsSaved: true };
	await mount(server, () => { closed++; });
	await click(toggle());
	assert.equal(closed, 0); assert.equal(stage(), "setup-stage-keys");
	server.cli = good;
	await click(find("setup-claude-code-check-again"));
	assert.equal(closed, 1);
});
