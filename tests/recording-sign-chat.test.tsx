import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import * as recordingSign from "../components/recording-sign.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

// Mounted beside the top bars where there is one sign for the whole page.
const PageSign = (recordingSign as { RecordingSign?: () => React.ReactNode }).RecordingSign;
const messages = [{ ...fauxAssistantMessage("A short synthetic lesson."), id: "explanation" }];

test("an open side question's idle mic does not count as the message box's Stop", async () => {
	const f = await mountPluginChrome({ activate() {} },
		<>{PageSign && <PageSign />}<Chat chatId="one" title="Synthetic lesson" kind="teach" initialMessages={[...messages]} initialConfigured={false} /></>, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const saved = new Map<string, PropertyDescriptor | undefined>();
			for (const [key, value] of Object.entries({
				React, location: new URL("http://fixture/chat/one"),
				localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
				navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
				WebSocket: class extends EventTarget { static OPEN = 1; readyState = 0; send() {} close() {} },
				AudioContext: class { state = "running"; destination = {}; audioWorklet = { addModule: async () => {} };
					createMediaStreamSource() { return { connect() {}, disconnect() {} }; } },
				AudioWorkletNode: class { port = {}; connect() {} disconnect() {} },
				ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
				DOMRect: function (x: number, y: number, width: number, height: number) { return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height }; },
			})) {
				saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
				Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
			}
			Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
			// The helper sizes every element like a chip; a top bar that thin holds no sign.
			const proto = dom.window.HTMLElement.prototype, measure = proto.getBoundingClientRect;
			proto.getBoundingClientRect = function () {
				const box = measure.call(this);
				return this.tagName === "HEADER" ? { ...box, width: 640, right: 640 } : box;
			};
			return () => {
				Reflect.deleteProperty(dom.window.HTMLElement.prototype, "getAnimations");
				for (const [key, descriptor] of saved) {
					if (descriptor) Object.defineProperty(globalThis, key, descriptor);
					else Reflect.deleteProperty(globalThis, key);
				}
			};
		},
		fetch: async (input) => {
			switch (String(input)) {
				case "/api/chats/one": return Response.json({ id: "one", messages });
				case "/api/chats/one/side-chats": return Response.json({ threads: [], answering: {} });
				case "/api/jobs?chatId=one": return Response.json({ jobs: [], turnInFlight: false });
				case "/api/models": return Response.json({ providers: [], models: [], slots: {} });
				case "/api/stt/token": return Response.json({ token: "test-token" });
				case "/api/settings": return Response.json({ settings: { version: 1, dictation: { language: "en" } }, dictationEngine: "deepgram" });
				default: return Response.json({});
			}
		},
	});
	const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 360)); });
	try {
		await act(async () => { notifySettingsSaved("dictation"); });
		await f.click(f.document.querySelector<HTMLElement>('[data-testid="side-conversation-button"]')!);
		assert.ok(f.document.querySelector('[data-testid="side-dictation-toggle"]'), "side question open");
		const stop = f.document.querySelector<HTMLElement>('[data-testid="dictation-toggle"]')!;
		await f.click(stop);
		await settle();
		const bar = f.document.querySelector<HTMLElement>('[data-testid="dictation-bar"]')!;
		assert.ok(bar, "the message box is recording");
		assert.equal(f.document.querySelector('[data-testid="recording-sign"]'), null);
		bar.setAttribute("hidden", "");
		await settle();
		assert.equal(f.document.querySelector('header [data-testid="recording-sign"]')?.getAttribute("aria-label"), "Stop dictation");
	} finally { await f.close(); }
});
