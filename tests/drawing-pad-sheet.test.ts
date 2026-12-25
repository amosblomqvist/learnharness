import assert from "node:assert/strict";
import { it } from "node:test";
import { parseHTML } from "linkedom";
import { mountSheet } from "../plugins/drawing-pad/src/sheet.ts";
import { Sheets } from "../plugins/drawing-pad/src/state.ts";

it("a fresh hidden pad prepares only when shown and cancels pending capture when hidden or retired", async () => {
	const { document, window } = parseHTML("<html><body><aside hidden></aside></body></html>");
	const container = document.querySelector("aside")! as unknown as HTMLElement;
	const frames = new Map<number, () => void>();
	let nextFrame = 0, measurable = true, onResize = () => {}, onVisibility = () => {};
	class ResizeObserver {
		constructor(callback: () => void) { onResize = callback; }
		observe() {}
		disconnect() { onResize = () => {}; }
	}
	class MutationObserver {
		constructor(private readonly callback: (records: { target: HTMLElement }[]) => void) {}
		observe(_root: Node, options: MutationObserverInit) {
			assert.ok(options.subtree && options.attributeFilter?.includes("hidden"));
			onVisibility = () => this.callback([{ target: container }]);
		}
		disconnect() { onVisibility = () => {}; }
	}
	Object.defineProperties(window.HTMLElement.prototype, {
		clientWidth: { configurable: true, get: () => measurable ? 400 : 0 },
		clientHeight: { configurable: true, get: () => measurable ? 600 : 0 },
	});
	Object.defineProperty(window.HTMLCanvasElement.prototype, "getContext", { value() {
		return { canvas: this, isContextLost: () => false, resetTransform() {}, clearRect() {}, setTransform() {} };
	} });
	const replaced = Object.entries({ document, window, ResizeObserver, MutationObserver,
		requestAnimationFrame: (cb: () => void) => { frames.set(++nextFrame, cb); return nextFrame; },
		cancelAnimationFrame: (id: number) => frames.delete(id),
		getComputedStyle: () => ({ getPropertyValue: () => "", backgroundColor: "#141414" }),
	}).map(([name, value]) => {
		const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
		return () => descriptor ? Object.defineProperty(globalThis, name, descriptor) : Reflect.deleteProperty(globalThis, name);
	});
	const tick = async () => {
		for (const [id, cb] of [...frames]) { frames.delete(id); cb(); }
		for (let i = 0; i < 4; i++) await Promise.resolve();
	};
	const sheets = new Sheets(() => {}, () => {});
	const state = sheets.session("hidden", "teaching");
	const widget = () => ({ update() {}, dispose() {} });
	const ctx = { ui: { mountButton: widget, mountToggle: widget } } as unknown as Parameters<typeof mountSheet>[1];
	const input = { type: "unavailable", expanded: false, revealed: false } as const;
	const scope = new AbortController();
	try {
		const mount = mountSheet(container, ctx, sheets, state, input, scope.signal, async () => {});
		assert.equal(frames.size, 0, "retained hidden panel reports positive size but must not prepare yet");
		assert.equal(document.querySelector("[role=alert]"), null, "restoring hidden is not a preparation failure");
		container.removeAttribute("hidden"); onVisibility(); onResize(); onResize();
		assert.equal(frames.size, 1, "one attempt on show");
		container.setAttribute("hidden", ""); onVisibility();
		assert.equal(frames.size, 0, "Hide cancels pending work without a resize");
		await tick();
		assert.equal(state.draft, undefined);

		measurable = false; container.removeAttribute("hidden"); onVisibility();
		assert.equal(frames.size, 0, "show waits for playable geometry");
		measurable = true; onResize(); await tick(); await tick();
		assert.ok(state.draft, "same live mount prepares when shown again");
		const retained = state.draft;
		measurable = false; onResize(); measurable = true; onResize();
		assert.equal(state.draft, retained, "showing a prepared pad does not recapture");
		mount.dispose();

		const next = sheets.session("departing", "teaching");
		mountSheet(container, ctx, sheets, next, input, scope.signal, async () => {});
		assert.equal(frames.size, 1);
		scope.abort(); await tick();
		assert.equal(frames.size, 0);
		assert.equal(next.draft, undefined, "departed mount cannot publish its capture");
		assert.equal(document.querySelector(".drawing-pad-root"), null);
	} finally {
		scope.abort();
		for (const restore of replaced.reverse()) restore();
	}
});
