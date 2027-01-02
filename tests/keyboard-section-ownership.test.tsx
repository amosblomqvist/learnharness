import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { HostDialog } from "../components/host-dialog.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { useShiftEnterSubmits } from "../components/multiline-submit.ts";
import type { DesktopUIPreferences } from "../components/ui-preferences.ts";
import { keepShortcutsAcrossLaunches } from "../components/saved-shortcuts.ts";
import { KeyboardSection } from "../components/settings/keyboard-section.tsx";
import { actionForBinding, bindingForAction, loadOverrides, saveOverrides } from "../src/core/keyboard.ts";
import { installModalDom } from "./modal-dom.ts";

let root: Root | undefined, cleanup: (() => void) | undefined;
function fixture(uiPreferences?: DesktopUIPreferences) {
	const dom = parseHTML("<html><head></head><body><div id='root'></div></body></html>");
	const storage = new Map<string, string>();
	const globals = {
		lh: uiPreferences && { uiPreferences },
		React, window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, globals);
	Object.assign(dom.window, { localStorage: {
		getItem: (key: string) => storage.get(key) ?? null,
		setItem: (key: string, value: string) => { storage.set(key, value); },
		removeItem: (key: string) => { storage.delete(key); },
	} });
	const restoreModalDom = installModalDom(dom);
	// linkedom lacks real window capture. Retain the actual capture callbacks
	// and deliver them before the real React-target/document-bubble path.
	const captures = new Set<EventListenerOrEventListenerObject>();
	const add = dom.window.addEventListener.bind(dom.window), remove = dom.window.removeEventListener.bind(dom.window);
	dom.window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
		if (type === "keydown" && (options === true || (typeof options === "object" && options.capture))) captures.add(listener);
		else add(type, listener, options);
	}) as typeof dom.window.addEventListener;
	dom.window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
		if (type === "keydown" && (options === true || (typeof options === "object" && options.capture))) captures.delete(listener);
		else remove(type, listener, options);
	}) as typeof dom.window.removeEventListener;
	cleanup = () => {
		dom.window.addEventListener = add; dom.window.removeEventListener = remove;
		restoreModalDom();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	root = createRoot(document.querySelector("#root")!);
	return {
		async render(children: React.ReactNode) { await act(async () => root!.render(<InteractionLayersProvider>{children}</InteractionLayersProvider>)); },
		async key(key: string, shiftKey = false) {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(event, { key, code: key === "Tab" || key === "Escape" ? key : "KeyK", shiftKey });
			await act(async () => {
				for (const listener of captures) {
					if (typeof listener === "function") listener.call(dom.window, event);
					else listener.handleEvent(event);
					if (event.cancelBubble) break;
				}
				if (!event.cancelBubble) (document.activeElement ?? document).dispatchEvent(event);
			});
			return event;
		},
	};
}
const byTest = (id: string) => {
	const element = document.querySelector<HTMLElement>(`[data-testid='${id}']`);
	assert.ok(element, `missing ${id}`); return element;
};
async function arm() { await act(async () => byTest("kbd-rebind-find").click()); }
const isArmed = () => byTest("kbd-row-find").textContent!.includes("Press keys…");
afterEach(async () => {
	await act(async () => root?.unmount()); root = undefined;
	// Flush HostDialog/FocusScope cleanup before restoring this fixture's DOM.
	await new Promise(resolve => setTimeout(resolve, 5));
	cleanup?.(); cleanup = undefined;
});

