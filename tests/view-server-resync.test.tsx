import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { GraphView } from "../components/graph-view.tsx";
import { GraphCanvasRenderer, type CanvasData } from "../components/graph-canvas.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { MinimalHome } from "../components/minimal-home.tsx";
import { PluginsProvider, createPluginWindowOwner } from "../components/plugins.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider, useSettingsDialog } from "../components/settings/settings-dialog.tsx";
import { BUILTIN_THEMES, DEFAULT_RENDER_SETTINGS, resolveTheme, type GraphSnapshot, type LhMessage, type Theme } from "../src/core/index.ts";
type RenderSettings = typeof DEFAULT_RENDER_SETTINGS;
import { installModalDom } from "./modal-dom.ts";

const makeNode = (id: string) => ({ id, name: id, statement: id, aliases: [], createdAt: "now", provenance: [] });

function controllableSource() {
	let openHandler: (() => void) | undefined;
	const connect = (): NotifySource => ({
		close() {},
		onOpen(cb) { openHandler = cb; },
		onEvent() {},
	});
	const fire = () => {
		assert.ok(openHandler, "ServerEventsProvider must register onOpen");
		openHandler!();
	};
	return {
		connect,
		fire,
		async resync() {
			await act(async () => {
				fire();
				await new Promise((resolve) => setTimeout(resolve, 10));
			});
		},
	};
}

