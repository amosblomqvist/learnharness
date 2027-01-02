/**
 * Enter from anywhere runs the page's main action (components/enter-submits.ts).
 * It presses a focused control only when the keyboard put focus there
 * (components/focus-origin.ts); a mouse-focused control is never pressed.
 * linkedom has no capture phase or focus events, so the fixture supplies both.
 */
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { afterEach, describe, it } from "node:test";
import React, { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Composer } from "../components/composer.tsx";
import { PluginComposer } from "../components/plugin-composer.tsx";
import { useEnterSubmits, type EnterOptions } from "../components/enter-submits.ts";
import { focusKeepsKey, isMultilineSubmit, multilineSubmitDescription, multilineSubmitHint, multilineSubmitKeys, multilineSubmitShortcuts, shiftEnterSubmits, SHIFT_ENTER_SUBMIT } from "../src/core/keyboard.ts";
import { MOUSE_FOCUS_ATTRIBUTE } from "../components/focus-origin.ts";
import { blurAfterPointerClick } from "../components/focus-hygiene.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

interface Main extends EnterOptions { name: string; ready?: boolean }

async function page(html: string, mains: Main[] = [{ name: "send" }], extra: React.ReactNode = null, { layers = true } = {}) {
	const dom = parseHTML(`<html><body><div id="root"></div><div id="page">${html}</div></body></html>`);
	const { window, document } = dom;
	const globals: Record<string, unknown> = { window, document, Node: window.Node, Element: window.Element, HTMLElement: window.HTMLElement,
		CustomEvent: window.CustomEvent, getComputedStyle: () => ({ display: "block", visibility: "visible", zIndex: "auto" }),
		requestAnimationFrame: (run: () => void) => setTimeout(run, 0), cancelAnimationFrame: clearTimeout,
		MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } }, IS_REACT_ACT_ENVIRONMENT: true };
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

	function fire(type: string, target: EventTarget, extra: Record<string, unknown> = {}, within?: EventTarget[]) {
		const event = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), extra);
		const path: unknown[] = within ?? [];
		if (!within) {
			for (let node = target as Node | null; node; node = node.parentNode) path.push(node);
			path.push(window);
		}
		Object.defineProperty(event, "composedPath", { value: () => path });
		Object.defineProperty(event, "target", { configurable: true, get: () => target, set() {} });
		for (const listener of capture.get(type) ?? []) {
			listener.call(window, event);
			if (event.cancelBubble) return event;
		}
		target.dispatchEvent(event);
		return event;
	}
	let active: HTMLElement = document.body;
	const proto = window.HTMLElement.prototype;
	const originalFocus = proto.focus;
	proto.focus = function () {
		if (active === this) return;
		fire("focusout", active);
		active = this;
		fire("focusin", this);
	};
	Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });

	const runs: string[] = [];
	function Action({ name, ready = true, ...options }: Main) {
		const scope = useRef<HTMLDivElement>(null);
		useEnterSubmits(() => { if (!ready) return false; runs.push(name); }, scope, options);
		return <div ref={scope} />;
	}
	let root!: Root;
	await act(async () => {
		root = createRoot(document.getElementById("root")!);
		const content = <>{mains.map(main => <Action key={main.name} {...main} />)}{extra}</>;
		root.render(layers ? <InteractionLayersProvider>{content}</InteractionLayersProvider> : content);
	});
	cleanup = async () => {
		await act(async () => root.unmount());
		proto.focus = originalFocus;
		window.addEventListener = add; window.removeEventListener = remove;
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	const get = (id: string) => document.getElementById(id) as HTMLElement;
	/** Focus leaving a control inside a shadow root, as the window sees it. */
	const leaveShadow = (inner: HTMLElement, host: HTMLElement) => {
		const event = new window.Event("focusout", { bubbles: true });
		Object.defineProperty(event, "composedPath", { value: () => [inner, host, document.body] });
		Object.defineProperty(event, "target", { get: () => host });
		for (const listener of capture.get("focusout") ?? []) listener.call(window, event);
		active = document.body;
	};
	const down = (key: string, extra: Record<string, unknown> = {}) => fire("keydown", active, { key, ...extra });
	const up = (key: string) => fire("keyup", active, { key });
	return {
		document, get, runs, down, up, fire, leaveShadow,
		/** A whole key press on whatever is focused; returns the keydown. */
		press(key: string, extra: Record<string, unknown> = {}) { const event = down(key, extra); up(key); return event; },
		click(element: HTMLElement) { fire("pointerdown", element); element.focus(); },
		/** A navigation key moves focus. */
		walk(element: HTMLElement, key = "Tab") { down(key); element.focus(); up(key); },
	};
}

