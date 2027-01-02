/** Recent-first opening keeps old rows unmounted until read, searched or linked. */
import React, { act, useRef } from "react";
(globalThis as Record<string, unknown>).React = React;
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { Root } from "react-dom/client";
import type { StickToBottomContext } from "use-stick-to-bottom";
import { afterFind, FILL_BATCH_PARTS, INITIAL_RECENT_PARTS, historyWindow, initialRenderFrom, nextRenderFrom, useHistoryViewport, useProgressiveHistory } from "../components/progressive-history.ts";
import { createSessionFindIndex } from "../components/session-find-dom.ts";
import { useCitationSourceReveal } from "../components/citation-source.ts";
import { historyTarget } from "../components/session-navigation.tsx";
import { firstSourceTextParts, messageAnchorId, type LhViewMessage, type TutorCitation } from "../src/core/index.ts";

const { window, document } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window, document, Element: window.Element, HTMLElement: window.HTMLElement });

type Row = { id: string; parts: unknown[] };
const row = (id: string, parts = 1): Row => ({ id, parts: Array.from({ length: parts }) });
const sampleHistory = () => Array.from({ length: 12 }, (_, i) => row("m" + i, 5));

it("keeps canonical indices independent of a replay anchor and a restored demo outside the window", () => {
	const messages = sampleHistory();
	const rows = messages.map((message, index) => ({ message, index }));
	const retained = { message: row("replayed"), replayAnchor: true as const, index: 4 };
	const pending = { message: row("pending") };
	const projected = [...rows.slice(0, 3), pending, retained, ...rows.slice(5)];
	const visible = historyWindow(projected, 9, messages.length, new Set(["m2"]));
	assert.equal(visible.totalCount, 12);
	assert.equal(visible.startIndex, 9);
	assert.deepEqual(visible.rows.map(r => [r.message.id, "index" in r ? r.index : undefined]),
		[["m2", 2], ["pending", undefined], ["replayed", 4], ["m9", 9], ["m10", 10], ["m11", 11]]);
	assert.deepEqual(historyWindow(rows, 0, 12, new Set()), { rows, startIndex: 0, totalCount: 12 });
	assert.deepEqual(historyWindow([], 0, 0, new Set()), { rows: [], startIndex: 0, totalCount: 0 });
});