it("a covered Settings recorder ignores child keys/Escape, and resumes receiving Tab when its owner is active", async () => {
	const f = fixture(); let childCloses = 0, parentCloses = 0;
	let openChild!: () => void;
	function Harness() {
		const [child, setChild] = React.useState(false); openChild = () => setChild(true);
		return <HostDialog open layerId="settings" onClose={() => { parentCloses++; return "blocked"; }}>
			<h2>Settings</h2><KeyboardSection />
			<HostDialog open={child} layerId="plugin-dialog" onClose={() => { childCloses++; setChild(false); return "closed"; }}>
				<h2 data-testid="child-heading">Plugin dialog</h2>
			</HostDialog>
		</HostDialog>;
	}
	await f.render(<Harness />); await arm(); assert.equal(isArmed(), true);
	await act(async () => openChild());
	assert.equal(document.activeElement, byTest("child-heading"));
	// Escape is the first event after coverage: the original regression
	// consumed it during window capture and stranded the child dialog.
	const escape = await f.key("Escape");
	assert.equal(escape.defaultPrevented, true); assert.equal(childCloses, 1); assert.equal(parentCloses, 0);
	assert.equal(document.querySelector("[data-testid='child-heading']"), null);
	assert.equal(isArmed(), true, "child Escape must not cancel the covered recorder");
	await act(async () => openChild());
	await f.key("k"); assert.deepEqual(loadOverrides(), {}); assert.equal(isArmed(), true);
	const childTab = await f.key("Tab");
	assert.equal(childTab.defaultPrevented, true); assert.deepEqual(loadOverrides(), {});
	assert.equal(isArmed(), true); assert.equal(document.activeElement, byTest("child-heading"));
	await f.key("Escape"); assert.equal(childCloses, 2); assert.equal(parentCloses, 0);
	assert.equal(isArmed(), true);
	const tab = await f.key("Tab");
	assert.equal(tab.defaultPrevented, true); assert.deepEqual(loadOverrides(), {}, "Tab is reserved");
	assert.match(document.querySelector("[role='alert']")!.textContent!, /reserved/);
	assert.equal(isArmed(), true); assert.equal(parentCloses, 0);
	await f.key("k"); assert.deepEqual(loadOverrides(), { find: "k" });
	assert.equal(isArmed(), false);
});

it("an active Settings recorder consumes Escape without dismissing Settings and refuses Shift+Tab as reserved", async () => {
	const f = fixture(); let closes = 0;
	await f.render(<HostDialog open onClose={() => { closes++; return "blocked"; }}><h2>Settings</h2><KeyboardSection /></HostDialog>);
	await arm(); const escape = await f.key("Escape");
	assert.equal(escape.defaultPrevented, true); assert.equal(isArmed(), false); assert.equal(closes, 0);
	assert.deepEqual(loadOverrides(), {});
	await arm(); const tab = await f.key("Tab", true);
	assert.equal(tab.defaultPrevented, true); assert.deepEqual(loadOverrides(), {});
	assert.match(document.querySelector("[role='alert']")!.textContent!, /reserved/);
	assert.equal(isArmed(), true); assert.equal(closes, 0);
});

/** The desktop bridge, as preload exposes it, and the sentences under the list. */
async function desktopSettings(uiPreferences: { read(): string | null; write(): Promise<void> }) {
	const f = fixture();
	Object.assign(window, { lh: { uiPreferences } });
	keepShortcutsAcrossLaunches(window);
	await f.render(<KeyboardSection />);
	return f;
}
const notice = () => document.querySelector("[data-testid='kbd-unsaved']")?.textContent;
const saysSaved = () => document.body.textContent!.includes("Saved on this device.");
const click = (id: string) => act(async () => byTest(id).click());
const warning = "Your shortcuts can't be saved right now. Changes will be lost when you restart the app.";

it("says shortcuts aren't saved when the desktop file couldn't be read", async () => {
	let writes = 0;
	const f = await desktopSettings({
		read: () => { throw new Error("UI preference profile unavailable."); },
		write: async () => { writes++; },
	});
	assert.equal(notice(), warning);
	assert.equal(saysSaved(), false);
	await arm(); await f.key("k");
	assert.deepEqual(loadOverrides(), { find: "k" }, "the change still applies");
	assert.equal(notice(), warning);
	assert.equal(writes, 0);
});

it("says shortcuts aren't saved after a failed write, until a later one succeeds", async () => {
	let fail = true;
	const f = await desktopSettings({
		read: () => null,
		write: async () => { if (fail) throw new Error("disk full"); },
	});
	assert.equal(notice(), undefined);
	assert.equal(saysSaved(), true);
	await arm(); await f.key("k");
	assert.equal(notice(), warning);
	assert.equal(saysSaved(), false);
	fail = false;
	await click("kbd-reset-find");
	assert.equal(notice(), undefined);
	assert.equal(saysSaved(), true);
});

