/** The phone layout's behavior: long press, keyboard height and the sidebar overlay. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { PhoneRuntime, isPhone, trackLongPress } from "../components/phone.ts";
import { SidebarProvider, useSidebar } from "../components/sidebar.tsx";

const NativeEvent = globalThis.Event;
const names = ["window", "document", "navigator", "localStorage", "HTMLElement", "Element", "Node", "Event", "MouseEvent", "requestAnimationFrame", "cancelAnimationFrame"] as const;
const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
let dom: ReturnType<typeof parseHTML>;
let viewport: EventTarget & { height: number; scale: number; offsetTop: number };
let store: Map<string, string>;

function install(phone: boolean, userAgent = "iPhone") {
	dom = parseHTML("<!doctype html><html><body><div id=root></div></body></html>");
	store = new Map();
	viewport = Object.assign(new EventTarget(), { height: 850, scale: 1, offsetTop: 0 });
	Object.assign(dom.window, {
		matchMedia: (query: string) => ({ matches: phone && query.includes("48rem"), addEventListener() {}, removeEventListener() {} }),
		visualViewport: viewport, innerHeight: 850, innerWidth: phone ? 393 : 1200, scrollY: 0, scrollTo() {},
	});
	const values: Record<string, unknown> = {
		window: dom.window, document: dom.document, navigator: { userAgent },
		localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) },
		HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, Event: dom.window.Event,
		MouseEvent: dom.window.MouseEvent ?? dom.window.Event,
		requestAnimationFrame: (run: () => void) => { run(); return 1; }, cancelAnimationFrame() {},
	};
	for (const name of names) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
	Object.assign(dom.window, { MouseEvent: values.MouseEvent });
}
beforeEach(() => install(true));
afterEach(() => {
	mock.timers.reset();
	for (const name of names) {
		const descriptor = saved[name];
		if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete (globalThis as Record<string, unknown>)[name];
	}
});

const pointer = (type: string, values: Record<string, unknown> = {}) =>
	Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), { pointerType: "touch", isPrimary: true, clientX: 20, clientY: 30, ...values });

describe("phone detection", () => {
	it("is a narrow browser, never the desktop app or a wide window", () => {
		assert.equal(isPhone(), true);
		install(true, "LearnHarness Electron/40");
		assert.equal(isPhone(), false);
		install(false);
		assert.equal(isPhone(), false);
	});
});

describe("long press", () => {
	it("opens a context menu, and the release does not activate the row", () => {
		mock.timers.enable({ apis: ["setTimeout"] });
		const row = dom.document.getElementById("root")!;
		let menus = 0;
		row.addEventListener("contextmenu", (event) => { event.preventDefault(); menus++; });
		const stop = trackLongPress(dom.document);
		row.dispatchEvent(pointer("pointerdown"));
		mock.timers.tick(500);
		assert.equal(menus, 1);
		row.dispatchEvent(pointer("pointerup"));
		// linkedom has no capture phase; a cancelled click is the observable half.
		const release = pointer("click"), tap = pointer("click");
		row.dispatchEvent(release);
		assert.equal(release.defaultPrevented, true);
		row.dispatchEvent(pointer("pointerdown"));
		row.dispatchEvent(pointer("pointerup"));
		row.dispatchEvent(tap);
		assert.equal(tap.defaultPrevented, false, "an ordinary tap still works");
		stop();
	});

	it("ignores scrolling, short taps and the mouse", () => {
		mock.timers.enable({ apis: ["setTimeout"] });
		const row = dom.document.getElementById("root")!;
		let menus = 0;
		row.addEventListener("contextmenu", () => menus++);
		const stop = trackLongPress(dom.document);
		row.dispatchEvent(pointer("pointerdown")); row.dispatchEvent(pointer("pointermove", { clientY: 60 })); mock.timers.tick(600);
		row.dispatchEvent(pointer("pointerdown")); mock.timers.tick(200); row.dispatchEvent(pointer("pointerup")); mock.timers.tick(600);
		row.dispatchEvent(pointer("pointerdown", { pointerType: "mouse" })); mock.timers.tick(600);
		assert.equal(menus, 0);
		stop();
	});
});

describe("visible height", () => {
	it("follows the keyboard, not a pinch zoom, and cleans up", async () => {
		const root = createRoot(dom.document.getElementById("root")!);
		const html = dom.document.documentElement;
		await act(async () => root.render(<PhoneRuntime />));
		assert.equal(html.style.getPropertyValue("--lh-visible-height"), "850px");
		assert.equal(html.hasAttribute("data-keyboard"), false);
		let revealed = 0;
		Object.defineProperty(dom.document, "activeElement", { configurable: true, value: { scrollIntoView: () => revealed++ } });
		viewport.height = 500; viewport.dispatchEvent(new NativeEvent("resize"));
		assert.equal(html.style.getPropertyValue("--lh-visible-height"), "500px");
		assert.equal(html.hasAttribute("data-keyboard"), true);
		assert.equal(revealed, 1, "the focused field stays visible");
		viewport.height = 300; viewport.scale = 2; viewport.dispatchEvent(new NativeEvent("resize"));
		assert.equal(html.style.getPropertyValue("--lh-visible-height"), "500px");
		await act(async () => root.unmount());
		assert.equal(html.hasAttribute("data-keyboard"), false);
	});
});

describe("sidebar", () => {
	it("starts closed on a phone and leaves the desktop preference alone", async () => {
		let sidebar!: ReturnType<typeof useSidebar>;
		const Probe = () => { sidebar = useSidebar(); return null; };
		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => root.render(<SidebarProvider><Probe /></SidebarProvider>));
		assert.equal(sidebar.open, false);
		await act(async () => sidebar.toggle());
		assert.equal(sidebar.open, true);
		await act(async () => sidebar.leave());
		assert.equal(sidebar.open, false);
		assert.equal(store.size, 0);
		await act(async () => root.unmount());
	});
});
