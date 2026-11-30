import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-custom-key-clear-"));
const originalEnv = process.env;
const originalFetch = globalThis.fetch;

process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: scratch,
	USERPROFILE: scratch,
	LH_DATA_DIR: scratch,
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	LH_IGNORE_ENV_KEYS: "1",
};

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

const route = await import("../app/api/custom-provider/route.ts");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { KeysSection } = await import("../components/settings/keys-section.tsx");

const settingsFile = path.join(scratch, "settings.json");
const authFile = path.join(scratch, "auth.json");

const seenAuthHeaders: Array<string | null> = [];
const mockApi = http.createServer((req, res) => {
	if (req.url === "/v1/models") {
		seenAuthHeaders.push(req.headers.authorization ?? null);
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ data: [{ id: "local-model", object: "model" }] }));
		return;
	}
	res.writeHead(404);
	res.end();
});
await new Promise<void>((resolve) => mockApi.listen(0, "127.0.0.1", resolve));
const { port } = mockApi.address() as { port: number };
const mockBaseUrl = `http://127.0.0.1:${port}/v1`;

async function routeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
	const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
	if (url.startsWith(`http://127.0.0.1:${port}/`)) {
		return originalFetch(input, init);
	}
	const fullUrl = url.startsWith("http") ? url : `http://localhost${url}`;
	const parsed = new URL(fullUrl);
	if (parsed.pathname === "/api/custom-provider") {
		const headers = new Headers(init?.headers);
		headers.set("origin", "http://localhost");
		const req = new Request(fullUrl, { method: init?.method ?? "GET", headers, body: init?.body });
		const method = (init?.method ?? "GET").toUpperCase();
		if (method === "GET") return route.GET(req);
		if (method === "POST") return route.POST(req);
		if (method === "PATCH") return route.PATCH(req);
		if (method === "DELETE") return route.DELETE(req);
	}
	if (parsed.pathname === "/api/keys") {
		return Response.json({ statuses: [], providers: [] });
	}
	if (parsed.pathname === "/api/chatgpt-auth" || parsed.pathname === "/api/claude-code") {
		return Response.json({ available: false, accounts: [], installed: false });
	}
	if (parsed.pathname === "/api/dictation/language") {
		return Response.json({ language: "en" });
	}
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

async function flushUi() {
	for (let i = 0; i < 6; i++) {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 15));
		});
	}
}

beforeEach(() => {
	seenAuthHeaders.length = 0;
	fs.writeFileSync(authFile, "{}");
	fs.writeFileSync(settingsFile, JSON.stringify({ version: 1, onboardingCompleted: true }));
	globalThis.fetch = routeFetch as typeof fetch;
});

after(async () => {
	if (root) await act(async () => root!.unmount());
	host?.remove();
	globalThis.fetch = originalFetch;
	process.env = originalEnv;
	await new Promise<void>((resolve) => mockApi.close(() => resolve()));
	fs.rmSync(scratch, { recursive: true, force: true });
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
	await flushUi();
}

async function unmountKeysSection() {
	if (root) {
		await act(async () => root!.unmount());
		root = null;
	}
	host?.remove();
	host = null;
}

test("clearing or typing whitespace in custom API key input keeps API key mode selected and preserves saved key on reconnect", async () => {
	await mountKeysSection();
	try {
		// Open "+ Add a provider" -> "Custom endpoint"
		await act(async () => {
			byTestid<HTMLButtonElement>("add-provider").click();
		});
		await flushUi();
		const customMenuButton = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="add-provider-menu"] button'))
			.find((btn) => /custom/i.test(btn.textContent ?? ""));
		assert.ok(customMenuButton, "expected Custom endpoint entry in add-provider menu");
		await act(async () => {
			customMenuButton.click();
		});
		await flushUi();

		// Scenario 1: Fresh endpoint in API key mode — clearing or whitespace must not switch to keyless or unmount input
		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-baseurl-input"), mockBaseUrl);
			selectField(byTestid<HTMLSelectElement>("custom-auth-mode"), "apiKey");
		});
		await flushUi();

		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), "sk-typo");
		});
		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), "");
		});
		assert.equal(byTestid<HTMLSelectElement>("custom-auth-mode").value, "apiKey", "clearing empty input must stay in apiKey mode");
		assert.ok(host!.querySelector('[data-testid="custom-key-input"]'), "API key input must stay mounted when cleared");
		assert.equal(byTestid<HTMLButtonElement>("custom-save").disabled, true, "Connect stays disabled without an entered or stored key");

		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), "   ");
		});
		assert.equal(byTestid<HTMLSelectElement>("custom-auth-mode").value, "apiKey", "whitespace input must stay in apiKey mode");
		assert.ok(host!.querySelector('[data-testid="custom-key-input"]'), "API key input must stay mounted on whitespace");
		assert.equal(byTestid<HTMLButtonElement>("custom-save").disabled, true, "Connect stays disabled on whitespace-only key");

		// Connect with real initial key
		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), "sk-initial-secret");
		});
		assert.equal(byTestid<HTMLButtonElement>("custom-save").disabled, false);
		await act(async () => {
			byTestid<HTMLButtonElement>("custom-save").click();
		});
		await flushUi();
		assert.deepEqual(seenAuthHeaders, ["Bearer sk-initial-secret"]);
		assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).customProvider?.authMode, "apiKey");

		// Scenario 2: Reopen existing API-key endpoint, type a draft, clear back to blank ("Leave blank to keep effective key"), and click Connect
		await act(async () => {
			byTestid<HTMLButtonElement>("custom-endpoint-row-btn").click();
		});
		await flushUi();
		assert.equal(byTestid<HTMLSelectElement>("custom-auth-mode").value, "apiKey");
		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), "x");
		});
		await act(async () => {
			typeField(byTestid<HTMLInputElement>("custom-key-input"), "");
		});
		assert.equal(byTestid<HTMLSelectElement>("custom-auth-mode").value, "apiKey", "clearing replacement draft must stay in apiKey mode");
		assert.ok(host!.querySelector('[data-testid="custom-key-input"]'), "key input must stay mounted when cleared back to placeholder");
		assert.equal(byTestid<HTMLButtonElement>("custom-save").disabled, false, "Connect stays enabled to keep effective key");

		await act(async () => {
			byTestid<HTMLButtonElement>("custom-save").click();
		});
		await flushUi();
		assert.deepEqual(seenAuthHeaders, ["Bearer sk-initial-secret", "Bearer sk-initial-secret"], "reconnecting with blank field must keep existing stored key");
		assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).customProvider?.authMode, "apiKey", "stored authMode must remain apiKey");

		// Explicit choice of Keyless via dropdown still works when user intends it
		await act(async () => {
			byTestid<HTMLButtonElement>("custom-endpoint-row-btn").click();
		});
		await flushUi();
		await act(async () => {
			selectField(byTestid<HTMLSelectElement>("custom-auth-mode"), "keyless");
		});
		await flushUi();
		assert.equal(host!.querySelector('[data-testid="custom-key-input"]'), null, "explicitly switching to Keyless hides the key input");
	} finally {
		await unmountKeysSection();
	}
});