it("the Chat multiline toggle preserves other overrides and never rebinds Enter outside text fields", async () => {
	const f = fixture();
	saveOverrides({ "toggle-sidebar": "mod+shift+b" });
	await f.render(<KeyboardSection />);
	const toggle = byTest("toggle-swap-enter-and-shift-enter");
	assert.equal(toggle.getAttribute("aria-label"), "Swap Enter and Shift+Enter");
	const row = byTest("row-shift-enter-submits");
	const chat = byTest("kbd-scope-chat");
	assert.equal(chat.firstElementChild?.textContent, "Chat");
	assert.equal(chat.children[1]?.firstElementChild, row);
	assert.equal(document.querySelectorAll('[data-testid="row-shift-enter-submits"]').length, 1);
	assert.equal(row.textContent, "Swap ↵ and ⇧↵");
	assert.equal(row.querySelector('[aria-hidden="true"]')?.textContent, "Swap ↵ and ⇧↵");
	assert.equal(toggle.hasAttribute("aria-describedby"), false);
	assert.equal(toggle.hasAttribute("title"), false);
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	await act(async () => toggle.click());
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	assert.deepEqual(loadOverrides(), { "toggle-sidebar": "mod+shift+b", "question-submit": "shift+enter" });
	assert.equal(actionForBinding("shift+enter"), undefined);
	assert.equal(bindingForAction("question-submit"), "enter");
	assert.equal(byTest("kbd-row-question-submit").querySelector("kbd")?.textContent, "↵");
	await act(async () => toggle.click());
	assert.deepEqual(loadOverrides(), { "toggle-sidebar": "mod+shift+b" });
	await act(async () => toggle.click());
	await act(async () => byTest("kbd-reset-all").click());
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	assert.deepEqual(loadOverrides(), {});
});

it("desktop Settings and mounted text fields share one read, preserve other shortcuts and reset the profile", async () => {
	let reads = 0;
	const writes: string[] = [];
	const f = fixture({
		read: key => { assert.equal(key, "lh:shift-enter-submits"); reads++; return "false"; },
		write: async (key, value) => { assert.equal(key, "lh:shift-enter-submits"); writes.push(value); },
	});
	const legacy = { "question-submit": "shift+enter", "toggle-sidebar": "mod+shift+b", "plugin:one:test": "" };
	saveOverrides(legacy);
	function Field() { return <span data-testid="field">{String(useShiftEnterSubmits())}</span>; }
	await f.render(<><KeyboardSection /><Field /></>);
	const toggle = byTest("toggle-swap-enter-and-shift-enter");
	assert.equal(toggle.getAttribute("aria-checked"), "false", "the desktop preference beats this origin's old keymap");
	assert.deepEqual(writes, []);
	await act(async () => toggle.click());
	assert.equal(byTest("field").textContent, "true");
	assert.deepEqual(loadOverrides(), legacy);
	assert.equal(actionForBinding("shift+enter"), undefined);
	await arm(); await f.key("k");
	assert.deepEqual(writes, ["true"], "rebinding another action must not write the profile");
	await act(async () => byTest("kbd-reset-all").click());
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	assert.equal(byTest("field").textContent, "false");
	assert.deepEqual(loadOverrides(), {});
	assert.deepEqual(writes, ["true", "false"]);
	assert.equal(reads, 1);
});

it("an empty desktop profile adopts a visible legacy swap just once, even if saving fails", async () => {
	const writes: string[] = [];
	const f = fixture({ read: () => null, write: async (_, value) => { writes.push(value); throw Error("read-only"); } });
	saveOverrides({ "question-submit": "shift+enter" });
	await f.render(<React.StrictMode><KeyboardSection /></React.StrictMode>);
	const toggle = byTest("toggle-swap-enter-and-shift-enter");
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	assert.deepEqual(writes, ["true"]);
	await act(async () => toggle.click());
	assert.equal(toggle.getAttribute("aria-checked"), "false");
	assert.deepEqual(writes, ["true", "false"]);
});

it("an unreadable desktop profile stays untouched while the toggle works in memory", async () => {
	let writes = 0;
	const f = fixture({ read: () => { throw Error("unavailable"); }, write: async () => { writes++; } });
	await f.render(<KeyboardSection />);
	const toggle = byTest("toggle-swap-enter-and-shift-enter");
	await act(async () => toggle.click());
	assert.equal(toggle.getAttribute("aria-checked"), "true");
	assert.equal(writes, 0);
});
