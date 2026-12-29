/**
 * Panel focus and scrolling shortcuts (components/panel-focus.ts and
 * key-scroll.ts) through the real dispatcher. linkedom has no capture phase,
 * focus events, layout or animation frames, so the fixture supplies them.
 */
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { afterEach, describe, it } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { useEnterSubmits } from "../components/enter-submits.ts";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { fieldKeepsKey, focusNeighbourPanel, trackPanels } from "../components/panel-focus.ts";
import { IS_MAC } from "../src/core/keyboard.ts";
import { ARRIVAL_MS } from "../components/arrival-flash";
import { useFieldCycle } from "../components/field-cycle";
import { setTimeout as delay } from "node:timers/promises";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

const LAYOUT = `
<aside data-lh-panel="sidebar" id="sidebar" data-x="0" data-w="200">
	<div id="sidebar-list" data-scroll data-h="400" data-content="900"><button id="session">Session</button></div>
</aside>
<div data-lh-panel="main" id="main" data-x="200" data-w="600">
	<div id="transcript" data-scroll data-h="600" data-content="3000">
		<pre id="code" data-scroll data-h="100" data-content="300"><button id="copy">Copy</button></pre>
	</div>
	<textarea id="composer" data-scroll data-h="80" data-content="200"></textarea>
</div>
<aside data-lh-panel="side" id="side" data-x="800" data-w="300">
	<div id="side-entry" data-right-panel-entry>
		<div id="side-list" data-scroll data-h="500" data-content="1500"></div>
		<button id="side-button">Side</button>
		<input id="side-input" />
	</div>
</aside>`;