type Page = Awaited<ReturnType<typeof page>>;
function pressesControl(f: Page, expected: boolean, why: string) {
	const before = f.runs.length, event = f.press("Enter");
	assert.equal(event.defaultPrevented, !expected, why);
	assert.equal(f.runs.length - before, expected ? 0 : 1, why);
}

const CONTROLS = `<button id="one">One</button><button id="two">Two</button>
<div role="dialog"><button id="inside">Inside</button></div>`;

describe("which focused control Enter presses", () => {
	it("a mouse-clicked button is never pressed; the main action runs instead", async () => {
		const f = await page(CONTROLS);
		f.click(f.get("one"));
		assert.ok(f.get("one").hasAttribute(MOUSE_FOCUS_ATTRIBUTE));
		pressesControl(f, false, "clicked");
		f.press(" ");
		pressesControl(f, false, "other keys do not change how focus arrived");
	});

	it("a mouse-clicked button is not pressed even when there is nothing else to do", async () => {
		const f = await page(CONTROLS, [{ name: "send", ready: false }]);
		f.click(f.get("one"));
		assert.equal(f.press("Enter").defaultPrevented, true);
	});

	it("a clicked text field is not marked, so it keeps its focus ring", async () => {
		const f = await page(`<input id="bare"><input id="search" type="search"><textarea id="area"></textarea>`);
		for (const id of ["bare", "search", "area"]) {
			f.click(f.get(id));
			assert.ok(!f.get(id).hasAttribute(MOUSE_FOCUS_ATTRIBUTE), id);
		}
	});

	it("a button the keyboard walked to is pressed", async () => {
		const f = await page(CONTROLS);
		f.walk(f.get("one"), "ArrowDown");
		assert.ok(!f.get("one").hasAttribute(MOUSE_FOCUS_ATTRIBUTE));
		pressesControl(f, true, "walked");
	});

	it("focus returned to an opener keeps how it first arrived", async () => {
		for (const keyboard of [false, true]) {
			const f = await page(CONTROLS);
			const opener = f.get("one");
			if (keyboard) f.walk(opener); else f.click(opener);
			f.get("inside").focus();
			f.press("Escape");
			opener.focus();
			pressesControl(f, keyboard, keyboard ? "opened from the keyboard" : "clicked open, then Escape");
			await cleanup?.(); cleanup = undefined;
		}
	});

	it("an opener reached by keyboard but left with the mouse is not pressed again", async () => {
		const f = await page(CONTROLS);
		f.walk(f.get("one"));
		f.get("inside").focus();
		f.click(f.get("inside"));
		f.get("one").focus();
		pressesControl(f, false, "the mouse was used in between");
	});

	it("focus the app places on a different control does not count, even after a key", async () => {
		const f = await page(CONTROLS);
		f.walk(f.get("one"));
		f.down("w", { metaKey: true });
		f.get("two").focus(); // the next tab after Mod+W
		f.up("w");
		pressesControl(f, false, "the learner never chose it");
	});

	it("an opener re-rendered while its dialog was open does not count", async () => {
		const f = await page(CONTROLS);
		f.walk(f.get("one"));
		f.get("inside").focus();
		const next = f.document.createElement("button");
		f.get("one").replaceWith(next);
		f.press("Escape");
		next.focus();
		pressesControl(f, false, "a new element");
	});

	it("a shadow-root control left for the page is judged afresh when focus returns", async () => {
		const f = await page(`<div id="host"></div><button id="inner"></button>`);
		const inner = f.get("inner");
		f.walk(inner);
		f.leaveShadow(inner, f.get("host"));
		f.fire("pointerdown", f.document.body);
		inner.focus();
		pressesControl(f, false, "the mouse was used in between");
	});

	it("dialogs and menus keep native Enter on mouse-focused controls", async () => {
		const f = await page(`<div role="dialog"><button id="a"></button></div><div role="menu"><button id="b"></button></div>
			<div data-lh-menu><button id="c"></button></div><div data-radix-popper-content-wrapper><button id="d"></button></div>`);
		for (const id of ["a", "b", "c", "d"]) {
			f.click(f.get(id));
			assert.equal(f.press("Enter").defaultPrevented, false, id);
			assert.ok(!f.get(id).hasAttribute(MOUSE_FOCUS_ATTRIBUTE), id);
		}
		assert.deepEqual(f.runs, []);
	});

	it("a floating window is not a dialog, and links, roles, sliders and checkboxes follow the same rule", async () => {
		const f = await page(`<div role="dialog" data-lh-floating-window><button id="window"></button></div>
			<a id="link" href="/">x</a><div id="role" role="button" tabindex="0"></div>
			<input id="range" type="range"><input id="check" type="checkbox">
			<details><summary id="summary" data-transcript-summary>s</summary></details><div id="payload" data-tool-payload tabindex="0"></div>`);
		for (const id of ["window", "link", "role", "range", "check", "summary", "payload"]) {
			f.click(f.get(id));
			pressesControl(f, false, `${id} clicked`);
			f.walk(f.document.body);
			f.walk(f.get(id));
			pressesControl(f, true, `${id} walked`);
		}
	});

	it("a key press that makes a plugin move focus between its own controls counts", async () => {
		const f = await page(`<div data-plugin-renderer="a"><button id="one"></button><button id="two"></button></div>
			<div data-plugin-renderer="b"><button id="other"></button></div>`);
		f.click(f.get("one"));
		f.down("j"); f.get("two").focus(); f.up("j");
		pressesControl(f, true, "same plugin");
		f.down("j"); f.get("other").focus(); f.up("j");
		pressesControl(f, false, "another plugin");
	});

	it("so does it in a plugin view mounted as a page or on home", async () => {
		const f = await page(`<div data-plugin-mount=""><button id="one"></button><button id="two"></button></div>`);
		f.click(f.get("one"));
		f.down("j"); f.get("two").focus(); f.up("j");
		pressesControl(f, true, "the plugin's own walk");
	});
});

