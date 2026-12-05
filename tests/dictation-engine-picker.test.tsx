import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { parseHTML } from "linkedom";
import { setDictationActive } from "../components/dictation-state.ts";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import { InteractionLayersProvider, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { PluginsContext } from "../components/plugins.tsx";
import type { PluginDictationEngine, UserSettings } from "../src/core/index.ts";

let interactionController: InteractionLayersController | undefined;
function InteractionFixture({ children }: { children: React.ReactNode }) {
	interactionController = useInteractionLayers();
	return children;
}
function WithLayers({ children }: { children: React.ReactNode }) {
	return <InteractionLayersProvider><InteractionFixture>{children}</InteractionFixture></InteractionLayersProvider>;
}

let dispose: (() => Promise<void>) | undefined;
let restore: (() => void) | undefined;
const byTest = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
const menu = () => document.querySelector('[data-testid="dictation-engine-menu"]');
const click = async (element: HTMLElement) => { assert(element); await act(async () => { element.click(); }); };

const engine = (overrides: Partial<PluginDictationEngine> = {}): PluginDictationEngine => ({
	id: "local-asr", label: "Local test engine", languages: ["en", "it"],
	open: async () => ({ push() {}, finish: async () => {}, cancel() {} }),
	...overrides,
});

async function fixture(installed: readonly PluginDictationEngine[], language = "en") {
	const { window: win, document: doc } = parseHTML("<html><body><div id='root'></div></body></html>");
	let active: Element = doc.body;
	Object.defineProperty(doc, "activeElement", { get: () => active });
	Object.assign(doc, { oninput: null });
	Object.assign(win, { innerWidth: 1280, innerHeight: 900 });
	win.HTMLElement.prototype.focus = function () { active = this; };
	win.HTMLElement.prototype.scrollIntoView = () => {};
	win.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 200, bottom: 230, left: 400, right: 500, width: 100, height: 30, x: 400, y: 200, toJSON() {} });
	const state = {
		record: { version: 1, dictation: { language } } as UserSettings,
		writes: [] as Partial<{ language: string; engine: string }>[],
	};
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({
		React, window: win, document: doc, Element: win.Element, HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement, HTMLTextAreaElement: win.HTMLTextAreaElement,
		Event: win.Event, CustomEvent: win.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
		cancelAnimationFrame: clearTimeout,
		fetch: async (url: string, init?: RequestInit) => {
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url === "/api/settings") return Response.json({ settings: state.record });
			assert.equal(url, "/api/settings/dictation");
			const body = JSON.parse(init!.body as string);
			state.writes.push(body);
			// The route REPLACES the section: echo both fields, like the server.
			state.record = { ...state.record, dictation: { ...state.record.dictation, ...body } };
			return Response.json({ settings: state.record });
		},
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
	const { createRoot } = await import("react-dom/client");
	const { DictationEngineSetting } = await import("../components/dictation-engine.tsx");
	const plugins = {
		manager: null, uiStore: null,
		snapshot: {
			plugins: [], codeBlocks: [], toolRenderers: [], directory: "", conflicts: [],
			loading: false, refreshing: false,
			dictationEngines: installed.map((entry) => ({ pluginId: "voice", engine: entry })),
		},
	};
	let root = createRoot(doc.getElementById("root")!);
	const mount = async () => {
		await act(async () => {
			root.render(<WithLayers><PluginsContext.Provider value={plugins}><DictationEngineSetting /></PluginsContext.Provider></WithLayers>);
		});
	};
	dispose = async () => { await act(async () => { setDictationActive(false); root.unmount(); }); };
	await mount();
	await act(async () => { notifySettingsSaved("dictation"); });
	return { state, remount: async () => { await dispose!(); root = createRoot(doc.getElementById("root")!); await mount(); } };
}

afterEach(async () => { await dispose?.(); restore?.(); dispose = undefined; restore = undefined; interactionController = undefined; });

test("no plugin engine means no row at all: one option is not a choice", async () => {
	await fixture([]);
	assert.equal(document.querySelector('[data-testid="row-dictation-engine"]'), null);
	assert.equal(byTest("dictation-engine"), null);
});

test("an installed engine is offered next to the built-in one and its choice persists", async () => {
	const f = await fixture([engine()]);
	assert.match(byTest("dictation-engine").textContent!, /Deepgram/);

	await click(byTest("dictation-engine"));
	assert(menu());
	await click(byTest("dictation-engine-local-asr"));

	// The route replaces the whole section, so BOTH fields travel: sending only
	// the engine would silently reset the language (and vice versa).
	assert.deepEqual(f.state.writes, [{ language: "en", engine: "local-asr" }]);
	assert.match(byTest("dictation-engine").textContent!, /Local test engine/);
});

test("an engine that cannot serve the selected language is disabled with the reason", async () => {
	await fixture([engine({ languages: ["it"] })], "en");
	await click(byTest("dictation-engine"));
	const option = byTest("dictation-engine-local-asr");
	assert.equal(option.disabled, true);
	assert.match(option.textContent!, /Cannot transcribe English/);
	// The row itself explains why the current value is unusable.
	assert.match(byTest("dictation-engine").getAttribute("aria-label")!, /Deepgram/);
});

test("engines are locked while a recording is live", async () => {
	await fixture([engine()]);
	await act(async () => { setDictationActive(true); });
	assert.equal(byTest("dictation-engine").disabled, true);
	// A popup opened before the run cannot stay open across it.
	await act(async () => { setDictationActive(false); });
	await click(byTest("dictation-engine"));
	assert(menu());
	await act(async () => { setDictationActive(true); });
	assert.equal(menu(), null);
});
