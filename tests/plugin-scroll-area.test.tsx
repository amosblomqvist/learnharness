import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { createPluginUiStore, PluginUiHost } from "../components/plugin-ui-host";
import { InteractionLayersProvider } from "../components/interaction-layers";
import { installModalDom } from "./modal-dom";
import type { PluginUi, PluginWidgetOptions } from "../src/core/plugin-ui";

const VIEW = 100;
/** The simulated DOM has no layout: content is as tall as its data-height. */
function layout(prototype: object) {
	const tops = new WeakMap<object, number>();
	const height = (element: HTMLElement) => Math.max(VIEW, ...[...element.querySelectorAll<HTMLElement>("[data-height]")].map(child => Number(child.dataset.height)));
	Object.defineProperties(prototype, {
		clientHeight: { configurable: true, get: () => VIEW },
		scrollHeight: { configurable: true, get(this: HTMLElement) { return height(this); } },
		scrollTop: { configurable: true, get(this: HTMLElement) { return Math.min(tops.get(this) ?? 0, height(this) - VIEW); },
			set(this: HTMLElement, top: number) { tops.set(this, Math.max(0, Math.min(top, height(this) - VIEW))); } },
	});
	return () => { for (const key of ["clientHeight", "scrollHeight", "scrollTop"]) Reflect.deleteProperty(prototype, key); };
}