describe("the page's main action", () => {
	it("the waiting check comes first, then the open question, then the composer", async () => {
		const composer: Main = { name: "compose", rank: "compose" };
		for (const [mains, expected] of [
			[[composer, { name: "submit" }, { name: "open", rank: "open" }], ["open"]],
			[[composer, { name: "submit" }], ["submit"]],
			[[composer], ["compose"]],
		] as const) {
			const f = await page("", [...mains]);
			f.press("Enter");
			assert.deepEqual(f.runs, expected);
			await cleanup?.(); cleanup = undefined;
		}
	});

	it("an open question with nothing to submit does not fall through to the composer", async () => {
		const f = await page("", [{ name: "compose", rank: "compose" }, { name: "submit", ready: false }]);
		assert.equal(f.press("Enter").defaultPrevented, false);
		assert.deepEqual(f.runs, []);
	});

	it("text fields, side questions, claimed events and held or composing keys keep Enter", async () => {
		const f = await page(`<textarea id="text"></textarea><input id="input"><div data-testid="side-thread" id="side" tabindex="-1"></div><div id="own"></div>`);
		for (const id of ["text", "input", "side"]) {
			f.click(f.get(id));
			assert.equal(f.press("Enter").defaultPrevented, false, id);
		}
		f.walk(f.document.body);
		for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { altKey: true }, { metaKey: true }]) {
			assert.equal(f.press("Enter", extra).defaultPrevented, false, JSON.stringify(extra));
		}
		f.get("own").addEventListener("keydown", event => event.preventDefault());
		f.click(f.get("own"));
		f.document.body.focus();
		f.get("own").focus();
		f.press("Enter");
		assert.deepEqual(f.runs, []);
	});

	it("a composing Enter is left to the editor, with or without the interaction layers", async () => {
		for (const layers of [true, false]) {
			const f = await page("", [{ name: "send" }], null, { layers });
			for (const extra of [{ isComposing: true }, { keyCode: 229 }]) {
				assert.equal(f.press("Enter", extra).defaultPrevented, false, `${layers} ${JSON.stringify(extra)}`);
			}
			assert.deepEqual(f.runs, []);
			await cleanup!();
			cleanup = undefined;
		}
	});

	it("Enter on a dialog's or menu's own content does not reach the page", async () => {
		const f = await page(`<div role="dialog"><div id="a" tabindex="-1"></div></div><div data-lh-menu><div id="b" tabindex="-1"></div></div>`);
		for (const id of ["a", "b"]) {
			f.click(f.get(id));
			assert.equal(f.press("Enter").defaultPrevented, false, id);
		}
		assert.deepEqual(f.runs, []);
	});

	it("a held Enter runs the action once and reaches nothing it focused", async () => {
		const f = await page(`<textarea id="text"></textarea>`);
		assert.equal(f.down("Enter").defaultPrevented, true);
		f.get("text").focus();
		assert.equal(f.down("Enter", { repeat: true }).defaultPrevented, true, "no newline in the field it opened");
		f.up("Enter");
		assert.equal(f.down("Enter", { repeat: true }).defaultPrevented, false);
		assert.deepEqual(f.runs, ["send"]);
	});
});

