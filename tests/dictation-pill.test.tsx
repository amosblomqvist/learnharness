import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type { Dictation, DictationLanguageSwitch } from "../components/dictation.tsx";

// Popper chooses its browser layout effect at import time, as in the
// passive-tooltip fixtures. Each test still gets its own DOM.
const bootstrap = parseHTML("<html><body></body></html>");
const bootstrapSaved = new Map(["window", "document"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
Object.assign(globalThis, { window: bootstrap.window, document: bootstrap.document });
const { DictationBar } = await import("../components/dictation.tsx");
const { PluginDictationControl } = await import("../components/plugin-dictation.tsx");
const { hintText } = await import("../components/ui/hint.tsx");
for (const [key, descriptor] of bootstrapSaved) {
	if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
}

let root: Root;
let restore: () => void;
let dom: ReturnType<typeof parseHTML>;
beforeEach(() => {
	dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
	const style = (element: HTMLElement) => ({
		display: "block", visibility: "visible", position: "static", direction: "ltr", width: "80px", height: "24px",
		overflow: "visible", overflowX: "visible", overflowY: "visible", transform: "none", perspective: "none", filter: "none",
		backdropFilter: "none", contain: "none", willChange: "auto", boxSizing: "border-box", animationName: "none",
		paddingLeft: "0px", paddingRight: "0px", marginLeft: "0px", marginRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px",
		getPropertyValue: (key: string) => element.style.getPropertyValue(key),
	});
	const globals = {
		window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
		SVGElement: dom.window.SVGElement, ShadowRoot: dom.window.ShadowRoot, IS_REACT_ACT_ENVIRONMENT: true,
		getComputedStyle: style, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	Object.assign(dom.window, { getComputedStyle: style });
	const restoreModal = installModalDom(dom);
	const proto = dom.window.HTMLElement.prototype;
	Object.defineProperty(proto, "getBoundingClientRect", { configurable: true, value() {
		return { left: 100, top: 100, right: 180, bottom: 124, width: 80, height: 24, x: 100, y: 100, toJSON() {} };
	} });
	root = createRoot(document.querySelector("#root")!);
	restore = () => {
		restoreModal();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
		}
	};
});
afterEach(async () => { await act(async () => { root.unmount(); }); restore(); });

function recording(languageSwitch: DictationLanguageSwitch | null, switchLanguage: () => void = () => {}): Dictation {
	return {
		phase: "recording", destinationId: "main", toggleFor: () => {}, finishFor: async () => {}, error: null, setupRow: null,
		levelRef: { current: 0 }, active: true, toggle: () => {}, stop: () => {}, finish: async () => {}, cancel: () => {}, clearError: () => {},
		languageSwitch, switchLanguage,
	};
}

/** The hook's flip, without a microphone. */
function Flipping({ plugin = false }: { plugin?: boolean }) {
	const [pair, setPair] = useState<DictationLanguageSwitch>({ active: "en", first: "en", second: "zh" });
	const dictation = recording(pair, () => setPair(current => ({ ...current, active: current.active === current.first ? current.second : current.first })));
	return plugin ? <PluginDictationControl dictation={dictation} /> : <DictationBar dictation={dictation} />;
}

const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`);
const render = async (node: React.ReactNode) => { await act(async () => { root.render(node); }); };
const click = async (element: HTMLElement) => { await act(async () => { element.dispatchEvent(new dom.window.Event("click", { bubbles: true })); }); };

it("the pill shows the active language code between the red dot and the meter", async () => {
	await render(<DictationBar dictation={recording({ active: "zh", first: "en", second: "zh" })} />);
	const pill = get("dictation-language")!;
	assert.equal(pill.tagName, "BUTTON");
	assert.equal(pill.getAttribute("type"), "button");
	assert.equal(pill.textContent, "ZH");
	assert.equal(pill.getAttribute("aria-label"), "Dictating in Chinese. Switch language");
	const order = [...get("dictation-bar")!.children].map(child => child.getAttribute("data-testid") ?? (child.className.includes("animate-pulse") ? "dot" : child.getAttribute("role")));
	assert.deepEqual(order, ["dictation-toggle", "dot", "dictation-language", "status", "dictation-meter"]);
	assert.match(pill.className, /shrink-0/);
	assert.ok(get("dictation-bar")!.hasAttribute("data-dictation-recording"), "marks where the recording lives");
});

it("the pill is hidden when the dictation has no language pair", async () => {
	await render(<DictationBar dictation={recording(null)} />);
	assert.ok(get("dictation-bar"));
	assert.equal(get("dictation-language"), null);
	assert.equal(document.querySelector("[role='status']"), null);
});

it("the tooltip names the language and the live switch key", async () => {
	await render(<DictationBar dictation={recording({ active: "zh", first: "en", second: "zh" })} />);
	const pill = get("dictation-language")!;
	await act(async () => { pill.dispatchEvent(new dom.window.Event("focusin", { bubbles: true })); });
	const tooltip = document.querySelector('[role="tooltip"][data-slot="tooltip-content"]');
	assert.ok(tooltip);
	assert.equal(tooltip.textContent, hintText("Dictating in Chinese. Switch language", "switch-dictation-language"));
});

it("a click flips the language and keeps focus where it was", async () => {
	await render(<Flipping />);
	const pill = get("dictation-language")!;
	assert.equal(pill.textContent, "EN");
	const down = new dom.window.Event("mousedown", { bubbles: true, cancelable: true });
	await act(async () => { pill.dispatchEvent(down); });
	assert.equal(down.defaultPrevented, true, "the text box keeps focus");
	await click(pill);
	assert.equal(get("dictation-language")!.textContent, "ZH");
	await click(get("dictation-language")!);
	assert.equal(get("dictation-language")!.textContent, "EN");
});

it("the status region is empty at start and announces each change", async () => {
	await render(<Flipping />);
	const status = () => document.querySelector("[role='status']")!;
	assert.match(status().className, /sr-only/);
	assert.equal(status().textContent, "");
	await click(get("dictation-language")!);
	assert.equal(status().textContent, "Dictating in Chinese");
	await click(get("dictation-language")!);
	assert.equal(status().textContent, "Dictating in English");
});

it("a plugin dictation control renders the same pill", async () => {
	await render(<Flipping plugin />);
	assert.ok(get("plugin-dictation-control")!.querySelector("[data-testid='dictation-language']"));
	await click(get("dictation-language")!);
	assert.equal(get("dictation-language")!.textContent, "ZH");
});