async function page(overrides: Record<string, string> = {}) {
	const dom = parseHTML(`<html><body><div id="root"></div>${LAYOUT}</body></html>`);
	const { window, document } = dom;
	let clock = 1000;
	const frames = new Map<number, (now: number) => void>();
	let nextFrame = 0;
	const store = new Map([["lh:keymap", JSON.stringify(overrides)]]);
	const style = (element: HTMLElement) => ({ display: "block", visibility: "visible", zIndex: "auto", opacity: "1",
		position: "static", overflow: "visible", overflowY: element.hasAttribute("data-scroll") ? "auto" : "visible",
		paddingLeft: "0px", paddingRight: "0px", marginLeft: "0px", marginRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px" });
	class Wheel extends window.Event {
		deltaY: number;
		constructor(type: string, init: { deltaY: number }) { super(type); this.deltaY = init.deltaY; }
	}
	// linkedom's window reads and writes the real global, so everything goes
	// through the saved-and-restored list.
	const globals: Record<string, unknown> = { React, window, document, Node: window.Node, Element: window.Element,
		HTMLElement: window.HTMLElement, CustomEvent: window.CustomEvent, MutationObserver: window.MutationObserver,
		NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 }, getComputedStyle: style, IS_REACT_ACT_ENVIRONMENT: true,
		innerWidth: 1200, WheelEvent: Wheel,
		localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem() {}, removeItem() {} },
		performance: { now: () => clock, measure() {}, mark() {}, clearMarks() {}, clearMeasures() {} },
		requestAnimationFrame: (run: (now: number) => void) => { frames.set(++nextFrame, run); return nextFrame; },
		cancelAnimationFrame: (id: number) => { frames.delete(id); },
	};
	const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

	const capture = new Map<string, Set<EventListener>>();
	const add = window.addEventListener, remove = window.removeEventListener;
	const isCapture = (options: unknown) => options === true || !!(options as AddEventListenerOptions | undefined)?.capture;
	window.addEventListener = ((type: string, listener: EventListener, options?: unknown) => {
		if (!isCapture(options)) return add(type, listener);
		if (!capture.has(type)) capture.set(type, new Set());
		capture.get(type)!.add(listener);
	}) as typeof window.addEventListener;
	window.removeEventListener = ((type: string, listener: EventListener, options?: unknown) => {
		if (isCapture(options)) capture.get(type)?.delete(listener);
		else remove(type, listener);
	}) as typeof window.removeEventListener;
	const shadowRoot = (node: EventTarget) => {
		const root = (node as Node).getRootNode?.() as ShadowRoot | undefined;
		return root?.nodeType === 11 ? root : undefined;
	};
	/** `within` is the shadow root an event never leaves. */
	function fire(type: string, target: EventTarget, extra: Record<string, unknown> = {}, within?: ShadowRoot) {
		const event = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), extra);
		const path: unknown[] = [];
		for (let node = target as Node | null; node && node !== within; node = node.parentNode ?? (node as ShadowRoot).host) path.push(node);
		path.push(within ?? window);
		// Outside its shadow tree an event's target is the host.
		let seen = target;
		while (shadowRoot(seen)) seen = shadowRoot(seen)!.host;
		Object.defineProperty(event, "composedPath", { value: () => path });
		Object.defineProperty(event, "target", { configurable: true, get: () => seen, set() {} });
		for (const listener of within ? [] : [...capture.get(type) ?? []]) {
			listener.call(window, event);
			if (event.cancelBubble) return event;
		}
		seen = target;
		target.dispatchEvent(event);
		// linkedom's bubbling ends at a shadow root; a browser's goes on.
		for (let node = target; !within && !event.cancelBubble && shadowRoot(node);) {
			node = seen = shadowRoot(node)!.host;
			node.dispatchEvent(event);
		}
		return event;
	}

	let active: HTMLElement = document.body;
	const proto = window.HTMLElement.prototype;
	const originals = new Map<string, PropertyDescriptor | undefined>();
	const define = (name: string, descriptor: PropertyDescriptor) => {
		originals.set(name, Object.getOwnPropertyDescriptor(proto, name));
		Object.defineProperty(proto, name, { configurable: true, ...descriptor });
	};
	const number = (element: Element, name: string) => Number(element.getAttribute(name) ?? 0);
	const tops = new Map<Element, number>();
	const clamp = (element: Element, top: number) =>
		Math.max(0, Math.min(top, number(element, "data-content") - number(element, "data-h")));
	define("focus", { writable: true, value(this: HTMLElement) {
		// A closed dialog of an earlier page restores its focus on a timer.
		if (active === this || this.ownerDocument !== document) return;
		// Focus moving inside one shadow root is not seen outside it.
		const within = shadowRoot(this) === shadowRoot(active) ? shadowRoot(this) : undefined;
		fire("focusout", active, {}, within);
		active = this;
		fire("focusin", this, {}, within);
	} });
	define("getBoundingClientRect", { writable: true, value(this: HTMLElement) {
		const left = number(this, "data-x"), width = number(this, "data-w"), height = number(this, "data-h") || 100;
		return { left, width, right: left + width, top: 0, height, bottom: height };
	} });
	define("clientHeight", { get(this: HTMLElement) { return number(this, "data-h"); } });
	define("clientWidth", { get(this: HTMLElement) { return this.hasAttribute("data-h") ? 100 : 0; } });
	define("scrollHeight", { get(this: HTMLElement) { return number(this, "data-content"); } });
	define("scrollTop", { get(this: HTMLElement) { return tops.get(this) ?? 0; },
		set(this: HTMLElement, top: number) { tops.set(this, clamp(this, top)); } });
	define("scrollTo", { writable: true, value(this: HTMLElement, { top }: { top: number }) { this.scrollTop = top; } });
	define("scrollBy", { writable: true, value(this: HTMLElement, { top }: { top: number }) { this.scrollTop += top; } });
	Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });
	// React's legacy input fallback, and Chromium's lower-casing of attributes.
	define("attachEvent", { writable: true, value() {} });
	define("detachEvent", { writable: true, value() {} });
	const setAttribute = proto.setAttribute;
	define("setAttribute", { writable: true, value(this: HTMLElement, name: string, value: string) { setAttribute.call(this, name.toLowerCase(), value); } });

	const runs: string[] = [];
	let controller!: InteractionLayersController;
	const fields = () => ["composer", "side-input"].map(id => document.getElementById(id) as HTMLElement);
	function Action() { controller = useInteractionLayers(); useEnterSubmits(() => { runs.push("main"); }); useFieldCycle(fields); return null; }
	const router = { bfcacheId: "navigation-fixture", back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
	let root!: Root;
	await act(async () => {
		root = createRoot(document.getElementById("root")!);
		root.render(<InteractionLayersProvider><AppRouterContext.Provider value={router}>
			<KeyboardShortcuts /><Action />
		</AppRouterContext.Provider></InteractionLayersProvider>);
	});
	cleanup = async () => {
		await act(async () => root.unmount());
		for (const [name, descriptor] of originals) {
			if (descriptor) Object.defineProperty(proto, name, descriptor);
			else Reflect.deleteProperty(proto, name);
		}
		window.addEventListener = add; window.removeEventListener = remove;
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	const get = (id: string) => document.getElementById(id) as HTMLElement;
	const outlines = () => [...document.querySelectorAll<HTMLElement>(".lh-focus-flash")];
	const arrow = (side: "Left" | "Right", extra: Record<string, unknown> = {}) => {
		const event = fire("keydown", active, { key: `Arrow${side}`, code: `Arrow${side}`, altKey: true, ...extra });
		fire("keyup", active, { key: `Arrow${side}`, code: `Arrow${side}` });
		return event;
	};
	return {
		window, document, get, runs, fire, arrow,
		get controller() { return controller; },
		/** Takes the app shell away, leaving the page. */
		unmount: () => act(async () => root.unmount()),
		/** A menu open over the page, owned by the given element. */
		openMenu(element: HTMLElement) {
			controller.register({ id: "menu", kind: "popup", rootRef: { current: element }, anchorRef: { current: null }, onClose: () => "blocked" });
		},
		/** A full-page view over the main column, shaped like a plugin's: its
		 * layer root has no box of its own, the frame inside it does. */
		openCover() {
			// The chat page's shape: the view is in its body, the panel beside it.
			document.body.setAttribute("data-page-frame", "");
			get("main").setAttribute("data-page-main-body", "");
			get("side").setAttribute("data-right-panel", "");
			const root = document.createElement("div");
			root.id = "cover";
			root.innerHTML = '<div data-page-surface-frame id="cover-frame"><div id="cover-list" data-scroll data-h="600" data-content="2000"></div></div>';
			get("main").append(root);
			return controller.register({ id: "cover", kind: "view", coversPage: true, rootRef: { current: root }, anchorRef: { current: null }, onClose: () => "closed" });
		},
		/** Plugin content in an open shadow root, appended to the element. */
		shadow(parent: string, html: string) {
			const host = document.createElement("div");
			get(parent).append(host);
			const root = host.attachShadow({ mode: "open" });
			root.innerHTML = html;
			return { host, get: (id: string) => root.querySelector(`#${id}`) as unknown as HTMLElement };
		},
		/** Markup appended to the element. */
		add(parent: string, html: string) {
			const box = document.createElement("div");
			box.innerHTML = html;
			get(parent).append(box);
		},
		focused: () => active.id,
		outlines,
		/** What is flashing, named by its left edge. */
		flashed: () => outlines().map(node => ({ "0px": "sidebar", "200px": "main", "800px": "side" })[node.style.left] ?? node.style.left),
		level: () => outlines()[0]?.style.zIndex,
		click(element: HTMLElement) { fire("pointerdown", element); element.focus(); },
		down(key: string, extra: Record<string, unknown> = {}) { return fire("keydown", active, { key, code: `Key${key.toUpperCase()}`, ...extra }); },
		up(key: string, extra: Record<string, unknown> = {}) { fire("keyup", active, { key, code: `Key${key.toUpperCase()}`, ...extra }); },
		/** Run animation frames for this long. */
		wait(ms: number) {
			for (const end = clock + ms; clock < end;) {
				clock += 10;
				const due = [...frames]; frames.clear();
				for (const [, run] of due) run(clock);
			}
		},
	};
}

describe("panel focus shortcuts", () => {
	it("moves to the neighbouring panel without wrapping and flashes it", async () => {
		const f = await page();
		assert.equal(f.arrow("Right").defaultPrevented, true);
		assert.equal(f.focused(), "side-entry");
		assert.deepEqual(f.flashed(), ["side"]);
		const [first] = f.outlines();
		assert.equal(f.arrow("Right").defaultPrevented, true, "the outer panel still claims it, so a browser never goes Back");
		assert.equal(f.focused(), "side-entry");
		assert.deepEqual(f.flashed(), ["side"], "the outer panel flashes again, to show where you are");
		assert.notEqual(f.outlines()[0], first, "a second move restarts the flash");
		f.arrow("Left");
		assert.equal(f.focused(), "main");
		assert.deepEqual(f.flashed(), ["main"]);
		f.arrow("Left");
		assert.equal(f.focused(), "sidebar");
		assert.deepEqual(f.flashed(), ["sidebar"], "only one panel flashes");
	});

	it("flashes for a moment, and never for a click", async () => {
		const f = await page();
		f.click(f.get("composer")); f.click(f.get("side-button"));
		assert.deepEqual(f.flashed(), []);
		f.arrow("Left");
		assert.deepEqual(f.flashed(), ["main"]);
		await delay(ARRIVAL_MS + 50);
		assert.deepEqual(f.flashed(), []);
	});

	it("flashes the field Tab lands in", async () => {
		const f = await page();
		const tab = () => f.down("Tab", { code: "Tab" });
		f.click(f.get("session"));
		await act(async () => { tab(); });
		assert.equal(f.focused(), "composer");
		assert.equal(f.outlines().length, 1);
		const [first] = f.outlines();
		await act(async () => { tab(); });
		assert.equal(f.focused(), "side-input");
		assert.equal(f.outlines().length, 1);
		assert.notEqual(f.outlines()[0], first);
	});

	it("skips a hidden panel and opens nothing", async () => {
		const f = await page();
		f.get("side").setAttribute("hidden", "");
		f.get("sidebar").setAttribute("aria-hidden", "true");
		f.arrow("Right"); f.arrow("Left");
		assert.equal(f.focused(), "");
		assert.deepEqual(f.flashed(), ["main"], "with nowhere to go, the page's own panel shows");
		assert.equal(f.get("side").hasAttribute("hidden"), true);
	});

	it("returns to where focus last was, and a held key moves once", async () => {
		const f = await page();
		f.click(f.get("composer"));
		f.arrow("Right");
		f.click(f.get("side-button"));
		f.arrow("Left");
		assert.equal(f.focused(), "composer");
		f.arrow("Left", { repeat: true });
		assert.equal(f.focused(), "composer");
		f.arrow("Right");
		assert.equal(f.focused(), "side-button");
	});

	it("does not choose the control it returns to, so Enter runs the main action", async () => {
		const f = await page();
		f.click(f.get("session"));
		f.click(f.get("composer"));
		f.arrow("Left");
		assert.equal(f.focused(), "session");
		const event = f.down("Enter", { code: "Enter" });
		assert.equal(event.defaultPrevented, true);
		assert.deepEqual(f.runs, ["main"]);
	});

	it("leaves the arrows to a field with text, not to an empty one or another binding", async () => {
		const f = await page();
		f.click(f.get("side-input"));
		(f.get("side-input") as HTMLInputElement).value = "two words";
		if (IS_MAC) {
			assert.equal(f.arrow("Left").defaultPrevented, false);
			assert.equal(f.focused(), "side-input");
		}
		(f.get("side-input") as HTMLInputElement).value = "";
		assert.equal(f.arrow("Left").defaultPrevented, true);
		assert.equal(f.focused(), "main");
		await cleanup!(); cleanup = undefined;

		const rebound = await page({ "focus-panel-left": "mod+j", "toggle-question-thread": "" });
		rebound.click(rebound.get("side-input"));
		(rebound.get("side-input") as HTMLInputElement).value = "two words";
		rebound.down("j", { metaKey: true });
		assert.equal(rebound.focused(), "main");
	});

	it("keeps only the combinations that edit text on each platform", async () => {
		const f = await page();
		const field = f.get("side-input") as HTMLInputElement;
		field.value = "two words";
		const kept = (mac: boolean, key: string, modifiers: Partial<KeyboardEvent>, origin: HTMLElement = field) =>
			fieldKeepsKey({ key, altKey: false, ctrlKey: false, metaKey: false, ...modifiers } as KeyboardEvent, origin, mac);
		for (const key of ["ArrowLeft", "ArrowRight"]) {
			assert.equal(kept(true, key, { altKey: true }), true, "⌥+arrow jumps by word");
			assert.equal(kept(true, key, { metaKey: true }), true, "⌘+arrow goes to the line's end");
			assert.equal(kept(false, key, { altKey: true }), false, "Alt+arrow edits nothing");
			assert.equal(kept(false, key, { ctrlKey: true }), true, "Ctrl+arrow jumps by word");
			assert.equal(kept(false, key, { metaKey: true }), false);
		}
		assert.equal(kept(false, "Backspace", { altKey: true }), true, "Windows undoes with it");
		assert.equal(kept(false, "Delete", { ctrlKey: true }), true);
		assert.equal(kept(false, "ArrowLeft", { ctrlKey: true }, f.get("session")), false, "not a field");
		field.value = "";
		assert.equal(kept(false, "ArrowLeft", { ctrlKey: true }), false);
	});

	it("keeps a control the keyboard had walked to, until a click in between", async () => {
		const f = await page();
		f.arrow("Right");
		f.fire("keydown", f.get("side-entry"), { key: "ArrowRight" });
		f.get("side-button").focus();
		f.fire("keyup", f.get("side-button"), { key: "ArrowRight" });
		f.arrow("Left"); f.arrow("Right");
		assert.equal(f.focused(), "side-button");
		assert.equal(f.down("Enter", { code: "Enter" }).defaultPrevented, false, "the button's own press");
		assert.deepEqual(f.runs, []);
		f.up("Enter", { code: "Enter" });
		f.arrow("Left");
		f.click(f.get("transcript"));
		f.arrow("Right");
		assert.equal(f.focused(), "side-button");
		assert.equal(f.down("Enter", { code: "Enter" }).defaultPrevented, true);
		assert.deepEqual(f.runs, ["main"]);
	});

	it("never takes a key the learner saved for another action", async () => {
		const f = await page({ "toggle-dictation": "alt+arrowleft" });
		let dictation = 0;
		f.window.addEventListener("lh:kbd-toggle-dictation", () => { dictation++; });
		f.arrow("Left");
		assert.equal(dictation, 1);
		assert.equal(f.focused(), "");
	});

	it("does nothing behind a dialog", async () => {
		const f = await page();
		await act(async () => { f.down("?", { code: "Slash" }); });
		assert.ok(f.document.querySelector("[data-testid='cheat-sheet']"));
		const before = f.focused();
		f.arrow("Right");
		assert.equal(f.focused(), before);
		assert.deepEqual(f.flashed(), []);
	});

	it("leaves the keys to an open menu", async () => {
		const f = await page(SCROLL);
		await act(async () => f.openMenu(f.get("sidebar-list")));
		assert.equal(f.arrow("Right").defaultPrevented, false);
		assert.equal(f.down("]").defaultPrevented, false);
		assert.equal(f.focused(), "");
		assert.equal(f.get("transcript").scrollTop, 0);
	});
});

describe("panels behind a full-page view", () => {
	it("moves into the view, not back to the control it covers", async () => {
		const f = await page();
		f.click(f.get("composer"));
		f.arrow("Left");
		f.openCover();
		f.arrow("Right");
		assert.equal(f.focused(), "cover-frame");
	});

	it("still returns to the sidebar's control, which the view does not cover", async () => {
		const f = await page();
		f.click(f.get("session"));
		f.click(f.get("composer"));
		f.openCover();
		f.arrow("Left");
		assert.equal(f.focused(), "session");
	});

	it("scrolls the view, not what it covers, and still scrolls the sidebar", async () => {
		const f = await page({ "scroll-half-down": "]" });
		f.click(f.get("copy"));
		f.openCover();
		f.down("]");
		assert.equal(f.get("cover-list").scrollTop, 300);
		assert.equal(f.get("code").scrollTop, 0);
		assert.equal(f.get("transcript").scrollTop, 0);
		f.click(f.get("session"));
		f.down("]");
		assert.equal(f.get("sidebar-list").scrollTop, 200);
	});
});

describe("panels holding shadow roots", () => {
	const BUTTONS = '<button id="first">First</button><button id="second">Second</button>';

	it("returns to the control last focused inside one", async () => {
		const f = await page();
		const inside = f.shadow("side-entry", BUTTONS);
		f.click(inside.get("first"));
		f.click(inside.get("second"));
		f.arrow("Left");
		f.arrow("Right");
		assert.equal(f.focused(), "second");
	});

	it("does not return into a tab that has gone to the background", async () => {
		const f = await page();
		f.add("side", '<div id="other-entry" data-right-panel-entry hidden></div>');
		const inside = f.shadow("side-entry", BUTTONS);
		f.click(inside.get("first"));
		f.arrow("Left");
		f.get("side-entry").setAttribute("hidden", "");
		f.get("other-entry").removeAttribute("hidden");
		f.arrow("Right");
		assert.equal(f.focused(), "other-entry");
		assert.deepEqual(f.flashed(), ["side"]);
	});

	it("scrolls a panel's shadow content rather than the page, also with a view over the page", async () => {
		const f = await page({ "scroll-half-down": "]" });
		f.get("side-list").removeAttribute("data-scroll");
		const inside = f.shadow("side-entry", '<div id="list" data-scroll data-h="400" data-content="1500"></div>');
		f.click(f.get("composer"));
		f.arrow("Right");
		f.down("]");
		assert.equal(inside.get("list").scrollTop, 200);
		assert.equal(f.get("transcript").scrollTop, 0);
		f.openCover();
		f.down("]");
		assert.equal(inside.get("list").scrollTop, 400, "the side panel is beside the view");
		assert.equal(f.get("cover-list").scrollTop, 0);
	});

	it("scrolls the shadow area holding the focused content, slotted or its own", async () => {
		const f = await page({ "scroll-half-down": "]" });
		const inside = f.shadow("side-entry", '<div id="own" data-scroll data-h="100" data-content="500"><button id="inner">Inner</button></div>'
			+ '<div id="holder" data-scroll data-h="80" data-content="500"><slot id="slot"></slot></div>');
		f.click(inside.get("inner"));
		f.down("]");
		assert.equal(inside.get("own").scrollTop, 50);
		const slotted = f.document.createElement("button");
		slotted.id = "slotted";
		inside.host.append(slotted);
		Object.defineProperty(slotted, "assignedSlot", { value: inside.get("slot") });
		f.click(slotted);
		f.down("]");
		assert.equal(inside.get("holder").scrollTop, 40);
		assert.equal(f.get("side-list").scrollTop, 0);
	});
});

describe("shadow roots after the app shell is gone", () => {
	it("leaves focus moves inside them alone", async () => {
		const f = await page();
		const inside = f.shadow("side-entry", '<button id="first">First</button><button id="second">Second</button>');
		f.click(inside.get("first"));
		assert.equal(inside.get("first").hasAttribute("data-lh-mouse-focus"), true);
		await f.unmount();
		f.fire("pointerdown", inside.get("second"));
		inside.get("second").focus();
		assert.equal(inside.get("second").hasAttribute("data-lh-mouse-focus"), false, "focus origin");
		const release = trackPanels(f.window as unknown as Window);
		focusNeighbourPanel(f.document as unknown as Document, f.get("composer"), 1, null);
		assert.equal(f.focused(), "first", "panel memory");
		release();
	});
});

describe("which panel the learner is in", () => {
	const FLOAT = '<div data-lh-floating-window><div id="float-list" data-scroll data-h="700" data-content="2000"></div><button id="float-button">Float</button></div>';

	it("is the last one pressed in when nothing holds focus", async () => {
		const f = await page({ "scroll-half-down": "]" });
		f.fire("pointerdown", f.get("side-list"));
		f.down("]");
		assert.equal(f.get("side-list").scrollTop, 250);
		f.get("side").setAttribute("hidden", "");
		f.arrow("Left");
		assert.equal(f.focused(), "sidebar", "a panel that has closed counts as the page");
	});

	it("does not return to a control that has moved to another panel", async () => {
		const f = await page();
		f.click(f.get("side-button"));
		f.arrow("Left");
		f.get("main").append(f.get("side-button"));
		f.arrow("Right");
		assert.equal(f.focused(), "side-entry");
	});

	it("does not remember a floating window's control or a frame for the panel around it", async () => {
		const f = await page();
		f.add("main", FLOAT + '<iframe id="frame"></iframe>');
		f.click(f.get("composer"));
		f.click(f.get("float-button"));
		f.get("frame").focus();
		f.arrow("Right"); f.arrow("Left");
		assert.equal(f.focused(), "composer");
	});

	it("does not remember a control in a floating window's shadow root", async () => {
		const f = await page();
		f.add("main", '<div data-lh-floating-window><div id="float-body"></div></div>');
		const inside = f.shadow("float-body", '<button id="floating">Float</button>');
		f.click(f.get("composer"));
		f.click(inside.get("floating"));
		f.arrow("Right"); f.arrow("Left");
		assert.equal(f.focused(), "composer");
	});

	it("skips a panel with no width", async () => {
		const f = await page();
		f.click(f.get("composer"));
		f.get("sidebar").setAttribute("data-w", "0");
		f.arrow("Left");
		assert.equal(f.focused(), "composer");
	});

	it("flashes over a view that covers the column", async () => {
		const f = await page();
		f.arrow("Right"); f.arrow("Left");
		assert.equal(f.level(), "59", "under floating windows");
		const close = f.openCover();
		f.arrow("Right"); f.arrow("Left");
		assert.equal(f.level(), "101");
		f.arrow("Left");
		assert.equal(f.level(), "59", "the sidebar is not covered");
		close();
		f.arrow("Right");
		assert.equal(f.level(), "59");
	});

	it("takes the flash with the app shell", async () => {
		const f = await page();
		f.arrow("Right");
		await f.unmount();
		assert.deepEqual(f.flashed(), []);
	});

	it("scrolls a floating window only for a learner in it", async () => {
		const f = await page({ "scroll-half-down": "]" });
		f.add("main", FLOAT);
		f.down("]");
		assert.equal(f.get("transcript").scrollTop, 300);
		assert.equal(f.get("float-list").scrollTop, 0);
		f.click(f.get("float-button"));
		f.down("]");
		assert.equal(f.get("float-list").scrollTop, 350);
	});

	it("scrolls nothing while a menu is open, even by a shortcut with a modifier", async () => {
		const f = await page({ "scroll-half-down": "mod+]" });
		f.add("main", '<div id="menu"><div id="menu-list" data-scroll data-h="100" data-content="500"><button id="item">Item</button></div></div>');
		f.click(f.get("item"));
		f.openMenu(f.get("menu"));
		f.down("]", { ctrlKey: true, metaKey: IS_MAC });
		assert.equal(f.get("menu-list").scrollTop, 0);
		assert.equal(f.get("transcript").scrollTop, 0);
	});
});

const SCROLL = { "scroll-up": "mod+u", "scroll-down": "j", "scroll-half-up": "[", "scroll-half-down": "]" };

describe("scroll shortcuts", () => {
	it("jumps half a page in the learner's panel, else the page's, and repeats", async () => {
		const f = await page(SCROLL);
		f.down("]");
		assert.equal(f.get("transcript").scrollTop, 300);
		f.down("]", { repeat: true });
		assert.equal(f.get("transcript").scrollTop, 600);
		f.click(f.get("side-button"));
		f.down("]");
		assert.equal(f.get("side-list").scrollTop, 250);
		f.fire("pointerdown", f.get("session")); f.get("session").focus();
		f.down("]");
		assert.equal(f.get("sidebar-list").scrollTop, 200);
		assert.equal(f.get("transcript").scrollTop, 600);
	});

	it("prefers the scroll area around the focused control, but not a field's own", async () => {
		const f = await page(SCROLL);
		f.click(f.get("copy"));
		f.down("]");
		assert.equal(f.get("code").scrollTop, 50);
		assert.equal(f.get("transcript").scrollTop, 0);
		f.click(f.get("composer"));
		assert.equal(f.down("]").defaultPrevented, false, "a one-key shortcut types in the field");
		assert.equal(f.get("transcript").scrollTop, 0);
		await cleanup!(); cleanup = undefined;

		const modified = await page({ "scroll-half-down": "mod+]" });
		modified.click(modified.get("composer"));
		modified.down("]", { ctrlKey: true });
		assert.equal(modified.get("composer").scrollTop, 0);
		assert.equal(modified.get("transcript").scrollTop, 300);
	});

	it("falls back to the page when the panel has nothing to scroll", async () => {
		const f = await page(SCROLL);
		f.get("side-list").removeAttribute("data-scroll");
		f.click(f.get("side-button"));
		f.down("]");
		assert.equal(f.get("transcript").scrollTop, 300);
	});

	it("stops the transcript following only when scrolling up", async () => {
		const f = await page(SCROLL);
		const wheels: number[] = [];
		f.get("transcript").addEventListener("wheel", event => wheels.push((event as WheelEvent).deltaY));
		f.down("]");
		assert.deepEqual(wheels, []);
		f.down("[");
		assert.deepEqual(wheels, [-1]);
	});

	it("scrolls steadily while the key is held and stops when it is let go", async () => {
		const f = await page(SCROLL);
		f.down("j");
		f.wait(100);
		assert.equal(f.get("transcript").scrollTop, 90);
		f.down("j", { repeat: true });
		f.wait(100);
		assert.equal(f.get("transcript").scrollTop, 180);
		f.up("j");
		f.wait(100);
		assert.equal(f.get("transcript").scrollTop, 180);
		f.down("j");
		f.wait(100);
		f.fire("blur", f.window as unknown as EventTarget);
		f.wait(100);
		assert.equal(f.get("transcript").scrollTop, 270);
	});

	it("keeps a ⌘ scroll alive on repeats, since macOS may never report the release", async () => {
		const f = await page(SCROLL);
		f.get("transcript").scrollTop = 2400;
		const top = () => f.get("transcript").scrollTop;
		f.down("u", { metaKey: true });
		f.wait(600);
		assert.equal(top(), 2400 - 540);
		for (let repeat = 0; repeat < 5; repeat++) { f.down("u", { metaKey: true, repeat: true }); f.wait(100); }
		assert.equal(top(), 2400 - 990);
		f.wait(1000);
		const stopped = top();
		assert.ok(stopped > 2400 - 990 - 250 && stopped < 2400 - 990, `stopped shortly after the last repeat, at ${stopped}`);
		f.wait(500);
		assert.equal(top(), stopped);
		f.down("u", { metaKey: true });
		f.wait(2000);
		assert.ok(stopped - top() >= 620 && stopped - top() <= 640, "no repeat came, so it gave up after 0.7 s");
		f.down("u", { metaKey: true });
		f.wait(100);
		f.up("Meta");
		const released = top();
		f.wait(200);
		assert.equal(top(), released);
	});
});
