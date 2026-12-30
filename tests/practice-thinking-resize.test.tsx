import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	PracticeDock,
	measureMaxThinkingHeight,
	resolveManualThinkingHeight,
	thinkingInputStyle,
} from "../components/practice-dock.tsx";
import type { RestoreClearedThinking } from "../components/plugin-submission-adapters.ts";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanup?.();
	cleanup = undefined;
});

function mountPractice(initialProps: React.ComponentProps<typeof PracticeDock>) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "compatMode", { value: "CSS1Compat" });
	let active: Element = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", { configurable: true, get: () => active });
	dom.window.HTMLElement.prototype.focus = function () { active = this; };
	dom.window.HTMLElement.prototype.blur = function () { if (active === this) active = dom.document.body; };
	Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 900 });
	dom.window.getComputedStyle = ((el: Element) => {
		if (el === dom.document.documentElement) return { fontSize: "16px" };
		return {
			fontSize: "16px",
			lineHeight: "24px",
			paddingTop: el.hasAttribute("data-dock-scroll-area") ? "12px" : "0px",
			paddingBottom: el.hasAttribute("data-dock-scroll-area") ? "8px" : "0px",
			borderTopWidth: "0px",
			borderBottomWidth: "0px",
		};
	}) as typeof getComputedStyle;

	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		React,
		window: dom.window,
		document: dom.document,
		Node: dom.window.Node,
		HTMLElement: dom.window.HTMLElement,
		CustomEvent: dom.window.CustomEvent,
		getComputedStyle: dom.window.getComputedStyle,
		IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const host = dom.document.getElementById("root")!;
	const root = createRoot(host);
	let currentProps = initialProps;
	const render = async (nextProps: Partial<React.ComponentProps<typeof PracticeDock>> = {}) => {
		currentProps = { ...currentProps, ...nextProps };
		await act(async () => root.render(<PracticeDock {...currentProps} />));
	};
	cleanup = async () => {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else delete (globalThis as Record<string, unknown>)[key];
		}
	};
	return { dom, host, render };
}

type DomWindow = ReturnType<typeof parseHTML>["window"];

function pointerEvent(win: DomWindow, type: string, init: { button?: number; pointerId?: number; clientY: number }) {
	const event = new win.Event(type, { bubbles: true, cancelable: true });
	Object.assign(event, { button: init.button ?? 0, pointerId: init.pointerId ?? 1, clientY: init.clientY });
	return event;
}

function keyEvent(win: DomWindow, key: string, extra: Record<string, unknown> = {}) {
	const event = new win.Event("keydown", { bubbles: true, cancelable: true });
	Object.assign(event, { key, ...extra });
	return event;
}

function mockInputMetrics(input: HTMLElement, metrics: { height: number; scrollHeight: number }) {
	Object.defineProperty(input, "getBoundingClientRect", {
		configurable: true,
		value: () => ({ height: metrics.height, width: 600, top: 0, left: 0, bottom: metrics.height, right: 600, x: 0, y: 0, toJSON() {} }),
	});
	Object.defineProperty(input, "scrollHeight", {
		configurable: true,
		get: () => metrics.scrollHeight,
	});
}

const AUTO_MAX_CSS = "clamp(10rem, calc(100dvh - 23rem), 50dvh)";