describe("the message box's Enter from elsewhere", () => {
	for (const [state, props, expected] of [
		["a typed message", { canSend: true }, ["send"]],
		["a typed message in the practice pause", { canSend: true, nextProblem: true }, ["send"]],
		["an empty box in the practice pause", { nextProblem: true }, ["next"]],
		["a steer for a running turn", { canSend: true, busy: true }, ["send"]],
		["a running turn whose button says Stop", { busy: true }, []],
		["nothing to send", {}, []],
	] as const) it(state, async () => {
		const calls: string[] = [];
		const { nextProblem = false, canSend = false, busy = false } = props as { nextProblem?: boolean; canSend?: boolean; busy?: boolean };
		const f = await page("", [], <Composer busy={busy} value={canSend ? "hi" : ""} canSend={canSend} nextProblem={nextProblem} onChange={() => {}} clipboard={false}
			onSend={() => { calls.push("send"); }} onStop={() => { calls.push("stop"); }} onNext={() => { calls.push("next"); }} />);
		assert.equal(f.press("Enter").defaultPrevented, expected.length > 0);
		assert.deepEqual(calls, expected);
	});
});

describe("a plugin's own controls", () => {
	it("focus moving inside a shadow root, which the window never hears, is recorded", async () => {
		const f = await page(`<div id="host"></div><button id="first"></button><button id="second"></button>`);
		const listeners: ((event: Event) => void)[] = [];
		const root = { nodeType: 11, host: f.get("host"), addEventListener: (_type: string, listener: (event: Event) => void) => { listeners.push(listener); }, removeEventListener() {} };
		const within = (inner: HTMLElement) => ({ composedPath: () => [inner, root, root.host, f.document.body] }) as unknown as Event;
		f.walk(f.get("first"));
		f.fire("focusin", root.host, {}, within(f.get("first")).composedPath());
		assert.equal(listeners.length, 1);
		f.down("Tab");
		listeners[0]!(within(f.get("second")));
		f.up("Tab");
		f.get("second").focus();
		pressesControl(f, true, "walked to inside the root");
	});

	it("the plugin composer's draft is not sent by Enter from elsewhere", async () => {
		let sent = 0;
		const f = await page("", [], <PluginComposer value="draft" onChange={() => {}} onSend={() => { sent++; }} />);
		assert.equal(f.press("Enter").defaultPrevented, false);
		assert.equal(sent, 0);
	});
});

