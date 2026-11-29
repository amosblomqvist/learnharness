import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { GraphScreen } from "../components/graph-screen.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const prop = (id: string, statement: string) => ({ id, name: id, statement, aliases: [], createdAt: "", provenance: [] });
const snapshot = (n: number) => ({
	nodes: [], edges: [], logicalEdges: [], impLinks: [], clusters: [],
	propositions: Array.from({ length: n }, (_, i) => prop(`c${i}`, `Claim number ${i}`)),
	chains: n > 1 ? [{ id: "x1", premises: ["c0"], conclusion: "c1", provenance: [], createdAt: "" }] : [],
	sessions: { s1: "Lesson one" }, fileSources: {},
	nodeSessions: Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, ["s1"]])),
});

async function mountGraph(n: number) {
	const fetch = (async (url: string) => {
		if (url === "/api/graph") return Response.json(snapshot(n));
		if (url === "/api/graph/status") return Response.json({ runs: [] });
		// No fields yet (an older server or a failed read): group by lesson.
		if (url === "/api/graph/fields") return Response.json({ error: "unavailable" }, { status: 503 });
		if (url === "/api/models") return Response.json({ models: [], slots: {}, providers: [] });
		return Response.json({});
	}) as typeof globalThis.fetch;
	const f = await mountPluginChrome({ activate() {} }, <SettingsDialogProvider><GraphScreen /></SettingsDialogProvider>, { pathname: "/graph", fetch });
	await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
	return f;
}

const key = async (init: { key: string }) => {
	await act(async () => {
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "key", { value: init.key });
		document.body.dispatchEvent(event);
	});
};

it("an empty graph shows one quiet line and no canvas", async () => {
	const f = await mountGraph(0);
	try {
		assert.equal(document.querySelector('[data-testid="graph-empty"]')?.textContent, "Nothing here yet. Claims appear as you learn.");
		assert.equal(document.querySelector('[data-testid="graph-stage"]'), null);
		assert.equal(document.querySelector('[data-testid="group-panel"]'), null);
		assert.equal(document.querySelector('[data-testid="graph-breadcrumb"]')?.textContent, "Knowledge graph");
	} finally { await f.close(); }
});

it("the panel toggles from its button and ⌘⇧F, and Esc closes the claim before the group", async () => {
	const f = await mountGraph(3);
	try {
		assert.ok(document.querySelector('[data-testid="graph-stage"]'));
		assert.ok(document.querySelector('[data-testid="group-panel"]'));
		assert.match(document.querySelector("footer")!.textContent!, /3 claims.*1 link/);
		const toggle = document.querySelector<HTMLButtonElement>('button[aria-label="Fields panel"]')!;
		await act(async () => toggle.click());
		assert.equal(document.querySelector('[data-testid="group-panel"]'), null);
		await act(async () => { window.dispatchEvent(new window.CustomEvent("lh:kbd-toggle-fields-panel")); });
		assert.ok(document.querySelector('[data-testid="group-panel"]'));

		await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="group-row-Lesson one"]')!.click());
		assert.equal(document.querySelector('[data-testid="group-title"]')?.textContent, "Lesson one");
		assert.match(document.querySelector('[data-testid="graph-breadcrumb"]')!.textContent!, /Knowledge graph\/Lesson one/);
		const claimButton = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="group-panel"] button')].find((b) => b.textContent === "Claim number 0")!;
		await act(async () => claimButton.click());
		assert.ok(document.querySelector('[data-testid="claim-panel"]'));

		await key({ key: "Escape" });
		assert.equal(document.querySelector('[data-testid="claim-panel"]'), null, "first Esc closes the claim");
		assert.ok(document.querySelector('[data-testid="group-title"]'), "the group stays");
		await key({ key: "Escape" });
		assert.equal(document.querySelector('[data-testid="group-title"]'), null, "second Esc clears the group");
	} finally { await f.close(); }
});
