import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { computePopupPlacement } from "../components/anchored-popup-placement.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { createPluginUiStore, PluginUiHost } from "../components/plugin-ui-host.tsx";
import { installModalDom } from "./modal-dom.ts";

(globalThis as Record<string, unknown>).React = React;

async function fixture(run: (f: ReturnType<typeof setup>) => Promise<void>) {
	const dom = parseHTML("<html><body><div id='root'></div><button id='anchor'>Anchor</button><button id='other'>Other</button></body></html>");
	const globals = { window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver,
		HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	const restore = installModalDom(dom);
	const f = setup();
	try {
		await act(async () => { f.root.render(<InteractionLayersProvider><PluginUiHost store={f.store} /></InteractionLayersProvider>); });
		await run(f);
	} finally {
		await act(async () => { f.lifetime.abort(); f.root.unmount(); });
		// Radix FocusScope dispatches its unmount-autofocus event on a timer.
		await new Promise(resolve => setTimeout(resolve, 5));
		restore();
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
}
function setup() {
	const store = createPluginUiStore(), lifetime = new AbortController(), caller = new AbortController(), errors: unknown[] = [];
	const ui = store.createUi({ signal: lifetime.signal, pluginId: "fixture", onError: e => errors.push(e) });
	const anchor = document.querySelector<HTMLElement>("#anchor")!, other = document.querySelector<HTMLElement>("#other")!;
	const root = createRoot(document.querySelector("#root")!);
	const event = (target: EventTarget, type: string, fields = {}) => {
		const event = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), fields);
		target.dispatchEvent(event); return event;
	};
	const popup = () => document.querySelector<HTMLElement>('[data-testid="plugin-popover"]');
	return { store, lifetime, caller, ui, errors, anchor, other, root, event, popup };
}

it("freeform placement flips, pinches to real vertical room and keeps horizontally inside the viewport", () => {
	const rect = { top: 220, bottom: 250, left: 0, right: 32 };
	const flipped = computePopupPlacement(rect, { width: 200, height: 260 }, 400, "down", "right", { width: 260 });
	assert.deepEqual(flipped, { side: "up", maxHeight: 156, style: { left: 8, maxWidth: 184, bottom: 44 } });
	const cramped = computePopupPlacement({ top: 21, bottom: 23, left: 90, right: 105 }, { width: 100, height: 42 }, 128, "down", "left", { width: 40 });
	assert.deepEqual(cramped, { side: "up", maxHeight: 9, style: { left: 52, maxWidth: 84, bottom: 25 } });
});

it("exact-anchor synchronous toggle is separate from openMenu and accepts only atomic valid updates", () => fixture(async f => {
	let latest = 0, earlier = 0, menuClosed = 0, pending = false;
	await act(async () => {
		const empty = document.createElement("div");
		f.ui.openMenu(f.anchor, { items: [], onClose: () => { menuClosed++; } }, { signal: f.caller.signal });
		const handle = f.ui.openPopover(f.anchor, { title: "First", content: empty, onClose: () => { earlier++; } }, { signal: f.caller.signal });
		assert.throws(() => handle.update({ title: "", onClose: () => { earlier += 10; } }), /nonblank/);
		handle.update({ title: "Updated", onClose: async () => { latest++; await Promise.resolve(); pending = true; throw Error("close error"); } });
		const toggle = f.ui.openPopover(f.anchor, { title: "", content: empty, onClose: () => { earlier += 100; } }, { signal: f.caller.signal });
		toggle.update({ title: "Stale" }); handle.dispose();
		assert.equal(f.store.getSnapshot().length, 1);
		assert.deepEqual([earlier, latest, menuClosed, pending], [0, 1, 0, false]);
	});
	assert.deepEqual([pending, f.errors.length], [true, 1]);
	assert.ok(document.querySelector('[data-testid="plugin-menu"]'));
}));

it("freeform initial focus, plain keys and unrelated pointer/escape semantics are distinct from a menu", () => fixture(async f => {
	let closed = 0;
	const open = () => f.ui.openPopover(f.anchor, { title: "Arbitrary content", content(container) {
		const action = document.createElement("button"); action.textContent = "Action";
		const input = document.createElement("input"); input.id = "editable";
		container.append(action, input);
	}, onClose: () => { closed++; } }, { signal: f.caller.signal });
	await act(async () => { f.anchor.focus(); open(); });
	const popup = f.popup()!, input = popup.querySelector("input")!, action = popup.querySelector("button")!;
	assert.equal(popup.getAttribute("role"), "dialog");
	assert.equal(popup.getAttribute("aria-label"), "Arbitrary content");
	assert.equal(document.activeElement, input);
	await act(async () => {
		f.event(action, "pointerdown"); f.event(action, "click");
		assert.equal(f.event(input, "keydown", { key: "ArrowDown" }).defaultPrevented, false);
		assert.equal(f.event(input, "keydown", { key: "Tab" }).defaultPrevented, true);
	});
	assert.equal(document.activeElement, input); assert.equal(closed, 0);
	await act(async () => { f.event(input, "keydown", { key: "Escape" }); });
	assert.equal(f.popup(), null); assert.equal(closed, 1); assert.equal(document.activeElement, f.anchor);
	await act(async () => { open(); });
	await act(async () => { f.event(f.other, "pointerdown"); f.other.focus(); });
	assert.equal(f.popup(), null); assert.equal(closed, 2); assert.equal(document.activeElement, f.other);
	await act(async () => { open(); });
	await act(async () => { f.anchor.remove(); });
	assert.equal(f.popup(), null); assert.equal(closed, 2, "detachment expires without user notification");
}));

