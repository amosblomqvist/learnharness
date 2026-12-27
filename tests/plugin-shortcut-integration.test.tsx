import React, { act } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts.tsx";
import { KeyboardSection } from "../components/settings/keyboard-section.tsx";
import { useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";
import { registerSurfaceBoundary } from "../components/plugin-surface-targets.ts";
import { pluginShortcutScopeLabel, usePluginShortcutPage } from "../components/plugin-shortcuts.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { createPluginSessionActionContext, kbdEventForAction, loadOverrides, saveOverrides, type PluginActionContext, type PluginFrontendContext } from "../src/core/index.ts";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";
(globalThis as Record<string, unknown>).React = React;
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function storage() {
	const values = new Map<string, string>();
	Object.defineProperty(window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
}

async function domFixture(settings = false) {
	let controller!: InteractionLayersController;
	const calls: PluginActionContext[] = [];
	let enabled = true, actionOff!: () => void;
	function Probe() {
		controller = useInteractionLayers();
		usePluginShortcutPage("/plugins/fixture/overview", () => ({ surface: "plugin-view", pluginId: "fixture", viewId: "overview" }));
		return <div data-testid="pane"><input data-testid="editor" /><div data-session-surface-region=""><div data-session-surface-mounts="" /><div data-testid="foreground" /></div></div>;
	}
	const f = await mountPluginChrome({ activate(ctx) {
		actionOff = ctx.registerAction({ id: "draw", name: "Draw", shortcut: { scope: { views: ["overview"] }, defaultBinding: "mod+shift+d" }, disabled: () => !enabled, run: context => { calls.push(context); } });
		ctx.registerAction({ id: "library", name: "Library", shortcut: { scope: "app" }, run: context => { calls.push(context); } });
	} }, <><Probe />{settings ? <KeyboardSection /> : <KeyboardShortcuts />}</>);
	storage();
	const lifetime = new AbortController();
	registerSurfaceBoundary(f.document.querySelector<HTMLElement>("[data-testid=pane]")!, lifetime.signal, controller);
	const key = async (name: string, extra: Record<string, unknown> = {}, target: HTMLElement = f.document.body) => {
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: name, code: name.length === 1 ? `Key${name.toUpperCase()}` : name, ...extra });
		await act(async () => { controller.captureKeyDown(event as KeyboardEvent); target.dispatchEvent(event); });
		return event;
	};
	return { ...f, calls, controller, key, disable: () => { enabled = false; }, unregister: () => actionOff(), async finish() { lifetime.abort(); await f.close(); } };
}

test("keyboard shortcut scope labels distinguish teaching, practice and free sessions", () => {
	const candidate = { id: "plugin:fixture:draw", pluginId: "fixture", actionId: "draw", pluginName: "Fixture", name: "Draw" } as const;
	for (const [kind, label] of [["teaching", "Teaching"], ["practice", "Practice"], ["free", "Free"]] as const) {
		assert.equal(pluginShortcutScopeLabel({ ...candidate, shortcut: { scope: { sessions: [kind] } } }), label);
	}
});

test("keyboard invokes the registered action with a truthful current-page context and claims the event", async () => {
	const f = await domFixture();
	try {
		const event = await f.key("d", { metaKey: true, shiftKey: true });
		assert.equal(event.defaultPrevented, true);
		assert.deepEqual(f.calls, [{ placement: "keyboard", surface: "plugin-view", pluginId: "fixture", viewId: "overview" }]);
		for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }]) await f.key("d", { metaKey: true, shiftKey: true, ...extra });
		assert.equal(f.calls.length, 1);
		f.disable(); assert.equal((await f.key("d", { metaKey: true, shiftKey: true })).defaultPrevented, false);
		await act(async () => f.unregister()); await f.key("d", { metaKey: true, shiftKey: true }); assert.equal(f.calls.length, 1);
	} finally { await f.finish(); }
});

test("a leaf editor retains first refusal over plugin shortcuts", async () => {
	const f = await domFixture();
	try {
		const editor = f.document.querySelector<HTMLElement>("[data-testid=editor]")!;
		const claim = (event: Event) => event.preventDefault(); editor.addEventListener("keydown", claim);
		await f.key("d", { metaKey: true, shiftKey: true }, editor); assert.equal(f.calls.length, 0);
		editor.removeEventListener("keydown", claim);
		await f.key("d", { metaKey: true, shiftKey: true }, editor); assert.equal(f.calls.length, 1);
	} finally { await f.finish(); }
});

for (const kind of ["modal", "popup", "view"] as const) test(`${kind} foreground blocks plugin shortcuts, including app-wide actions`, async () => {
	const f = await domFixture();
	try {
		const element = f.document.querySelector<HTMLElement>("[data-testid=foreground]")!;
		const off = f.controller.register({ id: "cover", kind, rootRef: { current: element } });
		await act(async () => saveOverrides({ "plugin:fixture:library": "mod+shift+l" }));
		await f.key("d", { metaKey: true, shiftKey: true }); await f.key("l", { metaKey: true, shiftKey: true });
		assert.equal(f.calls.length, 0); off();
		await f.key("d", { metaKey: true, shiftKey: true }); assert.equal(f.calls.length, 1);
	} finally { await f.finish(); }
});