describe("practice thinking height resolution", () => {
	it("returns responsive auto cap by default and clamps in floor/fixed modes", () => {
		assert.deepEqual(thinkingInputStyle(null), { maxHeight: AUTO_MAX_CSS });
		assert.deepEqual(thinkingInputStyle({ mode: "floor", height: 240 }), {
			minHeight: "clamp(4rem, 240px, 75dvh)",
			maxHeight: `max(${AUTO_MAX_CSS}, clamp(4rem, 240px, 75dvh))`,
		});
		assert.deepEqual(thinkingInputStyle({ mode: "fixed", height: 520 }), {
			height: "clamp(4rem, 520px, 75dvh)",
			maxHeight: "clamp(4rem, 520px, 75dvh)",
		});
	});

	it("settles manual resize into floor, fixed, or pure auto depending on content fit", () => {
		// Short content manually expanded -> height floor (edits won't collapse it,
		// longer content still auto-expands past the floor).
		assert.deepEqual(resolveManualThinkingHeight(240, 48, 64), { mode: "floor", height: 240 });
		// Short content dragged back to minimum -> restore automatic sizing.
		assert.equal(resolveManualThinkingHeight(64, 48, 64), null);
		assert.equal(resolveManualThinkingHeight(40, 48, 64), null);
		// Overflowing content expanded past auto cap or shrunk -> keep chosen height.
		assert.deepEqual(resolveManualThinkingHeight(520, 800, 64), { mode: "fixed", height: 520 });
		assert.deepEqual(resolveManualThinkingHeight(180, 500, 64), { mode: "fixed", height: 180 });
		// Overflowing content dragged all the way to minimum stays fixed instead of snapping open.
		assert.deepEqual(resolveManualThinkingHeight(64, 500, 64), { mode: "fixed", height: 64 });
	});

	it("bounds manual height to the dock viewport while keeping the Problem statement readable", () => {
		const dom = parseHTML(
			"<!doctype html><html><body>" +
			"<div data-dock-viewport style='max-height:808px'>" +
			"<div data-body>" +
			"<div data-root><div data-dock-scroll-area><div class='lh-prose'>Problem</div></div><div data-input></div></div>" +
			"</div></div></body></html>",
		);
		Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 900 });
		const prevGcs = Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle");
		Object.defineProperty(globalThis, "getComputedStyle", {
			configurable: true,
			writable: true,
			value: (el: Element) => ({
				fontSize: "16px",
				lineHeight: "24px",
				paddingTop: el.hasAttribute("data-dock-scroll-area") ? "12px" : "0px",
				paddingBottom: el.hasAttribute("data-dock-scroll-area") ? "8px" : "0px",
				borderTopWidth: "0px",
				borderBottomWidth: "0px",
			}),
		});
		try {
			const body = dom.document.querySelector<HTMLElement>("[data-body]")!;
			const root = dom.document.querySelector<HTMLElement>("[data-root]")!;
			const problem = dom.document.querySelector<HTMLElement>("[data-dock-scroll-area]")!;
			const input = dom.document.querySelector<HTMLElement>("[data-input]")!;
			const setRect = (el: HTMLElement, height: number) => Object.defineProperty(el, "getBoundingClientRect", { configurable: true, value: () => ({ height }) });
			Object.defineProperty(problem, "scrollHeight", { configurable: true, value: 200 });
			Object.defineProperty(problem, "clientHeight", { configurable: true, value: 200 });
			// body = 200 (problem) + 64 (input) + 82 (chrome) = 346; problem min = 20 padding + 72 (3 lines) = 92.
			setRect(body, 346);
			setRect(problem, 200);
			setRect(input, 64);
			// Available = 808 - (82 + 92) - 1 = 633 (< 75% of 900 = 675).
			assert.equal(measureMaxThinkingHeight(root, input, 64), 633);
			// A short 1-line problem (natural 60px < 92px minimum) only reserves its natural 60px.
			Object.defineProperty(problem, "scrollHeight", { configurable: true, value: 60 });
			Object.defineProperty(problem, "clientHeight", { configurable: true, value: 60 });
			setRect(body, 206);
			setRect(problem, 60);
			assert.equal(measureMaxThinkingHeight(root, input, 64), 665);
			// Standalone (no dock viewport) falls back to 75% of innerHeight.
			assert.equal(measureMaxThinkingHeight(null, input, 64), 675);
		} finally {
			if (prevGcs) Object.defineProperty(globalThis, "getComputedStyle", prevGcs);
			else delete (globalThis as Record<string, unknown>).getComputedStyle;
		}
	});
});

