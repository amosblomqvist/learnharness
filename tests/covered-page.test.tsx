/**
 * A full-page view covers the page under it: that page's Enter and chat keys do
 * nothing until it closes, while dictation, a global shortcut, keeps working.
 * Real pages and real covers; only geometry and fetch are synthetic.
 */
import React, { act, useState, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { Chat } from "../components/chat.tsx";
import { useDisclosure } from "../components/disclosure-store.ts";
import { Home } from "../components/home.tsx";
import { HostContentRootContext, HostRouteLifetimeContext } from "../components/host-content-root.tsx";
import { createInteractionLayers, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { isShownOnPage } from "../components/plugin-input-focus.ts";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { PluginWidgets } from "../components/plugins.tsx";
import type { ChatSettings } from "../src/core";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { PluginFrontendContext } from "../src/core/plugins.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const reply = (content: unknown[], stopReason: string) => [{ id: "reply", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason, usage, content }] as LhMessage[];
const lesson = reply([{ type: "text", text: "Synthetic lesson." }], "stop");
const question = reply([{ type: "text", text: "Synthetic lesson." }, { type: "toolCall", id: "pending", name: "quiz",
	arguments: { question: "Choose", options: [{ label: "One", value: "one" }, { label: "Two", value: "two" }], correctAnswer: "one", explanation: "Fixture" } }], "toolUse");
const model = { provider: "fixture", id: "fixture" };
const slots = { strong: { model, thinkingLevel: "low" }, cheap: { model }, vision: { model } };
const catalog = { providers: [{ id: "fixture", keyPresent: true }], slots, models: [{ ...model, name: "Fixture", input: ["text", "image"], supportedLevels: ["low", "high"] }] };

type Cover = { open(): Promise<void>; close(): Promise<void> };
type Page = {
	document: Document;
	covers: Record<"surface" | "picker", Cover>;
	press(key: string, modifiers?: Record<string, unknown>): Promise<boolean>;
	type(text: string): Promise<void>;
	/** Requests that would change data, since the page mounted. */
	writes: string[];
	dictations(): number;
};

async function withPage(pathname: string, page: ReactNode, messages: LhMessage[], run: (page: Page) => Promise<void>) {
	let controller!: InteractionLayersController;
	let plugin!: PluginFrontendContext;
	const lifetime = new AbortController();
	function Disclosures() {
		const [thinking] = useDisclosure("userThinking");
		const [why] = useDisclosure("why");
		return <output data-testid="disclosures">{`${thinking} ${why}`}</output>;
	}
	function Shell() {
		controller = useInteractionLayers();
		const [pane, setPane] = useState<HTMLElement | null>(null);
		return <HostContentRootContext.Provider value={pane}><HostRouteLifetimeContext.Provider value={{ pathname, signal: lifetime.signal }}>
			<KeyboardShortcuts /><main ref={setPane} className="relative">{page}<div data-testid="picker-target" /></main><PluginWidgets /><Disclosures />
		</HostRouteLifetimeContext.Provider></HostContentRootContext.Provider>;
	}
	const writes: string[] = [];
	let sessionSettings: ChatSettings = { model, thinkingLevel: "low" };
	const savedObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
	Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: class { observe() {} unobserve() {} disconnect() {} } });
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate(context) { plugin = context; } }, <Shell />, {
			pathname, prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const values = new Map<string, string>();
				const selection = { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, rangeCount: 0, removeAllRanges() {}, addRange() {} };
				const shims: [object, string, PropertyDescriptor][] = [
					[dom.window, "location", { value: new URL(`http://fixture${pathname}`) }],
					[dom.window, "localStorage", { value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } }],
					[dom.window, "getSelection", { value: () => selection }],
					[prototype, "getAnimations", { value: () => [] }],
					[prototype, "offsetWidth", { get() { return (this as HTMLElement).clientWidth; } }],
					[prototype, "scrollIntoView", { value: () => {} }],
					[prototype, "select", { value: () => {} }],
				];
				const saved = shims.map(([object, key]) => [object, key, Object.getOwnPropertyDescriptor(object, key)] as const);
				for (const [object, key, descriptor] of shims) Object.defineProperty(object, key, { configurable: true, ...descriptor });
				return () => { for (const [object, key, descriptor] of saved) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			}, fetch: async (input, init) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				if (method !== "GET") writes.push(`${method} ${url}`);
				if (url === "/api/models") return Response.json(catalog);
				if (url === "/api/settings") return Response.json({ settings: { models: slots } });
				if (url === "/api/chats/one") return Response.json({ id: "one", messages, settings: sessionSettings });
				if (url === "/api/chats/one/settings" && method === "GET") return Response.json({ settings: sessionSettings, strong: slots.strong });
				if (url === "/api/chats/one/settings" && method === "PUT") {
					sessionSettings = JSON.parse(String(init?.body)) as ChatSettings;
					return Response.json({ settings: sessionSettings });
				}
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
				if (url === "/api/graph") return Response.json({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {} });
				if (url === "/api/chats") return Response.json({ chats: [] });
				if (url === "/api/graph/costs") return Response.json({ runs: [] });
				if (url === "/api/graph/sources") return Response.json({ sources: [], organization: { version: 1, folders: [], placements: {} } });
				return Response.json({});
			},
		});
		const { document } = fixture;
		const find = (selector: string) => { const element = document.querySelector<HTMLElement>(selector); assert.ok(element, selector); return element; };
		const click = (selector: string) => fixture!.click(find(selector));
		let dictation = 0;
		window.addEventListener("lh:kbd-toggle-dictation", () => { dictation++; });
		const press = async (key: string, modifiers: Record<string, unknown> = {}) => {
			const event = new window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key, code: key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...modifiers });
			await act(async () => { controller.captureKeyDown(event as KeyboardEvent); document.body.dispatchEvent(event); });
			const up = new window.Event("keyup", { bubbles: true });
			Object.assign(up, { key, code: key });
			await act(async () => { document.body.dispatchEvent(up); });
			return event.defaultPrevented;
		};
		let picker = false;
		let surface: { dispose(): void } | undefined;
		const covers: Page["covers"] = {
			surface: {
				async open() { await act(async () => { surface = plugin.ui.openSurface({ title: "Cover", content() {} }, { signal: plugin.signal }); }); find("[data-plugin-session-surface]"); },
				async close() { await act(async () => { surface!.dispose(); }); assert.ok(!document.querySelector("[data-plugin-session-surface]")); },
			},
			picker: {
				async open() {
					if (!picker) await act(async () => { plugin.ui.mountKnowledgePicker(find('[data-testid="picker-target"]'), { value: [], onChange() {} }, { signal: plugin.signal }); });
					picker = true;
					await click('[data-testid="picker-target"] button');
					find("[data-plugin-knowledge-picker-pane]");
				},
				async close() { await click('[aria-label="Close chains"]'); assert.ok(!document.querySelector("[data-plugin-knowledge-picker-pane]")); },
			},
		};
		await run({
			document, covers, press, writes, dictations: () => dictation,
			async type(text) {
				const field = find('[data-testid="composer"] [data-file-path-input]');
				await act(async () => { field.textContent = text; field.dispatchEvent(new window.Event("input", { bubbles: true })); });
			},
		});
	} finally {
		lifetime.abort();
		await fixture?.close();
		if (savedObserver) Object.defineProperty(globalThis, "ResizeObserver", savedObserver); else Reflect.deleteProperty(globalThis, "ResizeObserver");
	}
}

