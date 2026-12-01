import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

import { StudyHubCatalog } from "../components/study-hub-catalog.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PLUGIN_TRUST_WARNING } from "../components/settings/plugins-section.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { installModalDom } from "./modal-dom.ts";
import type { StoreCatalogResult } from "../components/study-hub-store.tsx";
import type { PluginModeMetadata, WorkspaceId } from "../src/core";

function withDom(testFn: (dom: ReturnType<typeof parseHTML>) => Promise<void> | void) {
	return async () => {
		const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
		if (!(dom.window as unknown as Record<string, unknown>).requestIdleCallback) {
			(dom.window as unknown as Record<string, unknown>).requestIdleCallback = (cb: () => void) => setTimeout(cb, 1);
			(dom.window as unknown as Record<string, unknown>).cancelIdleCallback = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
		}

		const originalWindow = (globalThis as Record<string, unknown>).window;
		const originalSelf = (globalThis as Record<string, unknown>).self;
		const originalDocument = (globalThis as Record<string, unknown>).document;
		const originalHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
		const originalElement = (globalThis as Record<string, unknown>).Element;
		const originalNode = (globalThis as Record<string, unknown>).Node;
		const originalCustomEvent = (globalThis as Record<string, unknown>).CustomEvent;
		const originalFetch = globalThis.fetch;
		const originalAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

		Object.assign(globalThis, {
			window: dom.window,
			self: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Node: dom.window.Node,
			CustomEvent: dom.window.CustomEvent,
			IS_REACT_ACT_ENVIRONMENT: true,
		});

		try {
			await testFn(dom);
		} finally {
			(globalThis as Record<string, unknown>).window = originalWindow;
			(globalThis as Record<string, unknown>).self = originalSelf;
			(globalThis as Record<string, unknown>).document = originalDocument;
			(globalThis as Record<string, unknown>).HTMLElement = originalHTMLElement;
			(globalThis as Record<string, unknown>).Element = originalElement;
			(globalThis as Record<string, unknown>).Node = originalNode;
			(globalThis as Record<string, unknown>).CustomEvent = originalCustomEvent;
			globalThis.fetch = originalFetch;
			(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = originalAct;
		}
	};
}

function makeStoreCatalog(overrides?: Partial<StoreCatalogResult>): StoreCatalogResult {
	return {
		repositories: [
			{
				id: "repo-1",
				url: "https://github.com/example/plugins",
				label: "Community Repo",
				plugins: [],
			},
		],
		plugins: [
			{
				id: "flashcards-pro",
				name: "Flashcards Pro",
				version: "1.2.0",
				minAppVersion: "0.7.0",
				description: "Spaced repetition flashcards",
				path: "plugins/flashcards-pro",
				image: "assets/banner.png",
				sourceId: "repo-1",
				sourceUrl: "https://github.com/example/plugins",
				sourceLabel: "Community Repo",
				compatible: true,
				installable: true,
				isCoreConflict: false,
				installedVersion: null,
				installedEnabled: false,
				installedSourceUrl: null,
				updateAvailable: false,
				restartRequired: false,
				modes: [
					{
						id: "spaced-review",
						name: "Spaced Review",
						description: "Active recall study session",
						category: "Memory",
						icon: "Brain",
						difficulty: "beginner",
						activityType: "practice",
						tags: ["srs"],
					},
				],
			},
		],
		...overrides,
	};
}

function Providers({ children }: { children: React.ReactNode }) {
	return (
		<InteractionLayersProvider>
			<SettingsDialogProvider>{children}</SettingsDialogProvider>
		</InteractionLayersProvider>
	);
}

describe("Study Hub Store UI", () => {
	it("1. Local tab is default and does not fetch /api/plugins/store", withDom(async (dom) => {
		const fetchCalls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			fetchCalls.push(String(input));
			return new Response(JSON.stringify(makeStoreCatalog()), { status: 200 });
		}) as typeof fetch;

		const localModes: PluginModeMetadata[] = [
			{
				id: "local-mode",
				pluginId: "local-plugin",
				name: "Local Mode",
				description: "Local description",
				category: "General",
			},
		];

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog
						modes={localModes}
						modeRenderers={[{ pluginId: "local-plugin", modeId: "local-mode" }]}
						plugins={[{ info: { id: "local-plugin", enabled: true }, phase: "active" }]}
						isLoading={false}
					/>
				</Providers>
			);
		});

		const localBtn = dom.document.querySelector('[data-testid="study-hub-source-local"]');
		const storeBtn = dom.document.querySelector('[data-testid="study-hub-source-store"]');
		assert.equal(localBtn?.getAttribute("aria-selected"), "true");
		assert.equal(storeBtn?.getAttribute("aria-selected"), "false");
		const storeFetchCalls = fetchCalls.filter(u => u.includes("/api/plugins/store"));
		assert.equal(storeFetchCalls.length, 0, "Should not fetch /api/plugins/store on initial Local tab");
		assert.ok(dom.document.querySelector('[data-testid="study-hub-mode-card-local-plugin:local-mode"]'));

		await act(async () => {
			root.unmount();
		});
	}));

	it("2. Switching to Store tab fetches /api/plugins/store, shows trust warning, and renders remote Study Mode cards", withDom(async (dom) => {
		const fetchCalls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			fetchCalls.push(String(input));
			return new Response(JSON.stringify(makeStoreCatalog()), { status: 200 });
		}) as typeof fetch;

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog modes={[]} modeRenderers={[]} plugins={[]} />
				</Providers>
			);
		});

		const storeBtn = dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement;
		await act(async () => {
			storeBtn.click();
		});

		const storeFetchCalls = fetchCalls.filter(u => u.includes("/api/plugins/store"));
		assert.deepEqual(storeFetchCalls, ["/api/plugins/store"]);
		const trustBanner = dom.document.querySelector('[data-testid="study-hub-store-trust-warning"]');
		assert.ok(trustBanner?.textContent?.includes(PLUGIN_TRUST_WARNING));

		const card = dom.document.querySelector('[data-testid="study-hub-store-card-repo-1:flashcards-pro:spaced-review"]');
		assert.ok(card, "Remote store card rendered with composite key");
		assert.ok(card?.textContent?.includes("Spaced Review"));
		assert.ok(card?.textContent?.includes("Flashcards Pro v1.2.0"));
		assert.ok(card?.textContent?.includes("Community Repo"));
		// Remote relative asset path must NOT be rendered as <img> before installation
		assert.equal(card?.querySelector("img"), null);

		// Saving pluginSources settings triggers re-fetch when Store was already loaded
		await act(async () => {
			notifySettingsSaved("pluginSources");
		});
		assert.equal(fetchCalls.filter(u => u.includes("/api/plugins/store")).length, 2);

		await act(async () => {
			root.unmount();
		});
	}));

	it("3. Install flow: POST /api/plugins/store/install -> reload() -> Activating... -> Launch", withDom(async (dom) => {
		const installRequests: Array<{ url: string; body: unknown }> = [];
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/plugins/store") {
				return new Response(JSON.stringify(makeStoreCatalog()), { status: 200 });
			}
			if (url === "/api/plugins/store/install") {
				installRequests.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
				return new Response(
					JSON.stringify({ ok: true, pluginId: "flashcards-pro", restartRequired: false }),
					{ status: 200 }
				);
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof fetch;

		let resolveReload!: () => void;
		const reloadPromise = new Promise<void>(resolve => {
			resolveReload = resolve;
		});

		const manager = {
			createWorkspace: async () => ({
				version: 1 as const,
				id: "ws-1" as WorkspaceId,
				pluginId: "flashcards-pro",
				modeId: "spaced-review",
				title: "Spaced Review",
				createdAt: "2026-11-26T00:00:00.000Z",
				updatedAt: "2026-11-26T00:00:00.000Z",
			}),
			reload: async () => reloadPromise,
		};

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog modes={[]} modeRenderers={[]} plugins={[]} manager={manager} />
				</Providers>
			);
		});

		await act(async () => {
			(dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement).click();
		});

		const actionBtn = dom.document.querySelector('[data-testid="store-action-repo-1:flashcards-pro:spaced-review"]') as HTMLButtonElement;
		assert.ok(actionBtn.textContent?.includes("Install"));

		await act(async () => {
			actionBtn.click();
		});

		assert.equal(installRequests.length, 1);
		assert.deepEqual(installRequests[0]?.body, {
			sourceUrl: "https://github.com/example/plugins",
			pluginId: "flashcards-pro",
		});

		// While reload() is pending, button should show Activating…
		const activatingBtn = dom.document.querySelector('[data-testid="store-action-repo-1:flashcards-pro:spaced-review"]');
		assert.ok(activatingBtn?.textContent?.includes("Activating"));

		// Now resolve reload() and simulate snapshot updating with active plugin + modeRenderer
		await act(async () => {
			resolveReload();
		});
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog
						modes={[]}
						modeRenderers={[{ pluginId: "flashcards-pro", modeId: "spaced-review" }]}
						plugins={[{ info: { id: "flashcards-pro", enabled: true }, phase: "active" }]}
						manager={manager}
					/>
				</Providers>
			);
		});

		const launchBtn = dom.document.querySelector('[data-testid="store-action-repo-1:flashcards-pro:spaced-review"]');
		assert.ok(launchBtn?.textContent?.includes("Launch"));
		assert.ok(dom.document.querySelector('[data-testid="store-badge-installed-repo-1:flashcards-pro:spaced-review"]'));

		await act(async () => {
			root.unmount();
		});
	}));

	it("4. Activation exits Activating... to an error notice if reload() settles without expected modeRenderer", withDom(async (dom) => {
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/plugins/store") {
				return new Response(JSON.stringify(makeStoreCatalog()), { status: 200 });
			}
			if (url === "/api/plugins/store/install") {
				return new Response(
					JSON.stringify({ ok: true, pluginId: "flashcards-pro", restartRequired: false }),
					{ status: 200 }
				);
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof fetch;

		const manager = {
			createWorkspace: async () => ({
				version: 1 as const,
				id: "ws-1" as WorkspaceId,
				pluginId: "flashcards-pro",
				modeId: "spaced-review",
				title: "Spaced Review",
				createdAt: "2026-11-26T00:00:00.000Z",
				updatedAt: "2026-11-26T00:00:00.000Z",
			}),
			reload: async () => {},
		};

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog
						modes={[]}
						modeRenderers={[]}
						plugins={[]}
						manager={manager}
					/>
				</Providers>
			);
		});

		await act(async () => {
			(dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement).click();
		});
		await act(async () => {
			(dom.document.querySelector('[data-testid="store-action-repo-1:flashcards-pro:spaced-review"]') as HTMLButtonElement).click();
			await new Promise(resolve => setTimeout(resolve, 10));
		});
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog
						modes={[]}
						modeRenderers={[]}
						plugins={[{ info: { id: "flashcards-pro", enabled: true }, phase: "active" }]}
						manager={manager}
					/>
				</Providers>
			);
		});

		const errorBadge = dom.document.querySelector('[data-testid="store-badge-error-repo-1:flashcards-pro:spaced-review"]');
		assert.ok(errorBadge, "Should exit Activating... and show unavailable/error notice");

		await act(async () => {
			root.unmount();
		});
	}));

	it("5. Update flow with restartRequired: true shows Restart required instead of Launch", withDom(async (dom) => {
		const basePlugin = makeStoreCatalog().plugins[0]!;
		const catalog = makeStoreCatalog({
			plugins: [
				{
					...basePlugin,
					installedVersion: "1.0.0",
					installedEnabled: true,
					updateAvailable: true,
				},
			],
		});

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/plugins/store") {
				return new Response(JSON.stringify(catalog), { status: 200 });
			}
			if (url === "/api/plugins/store/install") {
				return new Response(
					JSON.stringify({ ok: true, pluginId: "flashcards-pro", restartRequired: true }),
					{ status: 200 }
				);
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof fetch;

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog
						modes={[]}
						modeRenderers={[{ pluginId: "flashcards-pro", modeId: "spaced-review" }]}
						plugins={[{ info: { id: "flashcards-pro", enabled: true }, phase: "active" }]}
					/>
				</Providers>
			);
		});

		await act(async () => {
			(dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement).click();
		});

		const updateBtn = dom.document.querySelector('[data-testid="store-action-repo-1:flashcards-pro:spaced-review"]') as HTMLButtonElement;
		assert.ok(updateBtn.textContent?.includes("Update"));

		await act(async () => {
			updateBtn.click();
		});

		const restartBadge = dom.document.querySelector('[data-testid="store-badge-restart-repo-1:flashcards-pro:spaced-review"]');
		assert.ok(restartBadge?.textContent?.includes("Restart required"));
		const actionEl = dom.document.querySelector('[data-testid="store-action-repo-1:flashcards-pro:spaced-review"]');
		assert.ok(actionEl?.textContent?.includes("Restart required"));

		await act(async () => {
			root.unmount();
		});
	}));

	it("6. Incompatible and isCoreConflict plugins show disabled Install and status badges", withDom(async (dom) => {
		const basePlugin = makeStoreCatalog().plugins[0]!;
		const baseMode = basePlugin.modes![0]!;
		const catalog = makeStoreCatalog({
			plugins: [
				{
					...basePlugin,
					id: "core-conflict-plugin",
					name: "Core Conflict Plugin",
					isCoreConflict: true,
					modes: [{ ...baseMode, id: "m1", name: "Core Mode" }],
				},
				{
					...basePlugin,
					id: "future-plugin",
					name: "Future Plugin",
					compatible: false,
					minAppVersion: "9.9.9",
					modes: [{ ...baseMode, id: "m2", name: "Future Mode" }],
				},
			],
		});

		globalThis.fetch = (async () => new Response(JSON.stringify(catalog), { status: 200 })) as typeof fetch;

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog modes={[]} modeRenderers={[]} plugins={[]} />
				</Providers>
			);
		});

		await act(async () => {
			(dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement).click();
		});

		const coreBadge = dom.document.querySelector('[data-testid="store-badge-core-conflict-repo-1:core-conflict-plugin:m1"]');
		const coreBtn = dom.document.querySelector('[data-testid="store-action-repo-1:core-conflict-plugin:m1"]') as HTMLButtonElement;
		assert.ok(coreBadge?.textContent?.includes("Core conflict"));
		assert.equal(coreBtn.disabled, true);

		const incompatBadge = dom.document.querySelector('[data-testid="store-badge-incompatible-repo-1:future-plugin:m2"]');
		const incompatBtn = dom.document.querySelector('[data-testid="store-action-repo-1:future-plugin:m2"]') as HTMLButtonElement;
		assert.ok(incompatBadge?.textContent?.includes("Requires v9.9.9"));
		assert.equal(incompatBtn.disabled, true);

		await act(async () => {
			root.unmount();
		});
	}));

	it("7. Clicking a Store card fetches remote README lazily and opens modal", withDom(async (dom) => {
		const cleanupModalDom = installModalDom(dom);
		const fetchUrls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			fetchUrls.push(url);
			if (url.includes("readme=1")) {
				return new Response(JSON.stringify({ readme: "# Remote Mode Guide\n\nLoaded from store!" }), { status: 200 });
			}
			return new Response(JSON.stringify(makeStoreCatalog()), { status: 200 });
		}) as typeof fetch;

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<SettingsDialogProvider>
						<StudyHubCatalog modes={[]} modeRenderers={[]} plugins={[]} />
					</SettingsDialogProvider>
				</InteractionLayersProvider>
			);
		});

		await act(async () => {
			(dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement).click();
		});

		const card = dom.document.querySelector('[data-testid="study-hub-store-card-repo-1:flashcards-pro:spaced-review"]') as HTMLElement;
		await act(async () => {
			card.click();
		});

		assert.ok(
			fetchUrls.some(u => u.includes("/api/plugins/store?readme=1") && u.includes("pluginId=flashcards-pro")),
			"Should fetch remote README lazily"
		);
		const dialog = dom.document.querySelector('[data-testid="study-hub-store-readme-dialog"]');
		assert.ok(dialog?.textContent?.includes("Loaded from store!"));

		await act(async () => {
			root.unmount();
		});
		cleanupModalDom();
	}));

	it("8. Empty store repositories shows Settings -> Plugins button that opens plugins settings", withDom(async (dom) => {
		const restoreModal = installModalDom(dom);
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			if (String(input) === "/api/settings") {
				return Response.json({ settings: { version: 1 } });
			}
			return new Response(JSON.stringify({ repositories: [], plugins: [] }), { status: 200 });
		}) as typeof fetch;

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<SettingsDialogProvider>
						<StudyHubCatalog modes={[]} modeRenderers={[]} plugins={[]} />
					</SettingsDialogProvider>
				</InteractionLayersProvider>
			);
		});

		await act(async () => {
			(dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement).click();
		});

		const settingsBtn = dom.document.querySelector('[data-testid="study-hub-store-open-settings"]') as HTMLButtonElement;
		assert.ok(settingsBtn);
		await act(async () => {
			settingsBtn.click();
			await new Promise(resolve => setTimeout(resolve, 10));
		});

		const settingsDialog = dom.document.querySelector('[data-testid="settings-dialog"]');
		assert.ok(settingsDialog, "Settings dialog should open");

		await act(async () => {
			root.unmount();
			await new Promise(resolve => setTimeout(resolve, 10));
		});
		restoreModal();
	}));

	it("9. Update flow with restartRequired: false clears updateAvailable and transitions to Launch", withDom(async (dom) => {
		const basePlugin = makeStoreCatalog().plugins[0]!;
		const catalog = makeStoreCatalog({
			plugins: [
				{
					...basePlugin,
					installedVersion: "1.0.0",
					installedEnabled: true,
					installedSourceUrl: basePlugin.sourceUrl,
					updateAvailable: true,
				},
			],
		});

		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/plugins/store") {
				return new Response(JSON.stringify(catalog), { status: 200 });
			}
			if (url === "/api/plugins/store/install") {
				return new Response(
					JSON.stringify({ ok: true, pluginId: "flashcards-pro", restartRequired: false }),
					{ status: 200 }
				);
			}
			return new Response("Not Found", { status: 404 });
		}) as typeof fetch;

		const manager = {
			createWorkspace: async () => ({
				version: 1 as const,
				id: "ws-1" as WorkspaceId,
				pluginId: "flashcards-pro",
				modeId: "spaced-review",
				title: "Spaced Review",
				createdAt: "2026-11-26T00:00:00.000Z",
				updatedAt: "2026-11-26T00:00:00.000Z",
			}),
			reload: async () => {},
		};

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog
						modes={[]}
						modeRenderers={[{ pluginId: "flashcards-pro", modeId: "spaced-review" }]}
						plugins={[{ info: { id: "flashcards-pro", enabled: true }, phase: "active" }]}
						manager={manager}
					/>
				</Providers>
			);
		});

		await act(async () => {
			(dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement).click();
		});

		const updateBtn = dom.document.querySelector('[data-testid="store-action-repo-1:flashcards-pro:spaced-review"]') as HTMLButtonElement;
		assert.ok(updateBtn.textContent?.includes("Update"));

		await act(async () => {
			updateBtn.click();
			await new Promise(resolve => setTimeout(resolve, 10));
		});

		const launchBtn = dom.document.querySelector('[data-testid="store-action-repo-1:flashcards-pro:spaced-review"]');
		assert.ok(launchBtn?.textContent?.includes("Launch"), `Expected Launch button after update, got: ${launchBtn?.textContent}`);

		await act(async () => {
			root.unmount();
		});
	}));

	it("10. Store README modal requires overwrite confirmation when actionState.differentSource is true", withDom(async (dom) => {
		const cleanupModalDom = installModalDom(dom);
		const basePlugin = makeStoreCatalog().plugins[0]!;
		const catalog = makeStoreCatalog({
			plugins: [
				{
					...basePlugin,
					installedVersion: "1.0.0",
					installedEnabled: true,
					installedSourceUrl: "https://github.com/other/repo",
					updateAvailable: true,
				},
			],
		});

		const installRequests: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("readme=1")) {
				return new Response(JSON.stringify({ readme: "# Different source" }), { status: 200 });
			}
			if (url === "/api/plugins/store/install") {
				installRequests.push(url);
				return new Response(JSON.stringify({ ok: true, pluginId: "flashcards-pro", restartRequired: false }), { status: 200 });
			}
			return new Response(JSON.stringify(catalog), { status: 200 });
		}) as typeof fetch;

		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => {
			root.render(
				<Providers>
					<StudyHubCatalog modes={[]} modeRenderers={[]} plugins={[]} />
				</Providers>
			);
		});

		await act(async () => {
			(dom.document.querySelector('[data-testid="study-hub-source-store"]') as HTMLButtonElement).click();
		});

		const card = dom.document.querySelector('[data-testid="study-hub-store-card-repo-1:flashcards-pro:spaced-review"]') as HTMLElement;
		await act(async () => {
			card.click();
		});

		const modalActionBtn = dom.document.querySelector('[data-testid="study-hub-store-readme-action-button"]') as HTMLButtonElement;
		assert.ok(modalActionBtn?.textContent?.includes("Update"));

		await act(async () => {
			modalActionBtn.click();
		});

		assert.equal(installRequests.length, 0, "Should not install without overwrite confirmation");
		assert.equal(dom.document.querySelector('[data-testid="study-hub-store-readme-dialog"]'), null, "Modal should close");
		assert.ok(
			dom.document.querySelector('[data-testid="store-confirm-overwrite-repo-1:flashcards-pro:spaced-review"]'),
			"Should trigger card overwrite confirmation"
		);

		await act(async () => {
			root.unmount();
		});
		cleanupModalDom();
	}));
});
