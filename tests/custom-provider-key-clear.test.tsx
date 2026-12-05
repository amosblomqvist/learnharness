import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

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
	HTMLSelectElement: window.HTMLSelectElement,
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
if (!globalThis.requestAnimationFrame) {
	globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0)) as unknown as typeof requestAnimationFrame;
}
if (!globalThis.cancelAnimationFrame) {
	globalThis.cancelAnimationFrame = ((id: number) => clearTimeout(id)) as unknown as typeof cancelAnimationFrame;
}

const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { KeysSection } = await import("../components/settings/keys-section.tsx");

const mockBaseUrl = "https://fixture.invalid/v1";
const initialKey = "fixture-key";

// Only the renderer is under test here. All responses are in-memory fixtures;
// custom-provider route tests independently cover the server's storage contract.
const connectRequests: unknown[] = [];
let configured = false;
async function fixtureFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
	const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
	const parsed = new URL(url, "http://localhost");
	if (parsed.pathname === "/api/custom-provider") {
		if (init?.method === "POST") {
			connectRequests.push(JSON.parse(String(init.body)));
			configured = true;
			return Response.json({});
		}
		if ((init?.method ?? "GET") === "GET") {
			return Response.json({
				revision: '"fixture"',
				limit: 20,
				endpoints: configured ? [{
					id: "custom-1234abcd",
					name: "Custom endpoint 1234abcd",
					baseUrl: mockBaseUrl,
					authMode: "apiKey",
					keySource: "file",
					keyPresent: true,
					keyReuseRequired: false,
					models: [{ id: "fixture-model" }],
					overrides: {},
					manualModels: [],
				}] : [],
			}, { headers: { etag: '"fixture"' } });
		}
	}
	if ((init?.method ?? "GET") !== "GET") return new Response(null, { status: 405 });
	if (parsed.pathname === "/api/keys") return Response.json({ keys: [], providers: [] });
	if (parsed.pathname === "/api/chatgpt-auth" || parsed.pathname === "/api/claude-code") {
		return Response.json({ available: false, accounts: [], installed: false });
	}
	if (parsed.pathname === "/api/dictation/language") return Response.json({ language: "en" });
	return Response.json({});
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function byTestid<T extends HTMLElement = HTMLElement>(id: string): T {
	const el = host?.querySelector<T>(`[data-testid="${id}"]`);
	assert.ok(el, `missing [data-testid="${id}"]`);
	return el;
}

function typeField(element: HTMLInputElement, next: string) {
	element.focus?.();
	Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(element, next);
	element.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function selectField(element: HTMLSelectElement, next: string) {
	for (const option of Array.from(element.querySelectorAll("option"))) {
		option.selected = option.value === next;
	}
	element.dispatchEvent(new window.Event("change", { bubbles: true }));
}

async function waitFor(condition: () => boolean, description: string) {
	for (let i = 0; i < 100; i++) {
		if (condition()) return;
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
	}
	assert.ok(condition(), description);
}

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
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			<InteractionLayersProvider>
				<KeysSection />
			</InteractionLayersProvider>,
		);
	});
	await waitFor(() => Boolean(host?.querySelector('[data-testid="add-provider"]')), "provider list loaded");
}

test("clearing or typing whitespace in custom API key input keeps API key mode selected and requests the existing key on reconnect", async () => {
	configured = false;
	connectRequests.length = 0;
	globalThis.fetch = fixtureFetch;
	await mountKeysSection();
	// Open "+ Add a provider" -> "Custom endpoint"
	await act(async () => {
		byTestid<HTMLButtonElement>("add-provider").click();
	});
	await waitFor(() => Boolean(document.querySelector('[data-testid="add-provider-menu"] button')), "add-provider menu opened");
	const customMenuButton = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="add-provider-menu"] button'))
		.find((btn) => /custom/i.test(btn.textContent ?? ""));
	assert.ok(customMenuButton, "expected Custom endpoint entry in add-provider menu");
	await act(async () => {
		customMenuButton.click();
	});

	// A fresh API-key endpoint requires a nonblank draft.
	await act(async () => {
		typeField(byTestid<HTMLInputElement>("custom-baseurl-input"), mockBaseUrl);
		selectField(byTestid<HTMLSelectElement>("custom-auth-mode"), "apiKey");
	});
	await act(async () => {
		typeField(byTestid<HTMLInputElement>("custom-key-input"), "fixture-draft");
	});
	await waitFor(() => !byTestid<HTMLButtonElement>("custom-save").disabled, "nonblank draft enables Connect");
	for (const blank of ["", "   "]) {
		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), blank);
		});
		assert.equal(byTestid<HTMLSelectElement>("custom-auth-mode").value, "apiKey", "blank draft must stay in API key mode");
		assert.ok(host!.querySelector('[data-testid="custom-key-input"]'), "API key input must stay mounted");
		assert.equal(byTestid<HTMLButtonElement>("custom-save").disabled, true, "Connect stays disabled without an entered or stored key");
	}

	// Connect with a synthetic initial key.
	await act(async () => {
		typeField(byTestid<HTMLInputElement>("custom-key-input"), initialKey);
	});
	assert.equal(byTestid<HTMLButtonElement>("custom-save").disabled, false);
	await act(async () => {
		byTestid<HTMLButtonElement>("custom-save").click();
	});
	await waitFor(() => Boolean(host?.querySelector('[data-testid="custom-endpoint-row-btn"]')) && !host?.querySelector('[data-testid="custom-endpoint-editor"]'), "initial Connect completed");
	assert.deepEqual(connectRequests, [{ id: "", name: "", baseUrl: mockBaseUrl, authMode: "apiKey", reuseKey: false, manualModels: "", key: initialKey }]);

	// A configured endpoint can reconnect with its authorized effective key.
	await act(async () => {
		byTestid<HTMLButtonElement>("custom-endpoint-row-btn").click();
	});
	await waitFor(() => !byTestid<HTMLButtonElement>("custom-save").disabled, "effective key loaded");
	assert.equal(byTestid<HTMLSelectElement>("custom-auth-mode").value, "apiKey");
	for (const blank of ["   ", ""]) {
		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), "fixture-replacement");
		});
		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), blank);
		});
		assert.equal(byTestid<HTMLSelectElement>("custom-auth-mode").value, "apiKey", "clearing replacement draft must stay in API key mode");
		assert.ok(host!.querySelector('[data-testid="custom-key-input"]'), "key input must stay mounted when cleared back to placeholder");
		assert.equal(byTestid<HTMLButtonElement>("custom-save").disabled, false, "Connect stays enabled to keep effective key");
	}
	await act(async () => {
		byTestid<HTMLButtonElement>("custom-save").click();
	});
	await waitFor(() => !host?.querySelector('[data-testid="custom-endpoint-editor"]'), "reconnect completed");
	assert.equal(connectRequests.length, 2);
	assert.deepEqual(connectRequests[1], { id: "custom-1234abcd", name: "Custom endpoint 1234abcd", baseUrl: mockBaseUrl, authMode: "apiKey", reuseKey: false, manualModels: "" }, "blank field requests API key mode without a replacement key");

	// Explicit choice of Keyless via dropdown still works when user intends it.
	await act(async () => {
		byTestid<HTMLButtonElement>("custom-endpoint-row-btn").click();
	});
	await act(async () => {
		selectField(byTestid<HTMLSelectElement>("custom-auth-mode"), "keyless");
	});
	assert.equal(host!.querySelector('[data-testid="custom-key-input"]'), null, "explicitly switching to Keyless hides the key input");
	assert.equal(connectRequests.length, 2, "selecting a mode does not itself save");
});
