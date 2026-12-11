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
const { SessionMessageNavigation, withToolCallAnchor } = await import("../components/session-navigation.tsx");

type Instance = NonNullable<React.ComponentProps<typeof StickToBottom>["instance"]>;
const sleep = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
/** The mount watcher ticks every 64 ms; this covers a couple of ticks. */
const settle = () => sleep(160);
const flashed = (id: string) => document.getElementById(id)!.classList.contains("lh-source-highlight");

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
async function mount(main: HTMLElement) {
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
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<StickToBottom instance={instance}><SessionMessageNavigation /></StickToBottom>));
	return { stops: () => stops };
}
const navigate = (hash: string) => act(async () => {
	location.hash = hash;
	dom.window.dispatchEvent(new dom.window.Event("hashchange"));
});

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	location.hash = "";
	document.body.innerHTML = "";
});

describe("session links land on their target", () => {
	it("a tool-call link scrolls its card near the top and flashes it, once", async () => {
		location.hash = "#tool-call_a";
		const { main, scrolls } = transcript([{ id: "tool-call_a", top: 900 }]);
		const nav = await mount(main);
		await settle();
		assert.deepEqual(scrolls, [884], "the card sits 16px below the scroller's top");
		assert.ok(flashed("tool-call_a"));
		assert.ok(nav.stops() >= 1, "the bottom-follow lock is released before the jump");
		await settle();
		assert.deepEqual(scrolls, [884], "steady-state ticks do not scroll again");
	});

	it("re-targets a node that hydration replaced", async () => {
		location.hash = "#tool-call_a";
		const { main, scrolls, passage } = transcript([{ id: "tool-call_a" }]);
		await mount(main);
		await settle();
		const fresh = passage("tool-call_a");
		main.firstElementChild!.replaceWith(fresh);
		await settle();
		assert.ok(fresh.classList.contains("lh-source-highlight"));
		assert.deepEqual(scrolls, [884, 884]);
	});

	it("follows a later link, and message links still resolve", async () => {
		location.hash = "#tool-call_a";
		const { main, scrolls } = transcript([{ id: "tool-call_a" }, { id: "message-msg_b", top: 300 }]);
		await mount(main);
		await settle();
		await navigate("#message-msg_b");
		assert.deepEqual(scrolls, [884, 284]);
		assert.ok(flashed("message-msg_b"));
	});

	it("skips a target with no box, so the session opens as it would without a link", async () => {
		location.hash = "#tool-hidden";
		const { main, scrolls } = transcript([{ id: "tool-hidden", hidden: true }]);
		await mount(main);
		await settle();
		assert.deepEqual(scrolls, []);
		assert.ok(!flashed("tool-hidden"));
	});

	it("ignores an unrelated or malformed hash", async () => {
		location.hash = "#tool-%ZZ";
		const { main, scrolls } = transcript([{ id: "tool-call_a" }]);
		await mount(main);
		await settle();
		await navigate("#elsewhere");
		assert.deepEqual(scrolls, []);
	});
});

describe("every tool part gets its call's anchor", () => {
	const html = (part: { type: string; toolCallId?: string }, card: React.ReactNode) =>
		renderToStaticMarkup(<>{withToolCallAnchor(part, 0, () => card)}</>);

	it("wraps each kind of tool card the transcript renders", () => {
		for (const type of ["tool-propose_mistake", "tool-conclude", "tool-problem", "tool-quiz", "tool-plugin_question"]) {
			assert.equal(html({ type, toolCallId: "call /%#a" }, <p>Card</p>),
				'<div id="tool-call /%#a" class="lh-source-passage empty:hidden"><p>Card</p></div>', type);
		}
	});

	it("leaves the wrapper empty, and so hidden, when a card renders nothing (an open question lives in the dock)", () => {
		assert.equal(html({ type: "tool-quiz", toolCallId: "call_a" }, null),
			'<div id="tool-call_a" class="lh-source-passage empty:hidden"></div>');
	});

	it("leaves other parts, and tool parts without a call id, unwrapped", () => {
		assert.equal(html({ type: "text" }, <p>Prose</p>), "<p>Prose</p>");
		assert.equal(html({ type: "reasoning", toolCallId: "call_a" }, <p>Thinking</p>), "<p>Thinking</p>");
		assert.equal(html({ type: "tool-quiz" }, <p>Card</p>), "<p>Card</p>");
	});
});
