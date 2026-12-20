import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { AuthKeyStatus } from "../src/core/auth-keys.ts";

// #214: an env-owned key row is dimmed and read-only; it must say which
// variable owns it and how to change it, as a hover hint and as the row's
// accessible description. Writable rows carry neither.

const originalFetch = globalThis.fetch;

(globalThis as { React?: typeof React }).React = React;
const dom = parseHTML("<!doctype html><html><body></body></html>");
const { window, document } = dom;
Object.defineProperty(document, "oninput", { configurable: true, value: null });
Object.assign(globalThis, {
	window,
	document,
	Element: window.Element,
	HTMLElement: window.HTMLElement,
	HTMLInputElement: window.HTMLInputElement,
	HTMLButtonElement: window.HTMLButtonElement,
	Node: window.Node,
	Event: window.Event,
	CustomEvent: window.CustomEvent,
	MouseEvent: window.MouseEvent,
	KeyboardEvent: window.KeyboardEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});
const { createRoot } = await import("react-dom/client");
if (!window.matchMedia) {
	window.matchMedia = (() => ({ matches: false, media: "", onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { KeysSection } = await import("../components/settings/keys-section.tsx");

const row = (id: string, source: AuthKeyStatus["source"]): AuthKeyStatus => ({
	id, info: null, present: true, masked: "…ab12 (64 chars)", source, shadowedByEnv: false,
});

async function fixtureFetch(input: string | URL | Request): Promise<Response> {
	const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
	const { pathname } = new URL(url, "http://localhost");
	if (pathname === "/api/keys") {
		return Response.json({
			keys: [row("OPENROUTER_API_KEY", "env"), row("ANTHROPIC_API_KEY", "file"), row("TAVILY_API_KEY", "env"), row("BRAVE_API_KEY", "file")],
			providers: [
				{ id: "openrouter", envVar: "OPENROUTER_API_KEY", label: "OpenRouter" },
				{ id: "anthropic", envVar: "ANTHROPIC_API_KEY", label: "Anthropic" },
			],
		});
	}
	if (pathname === "/api/chatgpt-auth" || pathname === "/api/claude-code") return Response.json({ available: false, accounts: [], installed: false });
	return Response.json({});
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(async () => {
	try {
		if (root) await act(async () => root!.unmount());
	} finally {
		host?.remove();
		root = null;
		host = null;
		globalThis.fetch = originalFetch;
	}
});

async function mountKeysSection() {
	globalThis.fetch = fixtureFetch as typeof fetch;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<InteractionLayersProvider><KeysSection /></InteractionLayersProvider>);
	});
	for (let i = 0; i < 100 && !host.querySelector('[data-testid="key-openrouter_api_key-row"]'); i++) {
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
	}
}

function rowButton(id: string): HTMLElement {
	const el = host?.querySelector<HTMLElement>(`[data-testid="key-${id.toLowerCase()}-row"]`);
	assert.ok(el, `missing ${id} row`);
	return el;
}

test("env-owned key rows name their variable in a hover hint and accessible description; writable rows do not", async () => {
	await mountKeysSection();
	for (const id of ["OPENROUTER_API_KEY", "TAVILY_API_KEY"]) {
		const button = rowButton(id);
		assert.equal(button.getAttribute("data-slot"), "tooltip-trigger", `${id}: the row is the hint's trigger`);
		const describedBy = button.getAttribute("aria-describedby");
		assert.ok(describedBy, `${id}: row has an accessible description`);
		assert.equal(
			document.getElementById(describedBy)?.textContent,
			`Set by the ${id} environment variable. Change or remove it there, then restart LearnHarness.`,
		);
		assert.match(button.textContent ?? "", /· env$/, `${id}: the status suffix stays`);
	}
	for (const id of ["ANTHROPIC_API_KEY", "BRAVE_API_KEY"]) {
		const button = rowButton(id);
		assert.equal(button.getAttribute("data-slot"), null, `${id}: no hint`);
		assert.equal(button.getAttribute("aria-describedby"), null, `${id}: no description`);
	}
	assert.doesNotMatch(host!.textContent ?? "", /ANTHROPIC_API_KEY environment variable|BRAVE_API_KEY environment variable/);
});
