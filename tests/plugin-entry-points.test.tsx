import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { hidesSidebarPlacements, isActivitiesEligible, pluginEntryPoint, type EntryPointPluginInput } from "../src/core/index.ts";
import { PluginSidebarActions } from "../components/plugin-chrome.tsx";
import { _resetGeneralSettingsForTest, _setGeneralSettingsForTest } from "../components/settings/general-settings.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const input = (over: { origin?: "core" | "community"; status?: "disabled" | "active" | "error"; locations?: string[]; id?: string } = {}): EntryPointPluginInput => ({
	info: { id: over.id ?? "p", origin: over.origin ?? "community", status: over.status ?? "active" },
	placements: (over.locations ?? ["sidebar"]).map(location => ({ location })),
});
const on = { activitiesEnabled: true, sidebarPlugins: [] as string[] };

describe("plugin entry point helpers", () => {
	it("eligibility needs community origin, active status and a sidebar placement", () => {
		assert.equal(isActivitiesEligible(input()), true);
		assert.equal(isActivitiesEligible(input({ origin: "core" })), false);
		assert.equal(isActivitiesEligible(input({ status: "error" })), false);
		assert.equal(isActivitiesEligible(input({ status: "disabled" })), false);
		assert.equal(isActivitiesEligible(input({ locations: ["graph", "top-bar"] })), false);
		assert.equal(isActivitiesEligible(input({ locations: [] })), false);
	});

	it("entry point defaults to activities and honours exceptions and the master switch", () => {
		assert.equal(pluginEntryPoint("p", on), "activities");
		assert.equal(pluginEntryPoint("p", { ...on, sidebarPlugins: ["p"] }), "sidebar");
		assert.equal(pluginEntryPoint("p", { activitiesEnabled: false, sidebarPlugins: [] }), "sidebar");
	});

	it("hides only eligible plugins whose entry point is activities", () => {
		assert.equal(hidesSidebarPlacements(input(), on), true);
		assert.equal(hidesSidebarPlacements(input(), { ...on, sidebarPlugins: ["p"] }), false);
		assert.equal(hidesSidebarPlacements(input(), { ...on, activitiesEnabled: false }), false);
		assert.equal(hidesSidebarPlacements(input({ origin: "core" }), on), false);
		assert.equal(hidesSidebarPlacements(input({ locations: ["graph"] }), on), false);
	});
});

describe("PluginSidebarActions entry point filtering", () => {
	afterEach(() => _resetGeneralSettingsForTest());
	const frontend = { activate(ctx: { registerAction(a: { id: string; name: string; run(): void }): void; placeAction(p: { id: string; actionId: string; location: "sidebar" | "graph" }): void }) {
		ctx.registerAction({ id: "run", name: "Fixture action", run() {} });
		ctx.placeAction({ id: "side", actionId: "run", location: "sidebar" });
		ctx.placeAction({ id: "graph", actionId: "run", location: "graph" });
	} };
	const buttons = (f: Awaited<ReturnType<typeof mountPluginChrome>>) => [...f.document.querySelectorAll<HTMLButtonElement>("[data-plugin-action]")].map(b => b.dataset.pluginAction);
	async function visible(general: { activities: boolean; sidebarPlugins: string[] }) {
		_setGeneralSettingsForTest({ autoUpdate: true, notes: true, ...general });
		const f = await mountPluginChrome(frontend as never, <PluginSidebarActions><button>Core</button></PluginSidebarActions>);
		try { return buttons(f); } finally { await f.close(); }
	}

	it("hides an eligible community plugin by default", async () => {
		assert.deepEqual(await visible({ activities: true, sidebarPlugins: [] }), []);
	});
	it("shows it when the id is in sidebarPlugins", async () => {
		assert.deepEqual(await visible({ activities: true, sidebarPlugins: ["fixture"] }), ["fixture/side"]);
	});
	it("shows it when Activities is disabled", async () => {
		assert.deepEqual(await visible({ activities: false, sidebarPlugins: [] }), ["fixture/side"]);
	});
});
