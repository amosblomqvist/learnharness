import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React, { act } from "react";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MobileRuntime } from "../components/mobile-runtime.tsx";
import { SessionRow } from "../components/sidebar.tsx";
import type { ChatListItem } from "../src/core/index.ts";

const css = readFileSync(new URL("../app/mobile.css", import.meta.url), "utf8");

test("phone stylesheet keeps the desktop layout and adapts the phone shell", () => {
	assert.match(css, /html\[data-lh-mobile\]/);
	assert.match(css, /\.lh-mobile-drawer/);
	assert.match(css, /\[data-testid="settings-nav"\]/);
	assert.match(css, /\[data-testid="side-thread-popover"\]/);
	assert.doesNotMatch(css, /@media \(max-width: 767px\)/);
});

test("session rows keep a touch action for the phone drawer", () => {
	const chat: ChatListItem = {
		id: "c1", title: "Limits", kind: "teach", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
		messageCount: 1, phase: "teach", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false,
	};
	const html = renderToStaticMarkup(<SessionRow chat={chat} active={false} onOpen={() => {}} onContextMenu={() => {}} />);
	assert.match(html, /aria-label="Actions for Limits"/);
	assert.match(html, /lh-mobile-row-action/);
});

test("the phone layout marks a phone browser and leaves the desktop app alone", async () => {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const window = dom.window;
	window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
	const saved = new Map(["window", "document", "HTMLElement", "Node"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, IS_REACT_ACT_ENVIRONMENT: true });
	const root = createRoot(document.querySelector("#root")!);
	try {
		await act(async () => { root.render(<MobileRuntime />); });
		assert.equal(document.documentElement.hasAttribute("data-lh-mobile"), true);
		assert.ok(document.documentElement.style.getPropertyValue("--lh-viewport-height"));
		window.lh = { platform: "linux" } as Window["lh"];
		window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
		await act(async () => { root.render(<MobileRuntime />); });
		assert.equal(document.documentElement.hasAttribute("data-lh-mobile"), false);
	} finally {
		await act(async () => { root.unmount(); });
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	}
});
