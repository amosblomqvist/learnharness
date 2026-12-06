/** The docked side panel's width is user-resizable and persists. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { SideThreadPanel } from "../components/side-thread.tsx";

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; });

async function fixture(seed: Record<string, string> = {}) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const stored = new Map<string, string>(Object.entries(seed));
	Object.defineProperty(dom.window, "localStorage", { configurable: true, value: {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => { stored.set(key, value); },
		removeItem: (key: string) => { stored.delete(key); },
	} });
	// Linkedom has no pointer capture or DOMRect; the resize handler needs both.
	Object.defineProperty(dom.window.HTMLElement.prototype, "setPointerCapture", { configurable: true, value() {} });
	class DOMRectStub { constructor(x = 0, y = 0, width = 0, height = 0) { this.x = x; this.y = y; this.width = width; this.height = height; } }
	Object.defineProperty(dom.window, "DOMRect", { configurable: true, value: DOMRectStub });
	Object.defineProperty(globalThis, "DOMRect", { configurable: true, value: DOMRectStub });
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window: dom.window, document: dom.document,
		navigator: { userAgent: "", platform: "" }, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(document.getElementById("root")!);
	dispose = async () => {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	await act(async () => root.render(<SideThreadPanel><p>body</p></SideThreadPanel>));
	return { dom, stored };
}

function dragHandle(dom: ReturnType<typeof parseHTML>, from: number, to: number) {
	const handle = dom.document.querySelector<HTMLElement>('[data-testid="side-panel-resize"]')!;
	const send = (type: string, clientX: number) => {
		const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, { pointerId: 1, button: 0, isPrimary: true, clientX });
		act(() => { handle.dispatchEvent(event); });
	};
	send("pointerdown", from);
	send("pointermove", to);
	send("pointerup", to);
}

test("the docked panel exposes a resize handle and widens when dragged left", async () => {
	const { dom } = await fixture();
	const panel = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-panel"]')!;
	assert.ok(dom.document.querySelector('[data-testid="side-panel-resize"]'), "resize handle exists");
	// The panel is 352px wide (22rem) and the pointer starts at its left edge.
	panel.getBoundingClientRect = () => new dom.window.DOMRect(568, 0, 352, 800);
	dragHandle(dom, 568, 468);
	assert.equal(panel.style.width, "452px", "dragging 100px left widens the panel");
});

test("the dragged width persists in localStorage on release", async () => {
	const { dom, stored } = await fixture();
	const panel = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-panel"]')!;
	panel.getBoundingClientRect = () => new dom.window.DOMRect(568, 0, 352, 800);
	dragHandle(dom, 568, 468);
	assert.equal(stored.get("lh:side-panel-width"), "452");
});

test("the stored width is restored on mount and clamped to sane bounds", async () => {
	await dispose?.(); dispose = undefined;
	const second = await fixture({ "lh:side-panel-width": "1200" });
	const panel = second.dom.document.querySelector<HTMLElement>('[data-testid="side-thread-panel"]')!;
	assert.equal(panel.style.width, "720px", "1200 clamps to the 720px max");
});

test("an absent stored value keeps the 22rem default", async () => {
	const { dom } = await fixture();
	const panel = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-panel"]')!;
	assert.equal(panel.style.width, "", "no inline width before any drag");
});
