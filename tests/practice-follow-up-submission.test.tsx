import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { inputAppends, parseChatInput } from "../src/core/input-events.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

test("the native Practice dock waits for the saved thinking event before folding", async () => {
	const statement = "~~~js\nconst ticks = 7;\n~~~\n\n<!-- lh:task -->\n\n1. Evaluate **`ticks * 3`**.\n2. What changes if you add one?";
	const messages: LhMessage[] = [
		{ ...fauxAssistantMessage(""), id: "pose", content: [{ type: "toolCall", id: "p", name: "problem", arguments: { statement, mode: "recall", modelSolution: "fixture" } }], stopReason: "toolUse" },
		{ id: "ack", role: "toolResult", toolCallId: "p", toolName: "problem", content: [{ type: "text", text: "Problem posed." }], details: null, isError: false, timestamp: 2 },
	];
	const model = { provider: "fixture", id: "local", name: "Local", input: ["text"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
	const posts: ReturnType<typeof parseChatInput>[] = [];
	let settle!: (response: Response) => void;
	const saved = new Map(["React", "ResizeObserver"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let view: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		view = await mountPluginChrome({ activate() {} }, <Chat chatId="one" kind="practice" title="Fixture" initialMessages={messages} initialConfigured />, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const proto = dom.window.HTMLElement.prototype;
				const prev = [[dom.window, "location"], [dom.window, "localStorage"], [proto, "getAnimations"], [proto, "offsetWidth"]].map(([obj, key]) => ({ obj: obj as object, key: key as string, desc: Object.getOwnPropertyDescriptor(obj, key as string) }));
				Object.defineProperties(dom.window, {
					location: { configurable: true, value: new URL("http://fixture/chat/one") },
					localStorage: { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } },
				});
				Object.defineProperties(proto, { getAnimations: { configurable: true, value: () => [] }, offsetWidth: { configurable: true, get() { return this.clientWidth; } } });
				return () => { for (const { obj, key, desc } of prev) if (desc) Object.defineProperty(obj, key, desc); else Reflect.deleteProperty(obj, key); };
			},
			fetch: async (url, init) => {
				switch (String(url)) {
					case "/api/models": return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(s => [s, { model: { provider: model.provider, id: model.id } }])) });
					case "/api/settings": return Response.json({});
					case "/api/chats/one": return Response.json({ id: "one", messages, turnInFlight: false });
					case "/api/chats/one/side-chats": return Response.json({ threads: [] });
					case "/api/jobs?chatId=one": return Response.json({ jobs: [], turnInFlight: false });
					case "/api/chats/one/stream": return new Response("data: [DONE]\n\n");
					case "/api/chat":
						assert.equal(init?.method, "POST");
						posts.push(parseChatInput(JSON.parse(String(init?.body)).input));
						return new Promise<Response>(resolve => { settle = resolve; });
					default: throw new Error("Unexpected fixture request: " + String(url));
				}
			},
		});
		const dock = view.document.querySelector('[data-testid="practice-dock"]')!;
		const field = dock.querySelector<HTMLElement>("[data-file-path-input]")!, send = dock.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!;
		const assertFull = () => { assert.match(dock.textContent!, /What changes if you add one/); assert.doesNotMatch(dock.textContent!, /Show full problem/); };
		assertFull();
		await act(async () => { field.textContent = "First estimate"; field.dispatchEvent(new window.Event("input", { bubbles: true })); });
		await act(async () => send.click());
		assert.equal(posts.length, 1); assertFull();
		await act(async () => settle(new Response("Refused", { status: 400 })));
		assert.equal(field.textContent, "First estimate"); assertFull();
		await act(async () => send.click());
		assert.equal(posts.length, 2); assertFull();
		messages.push(...inputAppends({ kind: "practice", messages }, posts[1]!));
		await act(async () => settle(Response.json({ ok: true })));
		assert.match(dock.textContent!, /Show full problem/);
		assert.match(dock.textContent!, /const ticks = 7/);
		assert.doesNotMatch(dock.textContent!, /What changes if you add one/);
		assert.match(view.document.querySelector('[data-testid="problem-card"]')!.textContent!, /What changes if you add one/);
		const toggle = [...dock.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "Show full problem")!;
		await act(async () => toggle.click());
		assert.match(dock.textContent!, /What changes if you add one/);
		assert.doesNotMatch(dock.textContent!, /lh:task/);
		await act(async () => toggle.click());
		assert.doesNotMatch(dock.textContent!, /What changes if you add one/);
	} finally {
		await view?.close();
		for (const [k, desc] of saved) if (desc) Object.defineProperty(globalThis, k, desc); else Reflect.deleteProperty(globalThis, k);
	}
});
