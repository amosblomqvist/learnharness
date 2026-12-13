import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { newCompactionMarker, newUserMessage, type LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

for (const kind of ["teach", "practice"] as const) test(`the ${kind} composer posts /compact separately and keeps newer edits and a refused command`, async () => {
	const messages: LhMessage[] = [newUserMessage("Older explanation"), newUserMessage("Latest learner input"), { ...fauxAssistantMessage("A synthetic lesson"), id: "lesson" }];
	const provider = kind === "teach" ? "fixture" : "antigravity";
	const model = { provider, id: "fixture-model", name: "Fixture", input: ["text"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 80_000, maxTokens: 1024 };
	const posts: string[] = [];
	let settle = (_response: Response) => {};
	const descriptors = new Map(Object.keys({ React, ResizeObserver: undefined }).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let mounted: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="fixture" kind={kind} title="Manual compaction fixture" initialMessages={messages} initialConfigured />, {
			pathname: "/chat/fixture",
			prepareDom(dom) {
				const proto = dom.window.HTMLElement.prototype;
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/fixture") });
				const values = new Map<string, string>();
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
				Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(proto, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { Reflect.deleteProperty(proto, "getAnimations"); Reflect.deleteProperty(proto, "offsetWidth"); };
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (init?.method === "POST") {
					posts.push(url);
					assert.equal(url, "/api/chats/fixture/compact", "neither chat nor steer receives this command");
					assert.equal(init.body, undefined);
					return new Promise<Response>(resolve => { settle = resolve; });
				}
				if (url === "/api/models") return Response.json({ providers: [{ id: provider, keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider, id: model.id } }])) });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/fixture") return Response.json({ id: "fixture", messages, turnInFlight: false });
				if (url === "/api/chats/fixture/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=fixture") return Response.json({ jobs: [], turnInFlight: false });
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		const host = mounted.document.body as unknown as HTMLElement;
		const form = () => host.querySelector<HTMLElement>('[data-testid="composer"]')!;
		const field = () => form().querySelector<HTMLElement>("[data-file-path-input]")!;
		const type = async (text: string) => act(async () => {
			field().textContent = text;
			field().dispatchEvent(new window.Event("input", { bubbles: true }));
		});
		const send = async () => act(async () => form().dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		await type("/compact");
		await send();
		await send();
		assert.deepEqual(posts, ["/api/chats/fixture/compact"], "a second submit cannot start a second request");
		if (kind === "practice") {
			await act(async () => settle(Response.json({ error: "Antigravity manages its own context." }, { status: 422 })));
			assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Antigravity manages its own context/);
			assert.equal(field().textContent, "/compact");
		} else {
			await type("My next draft");
			messages.push(newCompactionMarker("Earlier context summary.", { firstKeptMessageId: messages[1]!.id, tokensBefore: 28_000, model: "fixture:fixture-model", at: new Date().toISOString() }));
			await act(async () => settle(Response.json({ ok: true, status: "compacted" })));
			assert.equal(field().textContent, "My next draft");
			assert.match(host.textContent ?? "", /compacted/i);
			await type("/compact");
			await send();
			await act(async () => settle(Response.json({ ok: true, status: "insufficient-history" })));
			assert.match(host.textContent ?? "", /There is no older context to compact yet/);
			assert.equal(field().textContent, "");
		}
	} finally {
		await mounted?.close();
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});