describe("keys a focused control keeps from one-key shortcuts", () => {
	it("checkboxes, radios and sliders keep only the keys they use", async () => {
		const f = await page(`<input id="check" type="checkbox"><input id="radio" type="radio"><input id="range" type="range"><input id="text" type="text">`);
		const keys = [" ", "1", "o", "ArrowUp", "Home", "PageDown"];
		const kept = (id: string) => keys.filter(key => focusKeepsKey({ key, target: f.get(id) } as unknown as KeyboardEvent));
		assert.deepEqual(kept("check"), [" "]);
		assert.deepEqual(kept("radio"), [" ", "ArrowUp"]);
		assert.deepEqual(kept("range"), ["ArrowUp", "Home", "PageDown"]);
		assert.deepEqual(kept("text"), keys);
	});
});

describe("blurAfterPointerClick (focus hygiene)", () => {
	const control = () => {
		let blurred = false;
		return { element: { blur: () => { blurred = true; } } as HTMLElement, blurred: () => blurred };
	};
	it("a pointer click blurs the transient control; a keyboard activation keeps focus", () => {
		const pointer = control(), keyboard = control();
		blurAfterPointerClick({ detail: 1, currentTarget: pointer.element });
		blurAfterPointerClick({ detail: 0, currentTarget: keyboard.element });
		assert.deepEqual([pointer.blurred(), keyboard.blurred()], [true, false]);
	});
});

describe("host multiline submit keys", () => {
	const key = (flags: Partial<Parameters<typeof isMultilineSubmit>[0]> = {}) => ({
		key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, ...flags,
	});
	it("keeps Enter as the default, swapping Enter and Shift+Enter only when enabled", () => {
		assert.equal(isMultilineSubmit(key(), false), true);
		assert.equal(isMultilineSubmit(key({ shiftKey: true }), false), false);
		assert.equal(isMultilineSubmit(key(), true), false);
		assert.equal(isMultilineSubmit(key({ shiftKey: true }), true), true);
	});
	it("retains modifier shortcuts and leaves an earlier key owner alone", () => {
		for (const swapped of [false, true]) {
			assert.equal(isMultilineSubmit(key({ ctrlKey: true }), swapped), true);
			assert.equal(isMultilineSubmit(key({ metaKey: true, shiftKey: true }), swapped), true);
			assert.equal(isMultilineSubmit(key({ altKey: true }), swapped), true);
			assert.equal(isMultilineSubmit(key({ altKey: true, shiftKey: true }), swapped), false);
			assert.equal(isMultilineSubmit(key({ key: "Tab" }), swapped), false);
			assert.equal(isMultilineSubmit(key({ defaultPrevented: true, ctrlKey: true }), swapped), false);
		}
	});
	it("recognizes the existing device override and describes both modes", () => {
		assert.equal(shiftEnterSubmits({}), false);
		assert.equal(shiftEnterSubmits({ "question-submit": "mod+enter" }), false);
		assert.equal(shiftEnterSubmits({ "question-submit": SHIFT_ENTER_SUBMIT }), true);
		assert.equal(multilineSubmitHint(false), "↵ submits · ⇧↵ newline");
		assert.equal(multilineSubmitHint(true), "⇧↵ submits · ↵ newline");
		assert.equal(multilineSubmitShortcuts(false), "Enter Control+Enter Meta+Enter");
		assert.equal(multilineSubmitShortcuts(true), "Shift+Enter Control+Enter Meta+Enter");
		assert.deepEqual(multilineSubmitKeys(false), { submit: { name: "Enter", symbol: "↵" }, newline: { name: "Shift+Enter", symbol: "⇧↵" } });
		assert.deepEqual(multilineSubmitKeys(true), { submit: { name: "Shift+Enter", symbol: "⇧↵" }, newline: { name: "Enter", symbol: "↵" } });
		assert.equal(multilineSubmitDescription(false), "Enter submits. Shift+Enter inserts a newline. Ctrl/Cmd+Enter also submits.");
		assert.equal(multilineSubmitDescription(true), "Shift+Enter submits. Enter inserts a newline. Ctrl/Cmd+Enter also submits.");
	});
});