test("only an own-plugin page-body surface allows its shortcut; a closed original owner never exposes the page", async () => {
	const f = await domFixture();
	try {
		const element = f.document.querySelector<HTMLElement>("[data-testid=foreground]")!;
		element.setAttribute("data-plugin-shortcut-owner", "fixture");
		let off = f.controller.register({ id: "own", kind: "view", rootRef: { current: element } });
		await f.key("d", { metaKey: true, shiftKey: true }); assert.equal(f.calls.length, 1);
		element.setAttribute("data-plugin-shortcut-owner", "foreign");
		await f.key("d", { metaKey: true, shiftKey: true }); assert.equal(f.calls.length, 1);
		const close = () => off(); element.addEventListener("keydown", close);
		await f.key("d", { metaKey: true, shiftKey: true }, element); assert.equal(f.calls.length, 1);
		element.removeEventListener("keydown", close);
		off = f.controller.register({ id: "native", kind: "view", rootRef: { current: element } }); off();
	} finally { await f.finish(); }
});

test("Settings rebinds, clears and resets plugin overrides in the existing keymap without losing core settings", async () => {
	const f = await domFixture(true);
	try {
		await act(async () => saveOverrides({ "open-settings": "mod+shift+," }));
		const button = (id: string) => f.document.querySelector<HTMLElement>(`[data-testid='${id}']`)!;
		assert.match(f.document.body.textContent!, /Library/); assert.match(f.document.body.textContent!, /Unbound/);
		await f.click(button("kbd-rebind-plugin:fixture:library"));
		await f.key("k", { metaKey: true });
		assert.match(f.document.querySelector("[role=alert]")!.textContent!, /core shortcut/);
		assert.equal(loadOverrides()["plugin:fixture:library"], undefined);
		await f.click(button("kbd-rebind-plugin:fixture:draw"));
		await f.key("j", { metaKey: true, shiftKey: true });
		assert.equal(loadOverrides()["plugin:fixture:draw"], "mod+shift+j");
		assert.equal(loadOverrides()["open-settings"], "mod+shift+,");
		await f.click(button("kbd-clear-plugin:fixture:draw")); assert.equal(loadOverrides()["plugin:fixture:draw"], "");
		await f.click(button("kbd-reset-plugin:fixture:draw")); assert.equal(loadOverrides()["plugin:fixture:draw"], undefined);
		assert.equal(loadOverrides()["open-settings"], "mod+shift+,");
	} finally { await f.finish(); }
});

test("saved plugin bindings to right-panel shortcuts display the existing core conflict", async () => {
	const f = await domFixture(true);
	try {
		await act(async () => saveOverrides({ "plugin:fixture:draw": "mod+shift+b", "plugin:fixture:library": "mod+w" }));
		const row = (id: string) => f.document.querySelector(`[data-testid='kbd-row-plugin:fixture:${id}']`)!.textContent;
		assert.match(row("draw")!, /Takes priority over Toggle right panel while this view is focused/);
		assert.match(row("library")!, /Inactive:.*core shortcut.*Close right panel tab/);
	} finally { await f.finish(); }
});

test("manager captures shortcut metadata, validates defaults, preserves action busy/errors and fences stale page readers", async () => {
	let ctx!: PluginFrontendContext, complete!: () => void, pathname = "/";
	const manager = new PluginFrontendManager({ fetch: async () => Response.json({}), importModule: async () => ({ activate(value) { ctx = value; } }), pathname: () => pathname, navigate() {} });
	manager.reconcile([pluginInfo()]); await tick();
	try {
		assert.throws(() => ctx.registerAction({ id: "bad", name: "Bad", shortcut: { scope: "app", defaultBinding: "tab" }, run() {} }), /shortcut/);
		const sessions: ("teaching" | "practice")[] = ["teaching"];
		ctx.registerAction({ id: "wait", name: "Wait", shortcut: { scope: { sessions }, defaultBinding: "mod+shift+w" }, run: () => new Promise<void>(resolve => { complete = resolve; }) });
		sessions.push("practice"); assert.deepEqual(manager.getSnapshot().plugins[0]!.shortcuts![0]!.shortcut.scope, { sessions: ["teaching"] });
		const action = manager.getSnapshot().plugins[0]!.actions[0]!;
		assert.equal(manager.tryRunAction("fixture", action, () => ({ placement: "keyboard", surface: "app", pathname })), true);
		assert.equal(manager.tryRunAction("fixture", action, () => ({ placement: "keyboard", surface: "app", pathname })), false);
		complete(); await tick(); assert.deepEqual(manager.getSnapshot().plugins[0]!.actionBusy, []);
		const old = manager.registerShortcutPage("/plugins/fixture/overview", () => ({ surface: "plugin-view", pluginId: "fixture", viewId: "old" }));
		manager.registerShortcutPage("/plugins/fixture/overview", () => ({ surface: "plugin-view", pluginId: "fixture", viewId: "new" })); old();
		assert.deepEqual(manager.shortcutPageContext(), { surface: "app", pathname: "/" });
		pathname = "/plugins/fixture/overview"; assert.equal((manager.shortcutPageContext() as { viewId: string }).viewId, "new");
		pathname = "/chat/missing"; assert.equal(manager.shortcutPageContext(), undefined);
		ctx.registerAction({ id: "fail", name: "Fail", run() { throw new Error("action failed"); } });
		await manager.runAction("fixture", manager.getSnapshot().plugins[0]!.actions[1]!, { placement: "keyboard", surface: "app", pathname });
		assert.match(manager.getSnapshot().plugins[0]!.error!, /action failed/);
		manager.reconcile([{ ...pluginInfo(), enabled: false }]); assert.deepEqual(manager.getSnapshot().plugins[0]!.shortcuts, []);
	} finally { manager.dispose(); }
});