const mod = (key: string) => [key, { metaKey: true, code: `Key${key.toUpperCase()}` }] as const;
const thinkingCycle = ["Tab", { shiftKey: true }] as const;

for (const cover of ["surface", "picker"] as const) test(`a waiting question and the chat keys are out of reach behind a ${cover}`, async () => withPage(
	"/chat/one", <Chat chatId="one" title="Synthetic lesson" initialMessages={question} />, question, async ({ document, covers, press, writes, dictations }) => {
		const checked = () => document.querySelector('[data-testid="question-dock"] [data-kbdrow][aria-checked="true"]')?.getAttribute("data-kbdrow") ?? null;
		const renaming = () => !!document.querySelector('[aria-label="Session title"]');
		const sideQuestion = () => !!document.querySelector('[data-testid="side-thread"]');
		const menu = () => !!document.querySelector("[data-lh-menu]");
		const disclosures = () => document.querySelector('[data-testid="disclosures"]')!.textContent;
		assert.ok(document.querySelector('[data-testid="question-dock"]'), "the question is open");
		await press("1", { code: "Digit1" });
		assert.equal(checked(), "0");
		const before = disclosures();

		await covers[cover].open();
		const covered = writes.length;
		await press("2", { code: "Digit2" });
		assert.equal(checked(), "0", "digit");
		await press("Enter");
		await press("F2");
		assert.equal(renaming(), false, "F2");
		await press(...mod("j"));
		assert.equal(sideQuestion(), false, "Mod+J");
		await press(...mod("t"));
		await press(...mod("y"));
		assert.equal(disclosures(), before, "Mod+T and Mod+Y");
		await press(...mod("k"));
		assert.equal(menu(), false, "Mod+K");
		await press(...thinkingCycle);
		assert.deepEqual(writes.slice(covered), [], "Enter and Shift+Tab send nothing");
		await press(...mod("d"));
		assert.equal(dictations(), 1, "dictation is global");

		await covers[cover].close();
		await press("2", { code: "Digit2" });
		assert.equal(checked(), "1", "the digit answers again");
		await press(...mod("t"));
		await press(...mod("y"));
		assert.notEqual(disclosures(), before, "Mod+T and Mod+Y again");
		await press(...thinkingCycle);
		assert.equal(writes.at(-1), "PUT /api/chats/one/settings", "Shift+Tab again");
		await press(...mod("k"));
		assert.equal(menu(), true, "Mod+K again");
		await press(...mod("d"));
		assert.equal(dictations(), 1, "a menu stops dictation");
		await press("Escape");
		await press("?", { shiftKey: true, code: "Slash" });
		assert.ok(document.querySelector('[data-testid="cheat-sheet"]'));
		await press(...mod("d"));
		assert.equal(dictations(), 1, "a dialog stops dictation");
		await press("Escape");
		const sent = writes.length;
		await press("Enter");
		assert.ok(writes.length > sent, "Enter submits again");
		await press("F2");
		assert.equal(renaming(), true, "F2 again");
	}));

