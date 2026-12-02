import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Quote } from "lucide-react";
import { SelectionToolbarButtons, runSelectionAction, type SelectionAction } from "../components/selection-toolbar.tsx";
import type { CapturedSelection } from "../components/selection-text.ts";

const capture = { messageId: "m", range: {} as Range, selector: { text: "x", start: 0, end: 1, prefix: "", suffix: "" } } satisfies CapturedSelection;
const action = (over: Partial<SelectionAction>): SelectionAction => ({
	id: "a", label: "A", ariaLabel: "Do A", icon: Quote, visible: () => true, onSelect: () => true, ...over,
});
const documentFor = (node: React.ReactNode) => parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;

describe("SelectionToolbarButtons", () => {
	it("shows one button per visible action", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({}), action({ id: "b", label: "B", visible: () => false })]} onDone={() => {}} />);
		assert.deepEqual([...document.querySelectorAll("button")].map((b) => b.textContent), ["A"]);
	});

	it("renders a disabled action with its replacement label", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({ disabledLabel: () => "Shorten selection" })]} onDone={() => {}} />);
		const button = document.querySelector("button")!;
		assert.equal(button.textContent, "Shorten selection");
		assert.ok(button.hasAttribute("disabled"));
	});
});

describe("toolbar button surface", () => {
	it("is opaque in dark mode too (the outline variant's dark fill is translucent)", () => {
		const document = documentFor(<SelectionToolbarButtons capture={capture} actions={[action({})]} onDone={() => {}} />);
		const classes = document.querySelector("button")!.getAttribute("class")!.split(/\s+/);
		assert.ok(classes.includes("dark:bg-popover"), classes.join(" "));
		assert.ok(!classes.includes("dark:bg-input/30"));
		assert.ok(!classes.includes("dark:hover:bg-input/50"));
	});
});

describe("runSelectionAction", () => {
	it("reports done only when the action handled the selection", () => {
		assert.equal(runSelectionAction(action({ onSelect: () => true }), capture), true);
		assert.equal(runSelectionAction(action({ onSelect: () => false }), capture), false);
		assert.equal(runSelectionAction(action({ disabledLabel: () => "no", onSelect: () => assert.fail("disabled") }), capture), false);
	});
});

describe("SelectionToolbar — the capture prop", () => {
	async function mountToolbar(useCustom: boolean) {
		const { act } = await import("react");
		const { createRoot } = await import("react-dom/client");
		const { SelectionToolbar } = await import("../components/selection-toolbar.tsx");
		const { installSelectionStub } = await import("./helpers/selection-stub.ts");
		const dom = parseHTML("<html><body><div id='v'><p>Which way does it flow?</p></div><div id='root'></div></body></html>");
		const style = () => ({ display: "block", visibility: "visible", overflowX: "visible", overflowY: "visible" });
		const globals = {
			window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
			NodeFilter: { SHOW_TEXT: 4 }, getComputedStyle: style, IS_REACT_ACT_ENVIRONMENT: true,
			requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
			cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
		};
		const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		Object.assign(globalThis, globals);
		Object.assign(dom.window, { getComputedStyle: style, innerWidth: 800, innerHeight: 600 });
		const viewport = dom.document.getElementById("v")! as unknown as HTMLElement;
		viewport.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON() {} });
		const text = viewport.querySelector("p")!.firstChild!;
		const selection = installSelectionStub(dom.window as unknown as Window & typeof globalThis, dom.document as unknown as Document);
		selection.select({ start: text, startOffset: 0, end: text, endOffset: 5, covered: [text] });
		const reads: { viewport: HTMLElement; selection: Selection | null }[] = [];
		const capture = (v: HTMLElement, s: Selection | null): CapturedSelection => {
			reads.push({ viewport: v, selection: s });
			return { messageId: "question", part: "question", range: s!.getRangeAt(0), selector: { text: "Which", start: 0, end: 5, prefix: "", suffix: " way" } };
		};
		const chosen: CapturedSelection[] = [];
		const actions = [action({ id: "hint", label: "Hint", onSelect: (c) => { chosen.push(c); return true; } })];
		const root = createRoot(dom.document.getElementById("root")!);
		await act(async () => { root.render(useCustom ? <SelectionToolbar viewport={viewport} actions={actions} capture={capture} /> : <SelectionToolbar viewport={viewport} actions={actions} />); });
		const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
		await selection.show(settle);
		return {
			document: dom.document, reads, chosen, viewport,
			click: (element: Element) => act(async () => { element.dispatchEvent(new dom.window.Event("click", { bubbles: true })); }),
			async close() {
				await act(async () => root.unmount());
				selection.restore();
				for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
			},
		};
	}

	it("reads the selection through the given capture, not the tutor-text default", async () => {
		const custom = await mountToolbar(true);
		try {
			assert.ok(custom.reads.length > 0 && custom.reads.every((read) => read.viewport === custom.viewport), "the capture gets the viewport and the live selection");
			const toolbar = custom.document.querySelector("[data-testid='selection-toolbar']");
			assert.ok(toolbar, "the custom capture's result shows the toolbar");
			await custom.click(toolbar!.querySelector("button")!);
			assert.equal(custom.chosen[0]?.part, "question", "the action gets the custom capture");
		} finally { await custom.close(); }
		const standard = await mountToolbar(false);
		try {
			assert.equal(standard.document.querySelector("[data-testid='selection-toolbar']"), null, "the default reads tutor messages only (none here)");
		} finally { await standard.close(); }
	});
});