it("reveals unmounted Plan anchors for later prose and steps without text", () => {
	const messages: LhViewMessage[] = [
		{ role: "user", id: "ask", parts: [{ type: "text", text: "Question", id: "ask-t0" }] },
		{ role: "assistant", id: "group", parts: [
			{ type: "step-start", sourceMessageId: "mixed" },
			{ type: "text", id: "mixed-t0", text: "Intro" },
			{ type: "text", id: "mixed-t1", text: "Teaching" },
			{ type: "step-start", sourceMessageId: "legacy" },
			{ type: "tool-quiz", sourceMessageId: "legacy" },
		] },
		{ role: "assistant", id: "recent", parts: Array.from({ length: INITIAL_RECENT_PARTS }, () => ({ type: "reasoning" })) },
	];
	assert.equal(initialRenderFrom(messages), 2);
	const first = firstSourceTextParts(messages);
	for (const target of ["mixed", "plan:mixed-t1", "legacy"]) assert.equal(historyTarget(messages, first, target)?.index, 1);
	for (const target of ["ask", "plan:mixed-t0", "missing"]) assert.equal(historyTarget(messages, first, target), null);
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
		{state.renderFrom > 0 && <button ref={control} onClick={viewport.loadOlderFromButton}>Load earlier messages</button>}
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
	scrollContext.isAtBottom = false;
	Reflect.deleteProperty(host, "scrollTo");
	Reflect.deleteProperty(host, "getBoundingClientRect");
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

	it("restores manual history, retaining an old viewport without keeping the whole suffix", async () => {
		const history = Array.from({ length: 150 }, (_, i) => row(String(i), 3));
		await render(history);
		await act(async () => { state.loadOlder(); });
		const before = state.renderFrom;
		await act(async () => { state.beginFind(); state.revealMessage(0); });
		assert.equal(state.renderFrom, 0);
		await act(async () => { state.finishFind(2, 5); });
		assert.equal(state.renderFrom, 0);
		assert.deepEqual(state.gap, { start: 10, end: before });
		await act(async () => { state.loadFollowing(); });
		assert.equal(state.gap?.start, 14);
		await act(async () => { state.beginFind(); });
		assert.deepEqual(state.gap, { start: 14, end: before }, "Find does not mount a retained gap on open");
		await act(async () => { state.loadFollowing(); });
		assert.deepEqual(state.gap, { start: 18, end: before });
		await act(async () => { state.finishFind(2, 5); });
		assert.deepEqual(state.gap, { start: 14, end: before });
		assert.deepEqual(afterFind(history, { from: before }, 145, 149), { from: before });
		assert.deepEqual(afterFind(history, { from: before }, -1, -1), { from: before });
		const units = Array.from({ length: 60 }, (_, i) => row(`m${i}`, 5));
		const checkpoint = { from: 0, gap: { start: 24, end: 52 } };
		assert.deepEqual(afterFind(units, checkpoint, 23, 24), { from: 0, gap: { start: 27, end: 52 } },
			"closing at a newly filled gap edge extends the older island rather than discarding it");
		assert.deepEqual(afterFind(units, { from: 25, gap: { start: 40, end: 52 } }, 22, 23),
			{ from: 20, gap: { start: 40, end: 52 } }, "extending the top of an older island preserves its end");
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


	it("keeps retained Find ranges while measuring a prepend, but invalidates real visibility changes", async () => {
		let commit!: () => void;
		function FindProbe() {
			state = useProgressiveHistory(sampleHistory());
			const button = useRef<HTMLButtonElement>(null);
			const context = useRef<StickToBottomContext>(scrollContext);
			viewport = useHistoryViewport({ scrollElement: host, scrollContext: context, loadButton: button,
				renderFrom: state.renderFrom, prepend: () => { commit = state.loadOlder; } });
			return <div data-session-find-root="" data-session-find-transcript="">
				<button ref={button} data-session-find-exclude="">Load earlier</button>
				{sampleHistory().slice(state.renderFrom).map(m => <div key={m.id} data-session-find-group="" data-older-transcript-row=""><p>{m.id}</p></div>)}
			</div>;
		}
		root = (await import("react-dom/client")).createRoot(host);
		await act(async () => { root!.render(<FindProbe />); });
		const styles = document.defaultView as unknown as Window;
		const previousStyle = styles.getComputedStyle;
		styles.getComputedStyle = () => ({ display: "block", whiteSpace: "normal" } as CSSStyleDeclaration);
		const index = createSessionFindIndex(host);
		const find = () => {
			const scan = index.scan("m4");
			for (let step = scan.next(); ; step = scan.next()) if (step.done) return step.value?.[0];
		};
		const recent = find();
		assert.ok(recent);
		const observer = new window.MutationObserver(records => index.invalidate(records));
		const attributes = { attributes: true, attributeOldValue: true, attributeFilter: ["style", "class", "hidden"] };
		observer.observe(host, attributes);
		observer.observe(host.firstElementChild!, { ...attributes, subtree: true, childList: true });
		try {
			await act(async () => { viewport.loadOlder(); });
			assert.ok(find() === recent, "suspending native scroll anchoring must not evict retained text");
			await act(async () => { commit(); });
			assert.equal(state.renderFrom, 2);
			assert.ok(find() === recent, "measuring new assistant groups must not evict other groups");

			host.hidden = true;
			await Promise.resolve();
			assert.equal(find(), undefined, "a genuinely hidden ancestor still removes the match");
			host.hidden = false;
			await Promise.resolve();
			assert.ok(find() !== recent, "restoring the ancestor correctly rebuilt the index");
		} finally {
			observer.disconnect();
			styles.getComputedStyle = previousStyle;
			host.hidden = false;
		}
	});

	it("retains the first real row when a prepend inserts spacing inside its assistant group", async () => {
		function FlowProbe() {
			state = useProgressiveHistory(sampleHistory());
			const control = useRef<HTMLButtonElement>(null);
			const context = useRef<StickToBottomContext>(scrollContext);
			viewport = useHistoryViewport({
				scrollElement: host, scrollContext: context, loadButton: control, renderFrom: state.renderFrom, prepend: state.loadOlder,
			});
			return <>
				{state.renderFrom > 0 && <button ref={control} onClick={viewport.loadOlderFromScroll}>Load earlier messages</button>}
				{sampleHistory().slice(state.renderFrom).map((m) => {
					const seam = m.id === "m4" && state.renderFrom < 4 ? 23 : 0;
					const top = (wrapper: Element) => Array.from(host.children).indexOf(wrapper) * 300 - host.scrollTop;
					return <div key={m.id} className="lh-transcript-assistant" ref={el => {
						if (el) el.getBoundingClientRect = () => ({ top: top(el), bottom: top(el) + 300 } as DOMRect);
					}}>
						<div className="lh-transcript-flow">
							<span data-transcript-anchor="" />
							{seam > 0 && <div aria-hidden className="lh-transcript-space lh-transcript-space-change" />}
							<p data-row={m.id} ref={el => {
								if (el) el.getBoundingClientRect = () => { const y = top(el.parentElement!.parentElement!) + seam; return { top: y, bottom: y + 100 } as DOMRect; };
							}}>{m.id}</p>
						</div>
					</div>;
				})}
			</>;
		}

		Object.defineProperties(host, {
			clientHeight: { value: 400, configurable: true },
			clientTop: { value: 0, configurable: true },
			getBoundingClientRect: { value: () => ({ top: 0 } as DOMRect), configurable: true },
		});
		try {
			for (const { top, anchorId } of [{ top: 200, anchorId: "m4" }, { top: 1200, anchorId: "m7" }]) {
				host.scrollTop = top;
				root = (await import("react-dom/client")).createRoot(host);
				await act(async () => { root!.render(<FlowProbe />); });
				const anchor = host.querySelector('[data-row="' + anchorId + '"]')!;
				const before = anchor.getBoundingClientRect().top;

				await act(async () => { host.querySelector("button")!.click(); });
				assert.equal(state.renderFrom, 2);
				assert.equal(host.querySelector('[data-row="' + anchorId + '"]'), anchor);
				assert.ok(host.querySelector('[data-row="m4"]')!.previousElementSibling?.classList.contains("lh-transcript-space"));
				assert.equal(anchor.getBoundingClientRect().top, before, "the current viewport anchor must not move when an existing group gains a seam");

				await act(async () => { root!.unmount(); });
				root = null;
			}
		} finally {
			Reflect.deleteProperty(host, "clientHeight");
			Reflect.deleteProperty(host, "clientTop");
			Reflect.deleteProperty(host, "getBoundingClientRect");
		}
	});

	it("measures nested old learner bubbles even with an earlier live demo before the window", async () => {
		const measured = new WeakSet<Element>();
		const placeholderHeight = (element: Element) => {
			const bubble = element.firstElementChild;
			if (!bubble?.hasAttribute("data-older-transcript-row")) return element.hasAttribute("data-transcript-anchor") ? 0 : 300;
			if (bubble.getAttribute("data-history-prepend") === "measure") measured.add(bubble);
			return measured.has(bubble) ? 300 : 800;
		};
		function MeasureProbe() {
			state = useProgressiveHistory(sampleHistory());
			const load = useRef<HTMLButtonElement>(null), start = useRef<HTMLSpanElement>(null);
			const context = useRef<StickToBottomContext>(scrollContext);
			viewport = useHistoryViewport({ scrollElement: host, scrollContext: context, loadButton: load,
				renderFrom: state.renderFrom, prepend: state.loadOlder, historyStart: start });
			return <div data-session-find-transcript="">
				<button ref={load} onClick={viewport.loadOlderFromButton}>Load earlier messages</button>
				<div data-demo="">Running early inline demo</div>
				<span ref={start} hidden data-transcript-anchor="" />
				{sampleHistory().slice(state.renderFrom).map(m => <div key={m.id} className="lh-transcript-action-entry" data-row={m.id} ref={el => {
					if (el) el.getBoundingClientRect = () => {
						const rows = Array.from(el.parentElement!.children);
						const top = rows.slice(0, rows.indexOf(el)).reduce((acc, prev) => acc + placeholderHeight(prev), 0) - host.scrollTop;
						return { top, bottom: top + 300 } as DOMRect;
					};
				}}><p data-older-transcript-row={m.id === "m2" || m.id === "m3" ? "" : undefined}>{m.id}</p></div>)}
			</div>;
		}
		Object.defineProperties(host, {
			clientHeight: { value: 400, configurable: true },
			clientTop: { value: 0, configurable: true },
			getBoundingClientRect: { value: () => ({ top: 0 } as DOMRect), configurable: true },
		});
		try {
			host.scrollTop = 650;
			root = (await import("react-dom/client")).createRoot(host);
			await act(async () => { root!.render(<MeasureProbe />); });
			const demo = host.querySelector("[data-demo]")!;
			const anchor = host.querySelector('[data-row="m4"]')!;
			const top = anchor.getBoundingClientRect().top;
			await act(async () => { viewport.loadOlderFromButton(); });
			assert.equal(host.querySelector("[data-demo]"), demo);
			assert.ok(measured.has(host.querySelector('[data-row="m2"] p')!) && measured.has(host.querySelector('[data-row="m3"] p')!),
				"the paint elements, not the action rail or early demo, get a measurement lease");
			assert.equal(host.scrollTop, 1250, "uses the real 600px insert, not two 800px placeholders");
			assert.equal(anchor.getBoundingClientRect().top, top);
		} finally {
			Reflect.deleteProperty(host, "clientHeight");
			Reflect.deleteProperty(host, "clientTop");
			Reflect.deleteProperty(host, "getBoundingClientRect");
		}
	});

	it("moves keyboard focus from a removed Load button without taking it from another control", async () => {
		const proto = window.HTMLElement.prototype;
		const priorFocus = Object.getOwnPropertyDescriptor(proto, "focus");
		const priorActive = Object.getOwnPropertyDescriptor(document, "activeElement");
		let active: HTMLElement | null = null;
		let preventScroll = false;
		Object.defineProperty(document, "activeElement", {
			configurable: true, get: () => active?.isConnected ? active : document.body,
		});
		Object.defineProperty(proto, "focus", {
			configurable: true,
			value(this: HTMLElement, options?: FocusOptions) { active = this; preventScroll = !!options?.preventScroll; },
		});
		const unrelated = document.createElement("button") as unknown as HTMLButtonElement;
		document.body.append(unrelated);
		try {
			await render(sampleHistory());
			const button = host.querySelector("button")!;
			button.focus();
			await act(async () => { button.click(); });
			assert.equal(document.activeElement, button, "intermediate loads keep their button and its focus");
			await act(async () => { button.click(); });
			assert.equal(state.renderFrom, 0);
			assert.ok(!button.isConnected);
			assert.ok(document.activeElement?.matches("[data-row]"));
			assert.equal(document.activeElement?.getAttribute("tabindex"), "-1");
			assert.equal(preventScroll, true);

			await act(async () => { root!.unmount(); });
			root = null;
			await render(sampleHistory());
			unrelated.focus();
			await act(async () => { viewport.loadOlder(); });
			await act(async () => { viewport.loadOlder(); });
			assert.equal(state.renderFrom, 0);
			assert.equal(document.activeElement, unrelated, "background prepends must not steal focus");
		} finally {
			unrelated.remove();
			if (priorFocus) Object.defineProperty(proto, "focus", priorFocus);
			else Reflect.deleteProperty(proto, "focus");
			if (priorActive) Object.defineProperty(document, "activeElement", priorActive);
			else Reflect.deleteProperty(document, "activeElement");
		}
	});

	for (const finalLoad of ["keyboard", "background", "background near bottom"] as const) it(`fills a retained gap in batches and preserves focus on ${finalLoad} removal`, async () => {
		const messages = Array.from({ length: 60 }, (_, i) => row(`m${i}`, 5));
		const sticky = { isAtBottom: false, escapedFromLock: true, set scrollTop(top: number) { host.scrollTop = top; } };
		const stickyContext = { ...scrollContext, state: sticky, get isAtBottom() { return scrollContext.isAtBottom; } } as StickToBottomContext;
		let defer = false, finishBatch: (() => void) | undefined;
		function GapProbe() {
			state = useProgressiveHistory(messages);
			const control = useRef<HTMLButtonElement>(null), following = useRef<HTMLButtonElement>(null);
			const context = useRef(stickyContext);
			const gap = state.gap;
			viewport = useHistoryViewport({ scrollElement: host, scrollContext: context, loadButton: control,
				renderFrom: state.renderFrom, prepend: state.loadOlder, followingButton: following, gapStart: gap?.start,
				fillFollowing: () => { if (defer) finishBatch = state.loadFollowing; else state.loadFollowing(); } });
			return <div data-session-find-transcript="">
				{state.renderFrom > 0 && <button ref={control}>Load earlier messages</button>}
				{messages.map((m, i) => {
					if (i < state.renderFrom || gap && i >= gap.start && i < gap.end) return null;
					return <React.Fragment key={m.id}>
						{gap && i === gap.end && <button ref={following} data-history-load="" onClick={viewport.loadFollowingFromButton} onFocus={viewport.rememberLoadFocus}>Load following messages</button>}
						<p data-row={m.id} ref={el => {
							if (el) el.getBoundingClientRect = () => {
								const top = Array.from(el.parentElement!.children).indexOf(el) * 300 - host.scrollTop;
								return { top, bottom: top + 300 } as DOMRect;
							};
						}}>{m.id}</p>
					</React.Fragment>;
				})}
			</div>;
		}
		const proto = window.HTMLElement.prototype;
		const priorFocus = Object.getOwnPropertyDescriptor(proto, "focus");
		const priorActive = Object.getOwnPropertyDescriptor(document, "activeElement");
		let active: HTMLElement | null = null;
		Object.defineProperty(proto, "focus", { configurable: true, value(this: HTMLElement) { active = this; } });
		Object.defineProperty(document, "activeElement", { configurable: true, get: () => active?.isConnected ? active : document.body });
		Object.defineProperties(host, {
			clientHeight: { value: 1970, configurable: true },
			clientTop: { value: 0, configurable: true },
			scrollHeight: { get: () => (host.firstElementChild?.children.length ?? 0) * 300, configurable: true },
			getBoundingClientRect: { value: () => ({ top: 0 } as DOMRect), configurable: true },
		});
		try {
			root = (await import("react-dom/client")).createRoot(host);
			await act(async () => { root!.render(<GapProbe />); });
			await act(async () => { state.beginFind(); state.revealMessage(0); });
			await act(async () => { state.finishFind(2, 5); });
			assert.deepEqual(state.gap, { start: 8, end: 52 });
			const anchor = host.querySelector('[data-row="m53"]')!;
			host.scrollTop = 3100;
			const top = anchor.getBoundingClientRect().top;
			assert.equal(top, -100);
			await act(async () => { state.beginFind(); });
			assert.deepEqual(state.gap, { start: 8, end: 52 });
			await act(async () => { viewport.loadOlder(); });
			assert.deepEqual(state.gap, { start: 10, end: 52 });
			assert.equal(anchor.getBoundingClientRect().top, top, "a gap batch above the recent reader preserves the visible row");
			const button = host.querySelector<HTMLButtonElement>("[data-history-load]")!;
			button.focus();
			while (state.gap) {
				const previous: number = state.gap.start;
				const last = previous + 2 === state.gap.end;
				if (finalLoad !== "keyboard" && last) {
					(anchor as HTMLElement).focus();
					defer = true;
					const nearTail = finalLoad === "background near bottom";
					if (nearTail) {
						assert.equal(host.scrollHeight - host.clientHeight - host.scrollTop, 30);
						scrollContext.isAtBottom = true;
					}
					await act(async () => viewport.loadOlder());
					assert.ok(finishBatch);
					assert.equal(state.gap?.start, previous, "the final batch is queued, not committed");
					button.focus();
					button.dispatchEvent(new window.Event("focusin", { bubbles: true }));
					await act(async () => finishBatch!());
					if (nearTail) assert.equal(host.scrollHeight - host.clientHeight - host.scrollTop, 30, "near the end is not at the tail");
				} else await act(async () => { button.click(); });
				assert.equal(anchor.getBoundingClientRect().top, top);
				if (state.gap) {
					assert.equal(state.gap.start, previous + 2);
					assert.equal(document.activeElement, button);
				}
			}
			assert.ok(!button.isConnected);
			assert.equal(document.activeElement, anchor, "focus moves to the reader's row without asking focus to scroll");
		} finally {
			if (priorFocus) Object.defineProperty(proto, "focus", priorFocus);
			else Reflect.deleteProperty(proto, "focus");
			if (priorActive) Object.defineProperty(document, "activeElement", priorActive);
			else Reflect.deleteProperty(document, "activeElement");
			Reflect.deleteProperty(host, "clientHeight");
			Reflect.deleteProperty(host, "clientTop");
			Reflect.deleteProperty(host, "scrollHeight");
			Reflect.deleteProperty(host, "getBoundingClientRect");
		}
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

	it("keeps an intervening user scroll position when a background prepend commits", async () => {
		let commitPrepend: (() => void) | null = null;
		function DeferredProbe({ messages }: { messages: Row[] }) {
			state = useProgressiveHistory(messages);
			const control = useRef<HTMLButtonElement>(null);
			const context = useRef<StickToBottomContext>(scrollContext);
			viewport = useHistoryViewport({
				scrollElement: host,
				scrollContext: context,
				loadButton: control,
				renderFrom: state.renderFrom,
				prepend: () => { commitPrepend = state.loadOlder; },
			});
			return <>
				{state.renderFrom > 0 && <button ref={control} onClick={viewport.loadOlderFromScroll}>Load earlier messages</button>}
				{messages.slice(state.renderFrom).map((m) => <div key={m.id} data-row={m.id} ref={(el) => {
					if (el) el.getBoundingClientRect = () => ({ top: Array.from(host.children).indexOf(el) * 300 - host.scrollTop } as DOMRect);
				}}>{m.id}</div>)}
			</>;
		}
		host.scrollTop = 200;
		root = (await import("react-dom/client")).createRoot(host);
		await act(async () => { root!.render(<DeferredProbe messages={sampleHistory()} />); });
		const anchor = host.querySelector('[data-row="m4"]')!;
		assert.equal(anchor.getBoundingClientRect().top, 100);

		await act(async () => { viewport.loadOlder(); });
		assert.ok(commitPrepend);
		// User scrolls / jumps in Find before the background transition commits.
		host.scrollTop = 500;
		assert.equal(anchor.getBoundingClientRect().top, -200);

		await act(async () => { commitPrepend!(); });
		assert.equal(state.renderFrom, 2);
		assert.equal(host.scrollTop, 1100);
		assert.equal(anchor.getBoundingClientRect().top, -200);
	});

	for (const [label, startingGap, interveningScroll] of [
		["exact tail without giving up follow", 1, 0],
		["inside the near-bottom zone without snapping to tail", 32, 0],
		["after the reader moves up during an exact-tail transition", 1, 32],
	] as const) it(`preserves the Find prepend anchor at ${label}`, async () => {
		let commitPrepend!: () => void;
		const sticky = { isAtBottom: true, escapedFromLock: false, set scrollTop(top: number) { host.scrollTop = top; } };
		const context = { ...scrollContext, isAtBottom: true, state: sticky,
			stopScroll: () => { releases++; sticky.isAtBottom = false; sticky.escapedFromLock = true; },
		} as StickToBottomContext;
		function DeferredProbe({ messages }: { messages: Row[] }) {
			state = useProgressiveHistory(messages);
			const control = useRef<HTMLButtonElement>(null);
			const scroll = useRef(context);
			viewport = useHistoryViewport({
				scrollElement: host, scrollContext: scroll, loadButton: control, renderFrom: state.renderFrom,
				prepend: () => { commitPrepend = state.loadOlder; },
			});
			return <>
				{state.renderFrom > 0 && <button ref={control}>Load earlier messages</button>}
				{messages.slice(state.renderFrom).map(m => <div key={m.id} data-row={m.id} ref={el => {
					if (el) el.getBoundingClientRect = () => {
						const top = Array.from(host.children).indexOf(el) * 300 - host.scrollTop;
						return { top, bottom: top + 300 } as DOMRect;
					};
				}}>{m.id}</div>)}
			</>;
		}
		Object.defineProperties(host, {
			clientTop: { value: 0, configurable: true },
			clientHeight: { value: 600, configurable: true },
			scrollHeight: { get: () => host.children.length * 300, configurable: true },
		});
		host.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
		try {
			root = (await import("react-dom/client")).createRoot(host);
			await act(async () => { root!.render(<DeferredProbe messages={sampleHistory()} />); });
			host.scrollTop = host.scrollHeight - host.clientHeight - startingGap;
			const anchor = host.querySelector('[data-row="m10"]')!;
			await act(async () => { viewport.loadOlder(); });
			// The library's public bottom indicator is still true in every case.
			host.scrollTop -= interveningScroll;
			const before = anchor.getBoundingClientRect().top;
			await act(async () => { commitPrepend(); });
			assert.equal(state.renderFrom, 2);
			const atTail = startingGap === 1 && interveningScroll === 0;
			assert.equal(host.scrollHeight - host.clientHeight - host.scrollTop, atTail ? 0 : startingGap + interveningScroll);
			assert.equal(anchor.getBoundingClientRect().top - before, atTail ? -1 : 0);
			assert.equal(releases, atTail ? 0 : 1);
		} finally {
			for (const property of ["clientTop", "clientHeight", "scrollHeight"]) Reflect.deleteProperty(host, property);
		}
	});

	it("reveals unmounted same-session citations and ignores the resulting jump scroll", async () => {
		let openCitation!: (citation: TutorCitation) => string;
		const navigated: string[] = [];
		function CitationProbe({ messages }: { messages: Row[] }) {
			state = useProgressiveHistory(messages);
			const control = useRef<HTMLButtonElement>(null);
			const transcript = useRef<HTMLElement | null>(host);
			const context = useRef<StickToBottomContext>(scrollContext);
			viewport = useHistoryViewport({
				scrollElement: host,
				scrollContext: context,
				loadButton: control,
				renderFrom: state.renderFrom,
				prepend: state.loadOlder,
			});
			openCitation = useCitationSourceReveal({
				transcriptRef: transcript,
				scrollRef: context,
				currentChatId: "chat-1",
				navigate: (href) => { navigated.push(href); },
				renderFrom: state.renderFrom,
				onMissingTarget: (sourceId) => {
					const index = messages.findIndex((m) => m.id === sourceId);
					if (index < 0 || index >= state.renderFrom) return false;
					viewport.cancelPendingAnchor();
					state.revealMessage(index);
					return true;
				},
				onJumpScroll: viewport.ignoreScrollEventAt,
			});
			return <>
				{state.renderFrom > 0 && <button ref={control} onClick={viewport.loadOlderFromScroll}>Load earlier messages</button>}
				{messages.slice(state.renderFrom).map((m) => (
					<div
						key={m.id}
						id={messageAnchorId(m.id)}
						data-row={m.id}
						data-source-message-id={m.id}
						ref={(el) => {
							if (el) el.getBoundingClientRect = () => ({ top: Array.from(host.children).indexOf(el) * 100 - host.scrollTop } as DOMRect);
						}}
					>
						{m.id}
					</div>
				))}
			</>;
		}
		const cite = (messageId: string): TutorCitation => ({
			version: 1, chatId: "chat-1", messageId, text: "different text", start: 0, end: 14, prefix: "", suffix: "",
		});
		Object.assign(host, {
			getBoundingClientRect: () => ({ top: 0 } as DOMRect),
			scrollTo: ({ top = 0 }: ScrollToOptions) => { host.scrollTop = top; },
		});
		host.scrollTop = 500;
		root = (await import("react-dom/client")).createRoot(host);
		await act(async () => { root!.render(<CitationProbe messages={sampleHistory()} />); });
		assert.equal(state.renderFrom, 4);

		// Unmounted target m1 (index 1 < renderFrom 4): reveals m1, jumps near top (84 <= 160), flashes it.
		await act(async () => { assert.equal(openCitation(cite("m1")), "missing"); });
		assert.equal(state.renderFrom, 1);
		assert.equal(host.scrollTop, 84);
		assert.equal(host.querySelector(`#${messageAnchorId("m1")}`)?.hasAttribute("data-source-arrival"), true);
		assert.equal(releases, 1);

		// Programmatic jump scroll <= 160 must not trigger loadOlderFromScroll.
		await scroll(84);
		assert.equal(state.renderFrom, 1);
		assert.equal(releases, 1);

		// Mounted target near top: jump suppresses loadOlderFromScroll too.
		host.scrollTop = 400;
		await act(async () => { assert.equal(openCitation(cite("m1")), "message"); });
		assert.equal(host.scrollTop, 84);
		assert.equal(releases, 2);
		await scroll(84);
		assert.equal(state.renderFrom, 1);
		assert.equal(releases, 2);

		// Missing / deleted target: does nothing and stays cleared across later renders.
		await act(async () => { assert.equal(openCitation(cite("deleted-msg")), "missing"); });
		assert.equal(state.renderFrom, 1);
		await act(async () => { root!.render(<CitationProbe messages={[...sampleHistory(), row("m12", 5)]} />); });
		assert.equal(state.renderFrom, 1);
		assert.deepEqual(navigated, []);

		// Index zero is a valid target, not a missing or no-op result.
		await act(async () => { assert.equal(openCitation(cite("m0")), "missing"); });
		assert.equal(state.renderFrom, 0);
		assert.equal(shown()[0], "m0");
		assert.equal(host.querySelector(`#${messageAnchorId("m0")}`)?.hasAttribute("data-source-arrival"), true);
		assert.equal(host.querySelector("button"), null);
	});
});
