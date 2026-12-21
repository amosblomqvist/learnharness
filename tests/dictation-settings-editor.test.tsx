import React, { act, useState } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { HostDialog } from "../components/host-dialog.tsx";
import { KeysSection } from "../components/settings/keys-section.tsx";
import { installModalDom } from "./modal-dom.ts";
import type { DictationSettings } from "../src/core/settings.ts";

test("dictation editors claim leaf Escape, retain drafts through folding and engine switches, and write only on explicit Enter/Save", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const values = { React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true, getSelection: () => ({ anchorNode: null, focusNode: null, anchorOffset: 0, focusOffset: 0 }) };
	const saved = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	const restore = installModalDom(dom);
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const originalFetch = globalThis.fetch;
	let section: DictationSettings = { engine: "custom", customBaseUrl: "http://fixture.invalid/v1", customModel: "fixture-model" };
	let keyPresent = false;
	const writes: { path: string; method: string; body: unknown }[] = [];
	globalThis.fetch = async (input, init) => {
		const path = String(input);
		const method = init?.method ?? "GET";
		if (method !== "GET") {
			const body: unknown = JSON.parse(String(init?.body));
			writes.push({ path, method, body });
			if (path === "/api/settings/dictation") {
				section = body as DictationSettings;
				return Response.json({ settings: { version: 1, dictation: section } });
			}
			if (path === "/api/stt/custom-key") { keyPresent = method === "PUT"; return Response.json({ keyPresent }); }
			assert.fail(`unexpected write ${path}`);
		}
		if (path === "/api/settings") return Response.json({ settings: { version: 1, dictation: section }, dictationEngine: section.engine ?? null });
		if (path === "/api/keys") return Response.json({ keys: [], providers: [] });
		if (path === "/api/stt/custom-key") return Response.json({ keyPresent });
		return Response.json({});
	};
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.querySelector("#root")!);
	let interactions!: InteractionLayersController;
	function Settings() {
		interactions = useInteractionLayers();
		const [open, setOpen] = useState(true);
		return <HostDialog open={open} onClose={() => { setOpen(false); return "closed"; }} aria-label="Settings"><KeysSection /></HostDialog>;
	}
	const byTest = (id: string) => {
		const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		assert.ok(element, id);
		return element;
	};
	const field = (name: string) => {
		const element = document.querySelector<HTMLInputElement>(`input[aria-label="Transcription server ${name}"]`);
		assert.ok(element, name);
		return element;
	};
	const click = async (element: HTMLElement) => { await act(async () => element.click()); };
	async function type(element: HTMLInputElement, value: string) {
		await act(async () => {
			element.focus();
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(element, value);
			element.dispatchEvent(new window.Event("input", { bubbles: true }));
		});
	}
	async function key(element: Element, key: string) {
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key });
		await act(async () => { interactions.captureKeyDown(event as KeyboardEvent); element.dispatchEvent(event); });
		return event;
	}
	async function selectEngine(engine: string) {
		await click(byTest("dictation-engine"));
		await click(byTest(`dictation-engine-${engine}`));
	}
	const toggle = () => click(byTest("dictation-custom-editor-toggle"));
	const folded = () => document.querySelector('[data-testid="dictation-custom-editor"]') === null;
	try {
		await act(async () => root.render(<InteractionLayersProvider><Settings /></InteractionLayersProvider>));
		assert.equal(folded(), true);
		await toggle();
		assert.equal(document.activeElement, field("base URL"));
		await type(field("key"), "draft-key");
		assert.equal((await key(field("key"), "Escape")).defaultPrevented, true);
		assert.equal(folded(), true);
		assert.ok(document.querySelector('[role="dialog"]'));
		assert.equal(document.activeElement, byTest("dictation-custom-editor-toggle"));
		await toggle();
		assert.equal(field("key").value, "draft-key");
		await type(field("base URL"), "http://changed.invalid/v1/");
		await type(field("model"), "changed-model");
		assert.equal(field("key").disabled, true, "a dirty endpoint cannot reuse or send the key");
		await click(byTest("dictation-engine"));
		await key(byTest("dictation-engine-custom"), "Escape");
		assert.equal(folded(), false, "higher menu closes before editor");
		await key(document.querySelector('[data-testid="group-search"]')!, "Escape");
		assert.equal(folded(), true, "open editor owns Escape even with focus elsewhere");
		assert.deepEqual(writes, []);
		await selectEngine("deepgram");
		assert.equal(document.querySelector('[data-testid="dictation-custom-editor-toggle"]'), null);
		await click(byTest("key-deepgram_api_key-action"));
		await type(byTest("key-deepgram_api_key-input") as HTMLInputElement, "draft-deepgram");
		await selectEngine("custom");
		assert.equal(document.querySelector('[data-testid="key-deepgram_api_key-input"]'), null);
		assert.equal(folded(), true);
		await toggle();
		assert.equal(field("base URL").value, "http://changed.invalid/v1/");
		assert.equal(field("model").value, "changed-model");
		assert.equal(field("key").value, "draft-key");
		assert.equal(writes.length, 2, "only engine changes are persisted while folding/switching");
		assert.equal((await key(field("model"), "Enter")).defaultPrevented, true);
		assert.equal(section.customBaseUrl, "http://changed.invalid/v1");
		assert.equal(section.customModel, "changed-model");
		assert.equal(field("key").value, "", "changing the saved endpoint discards the old key draft");
		assert.equal(writes.length, 3);
		await type(field("key"), "new-key");
		assert.equal((await key(field("key"), "Enter")).defaultPrevented, true);
		assert.deepEqual(writes[3], { path: "/api/stt/custom-key", method: "PUT", body: { baseUrl: "http://changed.invalid/v1", key: "new-key" } });
		assert.equal(field("key").value, "");
		await type(field("model"), "discard-this");
		const cancel = [...byTest("dictation-custom-editor").querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Cancel");
		assert.ok(cancel); await click(cancel);
		await toggle(); assert.equal(field("model").value, "changed-model");
		await selectEngine("deepgram");
		assert.equal(document.querySelector('[data-testid="key-deepgram_api_key-input"]'), null, "switching back is folded");
		await click(byTest("key-deepgram_api_key-action"));
		assert.equal((byTest("key-deepgram_api_key-input") as HTMLInputElement).value, "draft-deepgram");
		assert.equal(writes.length, 5);
		await key(byTest("key-deepgram_api_key-input"), "Escape");
		assert.ok(document.querySelector('[role="dialog"]'));
		await key(document.body, "Escape");
		assert.equal(document.querySelector('[role="dialog"]'), null);
	} finally {
		await act(async () => { root.unmount(); await new Promise(resolve => setTimeout(resolve, 5)); });
		globalThis.fetch = originalFetch;
		restore();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});
