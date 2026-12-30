import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	COMPOSER_AUTO_MAX_CSS,
	DOCK_CARD_AUTO_MAX_CSS,
	dockInputResizeStyle,
	measureMaxDockInputHeight,
	resolveManualDockInputHeight,
} from "../components/dock-input-resize.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";
import { QuestionDock } from "../components/question-dock.tsx";
import { Composer } from "../components/composer.tsx";
import { shouldAcceptDockReserve } from "../components/chat.tsx";
import type { RestoreClearedThinking } from "../components/plugin-submission-adapters.ts";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
	await cleanup?.();
	cleanup = undefined;
});

type DomWindow = ReturnType<typeof parseHTML>["window"];

function createDom() {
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
		ResizeObserver: class { observe() {} disconnect() {} },
		getComputedStyle: dom.window.getComputedStyle,
		IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const host = dom.document.getElementById("root")!;
	const root = createRoot(host);
	const render = async (node: React.ReactNode) => {
		await act(async () => root.render(node));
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

describe("dock input height resolution", () => {
	it("returns responsive auto caps by default and clamps in floor/fixed modes", () => {
		assert.deepEqual(
			dockInputResizeStyle(null, { minHeightRem: 4, autoMaxCss: DOCK_CARD_AUTO_MAX_CSS }),
			{ maxHeight: DOCK_CARD_AUTO_MAX_CSS },
		);
		assert.deepEqual(
			dockInputResizeStyle(null, { minHeightRem: 2.5, autoMaxCss: COMPOSER_AUTO_MAX_CSS }),
			{ maxHeight: COMPOSER_AUTO_MAX_CSS },
		);
		assert.deepEqual(
			dockInputResizeStyle({ mode: "floor", height: 240 }, { minHeightRem: 4, autoMaxCss: DOCK_CARD_AUTO_MAX_CSS }),
			{
				minHeight: "clamp(4rem, 240px, 75dvh)",
				maxHeight: `max(${DOCK_CARD_AUTO_MAX_CSS}, clamp(4rem, 240px, 75dvh))`,
			},
		);
		assert.deepEqual(
			dockInputResizeStyle({ mode: "fixed", height: 520 }, { minHeightRem: 2.5, autoMaxCss: COMPOSER_AUTO_MAX_CSS }),
			{
				height: "clamp(2.5rem, 520px, 75dvh)",
				maxHeight: "clamp(2.5rem, 520px, 75dvh)",
			},
		);
	});

	it("settles manual resize into floor, fixed, or pure auto depending on content fit", () => {
		assert.deepEqual(resolveManualDockInputHeight(240, 48, 64), { mode: "floor", height: 240 });
		assert.equal(resolveManualDockInputHeight(64, 48, 64), null);
		assert.equal(resolveManualDockInputHeight(40, 48, 64), null);
		assert.deepEqual(resolveManualDockInputHeight(520, 800, 64), { mode: "fixed", height: 520 });
		assert.deepEqual(resolveManualDockInputHeight(180, 500, 64), { mode: "fixed", height: 180 });
		assert.deepEqual(resolveManualDockInputHeight(64, 500, 64), { mode: "fixed", height: 64 });
	});

	it("bounds manual height to the dock viewport for both stacked and two-column regions, and falls back for Composer", () => {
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
			assert.equal(measureMaxDockInputHeight(root, input, 64), 633);
			// Short 1-line problem (natural 60px < 92px minimum) only reserves its natural 60px.
			Object.defineProperty(problem, "scrollHeight", { configurable: true, value: 60 });
			Object.defineProperty(problem, "clientHeight", { configurable: true, value: 60 });
			setRect(body, 206);
			setRect(problem, 60);
			assert.equal(measureMaxDockInputHeight(root, input, 64), 665);
			// Standalone / Composer mode (no dock viewport max-height) falls back cleanly.
			assert.equal(measureMaxDockInputHeight(null, input, 40), 675);
			Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 600 });
			assert.equal(measureMaxDockInputHeight(null, input, 40), 420);
		} finally {
			if (prevGcs) Object.defineProperty(globalThis, "getComputedStyle", prevGcs);
			else delete (globalThis as Record<string, unknown>).getComputedStyle;
		}
	});
});

