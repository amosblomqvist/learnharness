import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider, useInteractionLayers } from "../components/interaction-layers.tsx";
import type { AppLocale } from "../src/core/index.ts";

// i18n wave: the Settings → General language row. The menu pattern mirrors
// the dictation settings menu (same fixture stubs); the translation path is
// the no-provider fallback (messages/en.json), which is what unit tests
// exercise — the provider-backed path is the app runtime's.

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const click = async (element: HTMLElement) => { assert(element); await act(async () => { element.click(); }); };

function WithLayers({ children }: { children: React.ReactNode }) {
	return <InteractionLayersProvider>{children}</InteractionLayersProvider>;
}

async function fixture() {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	Object.assign(win, { innerWidth: 1280, innerHeight: 900 });
	win.HTMLElement.prototype.focus = function () { active = this; };
	win.HTMLElement.prototype.scrollIntoView = () => {};
	win.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 200, bottom: 230, left: 400, right: 500, width: 100, height: 30, x: 400, y: 200, toJSON() {} });
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({
		React, window: win, document: doc, Element: win.Element, HTMLElement: win.HTMLElement,
		Event: win.Event, CustomEvent: win.CustomEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
		cancelAnimationFrame: clearTimeout,
	})) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	restore = () => {
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else delete (globalThis as Record<string, unknown>)[name];
		}
	};
	const { LanguageSetting } = await import("../components/settings/language-setting.tsx");
	const { createRoot } = await import("react-dom/client");
	const changes: AppLocale[] = [];
	// onChange stays PENDING until the fixture resolves it — that is how the
	// pending-disable assertions work (the dialog's write seam is async).
	let settle: ((ok: boolean) => void) | undefined;
	const onChange = (next: AppLocale) => {
		changes.push(next);
		return new Promise<boolean>(resolve => { settle = resolve; });
	};
	const root = createRoot(doc.getElementById("root")!);
	const render = async (value: AppLocale) => {
		await act(async () => { root.render(<WithLayers><LanguageSetting value={value} disabled={false} onChange={onChange} /></WithLayers>); });
	};
	await render("en");
	dispose = async () => { await act(async () => { root.unmount(); }); };
	return { changes, render, settle: (ok: boolean) => settle?.(ok) };
}

afterEach(async () => { await dispose?.(); dispose = undefined; restore?.(); restore = undefined; });

it("renders the row: label, current language on the trigger, en fallback strings", async () => {
	await fixture();
	// The row's label span (SettingsRow wraps label + hint in an outer span).
	assert.equal(byTest("setting-language").querySelector("span > span")!.textContent, "Language");
	assert.equal(byTest("setting-language-menu").textContent?.includes("English"), true);
});

it("the menu lists both languages with endonyms and marks the selected one", async () => {
	await fixture();
	await click(byTest("setting-language-menu"));
	const menu = byTest("setting-language-menu-popup");
	assert.equal(menu.textContent?.includes("English"), true);
	assert.equal(menu.textContent?.includes("Русский"), true);
	// The selected option carries the check mark; the other does not.
	assert.equal(byTest("setting-language-en").querySelector("span[aria-hidden]")!.textContent, "✓");
	assert.equal(byTest("setting-language-ru").querySelector("span[aria-hidden]"), null);
});

it("picking another language calls onChange; picking the current one does not", async () => {
	const f = await fixture();
	await click(byTest("setting-language-menu"));
	await click(byTest("setting-language-en")); // current — no write
	assert.deepEqual(f.changes, []);
	await click(byTest("setting-language-menu")); // reopen (the pick closed it)
	await click(byTest("setting-language-ru"));
	assert.deepEqual(f.changes, ["ru"]);
	f.settle(true);
	await act(async () => {});
});

it("the trigger is inert while the write is pending and re-enables after", async () => {
	const f = await fixture();
	await click(byTest("setting-language-menu"));
	await click(byTest("setting-language-ru"));
	const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="setting-language-menu"]')!;
	assert.equal(trigger().disabled, true);
	f.settle(true);
	await act(async () => {});
	assert.equal(trigger().disabled, false);
});
