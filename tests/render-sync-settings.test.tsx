import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { NotifySource } from "../components/server-events.tsx";
import type { SyncStateResponse } from "../components/settings/sync-section.tsx";
import type { SyncStatusSnapshot } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	CustomEvent: dom.window.CustomEvent,
});
const restoreModalDom = installModalDom(dom);
after(restoreModalDom);

const { createRoot } = await import("react-dom/client");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { SyncSection } = await import("../components/settings/sync-section.tsx");

const originalFetch = globalThis.fetch;
const originalOpen = dom.window.open;
const roots: { root: Root; host: HTMLElement }[] = [];

function makeSyncResponse(over: Partial<SyncStatusSnapshot> = {}, credOver: Partial<SyncStateResponse["credentials"]> = {}): SyncStateResponse {
	return {
		providers: [{ id: "google-drive", label: "Google Drive" }],
		credentials: {
			clientId: null,
			hasClientSecret: false,
			shadowedByEnv: false,
			...credOver,
		},
		status: {
			enabled: false,
			autoSync: true,
			provider: "google-drive",
			phase: "idle",
			auth: {
				provider: "google-drive",
				configured: false,
				connected: false,
				credentialSource: "none",
			},
			...over,
		},
	};
}

async function mount(node: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	roots.push({ root, host });
	await act(async () => {
		root.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
	});
	return host;
}

async function click(el: Element | null) {
	assert.ok(el, "expected clickable element");
	await act(async () => {
		(el as HTMLElement).click();
	});
}

afterEach(async () => {
	for (const { root, host } of roots.splice(0)) {
		await act(async () => {
			root.unmount();
		});
		host.remove();
	}
	globalThis.fetch = originalFetch;
	dom.window.open = originalOpen;
});