for (const cover of ["surface", "picker"] as const) test(`Enter does not send a chat draft hidden behind a ${cover}`, async () => withPage(
	"/chat/one", <Chat chatId="one" title="Synthetic lesson" initialMessages={lesson} />, lesson, async ({ covers, press, type, writes }) => {
		await type("half typed draft");
		await covers[cover].open();
		const covered = writes.length;
		await press("Enter");
		assert.deepEqual(writes.slice(covered), []);
		await covers[cover].close();
		await press("Enter");
		assert.ok(writes.length > covered, "it sends once the draft is in view again");
	}));

test("the Chains table on Home hides the composer from Enter and the model keys", async () => withPage(
	"/", <Home initialConfigured rendering={false} />, lesson, async ({ document, press, type, writes, dictations }) => {
		await type("half typed topic");
		const chains = document.querySelector<HTMLElement>('[data-testid="open-chain-table"]')!;
		await act(async () => { chains.dispatchEvent(new window.Event("click", { bubbles: true })); });
		assert.ok(document.querySelector('[data-testid="chain-table-overlay"]'));
		const covered = writes.length;
		await press("Enter");
		assert.deepEqual(writes.slice(covered), [], "Enter");
		await press(...mod("k"));
		assert.ok(!document.querySelector("[data-lh-menu]"), "Mod+K");
		await press(...thinkingCycle);
		assert.deepEqual(writes.slice(covered), [], "Shift+Tab");
		await press(...mod("d"));
		assert.equal(dictations(), 1, "dictation is global");

		const close = document.querySelector<HTMLElement>('[aria-label="Close chains"]')!;
		await act(async () => { close.dispatchEvent(new window.Event("click", { bubbles: true })); });
		assert.ok(!document.querySelector('[data-testid="chain-table-overlay"]'));
		await press(...mod("k"));
		assert.ok(document.querySelector("[data-lh-menu]"), "Mod+K again");
		await press("Escape");
		await press("Enter");
		assert.ok(writes.length > covered, "Enter starts the session again");
	}));

test("a view covers what is under it, not itself, and only while it can be seen and used", () => {
	const { document } = parseHTML(`<html><body><div id="lower"><input id="in-lower"></div><div id="upper"><input id="in-upper"><div id="child"><input id="in-child"></div></div>
		<input id="draft"><div id="dialog"></div></body></html>`);
	const element = (id: string) => document.querySelector(`#${id}`) as unknown as HTMLElement;
	const layers = createInteractionLayers();
	const view = (id: string, isAvailable?: () => boolean) => layers.register({ id, kind: "view", coversPage: true, rootRef: { current: element(id) }, isAvailable });
	const above = (id: string) => layers.coverOf(element(id))?.id ?? null;

	view("lower");
	// A nested view that mounts with its parent registers first.
	layers.register({ id: "child", kind: "view", rootRef: { current: element("child") } });
	let available = true;
	const closeUpper = view("upper", () => available);
	assert.equal(above("in-lower"), "upper", "the upper of two views covers the lower one");
	assert.equal(above("in-upper"), null, "and not the reverse");
	assert.equal(above("in-child"), null, "a view does not cover its own child");
	assert.equal(above("draft"), "upper");
	element("upper").setAttribute("hidden", "");
	assert.equal(above("draft"), "lower", "a hidden view covers nothing");
	element("upper").removeAttribute("hidden");
	available = false;
	assert.equal(above("draft"), "lower", "nor does one that owns no events");
	available = true;
	layers.register({ id: "dialog", kind: "modal", rootRef: { current: element("dialog") } });
	assert.equal(above("draft"), null, "nor one behind a dialog");
	closeUpper();
});