it("a live anchor tracks position only, skips unchanged popup measurements, and cancels its frame on silent expiry", () => fixture(async f => {
	const saved = { requestAnimationFrame, cancelAnimationFrame };
	let nextFrame = 0, left = 60, measures = 0, closed = 0;
	const frames = new Map<number, FrameRequestCallback>();
	Object.assign(globalThis, {
		requestAnimationFrame: (fn: FrameRequestCallback) => { const id = ++nextFrame; frames.set(id, fn); return id; },
		cancelAnimationFrame: (id: number) => frames.delete(id),
	});
	const frame = () => act(async () => {
		assert.equal(frames.size, 1);
		const [id, fn] = frames.entries().next().value!;
		frames.delete(id); fn(performance.now());
	});
	f.anchor.getBoundingClientRect = () => ({ top: 20, bottom: 60, left, right: left + 40 } as DOMRect);
	try {
		await act(async () => {
			f.ui.openPopover(f.anchor, { title: "Exact anchor", align: "left", content: document.createElement("div"), onClose: () => { closed++; } }, { signal: f.caller.signal });
		});
		const popup = f.popup()!;
		assert.equal(popup.style.left, "60px");
		Object.defineProperty(popup, "scrollHeight", { get() { measures++; return 60; } });
		await frame(); await frame(); assert.equal(measures, 0);
		left += 50;
		await frame(); assert.equal(measures, 1); assert.equal(popup.style.left, "110px");
		await frame(); assert.equal(measures, 1);
		f.anchor.hidden = true;
		await frame(); assert.equal(measures, 1); assert.equal(f.popup(), null); assert.equal(closed, 0); assert.equal(frames.size, 0);
		f.anchor.hidden = false;
		assert.equal(f.popup(), null); assert.equal(f.store.getSnapshot().length, 0);
	} finally {
		await act(async () => { f.caller.abort(); });
		Object.assign(globalThis, saved);
	}
}));

it("owned popovers respect leaf Escape, close descendants with their mount, and cannot escape to a covered page", () => fixture(async f => {
	const calls: string[] = [];
	let dialog!: ReturnType<typeof f.ui.openDialog>, child!: HTMLElement, modalAnchor!: HTMLElement;
	await act(async () => {
		dialog = f.ui.openDialog({ title: "Owning dialog", content(container) {
			modalAnchor = document.createElement("button"); container.append(modalAnchor);
		} }, { signal: f.caller.signal });
	});
	await act(async () => {
		f.ui.openPopover(f.anchor, { title: "Covered", content: document.createElement("div") }, { signal: f.caller.signal });
		modalAnchor.focus();
		f.ui.openPopover(modalAnchor, { title: "Parent", content(container) {
			child = document.createElement("button"); container.append(child);
		}, onClose: () => { calls.push("parent"); } }, { signal: f.caller.signal });
	});
	const parent = f.popup()!;
	assert.equal(parent.getAttribute("aria-label"), "Parent");
	assert.ok(parent.closest("[data-interaction-popup-host]"));
	const openChild = () => f.ui.openPopover(child, { title: "Child", content(container) {
		const button = document.createElement("button"); container.append(button);
	}, onClose: () => { calls.push("child"); } }, { signal: f.caller.signal });
	await act(async () => { openChild(); });
	const nested = document.querySelector<HTMLElement>('[aria-label="Child"]')!;
	assert.equal(nested.parentElement, parent.parentElement);
	const leaf = nested.querySelector("button")!;
	await act(async () => { f.event(leaf, "pointerdown"); });
	assert.deepEqual(calls, [], "pointer inside descendant does not close parent");
	leaf.addEventListener("keydown", e => e.stopPropagation(), { once: true });
	await act(async () => { f.event(leaf, "keydown", { key: "Escape" }); });
	assert.equal(nested.isConnected, true);
	await act(async () => { f.event(leaf, "keydown", { key: "Escape" }); });
	assert.deepEqual(calls, ["child"]); assert.equal(document.activeElement, child); assert.equal(nested.isConnected, false);
	await act(async () => { openChild(); });
	await act(async () => { dialog.dispose(); });
	assert.equal(parent.isConnected, false); assert.equal(f.popup(), null);
	assert.deepEqual(calls, ["child"], "retirement of dialog content is silent");
}));
