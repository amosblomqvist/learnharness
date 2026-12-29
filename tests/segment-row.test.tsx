import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { pageSegments, revealSegment, rowOverflow, SegmentRow, type RowSpan, type RowView } from "../components/segment-row.tsx";

const WIDTH = 260, INSET = 32;
/** Segments of these widths, laid end to end. */
function layout(...widths: number[]) {
	let x = 0;
	const spans: RowSpan[] = widths.map((width) => ({ left: x, right: (x += width) }));
	return { spans, at: (left: number): RowView => ({ left, width: WIDTH, content: Math.max(x, WIDTH), inset: INSET }) };
}
/** Clear of the arrow on each side that has one. */
function clear(view: RowView, span: RowSpan) {
	const more = rowOverflow(view);
	return span.left >= view.left + (more.left ? INSET : 0) && span.right <= view.left + WIDTH - (more.right ? INSET : 0);
}

describe("segment row geometry", () => {
	it("has an arrow only on a side with more", () => {
		const { at } = layout(75, 75, 140, 40);
		assert.deepEqual(rowOverflow(at(0)), { left: false, right: true });
		assert.deepEqual(rowOverflow(at(30)), { left: true, right: true });
		assert.deepEqual(rowOverflow(at(70)), { left: true, right: false });
		assert.deepEqual(rowOverflow(layout(75, 75, 40).at(0)), { left: false, right: false });
	});

	it("reveals any segment clear of the arrows from any position, and leaves a clear one alone", () => {
		const { spans, at } = layout(75, 75, 140, 90, 110, 40);
		const max = 530 - WIDTH;
		for (let left = 0; left <= max; left += 5) for (const span of spans) {
			const target = revealSegment(at(left), span);
			assert.ok(target >= 0 && target <= max);
			assert.ok(clear(at(target), span), `${span.left} from ${left}`);
			if (span.left >= left + INSET && span.right <= left + WIDTH - INSET) assert.equal(target, left);
		}
	});

	it("goes all the way to an end it would stop just short of", () => {
		const { spans, at } = layout(75, 75, 138, 40); // 68 too many
		assert.equal(revealSegment(at(0), spans[2]!), 68);
		assert.equal(revealSegment(at(61), spans[2]!), 61, "already clear");
		const short = layout(50, 75, 138, 70); // 73 too many
		assert.equal(revealSegment(short.at(73), short.spans[1]!), 0);
	});

	it("shows the start of a segment too wide for the row", () => {
		const { spans, at } = layout(75, 600, 40);
		for (const left of [0, 200, 455]) assert.equal(revealSegment(at(left), spans[1]!), 75 - INSET);
	});

	for (const [name, widths] of Object.entries({ "ordinary labels": [75, 75, 140, 90, 110, 40], "a label wider than the row": [75, 75, 600, 40] })) it(`the arrows reach every part of the row: ${name}`, () => {
		const { spans, at } = layout(...widths);
		const max = spans.at(-1)!.right - WIDTH;
		for (const direction of ["right", "left"] as const) {
			let left = direction === "right" ? 0 : max, presses = 0;
			const seen: RowSpan[] = [];
			for (;;) {
				const more = rowOverflow(at(left));
				seen.push({ left: left + (more.left ? INSET : 0), right: left + WIDTH - (more.right ? INSET : 0) });
				if (!more[direction]) break;
				const next = pageSegments(at(left), spans, direction);
				assert.ok(direction === "right" ? next > left : next < left, "every press moves");
				left = next;
				assert.ok(++presses < 10);
			}
			for (let x = 0; x < max + WIDTH; x++) assert.ok(seen.some((part) => x >= part.left && x < part.right), `${x} going ${direction}`);
		}
	});
});

let root: Root | null = null, restore: (() => void) | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; restore?.(); restore = null; });

