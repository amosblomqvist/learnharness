import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "../components/chat.tsx";
import type { NotifySource } from "../components/server-events.tsx";
import {
	dismissedAnswer,
	newAnswerResult,
	newUserMessage,
	type LhMessage,
} from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const quizMsg = (id: string, callId: string, question: string): LhMessage =>
	({
		id,
		role: "assistant",
		api: "openai-completions",
		provider: "fixture",
		model: "fixture",
		stopReason: "toolUse",
		timestamp: 1,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [{
			type: "toolCall",
			id: callId,
			name: "quiz",
			arguments: { question, options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], correctAnswer: "a", explanation: "because" },
		}],
	}) as unknown as LhMessage;

const malformedMsg = (id: string, callId: string): LhMessage =>
	({
		id,
		role: "assistant",
		api: "openai-completions",
		provider: "fixture",
		model: "fixture",
		stopReason: "toolUse",
		timestamp: 1,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [{ type: "toolCall", id: callId, name: "probe", arguments: { question: "Broken", options: [] } }],
	}) as unknown as LhMessage;

type ChromeDom = Parameters<NonNullable<NonNullable<Parameters<typeof mountPluginChrome>[2]>["prepareDom"]>>[0];

function prepareChatDom(dom: ChromeDom) {
	const prototype = dom.window.HTMLElement.prototype;
	const saved = [
		[dom.window, "location"],
		[dom.window, "localStorage"],
		[prototype, "getAnimations"],
		[prototype, "offsetWidth"],
	].map(([object, key]) => ({
		object: object as object,
		key: key as string,
		descriptor: Object.getOwnPropertyDescriptor(object, key as string),
	}));
	const values = new Map<string, string>();
	Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => values.set(key, value),
			removeItem: (key: string) => values.delete(key),
		},
	});
	Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
	Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
	return () => {
		for (const { object, key, descriptor } of saved) {
			if (descriptor) Object.defineProperty(object, key, descriptor);
			else Reflect.deleteProperty(object, key);
		}
	};
}

test("mounted Chat auto-closes skip-probing dialog when another window advances Question A -> Question B and binds Confirm to captured anchor", async () => {
	const u1 = newUserMessage("Teach me TCP");
	const qA = quizMsg("a_q1", "call_q1", "Question A?");
	const ansA = newAnswerResult("call_q1", "quiz", dismissedAnswer("quiz", "Question A?"));
	const qB = quizMsg("a_q2", "call_q2", "Question B?");

	let serverMessages: LhMessage[] = [u1, qA];
	const chatPosts: Array<{ chatId: string; input: unknown }> = [];
	const listeners = new Map<string, (data: string) => void>();
	const connect = (): NotifySource => ({
		close() {},
		onOpen() {},
		onEvent(type, fn) { listeners.set(type, fn); },
	});

	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome(
			{ activate() {} },
			<Chat chatId="one" title="Two-window skip" initialMessages={serverMessages} />,
			{
				pathname: "/chat/one",
				connect,
				prepareDom: prepareChatDom,
				fetch: async (input, init) => {
					const url = String(input);
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({});
					if (url === "/api/chats/one") return Response.json({ id: "one", messages: serverMessages, turnInFlight: false });
					if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
					if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
					if (url === "/api/chat" && init?.method === "POST") {
						chatPosts.push(JSON.parse(String(init.body)));
						return new Response("ok", { status: 200 });
					}
					if (url === "/api/chats/one/stream") {
						return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
					}
					assert.fail(`Unexpected fixture request: ${url}`);
				},
			},
		);

		const skipBtn = () => fixture!.document.querySelector<HTMLButtonElement>('[data-testid="skip-probing"]')!;
		const dialog = () => fixture!.document.querySelector<HTMLElement>('[data-testid="skip-probing-dialog"]');
		const dialogLine = () => fixture!.document.querySelector<HTMLElement>('[data-testid="skip-probing-line"]');
		const confirmBtn = () => fixture!.document.querySelector<HTMLButtonElement>('[data-testid="skip-probing-confirm"]');

		// 1. Open dialog on Question A.
		assert.equal(skipBtn().disabled, false);
		await fixture.click(skipBtn());
		assert.ok(dialog(), "confirm dialog opens for Question A");
		assert.match(dialogLine()?.textContent ?? "", /open question will be skipped without grading/i);

		// 2. Window B answers Question A and advances to Question B via SSE turn-settled.
		serverMessages = [u1, qA, ansA, qB];
		await act(async () => {
			listeners.get("turn-settled")?.(JSON.stringify({ chatId: "one" }));
			await new Promise((r) => setTimeout(r, 20));
		});

		assert.equal(dialog(), null, "dialog closes immediately when another window moves from A to B");
		assert.equal(chatPosts.length, 0, "no skip-probing POST fires when dialog auto-closes");

		// 3. Re-opening on Question B and confirming sends Question B's captured anchor.
		await fixture.click(skipBtn());
		assert.ok(dialog(), "dialog opens freshly for Question B");
		await fixture.click(confirmBtn()!);
		await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
		assert.deepEqual(chatPosts, [{ chatId: "one", input: { type: "skip-probing", lastMessageId: "a_q2" } }]);
	} finally {
		await fixture?.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});

test("mounted Chat shows honest unreadable-question copy when confirming skip on a malformed probe call", async () => {
	const u1 = newUserMessage("Teach me TCP");
	const mal = malformedMsg("a_mal", "call_mal");
	const serverMessages: LhMessage[] = [u1, mal];

	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome(
			{ activate() {} },
			<Chat chatId="one" title="Malformed skip" initialMessages={serverMessages} />,
			{
				pathname: "/chat/one",
				prepareDom: prepareChatDom,
				fetch: async (input) => {
					const url = String(input);
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({});
					if (url === "/api/chats/one") return Response.json({ id: "one", messages: serverMessages, turnInFlight: false });
					if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
					if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
					assert.fail(`Unexpected fixture request: ${url}`);
				},
			},
		);

		const skipBtn = fixture.document.querySelector<HTMLButtonElement>('[data-testid="skip-probing"]')!;
		await fixture.click(skipBtn);
		const line = fixture.document.querySelector<HTMLElement>('[data-testid="skip-probing-line"]');
		assert.match(line?.textContent ?? "", /unreadable question will be skipped/i);
		assert.doesNotMatch(line?.textContent ?? "", /without grading/i);
	} finally {
		await fixture?.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});