test("session keyboard invocation captures a fresh immutable whole-view snapshot on each press", async () => {
	const f = await domFixture(); let draft = "first";
	const target = Object.freeze({}) as Extract<PluginActionContext, { surface: "session" }>["surfaceTarget"];
	try {
		const off = f.owner.manager.registerShortcutPage("/plugins/fixture/overview", () => createPluginSessionActionContext({ placement: "top-bar", surface: "session", sessionId: "fixture", kind: "teaching", sessionKindId: "teach", surfaceTarget: target }, () => ({ sessionId: "fixture", kind: "teaching", sessionKindId: "teach", title: "Fixture", messages: [], transcript: [], status: "ready", reconciliation: "ready", busy: false, compacting: false, phase: "probe", contextTokens: null, queuedSteers: [], composer: { text: draft }, input: { type: "unavailable", expanded: false, revealed: false } })));
		// App-wide eligibility still receives the actual current session, not an app placeholder.
		await act(async () => saveOverrides({ "plugin:fixture:library": "mod+shift+l" }));
		const plugin = f.owner.manager.getSnapshot().plugins[0]!;
		plugin.actions.find(action => action.id === "library")!.run = context => { f.calls.push(context); };
		await f.key("l", { metaKey: true, shiftKey: true }); draft = "second";
		await f.key("l", { metaKey: true, shiftKey: true });
		const contexts = f.calls as Extract<PluginActionContext, { surface: "session" }>[];
		assert.equal(contexts[0]!.view.composer.text, "first"); assert.equal(contexts[1]!.view.composer.text, "second");
		assert.ok(Object.isFrozen(contexts[0]!.view.composer)); assert.equal(contexts[0]!.placement, "keyboard"); off();
	} finally { await f.finish(); }
});

test("one-key shortcuts leave text fields and focused buttons alone, and never act behind a dialog", async () => {
	const f = await domFixture();
	try {
		await act(async () => saveOverrides({ "plugin:fixture:draw": "z", "plugin:fixture:library": " " }));
		const editor = f.document.querySelector<HTMLElement>("[data-testid=editor]")!;
		assert.equal((await f.key("z", {}, editor)).defaultPrevented, false, "the field types its character");
		assert.equal((await f.key(" ", {}, editor)).defaultPrevented, false);
		const button = f.document.createElement("button"); f.document.body.append(button);
		assert.equal((await f.key(" ", {}, button)).defaultPrevented, false, "Space activates the focused button");
		assert.equal(f.calls.length, 0);
		assert.equal((await f.key("z", {}, button)).defaultPrevented, true);
		assert.equal((await f.key(" ")).defaultPrevented, true);
		assert.equal(f.calls.length, 2);
		const element = f.document.querySelector<HTMLElement>("[data-testid=foreground]")!;
		const off = f.controller.register({ id: "dialog", kind: "modal", rootRef: { current: element } });
		await f.key("z", {}, element); assert.equal(f.calls.length, 2); off();
	} finally { await f.finish(); }
});

test("a views shortcut follows the focused view into a pinned or floating placement and goes before the page's", async () => {
	const calls: string[] = [];
	let controller!: InteractionLayersController;
	function Probe() {
		controller = useInteractionLayers();
		usePluginShortcutPage("/plugins/fixture/overview", () => ({ surface: "session", sessionId: "s", kind: "teaching" }) as never);
		return <div data-testid="pane"><div data-testid="page" tabIndex={-1} />
			<div data-testid="pad" data-plugin-shortcut-owner="fixture" data-plugin-shortcut-view="pad"><div data-testid="canvas" tabIndex={-1} /></div>
			<div data-testid="other" data-plugin-shortcut-owner="foreign" data-plugin-shortcut-view="pad" tabIndex={-1} /></div>;
	}
	const f = await mountPluginChrome({ activate(ctx) {
		ctx.registerAction({ id: "zoom", name: "Zoom", shortcut: { scope: { views: ["pad"] }, defaultBinding: "-" }, run: () => { calls.push("view"); } });
		ctx.registerAction({ id: "page", name: "Page", shortcut: { scope: { sessions: ["teaching"] }, defaultBinding: "-" }, run: () => { calls.push("page"); } });
	} }, <><Probe /><KeyboardShortcuts /></>);
	storage();
	const lifetime = new AbortController();
	const node = (id: string) => f.document.querySelector<HTMLElement>(`[data-testid=${id}]`)!;
	registerSurfaceBoundary(node("pane"), lifetime.signal, controller);
	const note = f.document.createElement("textarea");
	note.setAttribute("data-testid", "note"); node("pad").append(note);
	const press = async (target: string | HTMLElement) => {
		await tick();
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: "-", code: "Minus" });
		const element = typeof target === "string" ? node(target) : target;
		await act(async () => { controller.captureKeyDown(event as KeyboardEvent); element.dispatchEvent(event); await tick(); });
		return calls.splice(0);
	};
	try {
		assert.deepEqual(await press("canvas"), ["view"], "a docked view has no layer of its own");
		assert.deepEqual(await press("note"), [], "never while typing");
		assert.deepEqual(await press("page"), ["page"]);
		assert.deepEqual(await press("other"), ["page"], "view IDs belong to their own plugin");
		const off = controller.register({ id: "float", kind: "view", rootRef: { current: node("pad") } });
		assert.deepEqual(await press("canvas"), ["view"], "its own floating window does not block it");
		assert.deepEqual(await press(f.document.body), ["view"], "a covering window keeps its keys when nothing is focused");
		off();
	} finally { lifetime.abort(); await f.close(); }
});

