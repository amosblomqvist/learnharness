import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act, useContext } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { Home } from "../components/home.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

(globalThis as Record<string, unknown>).React = React;
const offer = {
	policy: "fixture", lessons: [{ chatId: "lesson", title: "RC filters" }],
	ideas: [{ id: "n", name: "Bandwidth", statement: "Attenuation increases above cutoff." }], problems: 1,
};
const pick = { id: "p", name: "Graph pick", statement: "An explicitly chosen idea.", state: "new", aliases: [], createdAt: "2026-09-20", provenance: [{ chatId: "picked", messageId: "m" }] };
const graph = { nodes: [], propositions: [pick], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: { picked: "Picked lesson" }, fileSources: {}, nodeSessions: {}, clusters: [] };
const ok = () => new Response(null, { status: 204 });
async function home(save = async () => ok()) {
	const posted: string[] = [], navigated: string[] = [], created: string[] = [];
	let enabled = true;
	const storage = new Map<string, string>();
	const memory = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) };
	function Page() {
		const router = useContext(AppRouterContext)!;
		return <AppRouterContext.Provider value={{ ...router, push(href) { navigated.push(href); } }}><Home initialConfigured rendering={false} /></AppRouterContext.Provider>;
	}
	const fixture = await mountPluginChrome({ activate() {} }, <Page />, {
		pathname: "/",
		prepareDom(dom) {
			Object.defineProperty(dom.window, "localStorage", { configurable: true, value: memory });
			const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
			Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: memory });
			return () => { if (old) Object.defineProperty(globalThis, "sessionStorage", old); else Reflect.deleteProperty(globalThis, "sessionStorage"); };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (url === "/api/refresher" && init?.method === "POST") { const { type } = JSON.parse(String(init.body)); posted.push(type); return save(); }
			if (url === "/api/refresher") return Response.json({ offer: enabled ? offer : null });
			if (url === "/api/chats" && init?.method === "POST") { created.push(JSON.parse(String(init.body)).title); return Response.json({ id: "refresher_try" }); }
			if (url === "/api/chats") return Response.json({ chats: [] });
			if (url === "/api/graph") return Response.json(graph);
			if (url === "/api/graph/sources") return Response.json({ organization: { version: 1, folders: [], placements: {} }, sources: [{ id: "picked", kind: "chat", label: "Picked lesson", createdAt: "2026-09-20" }] });
			if (url === "/api/graph/costs") return Response.json({ runs: [] });
			if (url === "/api/settings") return Response.json({ general: { refreshers: enabled } });
			return new Response(null, { status: 404 });
		},
	});
	const row = (key = "offer") => fixture.document.querySelector<HTMLElement>('[data-testid="refresher-' + key + '"]');
	assert.ok(row(), "eligible Home shows a refresher");
	return { ...fixture, row, posted, navigated, created, disable: async () => { enabled = false; await act(async () => { notifySettingsSaved("general"); }); } };
}

test("an image-only Home draft keeps its thumbnail and hides the refresher until removed", async () => {
	const f = await home();
	try {
		const field = f.document.querySelector("[data-attachment-composer] [data-file-path-input]")!;
		const file = new File([Uint8Array.of(71, 73, 70)], "diagram.gif", { type: "image/gif" });
		const event = new window.Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "clipboardData", { value: { files: [file], items: [], getData: () => "" } });
		await act(async () => { field.dispatchEvent(event); });
		const remove = f.document.querySelector<HTMLElement>('[aria-label="Remove diagram.gif"]');
		assert.ok(remove, "the native PathInput actually accepted the image");
		assert.equal(field.closest("form")!.querySelector("button[type=submit]")!.hasAttribute("disabled"), false);
		assert.ok(!f.row(), "starting a different session would discard the image-only draft");
		await f.click(remove);
		assert.ok(f.row(), "removing the image restores the existing offer");
	} finally { await f.close(); }
});

test("Later, Stop and Start are mutually exclusive while a response is pending", async () => {
	let release!: (response: Response) => void;
	const pending = new Promise<Response>(resolve => { release = resolve; });
	const f = await home(() => pending);
	try {
		const later = f.row("later")!, stop = f.row("stop")!, start = f.row("start")!;
		await f.click(later); await f.click(stop); await f.click(start);
		assert.deepEqual(f.posted, ["later"]); assert.deepEqual(f.created, []);
		await act(async () => { release(ok()); });
		assert.ok(!f.row());
	} finally { release(ok()); await f.close(); }
});

test("a failed start receipt is retryable without navigating early or creating a second chat", async () => {
	let reject = true;
	const f = await home(async () => reject ? new Response(null, { status: 500 }) : ok());
	try {
		await f.click(f.row("start")!);
		assert.deepEqual(f.navigated, []); assert.ok(f.document.querySelector('[role="alert"]'));
		assert.deepEqual(f.posted, ["started"]);
		reject = false; await f.click(f.row("start")!);
		assert.equal(f.created.length, 1); assert.deepEqual(f.posted, ["started", "started"]);
		assert.deepEqual(f.navigated, ["/chat/refresher_try"]);
	} finally { await f.close(); }
});

test("turning off refreshers removes the offer on the already mounted Home", async () => {
	const f = await home();
	try { await f.disable(); assert.ok(!f.row()); assert.deepEqual(f.posted, []); }
	finally { await f.close(); }
});

test("an explicit graph-context pick is not replaced by a scheduled refresher", async () => {
	const f = await home();
	try {
		const item = (id: string) => f.document.querySelector<HTMLElement>('[data-testid="' + id + '"]')!;
		await f.click(item("home-mode-practice")); await f.click(item("practice-props-chip"));
		const cluster = item("cluster-checkbox-picked") as HTMLInputElement;
		assert.ok(cluster, "the native chain picker shows the synthetic source");
		await act(async () => { cluster.checked = true; cluster.click(); }); // Linkedom does not toggle native checkbox state.
		await f.click(item("chain-practice-done"));
		assert.match(item("practice-props-chip").textContent ?? "", /1 node selected/);
		assert.ok(!f.row(), "starting a scheduled refresher would replace the user's explicit selection");
		await f.click(item("practice-props-clear")); assert.ok(f.row());
	} finally { await f.close(); }
});
