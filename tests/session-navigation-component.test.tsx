import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
// Linkedom omits compatMode; browser-loaded KaTeX expects standards mode.
Object.defineProperty(dom.document, "compatMode", { value: "CSS1Compat" });
const location = { hash: "" };
Object.defineProperty(dom.window, "location", { value: location });
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	getComputedStyle: () => ({ overflow: "auto", overflowY: "auto" }),
});
// Browser globals first: the navigation module is client code.
const { StickToBottom } = await import("use-stick-to-bottom");
const { SessionMessageNavigation, ToolCallAnchor } = await import("../components/session-navigation.tsx");

type Instance = NonNullable<React.ComponentProps<typeof StickToBottom>["instance"]>;
const sleep = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
/** The mount watcher ticks every 64 ms; this covers a couple of ticks. */
const settle = () => sleep(160);

/** A transcript scroller with one passage per anchor id. `top` places it below
 * the scroller's top edge; `hidden` gives it no box (a card that rendered nothing). */
function transcript(anchors: { id: string; top?: number; hidden?: boolean }[]) {
	const main = document.createElement("div");
	const scrolls: number[] = [];
	Object.assign(main, {
		scrollTop: 0,
		scrollHeight: 4000,
		clientHeight: 600,
		getBoundingClientRect: () => ({ top: 0 }),
		scrollTo: ({ top }: { top: number }) => { scrolls.push(top); },
	});
	const passage = (id: string, top = 900, hidden = false) => {
		const el = document.createElement("div");
		el.id = id;
		Object.assign(el, {
			getBoundingClientRect: () => ({ top }),
			getClientRects: () => (hidden ? [] : [{ top }]),
		});
		return el;
	};
	for (const a of anchors) main.append(passage(a.id, a.top, a.hidden));
	document.body.append(main);
	return { main, scrolls, passage };
}

let root: Root | null = null;
let host: HTMLElement | null = null;
async function mount(main: HTMLElement, onArrive: () => void) {
	let stops = 0;
	const instance = {
		scrollRef: { current: main },
		contentRef: { current: null },
		scrollToBottom: () => true,
		stopScroll: () => { stops++; },
		isAtBottom: false,
		escapedFromLock: false,
		state: {},
	} as unknown as Instance;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<StickToBottom instance={instance}><SessionMessageNavigation onArrive={onArrive} /></StickToBottom>));
	return { stops: () => stops };
}
const navigate = (hash: string) => act(async () => {
	location.hash = hash;
	dom.window.dispatchEvent(new dom.window.Event("hashchange"));
});

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	host = null;
	location.hash = "";
	document.body.innerHTML = "";
});

describe("session links land on their target", () => {
	it("a tool-call link scrolls its card near the top, flashes it and reports one arrival", async () => {
		location.hash = "#tool-call_a";
		const { main, scrolls } = transcript([{ id: "tool-call_a", top: 900 }]);
		let arrivals = 0;
		const nav = await mount(main, () => { arrivals++; });
		await settle();
		assert.deepEqual(scrolls, [884], "the card sits 16px below the scroller's top");
		assert.ok(document.getElementById("tool-call_a")!.classList.contains("lh-source-highlight"));
		assert.equal(arrivals, 1);
		assert.ok(nav.stops() >= 1, "the bottom-follow lock is released before the jump");
		await settle();
		assert.equal(arrivals, 1, "steady-state ticks report nothing more");
		assert.deepEqual(scrolls, [884]);
	});

	it("a re-jump onto a replaced node flashes the new node without a second arrival", async () => {
		location.hash = "#tool-call_a";
		const { main, passage } = transcript([{ id: "tool-call_a" }]);
		let arrivals = 0;
		await mount(main, () => { arrivals++; });
		await settle();
		const fresh = passage("tool-call_a");
		main.firstElementChild!.replaceWith(fresh);
		await settle();
		assert.ok(fresh.classList.contains("lh-source-highlight"), "the replacement is re-targeted");
		assert.equal(arrivals, 1, "a dock the learner reopened is not folded again");
	});

	it("a new link arrives again, and message links still resolve", async () => {
		location.hash = "#tool-call_a";
		const { main, scrolls } = transcript([{ id: "tool-call_a" }, { id: "message-msg_b", top: 300 }]);
		let arrivals = 0;
		await mount(main, () => { arrivals++; });
		await settle();
		await navigate("#message-msg_b");
		assert.equal(arrivals, 2);
		assert.deepEqual(scrolls, [884, 284]);
		assert.ok(document.getElementById("message-msg_b")!.classList.contains("lh-source-highlight"));
	});

	it("a target with no box is skipped, so the session opens as it would without a link", async () => {
		location.hash = "#tool-hidden";
		const { main, scrolls } = transcript([{ id: "tool-hidden", hidden: true }]);
		let arrivals = 0;
		await mount(main, () => { arrivals++; });
		await settle();
		assert.deepEqual(scrolls, []);
		assert.equal(arrivals, 0);
		assert.ok(!document.getElementById("tool-hidden")!.classList.contains("lh-source-highlight"));
	});

	it("an unrelated or malformed hash does nothing", async () => {
		location.hash = "#tool-%ZZ";
		const { main, scrolls } = transcript([{ id: "tool-call_a" }]);
		let arrivals = 0;
		await mount(main, () => { arrivals++; });
		await settle();
		await navigate("#elsewhere");
		assert.deepEqual(scrolls, []);
		assert.equal(arrivals, 0);
	});
});

describe("tool-call anchors", () => {
	const Nothing = () => null;

	it("wraps a tool card in its call's link target", () => {
		assert.equal(renderToStaticMarkup(<ToolCallAnchor toolCallId="call /%#a"><p>Card</p></ToolCallAnchor>),
			'<div id="tool-call /%#a" class="lh-source-passage empty:hidden"><p>Card</p></div>');
	});

	it("stays empty, and so hidden, when the card renders nothing", () => {
		assert.equal(renderToStaticMarkup(<ToolCallAnchor toolCallId="call_a"><Nothing /></ToolCallAnchor>),
			'<div id="tool-call_a" class="lh-source-passage empty:hidden"></div>');
	});

	it("has no id without a call id", () => {
		assert.equal(renderToStaticMarkup(<ToolCallAnchor><p>Card</p></ToolCallAnchor>),
			'<div class="lh-source-passage empty:hidden"><p>Card</p></div>');
	});
});