async function fixture(run: (f: { ui: PluginUi; target: HTMLElement; options: PluginWidgetOptions; scope: AbortController; errors: unknown[] }) => Promise<void>) {
	const dom = parseHTML("<html><body><div id='root'></div><div id='target'></div></body></html>");
	const values = { React, window: dom.window, self: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		ResizeObserver: class { observe() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true };
	const saved = new Map(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	const restore = installModalDom(dom), unlayout = layout(dom.window.HTMLElement.prototype), scope = new AbortController(), lifetime = new AbortController();
	const store = createPluginUiStore(), errors: unknown[] = [], ui = store.createUi({ signal: lifetime.signal, onError: error => errors.push(error) });
	const root = createRoot(document.getElementById("root")!);
	try {
		await act(async () => root.render(<React.StrictMode><InteractionLayersProvider><PluginUiHost store={store} /></InteractionLayersProvider></React.StrictMode>));
		await run({ ui, target: document.getElementById("target")!, options: { signal: scope.signal }, scope, errors });
	} finally {
		await act(async () => { scope.abort(); lifetime.abort(); root.unmount(); });
		await new Promise(resolve => setTimeout(resolve, 5)); unlayout(); restore();
		for (const [key, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
}
function body(height: number, text = "") { const element = document.createElement("div"); element.dataset.height = String(height); element.textContent = text; return element; }
const scrollerOf = (target: HTMLElement) => target.querySelector<HTMLElement>(".lh-overlay-scroll-area > .lh-overlay-scroll")!;

test("a scroll area is the app's own scroller around plugin content, with a live position", () => fixture(async ({ ui, target, options, errors }) => {
	const content = body(500, "First word");
	let area!: ReturnType<PluginUi["mountScrollArea"]>;
	await act(async () => {
		area = ui.mountScrollArea(target, { content }, options);
		assert.equal(area.scrollTop, 0);
		area.scrollTop = 120;
		assert.equal(area.scrollTop, 120, "kept until the content is on the page");
	});
	const scroller = scrollerOf(target);
	assert.equal(scroller.contains(content), true);
	assert.equal(scroller.scrollTop, 120); assert.equal(area.scrollTop, 120);
	assert.ok(target.querySelector('[data-testid="overlay-scroll-thumb"]'), "the app's own bar");
	assert.match(scroller.className, /overscroll-contain/); assert.equal(scroller.getAttribute("tabindex"), "-1");
	assert.equal(scroller.getAttribute("role"), null);

	scroller.scrollTop = 260; assert.equal(area.scrollTop, 260, "reads what the learner scrolled to");
	const next = body(900); content.replaceChildren(next); area.scrollTop = 700;
	assert.equal(scroller.scrollTop, 700, "a redraw inside the content can be positioned in the same task");
	area.scrollTop = 5000; assert.equal(area.scrollTop, 800);

	await act(async () => area.update({ label: "Word details" }));
	assert.equal(scrollerOf(target), scroller); assert.equal(area.scrollTop, 800, "a label change keeps the position");
	assert.deepEqual([scroller.getAttribute("role"), scroller.getAttribute("aria-label")], ["region", "Word details"]);
	assert.deepEqual(errors, []);
}));

test("replacing a scroll area's content cleans the old one and starts at the top, or where asked", () => fixture(async ({ ui, target, options, errors }) => {
	const events: string[] = [];
	const content = (name: string, height: number) => (container: HTMLElement, signal: AbortSignal) => {
		const element = body(height, name); container.append(element); signal.addEventListener("abort", () => events.push(`${name} aborted`));
		return () => { events.push(`${name} cleaned`); };
	};
	let area!: ReturnType<PluginUi["mountScrollArea"]>;
	await act(async () => { area = ui.mountScrollArea(target, { content: content("a", 500) }, options); });
	area.scrollTop = 300; events.length = 0;
	await act(async () => { area.update({ content: content("b", 600) }); assert.equal(area.scrollTop, 0, "the accepted content's position, not the old one's"); });
	assert.equal(area.scrollTop, 0); assert.equal(scrollerOf(target).textContent, "b"); assert.deepEqual(events, ["a aborted", "a cleaned"]);
	await act(async () => { area.update({ content: content("c", 700) }); area.scrollTop = 450; assert.equal(area.scrollTop, 450); });
	assert.equal(area.scrollTop, 450); assert.equal(scrollerOf(target).textContent, "c");
	assert.deepEqual(errors, []);
}));

test("a position belongs to one replacement, not to the content object or to an older render", () => fixture(async ({ ui, target, options, errors }) => {
	const a = body(500, "a"), b = body(600, "b"), c = body(700, "c");
	let area!: ReturnType<PluginUi["mountScrollArea"]>;
	await act(async () => { area = ui.mountScrollArea(target, { content: a }, options); });
	await act(async () => {
		area.update({ content: b }); area.scrollTop = 230;
		area.update({ content: c }); area.update({ content: b });
		assert.equal(area.scrollTop, 0);
	});
	assert.equal(scrollerOf(target).textContent, "b"); assert.equal(area.scrollTop, 0, "the position set before the later replacements is gone");

	area.scrollTop = 90;
	await act(async () => { area.update({ content: c }); area.update({ content: b }); assert.equal(area.scrollTop, 0); area.scrollTop = 40; area.update({ label: "B" }); assert.equal(area.scrollTop, 40); });
	assert.equal(scrollerOf(target).textContent, "b"); assert.equal(area.scrollTop, 40, "going back to the content on the page is still a replacement");

	await act(async () => area.update({ content: container => {
		container.append(body(600, "passing"));
		area.update({ content: c }); area.scrollTop = 350;
		assert.equal(area.scrollTop, 350);
	} }));
	assert.equal(scrollerOf(target).textContent, "c"); assert.equal(area.scrollTop, 350, "the older content's render leaves the newer position alone");
	assert.deepEqual(errors, []);
}));

test("async content is positioned after it is added, not by an earlier position", () => fixture(async ({ ui, target, options, errors }) => {
	let finish!: () => void;
	const ready = new Promise<void>(resolve => { finish = resolve; });
	let area!: ReturnType<PluginUi["mountScrollArea"]>, added!: () => void;
	await act(async () => {
		area = ui.mountScrollArea(target, { content: async (container, signal) => { await ready; if (!signal.aborted) { container.append(body(700, "late")); added(); } } }, options);
		area.scrollTop = 350;
	});
	let before = -1;
	added = () => { before = area.scrollTop; area.scrollTop = 350; };
	await act(async () => finish());
	assert.equal(scrollerOf(target).textContent, "late"); assert.equal(before, 0); assert.equal(area.scrollTop, 350);
	assert.deepEqual(errors, []);
}));

test("a scroll area validates its props and is inert once its lifetime ends", () => fixture(async ({ ui, target, options, scope }) => {
	for (const props of [{ content: "text" }, { content: null }, { content: body(10), label: " " }, { content: body(10), label: 3 }]) {
		assert.throws(() => ui.mountScrollArea(target, props as never, options), TypeError);
	}
	assert.equal(target.children.length, 0);
	let area!: ReturnType<PluginUi["mountScrollArea"]>;
	await act(async () => { area = ui.mountScrollArea(target, { content: body(500) }, options); });
	area.scrollTop = 80;
	for (const top of [Number.NaN, Infinity, "5"]) assert.throws(() => { area.scrollTop = top as number; }, TypeError);
	assert.throws(() => area.update({ content: undefined }), TypeError); assert.equal(area.scrollTop, 80);
	await act(async () => scope.abort());
	assert.equal(target.children.length, 0); area.scrollTop = 50; assert.equal(area.scrollTop, 0);
	area.scrollTop = Number.NaN; assert.equal(area.scrollTop, 0, "every write is ignored, even an invalid one");
	const late = ui.mountScrollArea(target, { content: body(500) }, options);
	late.scrollTop = 50; assert.equal(late.scrollTop, 0); assert.equal(target.children.length, 0);
}));
