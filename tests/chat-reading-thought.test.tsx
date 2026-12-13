import React, { act } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SideChatMessage } from "../src/core/contracts/chat.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

test("Chat sends a reading thought before resolving its teaching check", async () => {
	const messages: LhMessage[] = [
		{ ...fauxAssistantMessage([fauxToolCall("probe_done", {}, { id: "probe" })]), id: "probe-call" },
		{ id: "probe-result", role: "toolResult", toolCallId: "probe", toolName: "probe_done", content: [], details: { ok: true }, isError: false, timestamp: 1 },
		{ id: "start", role: "user", content: "Let's start the lesson", timestamp: 2 },
		{ ...fauxAssistantMessage([fauxText("Synthetic lesson"), fauxToolCall("explain", {
			type: "check", nodeId: "n1", question: "Explain the result", correctAnswer: "Fixture",
		}, { id: "check" })], { stopReason: "toolUse" }), id: "lesson" },
	];
	const sideRequests: { text: string; requestId: string; anchor: { messageId: string }; quotes: string[] }[] = [];
	const sideMessages: SideChatMessage[] = [];
	const answers: unknown[] = [];
	let socket: FakeSocket;
	class FakeSocket extends EventTarget {
		static OPEN = 1;
		readyState = 1;
		constructor() { super(); socket = this; }
		send() {}
		close() {}
	}
	const globals = {
		React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, WebSocket: FakeSocket,
		navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
		AudioContext: class {
			state = "running";
			destination = {};
			audioWorklet = { addModule: async () => {} };
			createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
		},
		AudioWorkletNode: class { port = {}; connect() {} disconnect() {} },
	};
	const previous = Object.entries(globals).map(([key, value]) => {
		const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		return [key, descriptor] as const;
	});
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Synthetic lesson" initialMessages={messages} />, {
			strictMode: true, pathname: "/chat/one",
			prepareDom({ window }) {
				Object.defineProperty(window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(window, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
				Object.defineProperty(window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(window.HTMLElement.prototype, "animate", { configurable: true, value: () => ({ finished: Promise.resolve(), cancel() {} }) });
				Object.defineProperty(window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			},
			async fetch(input, options) {
				switch (String(input)) {
					case "/api/models": return Response.json({ providers: [], models: [], slots: {} });
					case "/api/settings": return Response.json({ settings: { version: 1, dictation: { language: "en" } }, dictationEngine: "deepgram" });
					case "/api/stt/token": return Response.json({ token: "fixture" });
					case "/api/chats/one": return Response.json({ id: "one", messages });
					case "/api/jobs?chatId=one": return Response.json({ jobs: [], turnInFlight: false });
					case "/api/chats/one/side-chats": {
						if (options?.method !== "POST") return Response.json({ threads: [], answering: {} });
						const body = JSON.parse(String(options.body)) as typeof sideRequests[number];
						sideRequests.push(body);
						if (sideRequests.length === 1) return Response.json({ error: "Try again" }, { status: 503 });
						const at = "2026-11-06T00:00:00Z";
						sideMessages.push(
							{ id: body.requestId, role: "user", text: body.text, at },
							{ id: `reply-${sideRequests.length}`, role: "assistant", text: "A short clarification.", at },
						);
						const thread = { id: "side_lesson", anchor: { messageId: "lesson", partId: "lesson-t0", blockIndex: 0, blockText: "Synthetic lesson" }, createdAt: at, open: true, messages: sideMessages };
						return new Response(`${JSON.stringify({ type: "done", thread })}\n`);
					}
					case "/api/chat": {
						const body = JSON.parse(String(options?.body));
						answers.push(body.input);
						return new Response('data: {"type":"turn-settled"}\n\ndata: [DONE]\n\n');
					}
					default: assert.fail(`Unexpected fixture request: ${input}`);
				}
			},
		});
		const { document, click } = fixture;
		const editor = (field: string) => document.querySelector<HTMLElement>(`[data-testid="${field}-field"] [data-file-path-input]`)!;
		const reveal = () => document.querySelector<HTMLElement>('[data-testid="teach-check-reveal"]');
		const type = async (target: HTMLElement, value: string) => act(async () => {
			target.focus();
			target.textContent = value;
			target.dispatchEvent(new window.Event("input", { bubbles: true }));
		});
		const enter = async (target: HTMLElement, modifiers: Record<string, boolean> = {}) => {
			const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter", ...modifiers });
			await act(async () => { target.dispatchEvent(event); });
			return event.defaultPrevented;
		};
		const reading = editor("reading-thinking");
		assert.ok(reading && reveal());
		await type(reading, "Why does this apply?");
		assert.equal(await enter(reading, { shiftKey: true }), false);
		assert.equal(sideRequests.length, 0);
		assert.equal(await enter(reading), true);
		assert.equal(reading.textContent, "Why does this apply?");
		assert.ok(reveal(), "a refused side request must leave the check pending");
		await click(document.querySelector<HTMLElement>('[aria-label="Close side conversation"]')!);
		reading.focus();
		assert.equal(await enter(reading, { ctrlKey: true }), true);
		assert.equal(sideRequests.length, 2);
		assert.equal(sideRequests[1]?.requestId, sideRequests[0]?.requestId);
		assert.equal(sideRequests[1]?.anchor.messageId, "lesson");
		assert.equal(sideRequests[1]?.text, "Why does this apply?");
		assert.deepEqual(sideRequests[1]?.quotes, []);
		assert.equal(reading.textContent, "");
		assert.equal(document.querySelector('[data-testid="side-helper-message"]')?.textContent, "A short clarification.");
		assert.ok(reveal());
		assert.deepEqual(answers, []);
		await click(document.querySelector<HTMLElement>('[aria-label="Close side conversation"]')!);
		await click(document.querySelector<HTMLElement>('[data-testid="dictation-toggle"]')!);
		await act(async () => { socket.dispatchEvent(new Event("open")); });
		reading.focus();
		assert.equal(await enter(reading), true);
		assert.equal(sideRequests.length, 2, "Enter must wait for the final transcription");
		assert.ok(reveal());
		await act(async () => {
			socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({
				type: "Results", is_final: true, channel: { alternatives: [{ transcript: "My spoken thought" }] },
			}) }));
			socket.dispatchEvent(Object.assign(new Event("close"), { code: 1000 }));
		});
		assert.equal(sideRequests[2]?.text, "My spoken thought");
		assert.equal(reading.textContent, "");
		assert.ok(reveal());
		await click(document.querySelector<HTMLElement>('[aria-label="Close side conversation"]')!);
		await type(reading, "A thought sent by button");
		await click(document.querySelector<HTMLElement>('[aria-label="Send reading thought"]')!);
		assert.equal(sideRequests[3]?.text, "A thought sent by button");
		assert.equal(reading.textContent, "");
		assert.ok(reveal());
		await click(document.querySelector<HTMLElement>('[aria-label="Close side conversation"]')!);
		reading.focus();
		assert.equal(await enter(reading), true);
		assert.equal(reveal(), null, "an empty reading field still opens a closed check");
		await type(reading, "Unsent reading draft");
		await type(editor("answer"), "My answer to the check");
		await enter(editor("answer"));
		assert.equal(answers.length, 1);
		assert.match(JSON.stringify(answers[0]), /My answer to the check/);
		assert.match(JSON.stringify(answers[0]), /Unsent reading draft/);
		assert.doesNotMatch(JSON.stringify(answers[0]), /Why does this apply|My spoken thought|A thought sent by button/);
	} finally {
		await fixture?.close();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	}
});