/** A row laid out at 10px a letter; `scrollTo` lands at once and records how. */
async function mount(segments: { id: string; label: string }[], selected: string) {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const observers: (() => void)[] = [];
	const globals = { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, IS_REACT_ACT_ENVIRONMENT: true,
		getComputedStyle: () => ({ fontSize: "16px" }), ResizeObserver: class { constructor(report: () => void) { observers.push(report); } observe() {} disconnect() {} } };
	const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	Object.assign(globalThis, globals);
	restore = () => { for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } };
	const proto = dom.window.HTMLElement.prototype, define = (key: string, descriptor: PropertyDescriptor) => Object.defineProperty(proto, key, { configurable: true, ...descriptor });
	const isRow = (element: Element) => element.getAttribute("data-testid") === "row", total = (row: Element) => Array.from(row.children).reduce((sum, child) => sum + child.textContent!.length * 10, 0);
	const scrolls: { left: number; behavior: string }[] = [];
	let left = 0, focusVisible = true;
	define("clientWidth", { get(this: Element) { return isRow(this) ? WIDTH : 0; } });
	define("clientLeft", { get: () => 0 });
	define("scrollWidth", { get(this: Element) { return Math.max(WIDTH, total(this)); } });
	define("scrollLeft", { get: () => left, set: () => {} });
	define("getBoundingClientRect", { value(this: Element) {
		if (isRow(this)) return { left: 0, right: WIDTH };
		const before = Array.from(this.parentElement!.children).slice(0, Array.from(this.parentElement!.children).indexOf(this)).reduce((sum, child) => sum + child.textContent!.length * 10, 0);
		return { left: before - left, right: before - left + this.textContent!.length * 10 };
	} });
	define("scrollTo", { value(this: Element, options: { left: number; behavior: string }) { left = options.left; scrolls.push(options); this.dispatchEvent(new dom.window.Event("scroll")); } });
	const matches = proto.matches;
	define("matches", { value(this: Element, selector: string) { return selector === ":focus-visible" ? focusVisible : matches.call(this, selector); } });
	const picked: string[] = [], find = (id: string) => dom.document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
	const render = async (nextSegments: typeof segments, nextSelected: string) => { await act(async () => root!.render(<SegmentRow segments={nextSegments} selected={nextSelected} testId="row" segmentTestId={(id) => `segment-${id}`} onSelect={(id) => { picked.push(id); }} />)); };
	root = createRoot(dom.document.querySelector("#root")!);
	await render(segments, selected);
	const fire = async (id: string, type: string) => { await act(async () => { find(id)!.dispatchEvent(new dom.window.Event(type, { bubbles: true, cancelable: true })); }); };
	return { scrolls, picked, render, fire, find, position: () => left, arrows: () => [!!find("segment-row-left"), !!find("segment-row-right")], pointer: () => { focusVisible = false; }, observers };
}
const base = [{ id: "teach", label: "Teaching" }, { id: "practice", label: "Practice" }, { id: "all", label: "All" }];
const withPlugin = [...base.slice(0, 2), { id: "lang", label: "Language Learning" }, base[2]!]; // 80, 80, 170, 30: 100 too many

describe("SegmentRow", () => {
	it("shows whole labels and no arrows when everything fits", async () => {
		const row = await mount(base, "all");
		assert.deepEqual(row.arrows(), [false, false]);
		assert.deepEqual(row.scrolls, []);
		assert.equal(row.find("row")!.textContent, "TeachingPracticeAll");
		assert.deepEqual(["teach", "practice", "all"].map((id) => row.find(`segment-${id}`)!.getAttribute("aria-pressed")), ["false", "false", "true"]);
	});

	it("opens at the selected segment, also when plugins arrive after the first render", async () => {
		const loaded = await mount(withPlugin, "all");
		assert.deepEqual(loaded.scrolls, [{ left: 100, behavior: "instant" }]);
		assert.deepEqual(loaded.arrows(), [true, false]);
		await act(async () => root!.unmount()); restore!();
		const late = await mount(base, "all");
		await late.render(withPlugin, "all");
		assert.deepEqual(late.scrolls, [{ left: 100, behavior: "instant" }]);
		assert.deepEqual(late.arrows(), [true, false]);
	});

	it("follows a selection restored after the first render", async () => {
		const row = await mount(withPlugin, "all");
		await row.render(withPlugin, "teach");
		assert.equal(row.position(), 0);
		assert.deepEqual(row.arrows(), [false, true]);
	});

	it("a click selects and scrolls once, smoothly", async () => {
		const row = await mount(withPlugin, "teach");
		await row.fire("segment-lang", "click");
		await row.render(withPlugin, "lang");
		assert.deepEqual(row.picked, ["lang"]);
		assert.deepEqual(row.scrolls, [{ left: 100, behavior: "smooth" }]);
	});

	it("focus reveals a segment, except focus from a press", async () => {
		const row = await mount(withPlugin, "teach");
		await row.fire("segment-lang", "focusin");
		assert.equal(row.position(), 100);
		row.pointer();
		await row.fire("segment-teach", "focusin");
		assert.equal(row.position(), 100);
	});

	it("an arrow scrolls without selecting, stays out of the tab order, and goes away at the end", async () => {
		const row = await mount(withPlugin, "teach");
		assert.equal(row.find("segment-row-right")!.getAttribute("tabindex"), "-1");
		await row.fire("segment-row-right", "click");
		assert.equal(row.position(), 100);
		assert.deepEqual(row.picked, []);
		assert.deepEqual(row.arrows(), [true, false]);
	});

	it("keeps the learner's scroll position until sizes change", async () => {
		const row = await mount(withPlugin, "teach");
		const report = row.observers.at(-1)!;
		await row.fire("segment-row-right", "click");
		await act(async () => report()); // the first report, of unchanged sizes
		assert.equal(row.position(), 100);
		await act(async () => report());
		assert.equal(row.position(), 0);
	});
});
