import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { Chat } from "../components/chat.tsx";
import type { PlanTree } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { planBlocksFor } from "../src/core/plan-blocks.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const TREE: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha node" },
		{ id: "b", title: "Beta node" },
	],
	edges: [{ from: "a", to: "b" }],
	version: 1,
};

function createPlanMessages(): LhMessage[] {
	const turn: LhMessage[] = [
		{
			id: "m_plan",
			role: "assistant",
			api: "openai-completions",
			provider: "fixture",
			model: "fixture",
			timestamp: 1,
			stopReason: "toolUse",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			content: [
				{ type: "text", text: "Here is the session plan." },
				{ type: "toolCall", id: "call_plan", name: "plan_init", arguments: { tree: TREE } as never },
			],
		},
		{
			id: "r_plan",
			role: "toolResult",
			toolCallId: "call_plan",
			toolName: "plan_init",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true, tree: TREE } as never,
			isError: false,
			timestamp: 2,
		},
	];
	return [...turn, ...planBlocksFor([], turn, TREE, turn)];
}

test("clicking the Plan chip toggles the plan popup and aria-expanded state", async () => {
	const messages = createPlanMessages();
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.assign(globalThis, {
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	});
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome(
			{ activate() {} },
			<Chat chatId="one" title="Plan chip toggle" initialMessages={messages} />,
			{
				strictMode: true,
				pathname: "/chat/one",
				prepareDom(dom) {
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
					Object.defineProperty(dom.window, "location", {
						configurable: true,
						value: new URL("http://fixture/chat/one"),
					});
					Object.defineProperty(dom.window, "localStorage", {
						configurable: true,
						value: {
							getItem: (key: string) => values.get(key) ?? null,
							setItem: (key: string, value: string) => values.set(key, value),
							removeItem: (key: string) => values.delete(key),
						},
					});
					Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
					Object.defineProperty(prototype, "offsetWidth", {
						configurable: true,
						get() {
							return this.clientWidth;
						},
					});
					return () => {
						for (const { object, key, descriptor } of saved) {
							if (descriptor) Object.defineProperty(object, key, descriptor);
							else Reflect.deleteProperty(object, key);
						}
					};
				},
				fetch: async (input) => {
					const url = String(input);
					if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
					if (url === "/api/settings") return Response.json({});
					if (url === "/api/chats/one") return Response.json({ id: "one", messages });
					if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
					if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
					assert.fail(`Unexpected fixture request: ${url}`);
				},
			},
		);

		const doc = fixture.document;
		const chip = () => doc.querySelector<HTMLButtonElement>('[data-testid="plan-chip"]');
		const popup = () => doc.querySelector<HTMLElement>('[data-testid="plan-popup"]');
		const closeBtn = () => doc.querySelector<HTMLButtonElement>('[data-testid="plan-popup-close"]');
		const planBlock = () => doc.querySelector<HTMLButtonElement>('[data-testid="plan-block-full"]');

		// 1. Initial state: plan-chip rendered with aria-expanded="false", popup absent.
		assert.ok(chip(), "plan-chip should render when planTree exists");
		assert.equal(chip()!.getAttribute("aria-expanded"), "false");
		assert.equal(popup(), null, "plan-popup should be absent initially");

		// 2. First click opens plan-popup and sets aria-expanded="true".
		await fixture.click(chip()!);
		assert.ok(popup(), "first click on plan-chip should mount plan-popup");
		assert.equal(chip()!.getAttribute("aria-expanded"), "true");

		// 3. Second click closes plan-popup and sets aria-expanded="false".
		await fixture.click(chip()!);
		assert.equal(popup(), null, "second click on plan-chip should unmount plan-popup");
		assert.equal(chip()!.getAttribute("aria-expanded"), "false");

		// 4. Third click reopens; close button closes and resets aria-expanded="false".
		await fixture.click(chip()!);
		assert.ok(popup(), "third click on plan-chip should reopen plan-popup");
		assert.equal(chip()!.getAttribute("aria-expanded"), "true");
		assert.ok(closeBtn(), "plan-popup-close button should be present");
		await fixture.click(closeBtn()!);
		assert.equal(popup(), null, "clicking plan-popup-close should close plan-popup");
		assert.equal(chip()!.getAttribute("aria-expanded"), "false");

		// 5. Opening via transcript PlanBlock then clicking plan-chip closes it;
		//    PlanPopup backdrop click and Escape also still close it.
		assert.ok(planBlock(), "transcript PlanBlock should render");
		await fixture.click(planBlock()!);
		assert.ok(popup(), "clicking PlanBlock should open plan-popup");
		assert.equal(chip()!.getAttribute("aria-expanded"), "true");

		await fixture.click(chip()!);
		assert.equal(popup(), null, "clicking plan-chip should close popup opened from PlanBlock");
		assert.equal(chip()!.getAttribute("aria-expanded"), "false");

		// Backdrop click closes popup.
		await fixture.click(planBlock()!);
		assert.ok(popup(), "PlanBlock should reopen plan-popup");
		await fixture.click(popup()!);
		assert.equal(popup(), null, "clicking plan-popup backdrop should close it");
		assert.equal(chip()!.getAttribute("aria-expanded"), "false");

		// The same popup expands and restores without replacing the plan.
		await fixture.click(chip()!);
		assert.ok(popup(), "plan-chip should reopen plan-popup");
		const surface = popup()!;
		const expandButton = () => doc.querySelector<HTMLButtonElement>('[data-testid="plan-popup-expand"]')!;
		assert.equal(expandButton().getAttribute("aria-label"), "Expand plan");
		await fixture.click(expandButton());
		assert.ok(popup() === surface && surface.hasAttribute("data-plan-expanded"));
		assert.ok(surface.querySelector(".lh-plan-caption-drag.lh-drag"), "desktop can drag the window above the plan controls");
		assert.equal(expandButton().getAttribute("aria-label"), "Restore plan");
		assert.equal(expandButton().getAttribute("aria-pressed"), "true");
		await fixture.click(expandButton());
		assert.ok(popup() === surface && !surface.hasAttribute("data-plan-expanded"));
		assert.equal(surface.querySelector(".lh-plan-caption-drag"), null);
		assert.equal(expandButton().getAttribute("aria-pressed"), "false");

		// Escape restores the plan first, then closes the normal popup.
		const pressEscape = () => act(async () => {
			const event = new window.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "key", { value: "Escape" });
			doc.body.dispatchEvent(event);
		});
		await fixture.click(expandButton());
		assert.ok(surface.hasAttribute("data-plan-expanded"));
		await pressEscape();
		assert.ok(popup() === surface && !surface.hasAttribute("data-plan-expanded"), "first Escape restores the plan popup");
		assert.equal(expandButton().getAttribute("aria-label"), "Expand plan");
		await pressEscape();
		assert.equal(popup(), null, "Escape should close plan-popup");
		assert.equal(chip()!.getAttribute("aria-expanded"), "false");
	} finally {
		await fixture?.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver);
		else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
});