test("page checks see through open shadow roots", () => {
	const { document } = parseHTML(`<html><body><nav data-lh-panel="sidebar" id="nav"></nav><div data-page-frame>
		<div data-page-main-body><div id="behind"></div><div id="cover"><div id="nested"></div></div></div>
		<aside data-right-panel><div id="tab"></div></aside>
	</div><div id="menu"></div><div id="dialog"></div></body></html>`);
	const element = (id: string) => document.querySelector(`#${id}`) as unknown as HTMLElement;
	const shadow = (id: string) => {
		const host = document.createElement("div") as unknown as HTMLElement;
		element(id).append(host);
		const root = host.attachShadow({ mode: "open" });
		root.innerHTML = "<div><input></div>";
		return { host, wrapper: root.querySelector("div") as unknown as HTMLElement, input: root.querySelector("input") as unknown as HTMLElement };
	};
	const behind = shadow("behind"), own = shadow("cover"), nested = shadow("nested"), side = shadow("tab"), beside = shadow("nav"), dialog = shadow("dialog");
	const layers = createInteractionLayers();
	const shown = () => [behind, own, nested, side, beside].map(one => isShownOnPage(one.input, layers));

	// A nested view that mounts with its parent registers first.
	layers.register({ id: "nested", kind: "view", rootRef: { current: element("nested") } });
	layers.register({ id: "cover", kind: "view", coversPage: true, rootRef: { current: element("cover") } });
	assert.deepEqual(shown(), [false, true, true, true, true], "a view covers neither its own content nor what is beside it");
	// A menu opened from the covered column no longer holds the panel's keys.
	const closeMenu = layers.register({ id: "menu", kind: "popup", rootRef: { current: element("menu") }, anchorRef: { current: behind.input } });
	assert.equal(isShownOnPage(side.input, layers), false, "an open menu does");
	behind.wrapper.setAttribute("hidden", "");
	assert.equal(isShownOnPage(side.input, layers), true);
	behind.wrapper.removeAttribute("hidden");
	closeMenu();
	side.wrapper.setAttribute("hidden", "");
	assert.equal(isShownOnPage(side.input, layers), false, "hidden inside its own root");
	side.wrapper.removeAttribute("hidden");
	element("tab").setAttribute("hidden", "");
	assert.equal(isShownOnPage(side.input, layers), false, "hidden around its host");
	element("tab").removeAttribute("hidden");
	const closeInside = layers.register({ id: "in-sidebar", kind: "view", coversPage: true, rootRef: { current: beside.wrapper } });
	assert.equal(layers.coverOf(element("nav"))?.id, "in-sidebar", "a view inside the sidebar does cover it");
	closeInside();
	layers.register({ id: "dialog", kind: "modal", rootRef: { current: element("dialog") } });
	assert.ok(isShownOnPage(dialog.input, layers), "a dialog's own shadow content");
	assert.equal(isShownOnPage(side.input, layers), false, "behind a dialog");
});

test("only full-page views hide what they are painted over", () => {
	const { document } = parseHTML(`<html><body><div data-page-frame>
		<div data-page-main-body><input id="draft"><div id="cover"><input id="own"></div><div id="window"><input id="floating"></div></div>
		<aside data-right-panel><input id="companion"><div id="panel-cover"></div></aside>
	</div><div id="dialog"><input id="in-dialog"></div></body></html>`);
	const element = (id: string) => document.querySelector(`#${id}`) as unknown as HTMLElement;
	const layers = createInteractionLayers();
	const open = (id: string, coversPage = false) => layers.register({ id, kind: "view", coversPage, rootRef: { current: element(id) } });
	const covered = () => ["draft", "own", "floating", "companion", "in-dialog"].filter(id => layers.coverOf(element(id)));

	open("window");
	assert.deepEqual(covered(), [], "a floating window is not a cover");
	const closeCover = open("cover", true);
	assert.deepEqual(covered(), ["draft", "floating", "in-dialog"], "a view in the main column leaves the companion beside it");
	const closeDialog = layers.register({ id: "dialog", kind: "modal", rootRef: { current: element("dialog") } });
	assert.ok(!layers.coverOf(element("in-dialog")), "a dialog over a view is not under it");
	closeDialog();
	closeCover();
	open("cover", true);
	const closeAbove = layers.register({ id: "above", kind: "view", rootRef: { current: element("window") } });
	assert.ok(layers.coverOf(element("draft")), "a window above a cover does not uncover the page");
	closeAbove();
	open("panel-cover", true);
	assert.deepEqual(covered(), ["draft", "floating", "companion", "in-dialog"], "a view in the companion covers the companion");
});
