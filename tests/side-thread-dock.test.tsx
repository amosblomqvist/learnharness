import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, type JsonObject } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import type { LhMessage } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const explanation = { ...fauxAssistantMessage("A short synthetic lesson."), id: "explanation" };
const call = (name: string, args: JsonObject): LhMessage => ({ ...explanation, id: name, stopReason: "toolUse",
	content: [{ type: "toolCall", id: "call", name, arguments: args }] });
const quiz = call("quiz", { question: "Which number is even?", options: [{ label: "2", value: "two" }, { label: "3", value: "three" }], correctAnswer: "two", explanation: "Two is even." });
const problem = call("problem", { statement: "Find the next even number.", mode: "recall", modelSolution: "Four." });
const ack: LhMessage = { id: "ack", role: "toolResult", toolName: "problem", toolCallId: "call", isError: false, timestamp: 2,
	content: [{ type: "text", text: "Problem posed." }], details: null };

for (const [mode, selector, messages] of [
	["composer", '[data-testid="composer"]', [explanation]],
	["quiz", '[data-testid="question-dock"]', [explanation, quiz]],
	["practice", '[data-testid="practice-dock"]', [explanation, problem, ack]],
] as const) test(`Mod+J positions, focuses and reopens the side question when ${mode} owns the dock`, async () => {
	const modeKey = "lh:side-thread-mode";
	const storage = new Map<string, string>();
	const shellSelector = "[data-dock-viewport]";
	const rect = (left: number, top: number, width: number, height: number) => ({
		x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() {},
	});
	const shellTop = mode === "quiz" ? 55 : 470;
	let shell = rect(160, shellTop, 560, 600 - shellTop);
	let entryRect = rect(500, 220, 26, 26);
	const reports = new Map<(entries: ResizeObserverEntry[]) => void, Set<Element>>();
	const history = [...messages];
	const view = (title: string) => <><KeyboardShortcuts /><Chat chatId="one" title={title} kind={mode === "practice" ? "practice" : "teach"}
		initialMessages={history} initialConfigured={false} /></>;
	const f = await mountPluginChrome({ activate() {} }, view("Synthetic lesson"), {
		pathname: "/chat/one",
		prepareDom(dom) {
			const proto = dom.window.HTMLElement.prototype;
			const original = proto.getBoundingClientRect;
			const descriptors = new Map<string, PropertyDescriptor | undefined>();
			for (const [key, value] of Object.entries({ React, location: new URL("http://fixture/chat/one"),
				localStorage: { getItem: (key: string) => storage.get(key) ?? null,
					setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
				DOMRect: function (x: number, y: number, width: number, height: number) { return rect(x, y, width, height); },
				ResizeObserver: class {
					private targets = new Set<Element>();
					constructor(private report: (entries: ResizeObserverEntry[]) => void) {}
					observe(node: Element) { this.targets.add(node); reports.set(this.report, this.targets); }
					unobserve(node: Element) { this.targets.delete(node); }
					disconnect() { reports.delete(this.report); }
				},
			})) {
				descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
				Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
			}
			proto.getBoundingClientRect = function () {
				if (this.matches("[data-page-main-body]")) return rect(0, 60, 900, 640);
				if (this.matches(shellSelector)) return shell;
				if (this.matches('[data-testid="side-conversation-button"]')) return entryRect;
				if (this.firstElementChild?.matches('[data-testid="composer"]')) return rect(161, 500, 558, 100);
				return original.call(this);
			};
			const dimensions = Object.getOwnPropertyDescriptor(proto, "offsetWidth");
			const animations = Object.getOwnPropertyDescriptor(proto, "getAnimations");
			Object.defineProperty(proto, "offsetWidth", { configurable: true, get(this: HTMLElement) { return this.clientWidth; } });
			Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [] });
			return () => {
				proto.getBoundingClientRect = original;
				if (dimensions) Object.defineProperty(proto, "offsetWidth", dimensions);
				else Reflect.deleteProperty(proto, "offsetWidth");
				if (animations) Object.defineProperty(proto, "getAnimations", animations);
				else Reflect.deleteProperty(proto, "getAnimations");
				for (const [key, descriptor] of descriptors) {
					if (descriptor) Object.defineProperty(globalThis, key, descriptor);
					else Reflect.deleteProperty(globalThis, key);
				}
			};
		},
		fetch: async (input, init) => {
			assert.ok(!init?.method || init.method === "GET", `Unexpected mutation: ${init?.method} ${input}`);
			switch (String(input)) {
				case "/api/chats/one": return Response.json({ id: "one", messages });
				case "/api/chats/one/side-chats": return Response.json({ threads: [], answering: {} });
				case "/api/jobs?chatId=one": return Response.json({ jobs: [], turnInFlight: false });
				case "/api/models": return Response.json({ providers: [], models: [], slots: {} });
				default: return Response.json({});
			}
		},
	});
	try {
		const field = f.document.querySelector<HTMLElement>(`${selector} [data-file-path-input]`);
		assert.ok(field, `${mode} field mounted`);
		assert.equal(!!f.document.querySelector('[data-testid="composer"]'), mode === "composer");
		const reopen = async () => {
			field.focus();
			const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "j", code: "KeyJ", metaKey: true });
			await act(async () => { field.dispatchEvent(event); });
			assert.equal(event.defaultPrevented, true);
		};
		await reopen();
		const popover = f.document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]');
		const input = popover?.querySelector('[data-testid="side-thread-input"]');
		assert.ok(popover && input);
		assert.equal(f.document.activeElement, input);
		assert.equal(popover.style.top, "68px");
		assert.equal(popover.style.left, "476px");
		assert.equal(popover.style.width, "416px");
		assert.ok(Number.parseFloat(popover.style.maxHeight) >= 150, "enough room above or overlapping the dock to use the editor");
		if (mode === "quiz") {
			assert.equal(popover.style.maxHeight, "160px", "the tall dock must leave a usable side editor");
			// Simulate a fold/reflow of the shell while the window and main column stay put.
			field.focus();
			const dock = f.document.querySelector(shellSelector)!;
			shell = rect(190, 515, 520, 85);
			await act(async () => {
				for (const [report, targets] of reports) if (targets.has(dock)) report([{ target: dock } as ResizeObserverEntry]);
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
			});
			assert.equal(popover.style.maxHeight, "420px", "a fold releases room up to the 60vh cap");
			assert.equal(popover.style.left, "476px", "the dock must not move the opening corner");
			assert.equal(f.document.activeElement, field, "placement updates must not steal focus");
		} else if (mode === "composer") {
			const close = popover.querySelector<HTMLElement>('[aria-label="Close side conversation"]')!;
			await f.click(close);
			const entry = f.document.querySelector<HTMLElement>('[data-testid="side-conversation-button"]')!;
			await f.click(entry);
			const fromTranscript = f.document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
			const left = Number.parseFloat(fromTranscript.style.left);
			// A Chat commit can move a visible transcript anchor without scrolling
			// or resizing the main column. No synthetic browser event is sent.
			entryRect = rect(560, 240, 26, 26);
			await f.render(view("Updated lesson"));
			assert.equal(f.document.querySelector('[data-testid="side-conversation-button"]'), entry);
			assert.equal(Number.parseFloat(fromTranscript.style.left), left, "a moving passage must not move the helper");
		}

		const click = async (label: string) => {
			const button = f.document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
			assert.ok(button, label);
			await f.click(button);
		};
		const docked = () => f.document.querySelector('[data-testid="side-thread-panel"]');
		const floating = () => f.document.querySelector('[data-testid="side-thread-popover"]');
		const close = async () => {
			await click("Close side conversation");
			assert.equal(docked(), null);
			assert.equal(floating(), null);
		};
		await click("Dock side conversation");
		assert.ok(docked());
		await close();
		assert.equal(storage.get(modeKey), "panel");
		await reopen();
		assert.ok(docked(), "remembered Pin opens as a panel after closing");
		assert.equal(floating(), null);

		await click("Float side conversation");
		assert.ok(floating());
		await close();
		assert.equal(storage.get(modeKey), "popover");
		await reopen();
		assert.ok(floating(), "remembered Unpin opens as a popover after closing");
		assert.equal(docked(), null);
	} finally { await f.close(); }
});