describe("PracticeDock thinking auto-expand and manual resize", () => {
	it("starts compact with responsive automatic expansion and an accessible resize handle", async () => {
		const f = mountPractice({
			problemCallId: "p1",
			input: { statement: "Prove the sum of two odd integers is even." },
			expanded: true,
			onExpand: () => {},
			onSubmit: () => {},
		});
		await f.render();
		const input = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-resize-handle"]')!;
		assert.ok(input.classList.contains("min-h-16"), "retains compact initial min-height");
		assert.equal(input.style.maxHeight, AUTO_MAX_CSS, "uses generous responsive auto-expansion cap");
		assert.ok(!input.classList.contains("max-h-64"), "old 256px cap is removed");
		assert.equal(input.style.height, "");
		assert.equal(input.style.minHeight, "");
		assert.equal(handle.getAttribute("role"), "separator");
		assert.equal(handle.getAttribute("aria-orientation"), "horizontal");
		assert.equal(handle.getAttribute("tabindex"), "0");
	});

	it("preserves focus, settles short manual expansion as a floor, and survives typing/pasting/deleting", async () => {
		const submitted: string[] = [];
		const f = mountPractice({
			problemCallId: "p1",
			input: { statement: "Derive the formula." },
			expanded: true,
			onExpand: () => {},
			onSubmit: text => submitted.push(text),
		});
		await f.render();
		const input = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-resize-handle"]')!;
		mockInputMetrics(input, { height: 64, scrollHeight: 40 });
		input.focus();
		assert.equal(document.activeElement, input);

		// Drag upward by 180px: 64 -> 244px.
		const mouseDown = pointerEvent(f.dom.window, "mousedown", { clientY: 500 });
		await act(async () => { handle.dispatchEvent(mouseDown); });
		assert.equal(mouseDown.defaultPrevented, true, "mousedown prevents stealing focus while keeping dblclick active");
		const down = pointerEvent(f.dom.window, "pointerdown", { clientY: 500 });
		await act(async () => { handle.dispatchEvent(down); });
		assert.equal(down.defaultPrevented, false, "pointerdown does not suppress compatibility dblclick");
		assert.equal(document.activeElement, input, "focus stays inside the thinking field");
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointermove", { clientY: 320 })); });
		assert.equal(input.style.height, "clamp(4rem, 244px, 75dvh)", "live height tracks drag");
		assert.equal(input.style.maxHeight, "clamp(4rem, 244px, 75dvh)", "auto cap lifts while manually resized");
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 320 })); });

		// Content fits inside 244px -> settles into floor mode so further growth still auto-expands.
		assert.equal(input.style.height, "");
		assert.equal(input.style.minHeight, "clamp(4rem, 244px, 75dvh)");
		assert.equal(input.style.maxHeight, `max(${AUTO_MAX_CSS}, clamp(4rem, 244px, 75dvh))`);

		// Typing, pasting multiline content, and deleting text do not override the manual floor.
		const paste = new f.dom.window.Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", { value: { getData: (type: string) => type === "text/plain" ? "Line 1\nLine 2\nLine 3" : "" } });
		await act(async () => { input.dispatchEvent(paste); });
		assert.equal(input.textContent, "Line 1\nLine 2\nLine 3");
		assert.equal(input.style.minHeight, "clamp(4rem, 244px, 75dvh)");

		// Deleting back to a short answer still respects manual expansion.
		await act(async () => {
			input.textContent = "Line 1";
			input.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
		});
		assert.equal(input.style.minHeight, "clamp(4rem, 244px, 75dvh)");

		// Enter still submits the answer and resets height back to compact auto mode.
		await act(async () => { input.dispatchEvent(keyEvent(f.dom.window, "Enter")); });
		assert.deepEqual(submitted, ["Line 1"]);
		assert.equal(input.style.minHeight, "");
		assert.equal(input.style.maxHeight, AUTO_MAX_CSS);
	});

	it("handles overflowing manual resize, preserves scrollTop, ignores bare clicks, and resets on double-click", async () => {
		const f = mountPractice({
			problemCallId: "p1",
			input: { statement: "Long proof." },
			expanded: true,
			onExpand: () => {},
			onSubmit: () => {},
		});
		await f.render();
		const input = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-resize-handle"]')!;
		mockInputMetrics(input, { height: 400, scrollHeight: 800 });
		input.scrollTop = 120;

		// Single click with no drag movement leaves automatic sizing untouched.
		await act(async () => { handle.dispatchEvent(pointerEvent(f.dom.window, "pointerdown", { clientY: 400 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 400 })); });
		assert.equal(input.style.height, "");
		assert.equal(input.style.maxHeight, AUTO_MAX_CSS);

		// Drag upward past auto cap (400 -> 540px while content is 800px) -> fixed at 540px, scrollTop preserved.
		await act(async () => { handle.dispatchEvent(pointerEvent(f.dom.window, "pointerdown", { clientY: 400 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointermove", { clientY: 260 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 260 })); });
		assert.equal(input.style.height, "clamp(4rem, 540px, 75dvh)");
		assert.equal(input.scrollTop, 120, "scrollTop survives natural height inspection");

		// Double-click resets back to automatic sizing.
		await act(async () => { handle.dispatchEvent(new f.dom.window.Event("dblclick", { bubbles: true })); });
		assert.equal(input.style.height, "");
		assert.equal(input.style.maxHeight, AUTO_MAX_CSS);
	});

	it("supports keyboard resizing, survives collapse/expand, restores on refused submit, and resets across problems", async () => {
		let clearFn: ((captured: string) => RestoreClearedThinking | void) | undefined;
		const f = mountPractice({
			problemCallId: "p1",
			input: { statement: "First problem." },
			expanded: true,
			onExpand: () => {},
			onSubmit: () => assert.fail("prepare owns submit"),
			onPrepareSubmission: (read, clear) => { clearFn = () => clear(read()); },
		});
		await f.render();
		const input = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-resize-handle"]')!;
		mockInputMetrics(input, { height: 64, scrollHeight: 40 });

		// Keyboard ArrowUp steps by 24px (64 -> 88px); Home resets to auto.
		await act(async () => { handle.dispatchEvent(keyEvent(f.dom.window, "ArrowUp")); });
		assert.equal(input.style.minHeight, "clamp(4rem, 88px, 75dvh)");
		assert.equal(handle.getAttribute("aria-valuenow"), "88");
		await act(async () => { handle.dispatchEvent(keyEvent(f.dom.window, "Home")); });
		assert.equal(input.style.minHeight, "");
		assert.equal(input.style.maxHeight, AUTO_MAX_CSS);

		// Expand again via keyboard, type text, collapse and re-expand -> both draft and size persist.
		await act(async () => { handle.dispatchEvent(keyEvent(f.dom.window, "ArrowUp")); });
		await act(async () => {
			input.textContent = "Step 1\nStep 2";
			input.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
		});
		await f.render({ expanded: false });
		await f.render({ expanded: true });
		const reopened = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
		assert.equal(reopened.textContent, "Step 1\nStep 2");
		assert.equal(reopened.style.minHeight, "clamp(4rem, 88px, 75dvh)");

		// Optimistic submit clears height, and refusal restores both text and manual height.
		await act(async () => { f.host.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!.click(); });
		assert.ok(clearFn);
		let restore: RestoreClearedThinking | void;
		await act(async () => { restore = clearFn!("Step 1\nStep 2"); });
		assert.equal(reopened.textContent, "");
		assert.equal(reopened.style.minHeight, "");
		await act(async () => { restore?.(() => {}); });
		assert.equal(reopened.textContent, "Step 1\nStep 2");
		assert.equal(reopened.style.minHeight, "clamp(4rem, 88px, 75dvh)");

		// Switching to another problem resets manual height cleanly to compact auto mode.
		await f.render({ problemCallId: "p2", input: { statement: "Second problem." } });
		assert.equal(reopened.style.minHeight, "");
		assert.equal(reopened.style.maxHeight, AUTO_MAX_CSS);
	});
});
