import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { FieldListGroup } from "../components/settings/field-list.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

it("edits the list, shows the error line, and resets an edited list", async () => {
	const calls: { method: string; body?: string }[] = [];
	let edited = false;
	const fetch = (async (url: string, init?: RequestInit) => {
		if (url === "/api/graph/fields") return Response.json({
			tags: {}, untagged: 0, groupingLayers: [],
			tree: [{ name: "Formal science", children: [{ name: "Logic" }] }],
			attribution: { text: "x", source: "x", license: "CC BY-SA 4.0", revision: 42, edited },
		});
		if (url === "/api/graph/fields/list") {
			calls.push({ method: init?.method ?? "GET", body: init?.body as string | undefined });
			if (init?.method === "DELETE") { edited = false; return Response.json({ ok: true, dropped: 0 }); }
			if (calls.filter((c) => c.method === "PUT").length === 1) return Response.json({ error: "Use spaces, not tabs, to indent.", line: 2 }, { status: 400 });
			edited = true;
			return Response.json({ ok: true, dropped: 0 });
		}
		return Response.json({});
	}) as typeof globalThis.fetch;
	const f = await mountPluginChrome({ activate() {} }, <FieldListGroup />, { pathname: "/", fetch, prepareDom: (dom) => {
		Object.assign(dom.document, { oninput: null }); // React's native input path in LinkeDOM
		const proto = dom.window.HTMLTextAreaElement.prototype;
		Object.defineProperty(proto, "defaultValue", { configurable: true, get() { return this.textContent; }, set(text) { this.textContent = text; } });
		return () => { Reflect.deleteProperty(proto, "defaultValue"); };
	} });
	const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
	const textarea = () => document.querySelector<HTMLTextAreaElement>('[data-testid="field-list-editor"] textarea')!;
	const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
	try {
		await settle();
		assert.match(document.querySelector('[data-testid="graph-row-field-list"]')!.textContent!, /From Wikipedia's Outline of academic disciplines, revision 42 \(CC BY-SA 4\.0\)/);
		assert.equal(document.querySelector('[data-testid="reset-field-list"]'), null, "no reset until edited");
		await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="edit-field-list"]')!.click());
		assert.equal(textarea().value, "Formal science\n  Logic");
		await act(async () => button("Save").click());
		await settle();
		assert.equal(document.querySelector('[role="alert"]')?.textContent, "Line 2: Use spaces, not tabs, to indent.");
		await act(async () => button("Save").click());
		await settle();
		assert.equal(document.querySelector('[data-testid="field-list-editor"]'), null, "saving closes the editor");
		assert.deepEqual(JSON.parse(calls.at(-1)!.body!), { text: "Formal science\n  Logic" });
		assert.match(document.querySelector('[data-testid="graph-row-field-list"]')!.textContent!, /Edited from Wikipedia's/);
		await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="reset-field-list"]')!.click());
		await settle();
		assert.equal(calls.at(-1)!.method, "DELETE");
		assert.equal(document.querySelector('[data-testid="reset-field-list"]'), null);
	} finally { await f.close(); }
});