describe("PracticeDock thinking auto-expand and manual resize", () => {
	it("starts compact, preserves focus during drag, settles into floor mode, and survives typing/pasting/deleting", async () => {
		const submitted: string[] = [];
		const f = createDom();
		await f.render(
			<PracticeDock
				problemCallId="p1"
				input={{ statement: "Derive the formula." }}
				expanded={true}
				onExpand={() => {}}
				onSubmit={text => submitted.push(text)}
			/>,
		);
		const input = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-resize-handle"]')!;
		assert.ok(input.classList.contains("min-h-16"));
		assert.equal(input.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);
		assert.ok(!input.classList.contains("max-h-64"));
		assert.equal(handle.getAttribute("role"), "separator");
		assert.equal(handle.getAttribute("aria-orientation"), "horizontal");
		assert.equal(handle.getAttribute("tabindex"), "0");

		mockInputMetrics(input, { height: 64, scrollHeight: 40 });
		input.focus();
		const mouseDown = pointerEvent(f.dom.window, "mousedown", { clientY: 500 });
		await act(async () => { handle.dispatchEvent(mouseDown); });
		assert.equal(mouseDown.defaultPrevented, true, "mousedown prevents stealing focus while keeping dblclick active");
		const down = pointerEvent(f.dom.window, "pointerdown", { clientY: 500 });
		await act(async () => { handle.dispatchEvent(down); });
		assert.equal(down.defaultPrevented, false);
		assert.equal(document.activeElement, input);
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointermove", { clientY: 320 })); });
		assert.equal(input.style.height, "clamp(4rem, 244px, 75dvh)");
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 320 })); });

		assert.equal(input.style.height, "");
		assert.equal(input.style.minHeight, "clamp(4rem, 244px, 75dvh)");
		assert.equal(input.style.maxHeight, `max(${DOCK_CARD_AUTO_MAX_CSS}, clamp(4rem, 244px, 75dvh))`);

		const paste = new f.dom.window.Event("paste", { bubbles: true, cancelable: true });
		Object.defineProperty(paste, "clipboardData", { value: { getData: (type: string) => type === "text/plain" ? "Line 1\nLine 2\nLine 3" : "" } });
		await act(async () => { input.dispatchEvent(paste); });
		assert.equal(input.textContent, "Line 1\nLine 2\nLine 3");
		assert.equal(input.style.minHeight, "clamp(4rem, 244px, 75dvh)");

		await act(async () => {
			input.textContent = "Line 1";
			input.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
		});
		assert.equal(input.style.minHeight, "clamp(4rem, 244px, 75dvh)");

		await act(async () => { input.dispatchEvent(keyEvent(f.dom.window, "Enter")); });
		assert.deepEqual(submitted, ["Line 1"]);
		assert.equal(input.style.minHeight, "");
		assert.equal(input.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);
	});

	it("handles overflowing resize, preserves scrollTop, ignores bare clicks, resets on double-click, and restores on refused submit", async () => {
		let clearFn: ((captured: string) => RestoreClearedThinking | void) | undefined;
		const f = createDom();
		const renderDock = (props: Partial<React.ComponentProps<typeof PracticeDock>> = {}) =>
			f.render(
				<PracticeDock
					problemCallId="p1"
					input={{ statement: "First problem." }}
					expanded={true}
					onExpand={() => {}}
					onSubmit={() => assert.fail("prepare owns submit")}
					onPrepareSubmission={(read, clear) => { clearFn = () => clear(read()); }}
					{...props}
				/>,
			);
		await renderDock();
		const input = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-resize-handle"]')!;
		mockInputMetrics(input, { height: 400, scrollHeight: 800 });
		input.scrollTop = 120;

		// Bare click leaves auto sizing intact.
		await act(async () => { handle.dispatchEvent(pointerEvent(f.dom.window, "pointerdown", { clientY: 400 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 400 })); });
		assert.equal(input.style.height, "");
		assert.equal(input.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);

		// Drag upward past auto cap -> fixed at 540px, scrollTop preserved.
		await act(async () => { handle.dispatchEvent(pointerEvent(f.dom.window, "pointerdown", { clientY: 400 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointermove", { clientY: 260 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 260 })); });
		assert.equal(input.style.height, "clamp(4rem, 540px, 75dvh)");
		assert.equal(input.scrollTop, 120);

		// Double-click resets to auto.
		await act(async () => { handle.dispatchEvent(new f.dom.window.Event("dblclick", { bubbles: true })); });
		assert.equal(input.style.height, "");
		assert.equal(input.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);

		// Keyboard ArrowUp, collapse/expand, refused submit restore, and problem switch reset.
		mockInputMetrics(input, { height: 64, scrollHeight: 40 });
		await act(async () => { handle.dispatchEvent(keyEvent(f.dom.window, "ArrowUp")); });
		assert.equal(input.style.minHeight, "clamp(4rem, 88px, 75dvh)");
		await act(async () => {
			input.textContent = "Step 1\nStep 2";
			input.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
		});
		await renderDock({ expanded: false });
		await renderDock({ expanded: true });
		const reopened = f.host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
		assert.equal(reopened.textContent, "Step 1\nStep 2");
		assert.equal(reopened.style.minHeight, "clamp(4rem, 88px, 75dvh)");

		await act(async () => { f.host.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!.click(); });
		let restore: RestoreClearedThinking | void;
		await act(async () => { restore = clearFn!("Step 1\nStep 2"); });
		assert.equal(reopened.style.minHeight, "");
		await act(async () => { restore?.(() => {}); });
		assert.equal(reopened.textContent, "Step 1\nStep 2");
		assert.equal(reopened.style.minHeight, "clamp(4rem, 88px, 75dvh)");

		await renderDock({ problemCallId: "p2", input: { statement: "Second problem." } });
		assert.equal(reopened.style.minHeight, "");
		assert.equal(reopened.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);
	});
});

describe("QuestionDock answer and thinking auto-expand and manual resize", () => {
	const quizInput = {
		question: "Which statement holds?",
		options: [{ value: "a", label: "Option A" }, { value: "b", label: "Option B" }],
		correctAnswer: "a",
		explanation: "A holds.",
	};

	it("supports auto-expand and manual drag/keyboard resize in select (Your thinking) mode without walking options", async () => {
		const f = createDom();
		const renderQuiz = (toolCallId = "q1", phase: "probe" | "teach" = "teach") =>
			f.render(
				<QuestionDock
					toolName="quiz"
					toolCallId={toolCallId}
					input={quizInput}
					phase={phase}
					expanded={true}
					dictationClaim={false}
					onExpand={() => {}}
					onSubmit={() => {}}
				/>,
			);
		await renderQuiz("q1", "teach");
		const input = f.host.querySelector<HTMLElement>('[data-testid="thinking-field"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="question-thinking-resize-handle"]')!;
		assert.ok(input.classList.contains("min-h-[4.5rem]"), "teach phase preserves 4.5rem min-height");
		assert.ok(!input.classList.contains("max-h-48"), "fixed 192px cap removed");
		assert.equal(input.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);
		assert.equal(handle.getAttribute("aria-label"), "Resize your thinking");

		mockInputMetrics(input, { height: 72, scrollHeight: 40 });
		input.focus();
		// Drag upward by 150px -> settles as floor at 222px (clamped against 4.5rem min).
		await act(async () => { handle.dispatchEvent(pointerEvent(f.dom.window, "pointerdown", { clientY: 500 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointermove", { clientY: 350 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 350 })); });
		assert.equal(input.style.height, "");
		assert.equal(input.style.minHeight, "clamp(4.5rem, 222px, 75dvh)");
		assert.equal(document.activeElement, input);

		// Keyboard ArrowUp on the separator resizes and must NOT walk question option rows.
		mockInputMetrics(input, { height: 222, scrollHeight: 40 });
		handle.focus();
		await act(async () => { handle.dispatchEvent(keyEvent(f.dom.window, "ArrowUp")); });
		assert.equal(input.style.minHeight, "clamp(4.5rem, 246px, 75dvh)");
		assert.equal(document.activeElement, handle, "separator stays focused instead of jumping to an option row");

		// Switching questions resets manual height cleanly.
		await renderQuiz("q2", "probe");
		assert.equal(input.style.minHeight, "");
		assert.equal(input.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);
	});

	it("supports auto-expand and manual resize in text (Your answer) mode", async () => {
		const f = createDom();
		await f.render(
			<QuestionDock
				toolName="recall"
				toolCallId="r1"
				input={{ question: "Explain the theorem.", correctAnswer: "Proof." }}
				expanded={true}
				dictationClaim={false}
				onExpand={() => {}}
				onSubmit={() => {}}
			/>,
		);
		const input = f.host.querySelector<HTMLElement>('[data-testid="answer-field"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="question-thinking-resize-handle"]')!;
		assert.ok(input.classList.contains("min-h-10"));
		assert.ok(!input.classList.contains("max-h-48"));
		assert.equal(input.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);
		assert.equal(handle.getAttribute("aria-label"), "Resize your answer");

		mockInputMetrics(input, { height: 40, scrollHeight: 30 });
		await act(async () => { handle.dispatchEvent(pointerEvent(f.dom.window, "pointerdown", { clientY: 500 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointermove", { clientY: 340 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 340 })); });
		assert.equal(input.style.minHeight, "clamp(2.5rem, 200px, 75dvh)");
		await act(async () => { handle.dispatchEvent(new f.dom.window.Event("dblclick", { bubbles: true })); });
		assert.equal(input.style.minHeight, "");
		assert.equal(input.style.maxHeight, DOCK_CARD_AUTO_MAX_CSS);
	});
});

describe("Composer auto-expand and manual resize", () => {
	it("expands with responsive cap, supports manual resize, preserves floor on edits/deletes, and resets on send", async () => {
		const f = createDom();
		const sent: string[] = [];
		let refuseSend = false;
		function Harness() {
			const [value, setValue] = React.useState("");
			return (
				<Composer
					busy={false}
					value={value}
					onChange={setValue}
					onSend={() => {
						if (refuseSend) return;
						sent.push(value);
						setValue("");
					}}
					onStop={() => {}}
					canSend={value.trim().length > 0}
				/>
			);
		}
		await f.render(<Harness />);
		const input = f.host.querySelector<HTMLElement>('[data-testid="composer"] [role="textbox"]')!;
		const handle = f.host.querySelector<HTMLElement>('[data-testid="composer-resize-handle"]')!;
		assert.ok(input.classList.contains("min-h-10"));
		assert.ok(!input.classList.contains("max-h-48"));
		assert.equal(input.style.maxHeight, COMPOSER_AUTO_MAX_CSS);
		assert.equal(handle.getAttribute("aria-label"), "Resize message input");

		mockInputMetrics(input, { height: 40, scrollHeight: 30 });
		input.focus();
		// Drag upward by 180px -> settles into floor at 220px.
		await act(async () => { handle.dispatchEvent(pointerEvent(f.dom.window, "pointerdown", { clientY: 600 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointermove", { clientY: 420 })); });
		await act(async () => { f.dom.window.dispatchEvent(pointerEvent(f.dom.window, "pointerup", { clientY: 420 })); });
		assert.equal(input.style.height, "");
		assert.equal(input.style.minHeight, "clamp(2.5rem, 220px, 75dvh)");
		assert.equal(document.activeElement, input);

		// Typing and then manually clearing text keeps the manual floor.
		await act(async () => {
			input.textContent = "Line 1\nLine 2";
			input.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
		});
		await act(async () => {
			input.textContent = "";
			input.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
		});
		assert.equal(input.style.minHeight, "clamp(2.5rem, 220px, 75dvh)", "deleting text must not collapse manual resize");

		// Refused send (value stays populated) preserves manual height.
		refuseSend = true;
		await act(async () => {
			input.textContent = "Draft message";
			input.dispatchEvent(new f.dom.window.Event("input", { bubbles: true }));
		});
		await act(async () => { input.dispatchEvent(keyEvent(f.dom.window, "Enter")); });
		assert.deepEqual(sent, []);
		assert.equal(input.style.minHeight, "clamp(2.5rem, 220px, 75dvh)");

		// Accepted send clears value and resets height back to compact automatic mode.
		refuseSend = false;
		await act(async () => { input.dispatchEvent(keyEvent(f.dom.window, "Enter")); });
		assert.deepEqual(sent, ["Draft message"]);
		assert.equal(input.textContent, "");
		assert.equal(input.style.minHeight, "");
		assert.equal(input.style.maxHeight, COMPOSER_AUTO_MAX_CSS);
	});
});

describe("DockOverlay reserve policy on expanded shrink vs fold", () => {
	it("reclaims unused spacer height when an expanded dock shrinks, while keeping fold immunity when collapsed", () => {
		// Growing while open updates reserve.
		assert.equal(shouldAcceptDockReserve(840, 360, true, true), true);
		// Shrinking while expanded (dragged back down, reset, or erased text) reclaims the dead gap.
		assert.equal(shouldAcceptDockReserve(360, 840, true, true), true);
		// Folding into the collapsed bar must NOT shrink the reserve (prevents scroll-clamp oscillation).
		assert.equal(shouldAcceptDockReserve(160, 360, true, false), false);
		// Growing while collapsed (initial reveal bar measurement) is still accepted.
		assert.equal(shouldAcceptDockReserve(200, 100, true, false), true);
		// Composer mode shrinks freely.
		assert.equal(shouldAcceptDockReserve(180, 680, false, true), true);
		// Sub-pixel jitter is ignored.
		assert.equal(shouldAcceptDockReserve(360.4, 360, true, true), false);
	});
});
