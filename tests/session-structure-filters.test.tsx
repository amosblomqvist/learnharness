import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { test } from "node:test";
import { Chat } from "../components/chat.tsx";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const messages: LhMessage[] = [{ id: "opening", role: "user", content: "Teach me", timestamp: 1 }];
const defaults = { "Headings": true, "Subheadings": false, "Your messages": true, "Agent prose": false, "Questions": true, "Demos": false };

/** One document per visit, as after a reload, over the same browser storage. */
async function visit(chatId: string, storage: Map<string, string>, use: (page: {
	filters(): Record<string, boolean>; toggle(label: string): Promise<void>;
}) => Promise<void>) {
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, <Chat chatId={chatId} title="Filters" initialMessages={messages} />, {
			pathname: `/chat/${chatId}`,
			prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const saved = ([[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]] as const)
					.map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key) }));
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture/chat/${chatId}`) });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: {
					getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key),
				} });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { for (const { object, key, descriptor } of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async input => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/settings") return Response.json({});
				if (url === `/api/chats/${chatId}`) return Response.json({ id: chatId, messages });
				if (url === `/api/chats/${chatId}/side-chats`) return Response.json({ threads: [] });
				if (url === `/api/jobs?chatId=${chatId}`) return Response.json({ jobs: [], turnInFlight: false });
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		const { document, click } = fixture;
		const buttons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-label="Show in session structure"] button'));
		// A remembered tab is restored with the session; otherwise open it.
		if (!buttons().length) await click(document.querySelector<HTMLElement>('[data-testid="session-structure-chip"]')!);
		assert.equal(buttons().length, 6, "Session Structure is open");
		await use({
			filters: () => Object.fromEntries(buttons().map(button => [button.textContent!, button.getAttribute("aria-pressed") === "true"])),
			toggle: label => click(buttons().find(button => button.textContent === label)!),
		});
	} finally {
		await fixture?.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
}

test("each session keeps its own Structure filters after leaving and reloading", async () => {
	const storage = new Map<string, string>();
	const changed = { ...defaults, "Demos": true, "Headings": false };
	await visit("session-a", storage, async page => {
		assert.deepEqual(page.filters(), defaults);
		await page.toggle("Demos");
		await page.toggle("Headings");
		assert.deepEqual(page.filters(), changed);
	});
	await visit("session-b", storage, async page => {
		assert.deepEqual(page.filters(), defaults, "another session is untouched");
		await page.toggle("Agent prose");
	});
	await visit("session-a", storage, async page => { assert.deepEqual(page.filters(), changed); });
	await visit("session-b", storage, async page => { assert.deepEqual(page.filters(), { ...defaults, "Agent prose": true }); });
});
