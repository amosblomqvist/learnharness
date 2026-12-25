import React, { act, useRef, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Quote } from "lucide-react";
import { usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { SelectionToolbar, SelectionToolbarButtons, resolveSelectionButtons } from "../components/selection-toolbar.tsx";
import { nativeSelectionAction, type SelectionAction } from "../components/selection-action-registry.ts";
import type { CapturedSelection } from "../components/selection-text.ts";
import { SideThreadPopover } from "../components/side-thread.tsx";
import type { SideThreadState } from "../components/use-side-thread.ts";
import {
	InteractionLayersProvider,
	useInteractionLayers,
	type InteractionLayersController,
} from "../components/interaction-layers.tsx";
import { INTERACTION_LAYER_Z_BASE } from "../components/host-dialog.tsx";
import { installModalDom } from "./modal-dom.ts";

const capture = { viewport: {} as Element, messageId: "m", range: {} as Range, selector: { text: "x", start: 0, end: 1, prefix: "", suffix: "" } } satisfies CapturedSelection;
const action = (over: Partial<Parameters<typeof nativeSelectionAction>[0]> = {}) => nativeSelectionAction({
	id: "a", name: "A", ariaLabel: "Do A", icon: Quote, visible: () => true, onSelect: () => true, ...over,
});
const documentFor = (actions: SelectionAction[]) => parseHTML(`<html><body>${renderToStaticMarkup(<SelectionToolbarButtons buttons={resolveSelectionButtons(actions, capture)} onInvoke={() => {}} />)}</body></html>`).document;

describe("SelectionToolbarButtons", () => {
	it("shows one button per visible action and resolves each predicate once", () => {
		let checks = 0;
		const document = documentFor([action({ disabledLabel: () => { checks++; return null; } }), action({ id: "b", name: "B", visible: () => false })]);
		assert.deepEqual([...document.querySelectorAll("button")].map((b) => b.textContent), ["A"]);
		assert.equal(checks, 1);
	});

	it("renders a disabled action with its replacement label and accessible name", () => {
		const document = documentFor([action({ disabledLabel: () => "Shorten selection" })]);
		const button = document.querySelector("button")!;
		assert.equal(button.textContent, "Shorten selection");
		assert.equal(button.getAttribute("aria-label"), "Shorten selection");
		assert.ok(button.hasAttribute("disabled"));
	});

	it("renders trusted plugin SVG and busy state, with a fallback icon and name", () => {
		const document = documentFor([
			{ ...action(), key: "plugin/a/read/1", name: "Read aloud", ariaLabel: undefined, icon: '<svg data-read-icon="true" />', availability: () => ({ disabledLabel: null, busy: true }) },
			{ ...action(), key: "plugin/b/read/2", icon: undefined },
		]);
		const [busy, fallback] = [...document.querySelectorAll("button")];
		assert.equal(busy!.getAttribute("aria-label"), "Read aloud");
		assert.equal(busy!.getAttribute("aria-busy"), "true");
		assert.ok(busy!.hasAttribute("disabled") && busy!.querySelector("[data-read-icon]"));
		assert.ok(fallback!.querySelector("svg.lucide-puzzle"));
	});

	it("is opaque in dark mode too (the outline variant's dark fill is translucent)", () => {
		const document = documentFor([action()]);
		const classes = document.querySelector("button")!.getAttribute("class")!.split(/\s+/);
		assert.ok(classes.includes("dark:bg-popover"), classes.join(" "));
		assert.ok(!classes.includes("dark:bg-input/30"));
		assert.ok(!classes.includes("dark:hover:bg-input/50"));
	});
});

describe("native selection adapter", () => {
	it("reports done only when handled, and rechecks availability on admission", () => {
		assert.equal(action().invoke(capture), true);
		assert.equal(action({ onSelect: () => false }).invoke(capture), false);
		assert.equal(action({ disabledLabel: () => "no", onSelect: () => assert.fail("disabled") }).invoke(capture), false);
		assert.equal(action({ visible: () => false, onSelect: () => assert.fail("hidden") }).invoke(capture), false);
	});
});

const rectOf = (left: number, top: number, right: number, bottom: number) => ({
	left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top,
	toJSON() { return this; },
});

class TestDomRect {
	x: number; y: number; width: number; height: number;
	left: number; top: number; right: number; bottom: number;
	constructor(x = 0, y = 0, width = 0, height = 0) {
		this.x = x; this.y = y; this.width = width; this.height = height;
		this.left = x; this.top = y; this.right = x + width; this.bottom = y + height;
	}
	toJSON() { return this; }
}

function createDomRange(doc: Document) {
	let startContainer: Node = doc.body;
	let startOffset = 0;
	let endContainer: Node = doc.body;
	let endOffset = 0;

	const range = {
		get startContainer() { return startContainer; },
		get startOffset() { return startOffset; },
		get endContainer() { return endContainer; },
		get endOffset() { return endOffset; },
		get collapsed() { return startContainer === endContainer && startOffset === endOffset; },
		get commonAncestorContainer() {
			if (startContainer === endContainer) return startContainer;
			let node: Node | null = startContainer;
			while (node) {
				if (node.contains(endContainer)) return node;
				node = node.parentNode;
			}
			return doc.body;
		},
		setStart(node: Node, offset: number) { startContainer = node; startOffset = offset; },
		setEnd(node: Node, offset: number) { endContainer = node; endOffset = offset; },
		setStartBefore(node: Node) {
			const parent = node.parentNode!;
			startContainer = parent;
			startOffset = Array.from(parent.childNodes).indexOf(node as ChildNode);
		},
		setEndAfter(node: Node) {
			const parent = node.parentNode!;
			endContainer = parent;
			endOffset = Array.from(parent.childNodes).indexOf(node as ChildNode) + 1;
		},
		selectNodeContents(node: Node) {
			startContainer = node;
			startOffset = 0;
			endContainer = node;
			endOffset = node.nodeType === 3 ? (node.textContent ?? "").length : node.childNodes.length;
		},
		intersectsNode(node: Node) {
			if (node === startContainer || node === endContainer) return true;
			if (node.contains(startContainer) || node.contains(endContainer)) return true;
			const ancestor = range.commonAncestorContainer;
			return ancestor.contains(node);
		},
		toString() {
			if (startContainer === endContainer && startContainer.nodeType === 3) {
				return (startContainer.textContent ?? "").slice(startOffset, endOffset);
			}
			return (startContainer.textContent ?? "").slice(startOffset);
		},
		cloneRange() {
			const copy = createDomRange(doc);
			copy.setStart(startContainer, startOffset);
			copy.setEnd(endContainer, endOffset);
			return copy;
		},
		getBoundingClientRect() { return rectOf(120, 140, 260, 160); },
		getClientRects() { return [rectOf(120, 140, 260, 160)]; },
	};
	return range as unknown as Range;
}

const sideThreadState: SideThreadState = {
	threadId: "side_lesson",
	segmentId: "lesson",
	messages: [{ id: "q1", role: "user", text: "Why?", at: "2026-11-05T00:00:01Z" }],
	answering: false,
	streamText: "",
	mode: "popover",
	anchor: { kind: "composer" },
};
const sideHandlers = { onAsk: async () => true, onStop() {}, onExpand() {}, onFloat() {}, onClose() {} };

async function withSelectionDom(run: (ctx: {
	dom: ReturnType<typeof parseHTML>;
	controller: () => InteractionLayersController;
	viewport: HTMLElement;
	selectTutorText: () => void;
	hasSelection: () => boolean;
	flushSelection: (waitMs?: number) => Promise<void>;
}) => Promise<void>) {
	const dom = parseHTML(`<html><body><div id="root"></div></body></html>`);
	const values = {
		React,
		window: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		Element: dom.window.Element,
		Event: dom.window.Event,
		DOMRect: TestDomRect,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, values);
	const restoreModal = installModalDom(dom);

	// Extend modal DOM stubs with selection/geometry APIs absent in linkedom.
	const baseStyle = globalThis.getComputedStyle;
	const extendedStyle = (element: HTMLElement) => ({
		...baseStyle(element),
		overflowX: element.style.overflowX || "visible",
		overflowY: element.style.overflowY || "visible",
		userSelect: "auto",
	});
	Object.assign(globalThis, {
		getComputedStyle: extendedStyle,
		NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
	});

	let activeRange: Range | null = null;
	const selection = {
		get rangeCount() { return activeRange ? 1 : 0; },
		get isCollapsed() { return !activeRange || activeRange.collapsed; },
		getRangeAt(index: number) {
			if (index !== 0 || !activeRange) throw new RangeError("No range");
			return activeRange;
		},
		removeAllRanges() { activeRange = null; },
	};

	const raf = (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0) as unknown as number;
	const caf = (id: number) => clearTimeout(id);
	Object.assign(dom.window, {
		getComputedStyle: extendedStyle,
		setTimeout: globalThis.setTimeout.bind(globalThis),
		clearTimeout: globalThis.clearTimeout.bind(globalThis),
		requestAnimationFrame: raf,
		cancelAnimationFrame: caf,
		getSelection: () => selection,
		innerWidth: 1280,
		innerHeight: 800,
	});
	Object.assign(dom.document, {
		getSelection: () => selection,
		createRange: () => createDomRange(dom.document),
	});
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });

	const proto = dom.window.HTMLElement.prototype as HTMLElement & {
		setPointerCapture?: (id: number) => void;
	};
	const origSetPointerCapture = proto.setPointerCapture;
	const origGetBoundingClientRect = proto.getBoundingClientRect;
	proto.setPointerCapture = () => {};
	proto.getBoundingClientRect = function (this: HTMLElement) {
		if (this.id === "viewport") return rectOf(0, 0, 900, 700) as DOMRect;
		if (this.getAttribute("data-testid") === "selection-toolbar") return rectOf(120, 160, 220, 190) as DOMRect;
		return rectOf(100, 100, 500, 340) as DOMRect;
	};

	const { createRoot } = await import("react-dom/client");
	let controller!: InteractionLayersController;
	let viewportEl: HTMLElement | null = null;
	function Harness() {
		controller = useInteractionLayers();
		const bodyRef = useRef<HTMLDivElement>(null);
		const target = usePageSurfaceBoundary({ active: true, viewKey: "chat_1", bodyRef });
		const [vp, setVp] = useState<HTMLElement | null>(null);
		return (
			<div ref={bodyRef}>
				<div id="viewport" ref={(node) => { viewportEl = node; if (node && !vp) setVp(node); }}>
					<div data-source-message-id="m1"><p id="tutor-text">Selected tutor text</p></div>
				</div>
				<SelectionToolbar viewport={vp} pageTarget={target} actions={[action({ id: "cite", name: "Cite" })]} />
				<SideThreadPopover state={sideThreadState} chatId="chat_1" composer={() => null} {...sideHandlers} />
			</div>
		);
	}

	const root = createRoot(dom.document.querySelector("#root")!);
	await act(async () => {
		root.render(<InteractionLayersProvider><Harness /></InteractionLayersProvider>);
		await new Promise((resolve) => setTimeout(resolve, 10));
	});

	const selectTutorText = () => {
		const textNode = dom.document.querySelector("#tutor-text")!.firstChild!;
		const range = createDomRange(dom.document);
		range.setStart(textNode, 0);
		range.setEnd(textNode, 8);
		activeRange = range;
	};
	const flushSelection = async (waitMs = 25) => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, waitMs));
		});
	};

	try {
		await run({
			dom,
			controller: () => controller,
			viewport: viewportEl!,
			selectTutorText,
			hasSelection: () => activeRange !== null && !activeRange.collapsed,
			flushSelection,
		});
	} finally {
		await act(async () => {
			root.unmount();
			await new Promise((resolve) => setTimeout(resolve, 10));
		});
		proto.setPointerCapture = origSetPointerCapture;
		proto.getBoundingClientRect = origGetBoundingClientRect;
		restoreModal();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

describe("SelectionToolbar integration", () => {
	it("stacks above SideThreadPopover (70 > 60) and below INTERACTION_LAYER_Z_BASE (100)", async () => withSelectionDom(async ({ dom, selectTutorText, flushSelection }) => {
		selectTutorText();
		await act(async () => { dom.document.dispatchEvent(new dom.window.Event("selectionchange")); });
		await flushSelection();

		const toolbar = dom.document.querySelector<HTMLElement>('[data-testid="selection-toolbar"]')!;
		const popover = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		assert.ok(toolbar, "selection toolbar should be rendered");
		assert.ok(popover, "side thread popover should be rendered");

		const toolbarZ = Number(toolbar.style.zIndex);
		const popoverZ = Number(popover.style.zIndex);
		assert.equal(toolbarZ, 70);
		assert.equal(popoverZ, 60);
		assert.ok(toolbarZ > popoverZ, `expected toolbar zIndex (${toolbarZ}) > popover zIndex (${popoverZ})`);
		assert.ok(toolbarZ < INTERACTION_LAYER_Z_BASE, `expected toolbar zIndex (${toolbarZ}) < ${INTERACTION_LAYER_Z_BASE}`);
	}));

	it("does not freeze after dragging the SideThreadPopover header (pointerdown + pointerup without mouseup)", async () => withSelectionDom(async ({ dom, selectTutorText, flushSelection }) => {
		const header = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-header"]')!;
		assert.ok(header);

		await act(async () => {
			const down = new dom.window.Event("pointerdown", { bubbles: true, cancelable: true });
			Object.assign(down, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 150, clientY: 120 });
			header.dispatchEvent(down);

			const move = new dom.window.Event("pointermove", { bubbles: true, cancelable: true });
			Object.assign(move, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 180, clientY: 140 });
			header.dispatchEvent(move);

			const up = new dom.window.Event("pointerup", { bubbles: true, cancelable: true });
			Object.assign(up, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 180, clientY: 140 });
			header.dispatchEvent(up);
		});

		selectTutorText();
		await act(async () => { dom.document.dispatchEvent(new dom.window.Event("selectionchange")); });
		await flushSelection();

		assert.ok(
			dom.document.querySelector('[data-testid="selection-toolbar"]'),
			"SelectionToolbar must still appear on subsequent selectionchange after header drag",
		);
	}));

	it("consumes Escape when shown, stops propagation to window, and keeps the text selection intact", async () => withSelectionDom(async ({ dom, selectTutorText, hasSelection, flushSelection }) => {
		selectTutorText();
		await act(async () => { dom.document.dispatchEvent(new dom.window.Event("selectionchange")); });
		await flushSelection();
		assert.ok(dom.document.querySelector('[data-testid="selection-toolbar"]'));

		let windowTriggered = false;
		dom.window.addEventListener("keydown", (event) => {
			if ((event as KeyboardEvent).key === "Escape") windowTriggered = true;
		});

		const ev = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(ev, { key: "Escape", isComposing: false });
		await act(async () => {
			dom.document.body.dispatchEvent(ev);
		});

		assert.equal(ev.defaultPrevented, true);
		assert.equal(ev.cancelBubble, true);
		assert.equal(windowTriggered, false);
		assert.equal(Boolean(dom.document.querySelector('[data-testid="selection-toolbar"]')), false);
		assert.equal(hasSelection(), true, "Escape dismissing toolbar must leave the text selection intact");
	}));

	it("cancels observer state immediately when an interaction layer opens so subsequent scroll does not resurrect it", async () => withSelectionDom(async ({ dom, controller, viewport, selectTutorText, flushSelection }) => {
		selectTutorText();
		await act(async () => { dom.document.dispatchEvent(new dom.window.Event("selectionchange")); });
		await flushSelection();
		assert.ok(dom.document.querySelector('[data-testid="selection-toolbar"]'));

		const modalEl = dom.document.createElement("div");
		dom.document.body.appendChild(modalEl);
		let unregister!: () => void;
		await act(async () => {
			unregister = controller().register({ id: "test-modal", kind: "modal", rootRef: { current: modalEl } });
		});
		assert.equal(Boolean(dom.document.querySelector('[data-testid="selection-toolbar"]')), false, "toolbar must hide when modal opens");

		// Dispatch scroll while modal is open, then close modal before scroll settle completes.
		await act(async () => {
			viewport.dispatchEvent(new dom.window.Event("scroll", { bubbles: false }));
			unregister();
		});
		await flushSelection(200);
		assert.equal(
			Boolean(dom.document.querySelector('[data-testid="selection-toolbar"]')),
			false,
			"scroll after modal layer hid toolbar must not resurrect toolbar",
		);
	}));
});