function installTestDom(pathname = "/") {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const globals = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
		SVGElement: dom.window.SVGElement,
		Node: dom.window.Node,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		MutationObserver: dom.window.MutationObserver,
		CustomEvent: dom.window.CustomEvent,
		Path2D: class {},
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restoreModal = installModalDom(dom);
	const values = new Map<string, string>();
	Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture${pathname}`) });
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value),
			removeItem: (key: string) => values.delete(key),
		},
	});
	const savedGetAnimations = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, "getAnimations");
	Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
	return {
		dom,
		restore() {
			if (savedGetAnimations) Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", savedGetAnimations);
			else Reflect.deleteProperty(dom.window.HTMLElement.prototype, "getAnimations");
			restoreModal();
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

it("MinimalHome refetches graph, costs, and chats on server resync and survives non-2xx error JSON", async (t) => {
	const { dom, restore } = installTestDom("/");
	const source = controllableSource();
	let snapshot: GraphSnapshot = {
		nodes: [makeNode("p1")], propositions: [makeNode("p1")], chains: [], edges: [], logicalEdges: [],
		impLinks: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [], positions: {},
	};
	let chats = [{ id: "c1", kind: "teach", title: "One" }];
	let costsFetches = 0;
	let failReads = false;
	t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
		const url = String(input);
		if (failReads) return Response.json({ error: "transient" }, { status: 503 });
		if (url === "/api/graph") return Response.json(snapshot);
		if (url === "/api/graph/costs") { costsFetches++; return Response.json({ runs: [], totals: {} }); }
		if (url === "/api/chats") return Response.json({ chats });
		throw new Error(`Unexpected fetch: ${url}`);
	});
	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<ServerEventsProvider connect={source.connect}>
						<MinimalHome />
					</ServerEventsProvider>
				</InteractionLayersProvider>,
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		const summary = () => dom.document.querySelector('[data-testid="knowledge-summary"]')?.textContent ?? "";
		assert.ok(summary().includes("1 proposition"));
		assert.ok(summary().includes("1 teaching session"));
		const costsBefore = costsFetches;

		snapshot = { ...snapshot, nodes: [makeNode("p1"), makeNode("p2"), makeNode("p3")], propositions: [makeNode("p1"), makeNode("p2"), makeNode("p3")] };
		chats = [{ id: "c1", kind: "teach", title: "One" }, { id: "c2", kind: "teach", title: "Two" }];
		await source.resync();
		assert.ok(summary().includes("3 propositions"), `expected refreshed propositions, got: ${summary()}`);
		assert.ok(summary().includes("2 teaching sessions"), `expected refreshed sessions, got: ${summary()}`);
		assert.ok(costsFetches > costsBefore, "MinimalHome must refetch costs on resync");

		// A transient 503 JSON error payload during reconnect must keep the last good counts.
		failReads = true;
		await source.resync();
		assert.ok(summary().includes("3 propositions"));
		assert.ok(summary().includes("2 teaching sessions"));
	} finally {
		await act(async () => root.unmount());
		t.mock.restoreAll();
		restore();
	}
});

it("AppearanceProvider reloads settings and themes on resync without rolling back a newer local save", async (t) => {
	const { dom, restore } = installTestDom("/");
	const source = controllableSource();
	const defaultTheme = resolveTheme(undefined);
	const customTheme: Theme = {
		...defaultTheme,
		id: "synced-custom",
		name: "Synced Custom",
		builtin: false,
	};
	let settingsBody: { settings: { version: 1; appearance?: { proseFontSize?: number; theme?: string } } | null } = {
		settings: { version: 1, appearance: { proseFontSize: 20, theme: "synced-custom" } },
	};
	let themesList: Theme[] = [...BUILTIN_THEMES, customTheme];
	let settingsFetch: (() => Promise<Response>) | null = null;
	t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
		const url = String(input);
		if (url === "/api/themes") return Response.json({ themes: themesList });
		if (url === "/api/settings") {
			if (settingsFetch) return settingsFetch();
			return Response.json(settingsBody);
		}
		throw new Error(`Unexpected fetch: ${url}`);
	});
	let latest!: ReturnType<typeof useAppearance>;
	function Probe() {
		latest = useAppearance();
		return <div data-testid="probe">{latest.appearance.proseFontSize}:{latest.activeTheme.id}</div>;
	}
	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		await act(async () => {
			root.render(
				<ServerEventsProvider connect={source.connect}>
					<AppearanceProvider initialAppearance={{ proseFontSize: 16 }} initialTheme={defaultTheme}>
						<Probe />
					</AppearanceProvider>
				</ServerEventsProvider>,
			);
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		assert.equal(latest.appearance.proseFontSize, 16);
		assert.equal(latest.activeTheme.id, defaultTheme.id);

		await source.resync();
		assert.equal(latest.appearance.proseFontSize, 20);
		assert.equal(latest.activeTheme.id, "synced-custom");
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-prose-size"), "20px");

		// A local appearance change while a resync GET is in flight cannot be rolled back.
		let resolveSlow!: (res: Response) => void;
		settingsFetch = () => new Promise<Response>((resolve) => { resolveSlow = resolve; });
		await act(async () => {
			source.fire();
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
		await act(async () => {
			latest.onAppearanceChange({ proseFontSize: 22, theme: defaultTheme.id });
		});
		await act(async () => {
			resolveSlow(Response.json({ settings: { version: 1, appearance: { proseFontSize: 14 } } }));
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		assert.equal(latest.appearance.proseFontSize, 22);
		assert.equal(dom.document.documentElement.style.getPropertyValue("--lh-prose-size"), "22px");

		// Out-of-order concurrent resync GETs: slower older GET cannot overwrite faster newer GET.
		let resolveOlder!: (res: Response) => void;
		let readCount = 0;
		settingsFetch = () => {
			readCount++;
			if (readCount === 1) return new Promise<Response>((resolve) => { resolveOlder = resolve; });
			return Promise.resolve(Response.json({ settings: { version: 1, appearance: { proseFontSize: 18 } } }));
		};
		await act(async () => {
			source.fire();
			source.fire();
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		assert.equal(latest.appearance.proseFontSize, 18);
		await act(async () => {
			resolveOlder(Response.json({ settings: { version: 1, appearance: { proseFontSize: 13 } } }));
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		assert.equal(latest.appearance.proseFontSize, 18);
	} finally {
		await act(async () => root.unmount());
		t.mock.restoreAll();
		restore();
	}
});

it("Settings dialog reloads on resync, keeps loaded state on resync error, and does not roll back newer saves", async (t) => {
	const { dom, restore } = installTestDom("/");
	const source = controllableSource();
	let graphEnabled = true;
	let failNextRead = false;
	let slowRead: (() => Promise<Response>) | null = null;
	t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/settings") {
			if (slowRead) return slowRead();
			if (failNextRead) { failNextRead = false; return new Response("fail", { status: 500 }); }
			return Response.json({ settings: { version: 1, graph: { enabled: graphEnabled } } });
		}
		if (url === "/api/settings/graph" && init?.method === "PUT") {
			const body = JSON.parse(String(init.body)) as { enabled?: boolean };
			if (typeof body.enabled === "boolean") graphEnabled = body.enabled;
			return Response.json({ settings: { version: 1, graph: { enabled: graphEnabled } } });
		}
		return Response.json({});
	});
	let openDialog!: (section?: string) => void;
	function Opener() {
		openDialog = useSettingsDialog().open;
		return null;
	}
	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		await act(async () => {
			root.render(
				<ServerEventsProvider connect={source.connect}>
					<InteractionLayersProvider>
						<SettingsDialogProvider>
							<Opener />
						</SettingsDialogProvider>
					</InteractionLayersProvider>
				</ServerEventsProvider>,
			);
		});
		await act(async () => {
			openDialog("graph");
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		const toggle = () => dom.document.querySelector<HTMLButtonElement>('[data-testid="section-graph"] button[role="switch"]')!;
		assert.equal(toggle().getAttribute("aria-checked"), "true");

		// Sync changes graph.enabled to false on disk; resync refreshes open Settings dialog.
		graphEnabled = false;
		await source.resync();
		assert.equal(toggle().getAttribute("aria-checked"), "false");

		// A failed resync keeps the currently loaded Settings instead of blanking to an error.
		failNextRead = true;
		await source.resync();
		assert.ok(dom.document.querySelector('[data-testid="section-graph"]'));
		assert.equal(toggle().getAttribute("aria-checked"), "false");

		// A local save while a resync GET is in flight cannot be rolled back by the stale GET.
		let resolveSlow!: (res: Response) => void;
		slowRead = () => new Promise<Response>((resolve) => { resolveSlow = resolve; });
		await act(async () => {
			source.fire();
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
		await act(async () => {
			toggle().click();
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		assert.equal(toggle().getAttribute("aria-checked"), "true");
		await act(async () => {
			resolveSlow(Response.json({ settings: { version: 1, graph: { enabled: false } } }));
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		assert.equal(toggle().getAttribute("aria-checked"), "true");

		// A resync firing during an in-flight initial GET (whose follow-up resync fails) must not strand the dialog on "Loading settings…".
		slowRead = null;
		await act(async () => {
			dom.document.querySelector<HTMLButtonElement>('[data-testid="settings-close"]')!.click();
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		let resolveInitial!: (res: Response) => void;
		let readStage = 0;
		slowRead = () => {
			readStage++;
			if (readStage === 1) return new Promise<Response>((resolve) => { resolveInitial = resolve; });
			return Promise.resolve(new Response("fail", { status: 500 }));
		};
		await act(async () => {
			openDialog("graph");
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
		assert.match(dom.document.body.textContent ?? "", /Loading settings/);
		await act(async () => {
			source.fire();
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
		await act(async () => {
			resolveInitial(Response.json({ settings: { version: 1, graph: { enabled: false } } }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(readStage, 2);
		assert.ok(dom.document.querySelector('[data-testid="section-graph"]'));
		assert.equal(toggle().getAttribute("aria-checked"), "false");
	} finally {
		await act(async () => root.unmount());
		t.mock.restoreAll();
		restore();
	}
});

it("GraphView reloads snapshot, costs, and render-settings on resync even after a settled user edit", async (t) => {
	const { dom, restore } = installTestDom("/");
	const source = controllableSource();
	const computedStyle = globalThis.getComputedStyle;
	t.mock.method(globalThis, "getComputedStyle", (element: Element) => ({ ...computedStyle(element), getPropertyValue: () => "" }));
	t.mock.method(dom.window.HTMLCanvasElement.prototype, "getContext", () => ({ setTransform() {} }));
	t.mock.method(GraphCanvasRenderer.prototype as unknown as { draw(): void }, "draw", () => {});
	let lastCanvasData: CanvasData | undefined;
	const origSetData = GraphCanvasRenderer.prototype.setData;
	t.mock.method(GraphCanvasRenderer.prototype, "setData", function (this: GraphCanvasRenderer, next: CanvasData) {
		lastCanvasData = next;
		origSetData.call(this, next);
	});
	t.mock.method(globalThis, "requestAnimationFrame", () => 1);
	t.mock.method(globalThis, "cancelAnimationFrame", () => {});

	let snapshot: GraphSnapshot = {
		nodes: [makeNode("a")], propositions: [makeNode("a")], chains: [], edges: [], logicalEdges: [],
		impLinks: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [], positions: { a: { x: 0, y: 0 } },
	};
	let renderSettings: RenderSettings = { ...DEFAULT_RENDER_SETTINGS, physics: { ...DEFAULT_RENDER_SETTINGS.physics, depthMode: "off" } };
	let costsFetches = 0;
	let renderSettingsPuts = 0;
	t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/graph") return Response.json(snapshot);
		if (url === "/api/graph/render-settings") {
			if (init?.method === "PUT") {
				renderSettingsPuts++;
				renderSettings = JSON.parse(String(init.body));
				return Response.json({});
			}
			return Response.json(renderSettings);
		}
		if (url === "/api/graph/positions") return Response.json({});
		if (url === "/api/graph/status") return Response.json({ runs: [] });
		if (url === "/api/graph/costs") { costsFetches++; return Response.json({ runs: [] }); }
		if (url === "/api/graph/sources") return Response.json({ sources: [], organization: { version: 1, folders: [], placements: {} } });
		throw new Error(`Unexpected fetch: ${url}`);
	});

	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		await act(async () => {
			root.render(
				<InteractionLayersProvider>
					<ServerEventsProvider connect={source.connect}>
						<GraphView />
					</ServerEventsProvider>
				</InteractionLayersProvider>,
			);
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		assert.deepEqual(lastCanvasData?.nodes.map((n) => n.id), ["a"]);
		const costsBefore = costsFetches;

		// User edits depthMode to radial and waits for the 400ms debounced PUT to settle.
		const gear = dom.document.querySelector(".lucide-settings")!.closest("button")!;
		await act(async () => { gear.click(); });
		const depth = dom.document.querySelector<HTMLButtonElement>('button[aria-label="Depth anchor"]')!;
		await act(async () => { depth.click(); });
		const menu = dom.document.getElementById(depth.getAttribute("aria-controls")!)!;
		const radial = menu.querySelector<HTMLButtonElement>('[role="menuitemradio"][value="radial"]')!;
		await act(async () => {
			radial.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
			radial.click();
		});
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 460)); });
		assert.equal(renderSettingsPuts, 1);
		assert.ok(depth.textContent?.includes("Radial"));

		// External sync updates graph, costs, and render-settings (depthMode: "vertical").
		snapshot = {
			...snapshot,
			nodes: [makeNode("a"), makeNode("b")],
			propositions: [makeNode("a"), makeNode("b")],
			positions: { a: { x: 0, y: 0 }, b: { x: 10, y: 10 } },
		};
		renderSettings = { ...DEFAULT_RENDER_SETTINGS, physics: { ...DEFAULT_RENDER_SETTINGS.physics, depthMode: "vertical" } };

		await source.resync();
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 460)); });
		assert.deepEqual(lastCanvasData?.nodes.map((n) => n.id), ["a", "b"], "GraphView must refetch snapshot on resync");
		assert.ok(costsFetches > costsBefore, "GraphView must refetch costs on resync");
		assert.ok(depth.textContent?.includes("Vertical"), `GraphView must reload render-settings after settled user edit, got: ${depth.textContent}`);
		assert.equal(renderSettingsPuts, 1, "reloaded server render-settings must not echo a redundant PUT");
	} finally {
		await act(async () => root.unmount());
		t.mock.restoreAll();
		restore();
	}
});

it("Chat performs a read-only resync of messages and title without calling continueIfOwed or dropping unsent drafts", async (t) => {
	const { dom, restore } = installTestDom("/chat/c1");
	const source = controllableSource();
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const initialMessages: LhMessage[] = [
		{ id: "u1", role: "user", content: [{ type: "text", text: "Hello" }], timestamp: 1 },
		{
			id: "a1", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 2,
			stopReason: "stop", usage,
			content: [{ type: "text", text: "Initial reply" }],
		},
	];
	// Synced record ends on an unconsumed toolResult (which would trigger continueIfOwed
	// under syncFromServer) plus a renamed title.
	const syncedMessages: LhMessage[] = [
		...initialMessages,
		{
			id: "a2", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 3,
			stopReason: "toolUse", usage,
			content: [
				{ type: "text", text: "Synced reply text" },
				{ type: "toolCall", id: "call-1", name: "lookup", arguments: {} },
			],
		},
		{ id: "tr1", role: "toolResult", toolCallId: "call-1", toolName: "lookup", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 4 },
	];
	let serverMessages = initialMessages;
	let serverTitle = "Original title";
	let chatPosts = 0;

	const owner = createPluginWindowOwner({
		fetch: async () => Response.json({ plugins: [], directory: "/in-memory" }),
		importModule: async () => ({ activate: () => () => {} }),
		pathname: () => "/chat/c1",
		navigate() {},
	});
	(dom.window as unknown as { __lhPluginWindow: unknown }).__lhPluginWindow = owner;
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };

	t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/chat" && init?.method === "POST") {
			chatPosts++;
			return new Response("", { status: 200 });
		}
		if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
		if (url === "/api/settings") return Response.json({});
		if (url === "/api/chats/c1") return Response.json({ id: "c1", title: serverTitle, messages: serverMessages });
		if (url === "/api/chats/c1/side-chats") return Response.json({ threads: [] });
		if (url === "/api/jobs?chatId=c1") return Response.json({ jobs: [], turnInFlight: false });
		return Response.json({});
	});

	const root = createRoot(dom.document.querySelector("#root")!);
	try {
		const tree: ReactNode = (
			<AppRouterContext.Provider value={router as never}>
				<PathnameContext.Provider value="/chat/c1">
					<InteractionLayersProvider>
						<ServerEventsProvider connect={source.connect}>
							<PluginsProvider>
								<Chat chatId="c1" title="Original title" initialMessages={initialMessages} />
							</PluginsProvider>
						</ServerEventsProvider>
					</InteractionLayersProvider>
				</PathnameContext.Provider>
			</AppRouterContext.Provider>
		);
		await act(async () => {
			root.render(tree);
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		const composer = dom.document.querySelector<HTMLElement>("[data-file-path-input]")!;
		assert.ok(composer, "composer editor should be mounted");
		await act(async () => {
			composer.textContent = "Unsent local draft";
			composer.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		assert.ok(dom.document.body.textContent?.includes("Original title"));

		serverMessages = syncedMessages;
		serverTitle = "Synced title";
		await source.resync();

		assert.ok(dom.document.body.textContent?.includes("Synced reply text"), "Chat must adopt synced messages on resync");
		assert.ok(dom.document.body.textContent?.includes("Synced title"), "Chat must update titleText on resync");
		assert.equal(composer.textContent, "Unsent local draft", "Chat resync must preserve unsent composer draft");
		assert.equal(chatPosts, 0, "Chat resync must be read-only and never invoke continueIfOwed");

		// An external/sidebar rename event (lh:chat-renamed) while a resync GET is in flight cannot be rolled back.
		let resolveStaleChat!: (res: Response) => void;
		const origFetch = globalThis.fetch;
		t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
			if (String(input) === "/api/chats/c1") {
				return new Promise<Response>((resolve) => { resolveStaleChat = resolve; });
			}
			return origFetch(input, init);
		});
		await act(async () => {
			source.fire();
			await new Promise((resolve) => setTimeout(resolve, 5));
		});
		await act(async () => {
			dom.window.dispatchEvent(new dom.window.CustomEvent("lh:chat-renamed", { detail: { id: "c1", title: "Local renamed title" } }));
		});
		assert.ok(dom.document.body.textContent?.includes("Local renamed title"));
		await act(async () => {
			resolveStaleChat(Response.json({ id: "c1", title: "Stale pre-rename title", messages: syncedMessages }));
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		assert.ok(dom.document.body.textContent?.includes("Local renamed title"), "stale resync GET must not roll back newer rename");
	} finally {
		await act(async () => root.unmount());
		t.mock.restoreAll();
		restore();
	}
});
