import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ActivitiesCatalog } from "../components/activities-catalog.tsx";
import { PluginSidebarActions } from "../components/plugin-chrome.tsx";
import { ensurePluginPage } from "../components/plugin-pages-client.ts";
import { PluginViewScreen } from "../components/plugin-view.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { _resetGeneralSettingsForTest, _setGeneralSettingsForTest } from "../components/settings/general-settings.ts";
import type { PluginFrontendModule } from "../src/core/plugins.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";

interface Call { url: string; method: string; body?: unknown }

interface RecorderOptions { firstPostDelayMs?: number }

function recorder(sidebarPlugins: string[] = [], options: RecorderOptions = {}) {
	let posts = 0;
	const calls: Call[] = [];
	const fetcher = (async (input: unknown, init?: RequestInit) => {
		const url = String(input), method = init?.method ?? "GET";
		if (url === "/api/plugins") return Response.json({ plugins: [{ id: "fixture", origin: "community", enabled: true, status: "active", revision: "fixture-1", manifest: { apiVersion: 1, id: "fixture", name: "Plugin fixture", version: "1.0.0", minAppVersion: "0.4.1", main: "main.js" } }], directory: "/in-memory-plugins" });
		if (url === "/api/settings") return Response.json({ settings: { version: 1, general: { activities: true, sidebarPlugins } } });
		if (url === "/api/plugins/modes") return Response.json({ modes: [] });
		if (url.startsWith("/api/plugin-pages")) {
			calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
			if (method === "POST" && posts++ === 0 && options.firstPostDelayMs) await new Promise(resolve => setTimeout(resolve, options.firstPostDelayMs));
			return Response.json({ entry: method === "PATCH" ? null : {} });
		}
		return Response.json({});
	}) as typeof fetch;
	return { calls, fetcher };
}
const writes = (calls: Call[]) => calls.filter(call => call.method !== "GET");
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

const frontend = (run: (ctx: Parameters<PluginFrontendModule["activate"]>[0]) => void | Promise<void>): PluginFrontendModule => ({
	activate(ctx) {
		ctx.registerView({ id: "overview", name: "Overview", mount() {} });
		ctx.registerAction({ id: "open", name: "Open fixture", run: () => run(ctx) });
		ctx.placeAction({ id: "side", actionId: "open", location: "sidebar" });
	},
});

describe("plugin page entry", () => {
	afterEach(() => _resetGeneralSettingsForTest());

	const open = async (run: Parameters<typeof frontend>[0], options: RecorderOptions = {}) => {
		_setGeneralSettingsForTest({ autoUpdate: true, notes: true, activities: true, sidebarPlugins: [] } as never);
		const rec = recorder([], options);
		const f = await mountPluginChrome(frontend(run), <SettingsDialogProvider><ActivitiesCatalog modes={[]} modeRenderers={[]} plugins={[]} isLoading={false} /></SettingsDialogProvider>, { fetch: rec.fetcher });
		await settle();
		const button = f.document.querySelector<HTMLElement>('[data-testid="open-plugin-action-fixture/side"]');
		assert.ok(button, "Activities card Open button");
		await f.click(button);
		await settle();
		return { f, rec };
	};

	it("Activities Open + action calls openView ensures the entry with plugin name", async () => {
		const { f, rec } = await open(async ctx => { await Promise.resolve(); ctx.app.openView("overview"); });
		try { assert.deepEqual(writes(rec.calls), [{ url: "/api/plugin-pages", method: "POST", body: { pluginId: "fixture", viewId: "overview", title: "Plugin fixture" } }]); }
		finally { await f.close(); }
	});

	it("Activities Open whose action opens no page creates nothing", async () => {
		const { f, rec } = await open(() => {});
		try { assert.deepEqual(writes(rec.calls), []); } finally { await f.close(); }
	});

	it("sidebar button run never creates an entry", async () => {
		_setGeneralSettingsForTest({ autoUpdate: true, notes: true, activities: true, sidebarPlugins: ["fixture"] } as never);
		const rec = recorder(["fixture"]);
		const f = await mountPluginChrome(frontend(ctx => { ctx.app.openView("overview"); }), <PluginSidebarActions><span /></PluginSidebarActions>, { fetch: rec.fetcher });
		try {
			await settle();
			const button = f.document.querySelector<HTMLElement>('[data-plugin-action="fixture/side"]');
			assert.ok(button, "sidebar button");
			await f.click(button);
			await settle();
			assert.deepEqual(writes(rec.calls), []);
		} finally { await f.close(); }
	});

	const view = async (viewId: string, disabled = false) => {
		const rec = recorder();
		const screen = <SettingsDialogProvider><PluginViewScreen pluginId="fixture" viewId={viewId} /></SettingsDialogProvider>;
		const f = await mountPluginChrome(frontend(() => {}), disabled ? <span /> : screen, { fetch: rec.fetcher });
		await settle();
		if (disabled) {
			await act(async () => { f.owner.manager.reconcile([{ ...pluginInfo(), enabled: false, status: "disabled" }]); });
			await f.render(screen);
			await settle();
		}
		await f.close();
		return rec;
	};

	it("viewing a registered view of an enabled plugin patches the entry", async () => {
		assert.deepEqual(writes((await view("overview")).calls), [{ url: "/api/plugin-pages", method: "PATCH", body: { pluginId: "fixture", viewId: "overview" } }]);
	});

	it("a nonexistent view sends nothing", async () => {
		assert.deepEqual(writes((await view("garbage")).calls), []);
	});

	it("a disabled plugin sends nothing", async () => {
		assert.deepEqual(writes((await view("overview", true)).calls), []);
	});

	it("two openView calls in one run ensure in order so the last view wins", async () => {
		const { f, rec } = await open(ctx => { ctx.app.openView("overview"); ctx.app.openView("second"); }, { firstPostDelayMs: 30 });
		try {
			await new Promise(resolve => setTimeout(resolve, 100));
			assert.deepEqual(writes(rec.calls).map(call => (call.body as { viewId: string }).viewId), ["overview", "second"]);
		} finally { await f.close(); }
	});

	describe("ensurePluginPage", () => {
		const original = globalThis.fetch, warn = console.warn;
		afterEach(() => { globalThis.fetch = original; console.warn = warn; });
		const capture = (status: number) => {
			const bodies: { title: string }[] = [];
			globalThis.fetch = (async (_: unknown, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return new Response("{}", { status }); }) as typeof fetch;
			return bodies;
		};

		it("non-ok response warns and does not throw", async () => {
			const warnings: unknown[][] = [];
			console.warn = (...args: unknown[]) => { warnings.push(args); };
			capture(400);
			await ensurePluginPage("fixture", "overview", "Name");
			assert.equal(warnings.length, 1);
		});

		it("empty or over-long titles fall back to the plugin id", async () => {
			const bodies = capture(200);
			await ensurePluginPage("fixture", "overview", "   ");
			await ensurePluginPage("fixture", "overview", "x".repeat(201));
			await ensurePluginPage("fixture", "overview", " Named ");
			assert.deepEqual(bodies.map(b => b.title), ["fixture", "fixture", "Named"]);
		});
	});
});