test("a one-key core binding fires from the page, not from a text field or behind a menu", async () => {
	const f = await domFixture();
	try {
		let fired = 0;
		window.addEventListener(kbdEventForAction("sessions-search"), () => { fired++; });
		await act(async () => saveOverrides({ "sessions-search": "/" }));
		const editor = f.document.querySelector<HTMLElement>("[data-testid=editor]")!;
		assert.equal((await f.key("/", {}, editor)).defaultPrevented, false); assert.equal(fired, 0);
		assert.equal((await f.key("/")).defaultPrevented, true, "the press must not also type into what it opens");
		assert.equal(fired, 1);
		const element = f.document.querySelector<HTMLElement>("[data-testid=foreground]")!;
		const off = f.controller.register({ id: "menu", kind: "popup", rootRef: { current: element } });
		await f.key("/", {}, element); assert.equal(fired, 1); off();
	} finally { await f.finish(); }
});

test("a dialog's own view layer does not let a one-key shortcut through", async () => {
	const f = await domFixture();
	try {
		let fired = 0;
		window.addEventListener(kbdEventForAction("sessions-search"), () => { fired++; });
		await act(async () => saveOverrides({ "sessions-search": "b", "plugin:fixture:library": "z" }));
		const dialog = f.document.querySelector<HTMLElement>("[data-testid=foreground]")!;
		const button = f.document.createElement("button"), editor = f.document.createElement("div");
		dialog.append(button, editor);
		const offDialog = f.controller.register({ id: "dialog", kind: "modal", rootRef: { current: dialog } });
		const offEditor = f.controller.register({ id: "editor", kind: "view", ownerId: "dialog", rootRef: { current: editor } });
		assert.equal((await f.key("b", {}, button)).defaultPrevented, false);
		await f.key("z", {}, button);
		assert.equal(fired, 0); assert.equal(f.calls.length, 0);
		let pickers = 0;
		window.addEventListener(kbdEventForAction("open-model-picker"), () => { pickers++; });
		await f.key("k", { metaKey: true }, button);
		assert.equal(pickers, 1, "modifier shortcuts still reach their surface");
		offEditor(); offDialog();
		await f.key("b", {}, button); assert.equal(fired, 1);
	} finally { await f.finish(); }
});

test("a text field inside a shadow root keeps a one-key shortcut", async () => {
	const f = await domFixture();
	try {
		await act(async () => saveOverrides({ "plugin:fixture:library": "z" }));
		const host = f.document.createElement("div"), field = f.document.createElement("textarea");
		f.document.body.append(host);
		// The window sees the shadow host; only the composed path names the field.
		assert.equal((await f.key("z", { composedPath: () => [field, host] }, host)).defaultPrevented, false);
		assert.equal(f.calls.length, 0);
		await f.key("z", {}, host); assert.equal(f.calls.length, 1);
	} finally { await f.finish(); }
});

test("the Settings recorder ignores repeated and composing presses for core actions", async () => {
	const f = await domFixture(true);
	try {
		await f.click(f.document.querySelector<HTMLElement>("[data-testid='kbd-rebind-find']")!);
		for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
			await f.key("j", extra);
			assert.equal(loadOverrides().find, undefined, JSON.stringify(extra));
		}
		await f.key("j"); assert.equal(loadOverrides().find, "j");
	} finally { await f.finish(); }
});

test("Settings records one key for core and plugin actions and keeps Enter, Tab and Escape reserved", async () => {
	const f = await domFixture(true);
	try {
		const button = (id: string) => f.document.querySelector<HTMLElement>(`[data-testid='${id}']`)!;
		for (const id of ["find", "plugin:fixture:draw"]) {
			await f.click(button(`kbd-rebind-${id}`));
			for (const name of ["Enter", "Tab"]) {
				await f.key(name);
				assert.equal((loadOverrides() as Record<string, unknown>)[id], undefined, `${id} ${name}`);
				assert.match(f.document.querySelector("[role=alert]")!.textContent!, /reserved/);
			}
			await f.key(id === "find" ? "/" : "z");
			assert.equal((loadOverrides() as Record<string, unknown>)[id], id === "find" ? "/" : "z");
		}
		await f.click(button("kbd-rebind-cycle-thinking"));
		await f.key("Tab", { shiftKey: true });
		assert.equal(loadOverrides()["cycle-thinking"], "shift+tab", "an action may take back its own default");
	} finally { await f.finish(); }
});

