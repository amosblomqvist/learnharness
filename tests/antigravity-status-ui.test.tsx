import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AntigravityInstallationStatus, antigravityStatusLabel } from "../components/settings/antigravity-status.tsx";
import { ANTIGRAVITY_MINIMUM_VERSION } from "../src/core/contracts/antigravity.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.window.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
const button = () => document.querySelector<HTMLButtonElement>('[data-testid="antigravity-check-again"]');
const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!;
const label = () => document.querySelector('[role="status"]')?.textContent;
function fixture(failSave = false) {
	const calls: string[] = [];
	let on = false;
	globalThis.fetch = (async (url, init) => {
		calls.push(`${init?.method ?? "GET"} ${url}`);
		if (url === "/api/settings") return Response.json({ settings: { version: 1, ...(on ? { antigravity: { enabled: true } } : {}) } });
		if (url === "/api/settings/antigravity") {
			assert.equal(init?.method, "PUT");
			if (failSave) return new Response(null, { status: 500 });
			on = JSON.parse(String(init?.body)).enabled;
			return Response.json({ settings: { version: 1, antigravity: { enabled: on } } });
		}
		assert(on, "disabled Antigravity must not probe");
		assert.equal(new Headers(init?.headers).get("x-learnharness-antigravity"), "1");
		assert.equal(init?.cache, "no-store");
		if (url === "/api/antigravity?refresh=cached") return Response.json({ state: "update-required", version: "1.5.28-rc.1", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION });
		assert.equal(url, "/api/antigravity");
		return Response.json({ state: "meets-minimum", version: "1.5.28", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, modelCount: 2 });
	}) as typeof fetch;
	return calls;
}
async function mount() {
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<AntigravityInstallationStatus />));
}
afterEach(async () => {
	await act(async () => root?.unmount()); host?.remove(); root = undefined; host = undefined;
	globalThis.fetch = originalFetch;
});

test("initial off toggle hides the enabled-only native permissions caveat and discovery", () => {
	const html = renderToStaticMarkup(<AntigravityInstallationStatus />);
	assert.match(html, /aria-checked="false"/);
	assert(!html.includes("LearnHarness approval"));
	assert(!html.includes("Check again"));
});

test("missing opt-in is off, persisted enable precedes version check, explicit recheck refreshes metadata, and off hides status", async () => {
	const calls = fixture(); await mount();
	assert.equal(toggle().getAttribute("aria-checked"), "false"); assert(!button());
	assert.deepEqual(calls, ["GET /api/settings"]);
	await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "true");
	assert.equal(label(), "Version 1.5.28-rc.1 · update required");
	assert(calls.indexOf("PUT /api/settings/antigravity") < calls.indexOf("GET /api/antigravity?refresh=cached"));
	assert.match(document.body.textContent ?? "", /Requires v1\.5\.28\+/);
	assert.match(document.body.textContent ?? "", /no background process required/);
	assert.match(document.body.textContent ?? "", /not a guarantee of quota or successful inference/);
	assert.match(document.body.textContent ?? "", /Antigravity controls billing/);
	assert.match(document.body.textContent ?? "", /Actions already allowed by the CLI may not request LearnHarness approval/);
	assert(document.querySelector("strong")?.textContent?.includes("Install and sign in"));
	assert.equal(document.querySelector("a")?.getAttribute("href"), "https://antigravity.google/docs/getting-started");
	await act(async () => button()!.click());
	assert.equal(label(), "Version 1.5.28 · 2 models discovered");
	await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "false"); assert(!button()); assert.equal(label(), undefined);
	assert(!(document.body.textContent ?? "").includes("LearnHarness approval"));
	assert.equal(calls.filter(call => call.startsWith("GET /api/antigravity")).length, 2);
});

test("failed opt-in stays off and never probes", async () => {
	const calls = fixture(true); await mount();
	await act(async () => toggle().click());
	assert.equal(toggle().getAttribute("aria-checked"), "false"); assert(!button());
	assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /Could not save/);
	assert(!calls.some(call => call.startsWith("GET /api/antigravity")));
});

test("installation status does not claim model access merely from the minimum version", () => {
	assert.equal(antigravityStatusLabel({ state: "meets-minimum", version: "1.5.28", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, catalogError: "Discovery failed" }), "Version 1.5.28 · meets minimum");
});

test("MCP tool-budget warning shows only when Antigravity is enabled and budget is exceeded", async () => {
	let on = false;
	globalThis.fetch = (async (url, init) => {
		if (url === "/api/settings") return Response.json({ settings: { version: 1, ...(on ? { antigravity: { enabled: true } } : {}) } });
		if (url === "/api/settings/antigravity") {
			on = JSON.parse(String(init?.body)).enabled;
			return Response.json({ settings: { version: 1, antigravity: { enabled: on } } });
		}
		return Response.json({
			state: "meets-minimum",
			version: "1.6.1",
			minimumVersion: ANTIGRAVITY_MINIMUM_VERSION,
			modelCount: 2,
			toolBudget: {
				bytes: 23_605,
				limitBytes: 21_000,
				toolCount: 14,
				exceeded: true,
				largestTools: [{ name: "quiz", bytes: 5_037 }, { name: "query_sessions", bytes: 3_374 }],
			},
		});
	}) as typeof fetch;

	await mount();
	assert.equal(document.querySelector('[data-testid="antigravity-tool-budget-warning"]'), null);

	await act(async () => toggle().click());
	const warning = document.querySelector('[data-testid="antigravity-tool-budget-warning"]');
	assert.ok(warning, "warning should render while Antigravity is enabled and over budget");
	assert.match(warning.textContent ?? "", /23\.6 KB/);
	assert.match(warning.textContent ?? "", /quiz/);

	await act(async () => toggle().click());
	assert.equal(document.querySelector('[data-testid="antigravity-tool-budget-warning"]'), null, "warning must disappear when Antigravity is disabled");
});