describe("SyncSection", () => {
	it("renders unconfigured state without ServerEventsProvider and saves credentials", async () => {
		const calls: Array<{ url: string; method: string; body?: unknown }> = [];
		let current = makeSyncResponse();

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) : undefined;
			calls.push({ url, method, body });
			if (url === "/api/sync" && method === "GET") {
				return Response.json(current);
			}
			if (url === "/api/sync/credentials" && method === "PUT") {
				current = makeSyncResponse(
					{ auth: { provider: "google-drive", configured: true, connected: false, credentialSource: "file" } },
					{ clientId: "…1234", hasClientSecret: true, shadowedByEnv: false },
				);
				return Response.json({ ok: true, status: current.status, credentials: current.credentials });
			}
			throw new Error(`Unexpected fetch: ${method} ${url}`);
		}) as typeof fetch;

		const host = await mount(<SyncSection />);
		assert.ok(host.querySelector('[data-testid="sync-oauth-setup-note"]')?.textContent?.includes("Desktop app"));
		const connectBtn = host.querySelector<HTMLButtonElement>('[data-testid="sync-connect"]');
		assert.equal(connectBtn?.disabled, true);

		const idInput = host.querySelector<HTMLInputElement>('[data-testid="sync-client-id-input"]')!;
		const secretInput = host.querySelector<HTMLInputElement>('[data-testid="sync-client-secret-input"]')!;
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
			setter.call(idInput, "my-client-id");
			idInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			setter.call(secretInput, "my-secret");
			secretInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});

		await click(host.querySelector('[data-testid="sync-save-credentials"]'));
		const putCall = calls.find((c) => c.url === "/api/sync/credentials" && c.method === "PUT");
		assert.deepEqual(putCall?.body, {
			provider: "google-drive",
			clientId: "my-client-id",
			clientSecret: "my-secret",
		});
		assert.equal(host.querySelector<HTMLButtonElement>('[data-testid="sync-connect"]')?.disabled, false);
	});

	it("shows fallback authorize link and cancel button while awaiting OAuth", async () => {
		const calls: Array<{ url: string; method: string; body?: unknown }> = [];
		const opened: Array<[string, string | undefined, string | undefined]> = [];
		dom.window.open = ((url?: string | URL, target?: string, features?: string) => {
			opened.push([String(url), target, features]);
			return null;
		}) as typeof window.open;

		const configured = makeSyncResponse(
			{ auth: { provider: "google-drive", configured: true, connected: false, credentialSource: "file" } },
			{ clientId: "…1234", hasClientSecret: true },
		);

		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) : undefined;
			calls.push({ url, method, body });
			if (url === "/api/sync" && method === "GET") return Response.json(configured);
			if (url === "/api/sync/oauth/start" && method === "POST") {
				return Response.json({ authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=abc", attemptId: "att-1" });
			}
			if (url === "/api/sync/oauth/cancel" && method === "POST") {
				return Response.json({ ok: true });
			}
			throw new Error(`Unexpected fetch: ${method} ${url}`);
		}) as typeof fetch;

		const host = await mount(<SyncSection />);
		await click(host.querySelector('[data-testid="sync-connect"]'));

		assert.deepEqual(opened, [["https://accounts.google.com/o/oauth2/v2/auth?state=abc", "_blank", "noopener,noreferrer"]]);
		const link = host.querySelector<HTMLAnchorElement>('[data-testid="sync-oauth-fallback-link"]');
		assert.equal(link?.getAttribute("href"), "https://accounts.google.com/o/oauth2/v2/auth?state=abc");
		assert.ok(host.querySelector('[data-testid="sync-oauth-cancel"]'));

		await click(host.querySelector('[data-testid="sync-oauth-cancel"]'));
		const cancelCall = calls.find((c) => c.url === "/api/sync/oauth/cancel");
		assert.deepEqual(cancelCall?.body, { provider: "google-drive", attemptId: "att-1" });
		assert.equal(host.querySelector('[data-testid="sync-oauth-fallback-link"]'), null);
	});

	it("renders connected account, manual actions, auto-sync toggle, and refreshes on sync-changed SSE", async () => {
		const calls: Array<{ url: string; method: string; body?: unknown }> = [];
		const listeners = new Map<string, (data: string) => void>();
		const connect = (): NotifySource => ({
			close() {},
			onOpen() {},
			onEvent(name, cb) {
				listeners.set(name, cb);
			},
		});

		let getCount = 0;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) : undefined;
			calls.push({ url, method, body });
			if (url === "/api/sync" && method === "GET") {
				getCount++;
				return Response.json(
					makeSyncResponse(
						{
							enabled: true,
							autoSync: true,
							phase: "idle",
							lastSyncedAt: getCount === 1 ? "2026-12-01T08:00:00.000Z" : "2026-12-01T09:00:00.000Z",
							pendingChanges: getCount === 1 ? 2 : 0,
							auth: {
								provider: "google-drive",
								configured: true,
								connected: true,
								credentialSource: "file",
								accountEmail: "learner@example.com",
							},
						},
						{ clientId: "…1234", hasClientSecret: true, shadowedByEnv: true },
					),
				);
			}
			if (url === "/api/settings/sync" && method === "PUT") {
				return Response.json({ ok: true, settings: { version: 1, sync: body } });
			}
			if (url === "/api/sync/now" && method === "POST") {
				return Response.json({
					ok: true,
					status: makeSyncResponse({
						enabled: true,
						autoSync: true,
						phase: "idle",
						pendingChanges: 0,
						auth: {
							provider: "google-drive",
							configured: true,
							connected: true,
							credentialSource: "file",
							accountEmail: "learner@example.com",
						},
					}).status,
				});
			}
			throw new Error(`Unexpected fetch: ${method} ${url}`);
		}) as typeof fetch;

		const host = await mount(
			<ServerEventsProvider connect={connect}>
				<SyncSection />
			</ServerEventsProvider>,
		);

		assert.ok(host.textContent?.includes("learner@example.com"));
		assert.ok(host.querySelector('[data-testid="sync-env-shadowed-notice"]'));
		assert.ok(host.querySelector('[data-testid="sync-status-details"]')?.textContent?.includes("2 files pending"));

		await click(host.querySelector('[data-testid="toggle-auto-sync-changes"]'));
		const putSync = calls.find((c) => c.url === "/api/settings/sync" && c.method === "PUT");
		assert.deepEqual(putSync?.body, { enabled: true, provider: "google-drive", autoSync: false });

		await click(host.querySelector('[data-testid="sync-backup-local"]'));
		const pushCall = calls.find((c) => c.url === "/api/sync/now");
		assert.deepEqual(pushCall?.body, { direction: "push" });

		await act(async () => {
			listeners.get("sync-changed")?.("{}");
		});
		assert.ok(host.querySelector('[data-testid="sync-status-details"]')?.textContent?.includes("0 files pending"));
	});

	it("renders needs_resolution banner, restartRequired, and pendingPluginApprovals", async () => {
		const resolvedChoices: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			const body = init?.body ? JSON.parse(String(init.body)) as { choice?: string } : undefined;
			if (url === "/api/sync" && method === "GET") {
				return Response.json(
					makeSyncResponse({
						enabled: true,
						phase: "needs_resolution",
						restartRequired: true,
						pendingPluginApprovals: [{ id: "community-cards", revision: "1.2.0" }],
						lastError: "Sync conflict requires choice",
						auth: {
							provider: "google-drive",
							configured: true,
							connected: true,
							credentialSource: "file",
							accountEmail: "learner@example.com",
						},
					}),
				);
			}
			if (url === "/api/sync/resolve" && method === "POST") {
				if (body?.choice) resolvedChoices.push(body.choice);
				return Response.json({
					ok: true,
					status: makeSyncResponse({
						enabled: true,
						phase: "idle",
						auth: {
							provider: "google-drive",
							configured: true,
							connected: true,
							credentialSource: "file",
							accountEmail: "learner@example.com",
						},
					}).status,
				});
			}
			throw new Error(`Unexpected fetch: ${method} ${url}`);
		}) as typeof fetch;

		const host = await mount(<SyncSection />);
		assert.ok(host.querySelector('[data-testid="sync-conflict-banner"]'));
		assert.ok(host.querySelector('[data-testid="sync-restart-notice"]'));
		const approvals = host.querySelector('[data-testid="sync-plugin-approvals-notice"]');
		assert.ok(approvals?.textContent?.includes("community-cards"));
		assert.ok(approvals?.textContent?.includes("review and enable them in Plugins"));
		assert.ok(host.querySelector('[data-testid="sync-last-error"]')?.textContent?.includes("Sync conflict requires choice"));

		await click(host.querySelector('[data-testid="sync-resolve-remote"]'));
		assert.deepEqual(resolvedChoices, ["use_remote"]);
		assert.equal(host.querySelector('[data-testid="sync-conflict-banner"]'), null);
	});
});