test("a focused view's action on a core key wins only while the view has focus, once per held press", async () => {
	const calls: string[] = [];
	let controller!: InteractionLayersController;
	function Probe() {
		controller = useInteractionLayers();
		usePluginShortcutPage("/plugins/fixture/overview", () => ({ surface: "session", sessionId: "s", kind: "teaching" }) as never);
		return <div data-testid="pane"><button data-testid="sidebar" />
			<div data-testid="pad" data-plugin-shortcut-owner="fixture" data-plugin-shortcut-view="pad"><div data-testid="canvas" tabIndex={-1} /></div></div>;
	}
	const f = await mountPluginChrome({ activate(ctx) {
		ctx.registerAction({ id: "bold", name: "Bold", shortcut: { scope: { views: ["pad"] }, defaultBinding: "mod+b" }, run: () => { calls.push("view"); } });
	} }, <><Probe /><KeyboardShortcuts /></>);
	storage();
	const lifetime = new AbortController();
	const node = (id: string) => f.document.querySelector<HTMLElement>(`[data-testid=${id}]`)!;
	registerSurfaceBoundary(node("pane"), lifetime.signal, controller);
	const core = () => { calls.push("core"); };
	window.addEventListener(kbdEventForAction("toggle-sidebar"), core);
	const press = async (target: string | HTMLElement) => {
		await tick();
		const event = new window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(event, { key: "b", code: "KeyB", metaKey: true });
		const element = typeof target === "string" ? node(target) : target;
		await act(async () => { controller.captureKeyDown(event as KeyboardEvent); element.dispatchEvent(event); await tick(); });
		return calls.splice(0);
	};
	try {
		assert.deepEqual(await press("canvas"), ["view"]);
		assert.deepEqual(await press("sidebar"), ["core"]);
		assert.deepEqual(await press(f.document.body), ["core"], "nothing focused and the view does not cover the page");
		const off = controller.register({ id: "cover", kind: "view", rootRef: { current: node("pad") } });
		assert.deepEqual(await press(f.document.body), ["view"], "a covering view keeps its keys");
		assert.deepEqual(await press("sidebar"), ["core"], "but focus in the sidebar goes first");
		off();
	} finally { window.removeEventListener(kbdEventForAction("toggle-sidebar"), core); lifetime.abort(); await f.close(); }
});

test("Settings refuses to put two app actions on one key and says why a saved pair is inactive", async () => {
	const f = await domFixture(true);
	try {
		const button = (id: string) => f.document.querySelector<HTMLElement>(`[data-testid='${id}']`)!;
		const alert = () => f.document.querySelector("[role=alert]")?.textContent;
		await f.click(button("kbd-rebind-new-session"));
		await f.key("f", { metaKey: true });
		assert.equal(alert(), "Already used by Find");
		assert.equal(loadOverrides()["new-session"], undefined);
		await f.key("u", { metaKey: true });
		assert.equal(loadOverrides()["new-session"], "mod+u");
		assert.equal(alert(), undefined);
		await act(async () => saveOverrides({ find: "mod+n", "new-session": "mod+u" }));
		await f.click(button("kbd-reset-new-session"));
		assert.equal(alert(), "Already used by Find");
		assert.equal(loadOverrides()["new-session"], "mod+u");
		await act(async () => saveOverrides({ find: "mod+n" }));
		assert.match(f.document.body.textContent!, /Inactive: Already used by /);
	} finally { await f.finish(); }
});

/** A focused plugin view holding an opted-in and a plain action, and a press
 * that can be held: down, then any number of repeats, then up. */
