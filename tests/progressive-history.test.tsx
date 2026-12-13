/** Recent-first opening keeps old rows unmounted until read, searched or linked. */
import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { FILL_BATCH_PARTS, INITIAL_RECENT_PARTS, initialRenderFrom, nextRenderFrom, renderHistoryWindow, useHistoryViewport, useProgressiveHistory } from "../components/progressive-history.ts";

const { window, document } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window, document, Element: window.Element, HTMLElement: window.HTMLElement });

type Row = { id: string; parts: unknown[] };
const row = (id: string, parts = 1): Row => ({ id, parts: Array.from({ length: parts }) });
const sampleHistory = () => Array.from({ length: 12 }, (_, i) => row("m" + i, 5));

it("renders only the window and hands row renderers absolute transcript indexes", () => {
	const messages = sampleHistory();
	const rendered = renderHistoryWindow(messages, 9, visible => {
		assert.equal(visible.length, messages.length);
		return visible.map((message, index) => [message.id, index]);
	});
	assert.deepEqual(rendered, [["m9", 9], ["m10", 10], ["m11", 11]]);
});

let state: ReturnType<typeof useProgressiveHistory>;
let viewport: ReturnType<typeof useHistoryViewport>;
let root: Root | null = null;
const host = document.createElement("div") as unknown as HTMLElement;
document.body.append(host);
let releases = 0;
const scrollContext = {
	scrollRef: { current: host },
	stopScroll: () => { releases++; },
	isAtBottom: false,
} as StickToBottomContext;

function Probe({ messages }: { messages: Row[] }) {
	state = useProgressiveHistory(messages);
	const control = useRef<HTMLButtonElement>(null);
	const context = useRef<StickToBottomContext>(scrollContext);
	viewport = useHistoryViewport({
		scrollElement: host, scrollContext: context, loadButton: control, renderFrom: state.renderFrom, prepend: state.loadOlder,
	});
	return <>
		{state.renderFrom > 0 && <button ref={control} onClick={viewport.loadOlderFromScroll}>Load earlier messages</button>}
		{messages.slice(state.renderFrom).map((m) => <div key={m.id} data-row={m.id} ref={(el) => {
			if (el) el.getBoundingClientRect = () => ({ top: Array.from(host.children).indexOf(el) * 300 - host.scrollTop } as DOMRect);
		}}>{m.id}</div>)}
	</>;
}

async function render(messages: Row[]) {
	if (!root) {
		host.scrollTop = 900;
		root = (await import("react-dom/client")).createRoot(host);
	}
	await act(async () => { root!.render(<Probe messages={messages} />); });
}
const shown = () => [...host.querySelectorAll("[data-row]")].map((el) => el.textContent);
const scroll = (top: number) => act(async () => {
	host.scrollTop = top;
	host.dispatchEvent(new window.Event("scroll"));
});
afterEach(async () => {
	if (root) await act(async () => { root!.unmount(); });
	root = null;
	releases = 0;
});

describe("progressive history", () => {
	it("uses part-weighted windows that keep grouped messages whole", () => {
		assert.equal(INITIAL_RECENT_PARTS, 40);
		assert.equal(FILL_BATCH_PARTS, 10);
		const rows = (...sizes: number[]) => sizes.map((n, index) => row("m" + index, n));
		assert.equal(initialRenderFrom([]), 0);
		assert.equal(initialRenderFrom(rows(5, 5, 5)), 0);
		const syl = rows(1, 16, 2, 3, 2, 2, 2, 57, 1, 8, 1, 84, 2, 30, 2, 16, 2, 80, 1, 7, 1, 5, 2, 2, 8, 1, 5, 2, 5, 2, 8);
		const first = initialRenderFrom(syl);
		assert.equal(first, 21);
		assert.equal(initialRenderFrom(rows(3, 90)), 1);
		const steps: number[] = [];
		for (let from = first; from > 0; from = nextRenderFrom(syl, from)) steps.push(from);
		assert.deepEqual(steps, [21, 17, 15, 13, 11, 8, 7, 2, 1]);
	});

	it("keeps the initial window until explicit demand", async () => {
		const history = sampleHistory();
		await render(history);
		assert.deepEqual(shown(), ["m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11"]);
		await render([...history, row("new1"), row("new2")]);
		assert.deepEqual(shown().slice(-2), ["new1", "new2"]);
		assert.equal(shown()[0], "m4");
		await act(async () => { state.loadOlder(); });
		assert.equal(shown()[0], "m2");
		await act(async () => { state.loadOlder(); });
		assert.equal(shown()[0], "m0");
	});

	it("loads one batch near the top while retaining the reader's anchor", async () => {
		await render(sampleHistory());
		const anchor = host.querySelector('[data-row="m4"]')!;
		await scroll(200);
		assert.equal(state.renderFrom, 4);
		await scroll(100);
		assert.equal(state.renderFrom, 2);
		assert.equal(releases, 1);
		assert.equal(host.querySelector('[data-row="m4"]'), anchor);
		assert.equal(anchor.getBoundingClientRect().top, 200, "the preceding rows may grow without moving the current row");
		await scroll(host.scrollTop);
		assert.equal(state.renderFrom, 2, "restoring the anchor does not trigger a batch");
		await scroll(0);
		assert.equal(state.renderFrom, 0);
		assert.equal(releases, 2);
	});

	it("a source jump reveals exactly the needed prefix of the current window", async () => {
		const history = sampleHistory();
		await render(history);
		await act(async () => { state.revealMessage(2); });
		assert.equal(shown()[0], "m2");
		await act(async () => { state.revealMessage(5); state.revealMessage(-1); });
		assert.equal(shown()[0], "m2");
		await render(history.slice(0, 2));
		assert.deepEqual(shown(), ["m0", "m1"]);
	});

	it("a programmatic source jump does not request an additional scroll batch", async () => {
		await render(sampleHistory());
		viewport.ignoreScrollEventAt(80);
		await scroll(80);
		assert.equal(state.renderFrom, 4);
		await scroll(60);
		assert.equal(state.renderFrom, 2, "the next upward reader scroll loads one batch");
	});

	it("loads earlier history on an upward gesture in a window without a scrollbar", async () => {
		await render(sampleHistory());
		Object.defineProperties(host, {
			scrollHeight: { value: 600, configurable: true },
			clientHeight: { value: 600, configurable: true },
		});
		try {
			await act(async () => {
				host.dispatchEvent(Object.assign(new window.Event("wheel"), { deltaY: -1 }));
			});
			assert.equal(state.renderFrom, 2);
		} finally {
			Reflect.deleteProperty(host, "scrollHeight");
			Reflect.deleteProperty(host, "clientHeight");
		}
	});
});