async function heldFixture(question = false) {
	const calls: string[] = [];
	let controller!: InteractionLayersController, ctx!: PluginFrontendContext, complete: (() => void) | undefined, slow = false, page = "s";
	let zoomOff!: () => void;
	function Probe() {
		controller = useInteractionLayers();
		usePluginShortcutPage("/plugins/fixture/overview", () => ({ surface: "session", sessionId: page, kind: "teaching" }) as never);
		return <div data-testid="pane"><div data-testid="page" tabIndex={-1}>
			{question && <QuestionDock toolName="quiz" toolCallId="held-question" expanded dictationClaim={false}
				input={{ question: "Choose", options: [{ label: "Alpha", value: "a" }, { label: "Beta", value: "b" }], correctAnswer: "a", explanation: "A" }}
				onExpand={() => {}} onSubmit={() => { assert.fail("the held digit must not submit"); }} />}
		</div><div data-testid="dialog" />
			<div data-testid="pad" data-plugin-shortcut-owner="fixture" data-plugin-shortcut-view="pad"><div data-testid="canvas" tabIndex={-1} /><div data-testid="layers" tabIndex={-1} /></div></div>;
	}
	const zoom = (name: string) => () => { calls.push(name); if (slow) return new Promise<void>(resolve => { complete = resolve; }); };
	const capture = new Map<string, Set<EventListener>>();
	const f = await mountPluginChrome({ activate(value) {
		ctx = value;
		zoomOff = ctx.registerAction({ id: "out", name: "Zoom out", shortcut: { scope: { views: ["pad"] }, defaultBinding: "-", repeat: true }, run: zoom("out") });
		ctx.registerAction({ id: "in", name: "Zoom in", shortcut: { scope: { views: ["pad"] }, defaultBinding: "mod+=", repeat: true }, run: zoom("in") });
		ctx.registerAction({ id: "draw", name: "Draw", shortcut: { scope: { views: ["pad"] }, defaultBinding: "d" }, run: zoom("draw") });
		ctx.registerAction({ id: "bold", name: "Bold", shortcut: { scope: { views: ["pad"] }, defaultBinding: "mod+b", repeat: true }, run: zoom("bold") });
		if (question) ctx.registerAction({ id: "digit", name: "Digit", shortcut: { scope: { views: ["pad"] }, defaultBinding: "1", repeat: true }, run: zoom("digit") });
	} }, <><Probe /><KeyboardShortcuts /></>, {
		prepareDom({ window: win }) {
			// Linkedom bubbles even capture listeners. Run window key capture
			// first, so these checks can also detect any delivery to the editor.
			const { addEventListener: add, removeEventListener: remove } = win;
			const proto = win.HTMLElement.prototype, scroll = proto.scrollIntoView;
			const capturesKey = (name: string, options?: boolean | EventListenerOptions) =>
				(name === "keydown" || name === "keyup") && (options === true || typeof options === "object" && options.capture);
			win.addEventListener = ((name: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => {
				if (!capturesKey(name, options)) { add(name, listener, options); return; }
				if (!capture.has(name)) capture.set(name, new Set());
				capture.get(name)!.add(listener);
			}) as typeof win.addEventListener;
			win.removeEventListener = ((name: string, listener: EventListener, options?: boolean | EventListenerOptions) => {
				if (capturesKey(name, options)) capture.get(name)?.delete(listener);
				else remove(name, listener, options);
			}) as typeof win.removeEventListener;
			proto.scrollIntoView = () => {};
			return () => { win.addEventListener = add; win.removeEventListener = remove; proto.scrollIntoView = scroll; };
		},
	});
	storage();
	const lifetime = new AbortController();
	const node = (id: string) => f.document.querySelector<HTMLElement>(`[data-testid=${id}]`)!;
	registerSurfaceBoundary(node("pane"), lifetime.signal, controller);
	const core: string[] = [];
	const onCore = () => { core.push("sidebar"); };
	window.addEventListener(kbdEventForAction("toggle-sidebar"), onCore);
	const send = async (type: string, init: Record<string, unknown>, target: string | HTMLElement = "canvas") => {
		await tick();
		const event = new window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(event, init);
		const element = typeof target === "string" ? node(target) : target;
		const path: EventTarget[] = [];
		for (let current: Node | null = element; current; current = current.parentNode) path.push(current);
		Object.defineProperty(event, "composedPath", { value: () => [...path, window] });
		Object.defineProperty(event, "target", { get: () => element, set() {} });
		await act(async () => {
			for (const listener of capture.get(type) ?? []) {
				listener.call(window, event);
				if (event.cancelBubble) return;
			}
			element.dispatchEvent(event);
			await tick();
		});
		return event;
	};
	const key = (name: string) => ({ key: name, code: name === "-" ? "Minus" : name === "=" ? "Equal" : name === "1" ? "Digit1" : `Key${name.toUpperCase()}` });
	return { ...f, calls, core, send, node, key, get controller() { return controller; }, get ctx() { return ctx; },
		down: (name: string, extra: Record<string, unknown> = {}, target?: string | HTMLElement) => send("keydown", { ...key(name), ...extra }, target),
		repeat: (name: string, extra: Record<string, unknown> = {}, target?: string | HTMLElement) => send("keydown", { ...key(name), repeat: true, ...extra }, target),
		up: (name: string, target?: string | HTMLElement) => send("keyup", key(name), target),
		slow(value: boolean) { slow = value; }, finishRun: async () => { await act(async () => { complete!(); await tick(); }); },
		navigate(id: string) { page = id; }, unregisterOut: () => act(async () => zoomOff()),
		async finish() { window.removeEventListener(kbdEventForAction("toggle-sidebar"), onCore); lifetime.abort(); await f.close(); } };
}

test("a held key repeats only an action that asked for it", async () => {
	const f = await heldFixture();
	try {
		await f.down("-"); const repeated = await f.repeat("-"); await f.repeat("-");
		assert.deepEqual(f.calls.splice(0), ["out", "out", "out"]);
		assert.equal(repeated.defaultPrevented, true);
		await f.up("-"); await f.repeat("-");
		assert.deepEqual(f.calls.splice(0), [], "the release ends the press");
		await f.down("d"); const swallowed = await f.repeat("d");
		assert.deepEqual(f.calls.splice(0), ["draw"]);
		assert.equal(swallowed.defaultPrevented, true);
		await f.down("=", { metaKey: true }); await f.repeat("=", { metaKey: true });
		assert.deepEqual(f.calls.splice(0), ["in", "in"], "a chord repeats too");
		await f.down("-");
		const composing = [await f.repeat("-", { isComposing: true }), await f.repeat("-", { keyCode: 229 })];
		assert.deepEqual(f.calls.splice(0), ["out"], "composition is not a repeat");
		assert.deepEqual(composing.map(event => event.defaultPrevented), [false, false], "it stays with the editor");
	} finally { await f.finish(); }
});

test("a repeat that finds the action still running is dropped, not queued", async () => {
	const f = await heldFixture();
	try {
		f.slow(true);
		await f.down("-"); await f.repeat("-"); await f.repeat("-");
		assert.deepEqual(f.calls, ["out"]);
		await f.finishRun();
		assert.deepEqual(f.calls, ["out"], "nothing was waiting");
		f.slow(false); await f.repeat("-");
		assert.deepEqual(f.calls, ["out", "out"]);
	} finally { await f.finish(); }
});

test("repeats stop for good once focus, the foreground or the page changes", async () => {
	const f = await heldFixture();
	try {
		const changes: [string, () => Promise<void> | void, () => Promise<void> | void, string?][] = [
			["focus", () => {}, () => {}, "layers"],
			["a popup", () => { off = f.controller.register({ id: "menu", kind: "popup", rootRef: { current: f.node("dialog") } }); }, () => off()],
			["a dialog", () => { off = f.controller.register({ id: "modal", kind: "modal", rootRef: { current: f.node("dialog") } }); }, () => off()],
			["its own view layer", () => { off = f.controller.register({ id: "float", kind: "view", rootRef: { current: f.node("pad") } }); }, () => off()],
			["the page", () => f.navigate("other"), () => f.navigate("s")],
			["a hidden view", () => { f.node("canvas").setAttribute("hidden", ""); }, () => { f.node("canvas").removeAttribute("hidden"); }],
		];
		let off = () => {};
		for (const [name, change, restore, elsewhere] of changes) {
			await f.down("-"); f.calls.length = 0;
			await act(async () => { await change(); });
			const after = await f.repeat("-", {}, elsewhere ?? "canvas");
			await act(async () => { await restore(); });
			await f.repeat("-");
			assert.deepEqual(f.calls, [], name);
			assert.equal(after.defaultPrevented, true, `${name}: still swallowed`);
			await f.up("-");
		}
		await f.down("-");
		assert.deepEqual(f.calls, ["out"], "a new press starts over");
	} finally { await f.finish(); }
});

test("a held key never reaches another action", async () => {
	const f = await heldFixture();
	try {
		await f.down("-"); f.calls.length = 0;
		await act(async () => saveOverrides({ "plugin:fixture:out": "o", "plugin:fixture:in": "-" }));
		await f.repeat("-"); assert.deepEqual(f.calls, [], "its key was given to another action");
		await f.up("-"); await act(async () => saveOverrides({ "plugin:fixture:out": "o" }));
		await f.down("o"); await f.repeat("o");
		assert.deepEqual(f.calls.splice(0), ["out", "out"], "a rebound key repeats");
		await f.up("o"); await act(async () => saveOverrides({}));

		await f.down("-"); f.calls.length = 0;
		await f.unregisterOut();
		await act(async () => { f.ctx.registerAction({ id: "out", name: "Zoom out again", shortcut: { scope: { views: ["pad"] }, defaultBinding: "-", repeat: true }, run: () => { f.calls.push("new"); } }); });
		const gone = await f.repeat("-");
		assert.deepEqual(f.calls, [], "a registration that replaced it");
		assert.equal(gone.defaultPrevented, true);
	} finally { await f.finish(); }
});

test("a released modifier or a lost window stops the repeats and keeps them claimed", async () => {
	const f = await heldFixture();
	try {
		await f.down("b", { metaKey: true }); await f.repeat("b", { metaKey: true });
		assert.deepEqual(f.calls.splice(0), ["bold", "bold"]);
		assert.deepEqual(f.core, [], "a view's action on a core key stays the view's");
		await f.send("keyup", { key: "Meta", code: "MetaLeft" });
		const bare = await f.repeat("b"); const again = await f.repeat("b", { metaKey: true });
		assert.deepEqual(f.calls, []);
		assert.equal(bare.defaultPrevented && again.defaultPrevented, true);
		assert.deepEqual(f.core, []);
		// macOS may not report the first B keyup while ⌘ is held.
		await f.down("b", { metaKey: true }); await f.repeat("b", { metaKey: true });
		assert.deepEqual(f.calls.splice(0), ["bold", "bold"], "a new press works without the old keyup");
		await f.up("b");

		for (const interrupt of [() => f.send("keydown", { key: "Shift", code: "ShiftLeft", shiftKey: true }), async () => { await act(async () => { window.dispatchEvent(new window.Event("blur")); }); }]) {
			await f.down("-"); f.calls.length = 0;
			await interrupt();
			assert.equal((await f.repeat("-")).defaultPrevented, true);
			assert.deepEqual(f.calls, []);
			await f.up("-");
		}
	} finally { await f.finish(); }
});

async function panelKeys(f: Awaited<ReturnType<typeof heldFixture>>) {
	const page = f.node("page"), canvas = f.node("canvas");
	page.dataset.lhPanel = "main";
	f.node("pad").dataset.lhPanel = "side";
	const field = f.document.createElement("textarea");
	page.append(field);
	const received: string[] = [];
	field.addEventListener("keydown", event => received.push(event.key));
	await act(async () => { field.focus(); canvas.focus(); });
	return {
		page, canvas, field, received,
		alt: (down: boolean) => f.send(down ? "keydown" : "keyup", { key: "Alt", code: "AltLeft", altKey: down }, f.document.activeElement as HTMLElement),
		left: (type: "keydown" | "keyup", repeat = false, altKey = true) => f.send(type,
			{ key: "ArrowLeft", code: "ArrowLeft", altKey, repeat }, f.document.activeElement as HTMLElement),
	};
}

test("a held repeat stays claimed across Alt+Left without taking the panel shortcut's claim", async () => {
	const f = await heldFixture();
	try {
		const { canvas, field, received, alt, left } = await panelKeys(f);
		await f.down("-"); await f.repeat("-");
		assert.deepEqual(f.calls, ["out", "out"]);
		await alt(true); await left("keydown");
		assert.equal(f.document.activeElement, field, "Alt+Left restores the main panel field");
		assert.equal((await left("keydown", true)).defaultPrevented, true, "panel shortcut owns its own repeats");
		assert.equal((await f.repeat("-", { altKey: true }, field)).defaultPrevented, true, "the plugin still owns its repeats");
		assert.equal(received.length, 0, "neither repeat reaches the editor");

		await left("keyup");
		assert.equal((await left("keydown", true, false)).defaultPrevented, false, "ArrowLeft keyup ends that claim");
		await alt(false);
		assert.equal((await f.repeat("-", {}, field)).defaultPrevented, true, "releasing Alt+Left did not release minus");
		await act(async () => canvas.focus());
		await alt(true);
		await left("keydown");
		assert.equal(f.document.activeElement, field, "a fresh Alt+Left moves focus again");
		await alt(false);
		assert.equal((await left("keydown", true, false)).defaultPrevented, false, "modifier release still ends the core claim");
		assert.equal((await f.repeat("-", {}, field)).defaultPrevented, true, "modifier release still only ends the core claim");
		assert.deepEqual(f.calls, ["out", "out"], "the action stopped repeating");
		assert.ok(!received.includes("-"), "the held dash didn't reach the editor");

		await f.up("-", field);
		assert.equal((await f.repeat("-", {}, field)).defaultPrevented, false, "minus keyup ends only its own claim");
		await act(async () => canvas.focus());
		await f.down("-"); await f.repeat("-");
		assert.deepEqual(f.calls, ["out", "out", "out", "out"], "a fresh minus works");
	} finally { await f.finish(); }
});

test("an interrupted plugin digit cannot type into a new editor or pick a visible answer", async () => {
	const f = await heldFixture(true);
	try {
		const { page, field, received, alt, left } = await panelKeys(f);
		const selected = () => page.querySelector('[data-kbdrow="0"]')?.getAttribute("aria-checked");
		await f.down("1"); await f.repeat("1");
		await f.down("-"); await f.repeat("-");
		assert.equal((await f.repeat("1")).defaultPrevented, true, "both opted-in keys are claimed");
		assert.deepEqual(f.calls, ["digit", "digit", "out", "out"], "the old action stops, even in the same view");
		await f.up("-");
		await alt(true); await left("keydown"); await left("keyup"); await alt(false);
		assert.equal(f.document.activeElement, field);
		assert.equal((await f.repeat("1", {}, field)).defaultPrevented, true);
		assert.ok(!received.includes("1"));
		await act(async () => page.focus());
		assert.equal((await f.repeat("1", {}, page)).defaultPrevented, true);
		assert.equal(selected(), "false");
		await f.up("1", page); await f.down("1", {}, page);
		assert.equal(selected(), "true", "the fresh digit belongs to the question");
	} finally { await f.finish(); }
});

test("core claims still end when the window loses focus", async () => {
	const f = await heldFixture();
	try {
		await f.down("b", { metaKey: true }, "page");
		assert.deepEqual(f.core, ["sidebar"]);
		assert.equal((await f.repeat("b", { metaKey: true }, "page")).defaultPrevented, true);
		await act(async () => { window.dispatchEvent(new window.Event("blur")); });
		assert.equal((await f.repeat("b", { metaKey: true }, "page")).defaultPrevented, false);
	} finally { await f.finish(); }
});

test("repeat is an optional boolean of a shortcut", async () => {
	const f = await heldFixture();
	try {
		const register = (id: string, repeat: unknown) => f.ctx.registerAction({ id, name: id, shortcut: { scope: "app", repeat: repeat as boolean }, run() {} });
		await act(async () => {
			assert.throws(() => register("words", "yes"), /boolean repeat/);
			register("off", false); register("on", true);
		});
		const manager = window.__lhPluginWindow!.manager;
		const shortcuts = new Map(manager.getSnapshot().plugins[0]!.shortcuts!.map(row => [row.actionId, row.shortcut]));
		assert.deepEqual(shortcuts.get("off"), { scope: "app" });
		assert.deepEqual(shortcuts.get("on"), { scope: "app", repeat: true });
	} finally { await f.finish(); }
});
