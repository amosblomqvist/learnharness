import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import {
	isSelectionRectVisible,
	observeSelectionActions,
	resolveSelectionActionPosition,
	type SelectionActionPoint,
	type SelectionDismissReason,
} from "../components/selection-actions.ts";

const bounds = { left: 100, top: 50, right: 700, bottom: 650 };
const viewport = { width: 1000, height: 800 };

describe("resolveSelectionActionPosition", () => {
	it("prefers the pointer", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: { left: 200, top: 100, right: 300, bottom: 120 }, pointer: { x: 250, y: 110 }, viewport }), { x: 250, y: 110 });
	});
	it("falls back to the right end of the last line, 4px below", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: { left: 200, top: 100, right: 300, bottom: 120 }, pointer: null, viewport }), { x: 300, y: 124 });
	});
	it("falls back to the top right of the bounds without a rect", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: null, pointer: null, viewport }), { x: 560, y: 62 });
	});
	it("clamps 8px inside the bounds and the window", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: null, pointer: { x: 5, y: 900 }, viewport }), { x: 108, y: 642 });
	});
});

describe("isSelectionRectVisible", () => {
	it("needs a positive-area intersection with every clip", () => {
		const rect = { left: 10, top: 10, right: 50, bottom: 20 };
		assert.equal(isSelectionRectVisible(rect, [{ left: 0, top: 0, right: 100, bottom: 100 }]), true);
		assert.equal(isSelectionRectVisible(rect, [{ left: 50, top: 0, right: 100, bottom: 100 }]), false);
		assert.equal(isSelectionRectVisible(rect, [{ left: 0, top: 0, right: 100, bottom: 100 }, { left: 0, top: 20, right: 100, bottom: 30 }]), false);
	});
});

type MockRange = {
	startContainer: Node;
	startOffset: number;
	endContainer: Node;
	endOffset: number;
	collapsed: boolean;
};

function setupObserver({ restoreAfterScroll = true, onSelectionResult = () => true }: {
	restoreAfterScroll?: boolean;
	onSelectionResult?: () => boolean;
} = {}) {
	const dom = parseHTML(`<html><body>
		<div id="viewport">
			<div data-source-message-id="m1"><p id="p1">hello world</p><p id="p2">single</p></div>
			<details><summary id="sum">Toggle</summary></details>
			<div id="noselect" class="select-none">Label</div>
			<button id="btn">Click</button>
		</div>
		<div id="action"><button id="act">Cite</button></div>
		<div id="outside">Outside</div>
	</body></html>`);

	let now = 0;
	let nextTimerId = 1;
	let nextFrameId = 1;
	const timers = new Map<number, { at: number; fn: () => void }>();
	const frames = new Map<number, () => void>();

	let currentRange: MockRange | null = null;
	const selection = {
		get rangeCount() { return currentRange ? 1 : 0; },
		get isCollapsed() { return !currentRange || currentRange.collapsed; },
		getRangeAt(index: number) {
			if (index !== 0 || !currentRange) throw new RangeError("No range");
			return currentRange;
		},
		removeAllRanges() { currentRange = null; },
	};

	Object.assign(dom.window, {
		setTimeout(fn: () => void, delay = 0) {
			const id = nextTimerId++;
			timers.set(id, { at: now + Math.max(0, delay), fn });
			return id;
		},
		clearTimeout(id: number) { timers.delete(id); },
		requestAnimationFrame(fn: () => void) {
			const id = nextFrameId++;
			frames.set(id, fn);
			return id;
		},
		cancelAnimationFrame(id: number) { frames.delete(id); },
		getSelection: () => selection,
	});
	Object.assign(dom.document, { getSelection: () => selection });

	const advance = (ms: number) => {
		const target = now + ms;
		while (true) {
			let nextId: number | undefined;
			let nextAt = Infinity;
			for (const [id, entry] of timers) {
				if (entry.at <= target && entry.at < nextAt) {
					nextAt = entry.at;
					nextId = id;
				}
			}
			if (nextId === undefined) break;
			const entry = timers.get(nextId)!;
			timers.delete(nextId);
			now = entry.at;
			entry.fn();
		}
		now = target;
	};
	const flushFrames = () => {
		const queued = [...frames.entries()];
		frames.clear();
		for (const [, fn] of queued) fn();
	};
	const advanceAndFlush = (ms: number) => { advance(ms); flushFrames(); };

	const selections: (SelectionActionPoint | null)[] = [];
	const dismisses: SelectionDismissReason[] = [];
	const viewportEl = dom.document.getElementById("viewport")!;
	const actionEl = dom.document.getElementById("action")!;

	const observer = observeSelectionActions({
		element: viewportEl,
		getActionElement: () => actionEl,
		restoreAfterScroll,
		onSelection: (pointer) => {
			selections.push(pointer);
			return onSelectionResult();
		},
		onDismiss: (reason) => { dismisses.push(reason); },
	});

	const setSelection = (startNode: Node, startOffset: number, endOffset: number, endNode: Node = startNode) => {
		currentRange = {
			startContainer: startNode,
			startOffset,
			endContainer: endNode,
			endOffset,
			collapsed: startNode === endNode && startOffset === endOffset,
		};
	};
	const clearSelection = () => { currentRange = null; };
	const hasSelection = () => currentRange !== null && !currentRange.collapsed;

	const dispatchPointer = (type: "pointerdown" | "pointerup", target: EventTarget, init: Record<string, unknown> = {}) => {
		const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(ev, { button: 0, pointerId: 1, pointerType: "mouse", clientX: 20, clientY: 30, ...init });
		target.dispatchEvent(ev);
		return ev;
	};
	const dispatchMouseUp = (target: EventTarget, init: Record<string, unknown> = {}) => {
		const ev = new dom.window.Event("mouseup", { bubbles: true, cancelable: true });
		Object.assign(ev, { button: 0, detail: 1, clientX: 20, clientY: 30, ...init });
		target.dispatchEvent(ev);
		return ev;
	};
	const dispatchKeyDown = (target: EventTarget, key: string, init: Record<string, unknown> = {}) => {
		const ev = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(ev, { key, isComposing: false, ...init });
		target.dispatchEvent(ev);
		return ev;
	};
	const dispatchScroll = () => {
		viewportEl.dispatchEvent(new dom.window.Event("scroll", { bubbles: false }));
	};

	return {
		dom,
		viewportEl,
		p1: dom.document.getElementById("p1")!,
		p2: dom.document.getElementById("p2")!,
		sum: dom.document.getElementById("sum")!,
		noselect: dom.document.getElementById("noselect")!,
		btn: dom.document.getElementById("btn")!,
		act: dom.document.getElementById("act")!,
		outside: dom.document.getElementById("outside")!,
		observer,
		selections,
		dismisses,
		advance,
		flushFrames,
		advanceAndFlush,
		setSelection,
		clearSelection,
		hasSelection,
		dispatchPointer,
		dispatchMouseUp,
		dispatchKeyDown,
		dispatchScroll,
		pendingFrames: () => frames.size,
		pendingTimers: () => timers.size,
	};
}

describe("observeSelectionActions", () => {
	it("clears stuck pointerDown after preventDefault() + pointerup without mouseup", () => {
		const env = setupObserver();
		try {
			env.outside.addEventListener("pointerdown", (event) => event.preventDefault());
			env.dispatchPointer("pointerdown", env.outside, { pointerId: 1, pointerType: "mouse" });
			env.dispatchPointer("pointerup", env.outside, { pointerId: 1, pointerType: "mouse" });

			env.setSelection(env.p1.firstChild!, 0, 5);
			env.observer.selectionChanged();
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 1, "selectionChanged should not be blocked after pointerup without mouseup");

			env.dispatchScroll();
			assert.deepEqual(env.dismisses, ["cancel"], "scroll dismiss should not be blocked after pointerup without mouseup");
		} finally {
			env.observer.dispose();
		}
	});

	it("clears pointerDown and gesture on pointercancel and blur so stray mouseup does not fire", () => {
		const env = setupObserver();
		try {
			env.dispatchPointer("pointerdown", env.p1, { pointerId: 2, pointerType: "mouse" });
			const cancelEv = new env.dom.window.Event("pointercancel", { bubbles: true });
			Object.assign(cancelEv, { pointerId: 2 });
			env.dom.window.dispatchEvent(cancelEv);
			env.dispatchMouseUp(env.p1, { detail: 1 });
			env.advanceAndFlush(500);
			assert.equal(env.selections.length, 0, "stray mouseup after pointercancel must not schedule");

			env.observer.selectionChanged();
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 1, "pointerDown must be cleared after pointercancel");

			env.dispatchPointer("pointerdown", env.p1, { pointerId: 3, pointerType: "mouse" });
			env.dom.window.dispatchEvent(new env.dom.window.Event("blur"));
			env.dispatchMouseUp(env.p1, { detail: 1 });
			env.advanceAndFlush(500);
			assert.equal(env.selections.length, 1, "stray mouseup after blur must not schedule");

			env.observer.selectionChanged();
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 2, "pointerDown must be cleared after blur");
		} finally {
			env.observer.dispose();
		}
	});

	it("uses 0ms/300ms/0ms delays for single/double/triple click without double scheduling, and opens on single-word triple-click", () => {
		const env = setupObserver();
		try {
			// Single click (detail 1) -> 0ms, single schedule only
			env.dispatchPointer("pointerdown", env.p1, { pointerId: 1, pointerType: "mouse" });
			env.setSelection(env.p1.firstChild!, 0, 5);
			env.observer.selectionChanged();
			env.dispatchPointer("pointerup", env.p1, { pointerId: 1, pointerType: "mouse" });
			env.dispatchMouseUp(env.p1, { detail: 1, clientX: 40, clientY: 50 });
			env.advanceAndFlush(0);
			assert.deepEqual(env.selections, [{ x: 40, y: 50 }]);

			// Double click (detail 2) -> 300ms settle
			env.dispatchPointer("pointerdown", env.p1, { pointerId: 2, pointerType: "mouse" });
			env.setSelection(env.p1.firstChild!, 6, 11);
			env.observer.selectionChanged();
			env.dispatchPointer("pointerup", env.p1, { pointerId: 2, pointerType: "mouse" });
			env.dispatchMouseUp(env.p1, { detail: 2, clientX: 45, clientY: 55 });
			env.advanceAndFlush(299);
			assert.equal(env.selections.length, 1, "double click must wait 300ms");
			env.advanceAndFlush(1);
			assert.equal(env.selections.length, 2);
			assert.deepEqual(env.selections[1], { x: 45, y: 55 });

			// Triple click (detail 3) -> 0ms immediate
			env.dispatchPointer("pointerdown", env.p1, { pointerId: 3, pointerType: "mouse" });
			env.setSelection(env.p1.firstChild!, 0, 11);
			env.observer.selectionChanged();
			env.dispatchPointer("pointerup", env.p1, { pointerId: 3, pointerType: "mouse" });
			env.dispatchMouseUp(env.p1, { detail: 3, clientX: 50, clientY: 60 });
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 3, "triple click must report immediately at 0ms");

			// Triple-click on a single-word block where click 2 already selected the whole block
			// and click 3 arrives while click 2's 300ms timer is still pending (no selection change on click 3).
			env.dispatchPointer("pointerdown", env.p2, { pointerId: 4, pointerType: "mouse" });
			env.setSelection(env.p2.firstChild!, 0, 6);
			env.observer.selectionChanged();
			env.dispatchPointer("pointerup", env.p2, { pointerId: 4, pointerType: "mouse" });
			env.dispatchMouseUp(env.p2, { detail: 2, clientX: 60, clientY: 70 });
			env.advance(100);
			assert.equal(env.selections.length, 3);

			env.dispatchPointer("pointerdown", env.p2, { pointerId: 5, pointerType: "mouse" });
			env.dispatchPointer("pointerup", env.p2, { pointerId: 5, pointerType: "mouse" });
			env.dispatchMouseUp(env.p2, { detail: 3, clientX: 60, clientY: 70 });
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 4, "triple-click on single-word block must still open toolbar");
		} finally {
			env.observer.dispose();
		}
	});

	it("clears zombie scrollTimer on Escape, pointerdown, focusin, and observer.cancel()", () => {
		const env = setupObserver();
		try {
			const showAndScroll = () => {
				const before = env.selections.length;
				env.observer.selectionChanged();
				env.advanceAndFlush(0);
				assert.equal(env.selections.length, before + 1);
				env.dispatchScroll();
				return env.selections.length;
			};

			// Escape
			let count = showAndScroll();
			env.dispatchKeyDown(env.p1, "Escape");
			env.advanceAndFlush(200);
			assert.equal(env.selections.length, count, "Escape must cancel pending scrollTimer");

			// pointerdown outside
			count = showAndScroll();
			env.dispatchPointer("pointerdown", env.outside, { pointerId: 10 });
			env.dispatchPointer("pointerup", env.outside, { pointerId: 10 });
			env.advanceAndFlush(200);
			assert.equal(env.selections.length, count, "pointerdown must cancel pending scrollTimer");

			// focusin outside
			count = showAndScroll();
			env.outside.dispatchEvent(new env.dom.window.Event("focusin", { bubbles: true }));
			env.advanceAndFlush(200);
			assert.equal(env.selections.length, count, "focusin must cancel pending scrollTimer");

			// observer.cancel()
			count = showAndScroll();
			env.observer.cancel();
			env.advanceAndFlush(200);
			assert.equal(env.selections.length, count, "observer.cancel() must cancel pending scrollTimer");
		} finally {
			env.observer.dispose();
		}
	});

	it("debounces continuous scroll and preserves restore when scroll arrives during setTimeout(0)/rAF restore window", () => {
		const env = setupObserver();
		try {
			env.observer.selectionChanged();
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 1);

			// Continuous scroll every 100ms (< 150ms) does not reopen mid-scroll
			env.dispatchScroll();
			env.advanceAndFlush(100);
			env.dispatchScroll();
			env.advanceAndFlush(100);
			env.dispatchScroll();
			env.advanceAndFlush(100);
			assert.equal(env.selections.length, 1, "continuous scroll must not reopen mid-scroll");
			env.advanceAndFlush(50);
			assert.equal(env.selections.length, 2, "scroll must restore once scrolling settles");

			// Scroll arriving during setTimeout(0) restore window still restores
			env.dispatchScroll();
			env.advance(150); // scrollTimer fires -> schedules setTimeout(0)
			// Interrupt during the rAF window (advance(0) moved timer -> frame, frame not flushed yet)
			assert.equal(env.pendingFrames(), 1);
			env.dispatchScroll();
			env.flushFrames(); // canceled frame must not fire
			assert.equal(env.selections.length, 2);
			env.advanceAndFlush(150);
			assert.equal(env.selections.length, 3, "scroll arriving during rAF restore window must still restore after scroll settles");
		} finally {
			env.observer.dispose();
		}
	});

	it("cancels pending rAF on pointerdown, Escape, and scroll", () => {
		const env = setupObserver();
		try {
			// pointerdown cancels pending rAF
			env.observer.selectionChanged();
			env.advance(0);
			assert.equal(env.pendingFrames(), 1);
			env.dispatchPointer("pointerdown", env.outside, { pointerId: 1 });
			env.dispatchPointer("pointerup", env.outside, { pointerId: 1 });
			env.flushFrames();
			assert.equal(env.selections.length, 0);
			assert.equal(env.dismisses.at(-1), "interaction");

			// Escape cancels pending rAF
			env.observer.selectionChanged();
			env.advance(0);
			assert.equal(env.pendingFrames(), 1);
			env.dispatchKeyDown(env.p1, "Escape");
			env.flushFrames();
			assert.equal(env.selections.length, 0);
			assert.equal(env.dismisses.at(-1), "cancel");

			// scroll cancels pending rAF
			env.observer.selectionChanged();
			env.advance(0);
			assert.equal(env.pendingFrames(), 1);
			env.dispatchScroll();
			env.flushFrames();
			assert.equal(env.selections.length, 0);
			assert.equal(env.dismisses.at(-1), "cancel");
		} finally {
			env.observer.dispose();
		}
	});

	it("tracks shown truthfully when onSelection returns false (no scroll restore, no Escape swallow)", () => {
		const env = setupObserver({ onSelectionResult: () => false });
		try {
			let windowSawEscape = false;
			env.dom.window.addEventListener("keydown", () => { windowSawEscape = true; });

			env.observer.selectionChanged();
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 1);

			env.dispatchScroll();
			env.advanceAndFlush(200);
			assert.equal(env.selections.length, 1, "scroll must not restore when toolbar was not shown");

			const ev = env.dispatchKeyDown(env.p1, "Escape");
			assert.equal(ev.defaultPrevented, false);
			assert.equal(ev.cancelBubble, false);
			assert.equal(windowSawEscape, true);
		} finally {
			env.observer.dispose();
		}
	});

	it("does not resurrect toolbar when clicking <summary> or .select-none with existing selection, but opens when dragging into tutor text", () => {
		const env = setupObserver();
		try {
			env.setSelection(env.p1.firstChild!, 0, 5);

			// Click <summary> with existing selection unchanged
			env.dispatchPointer("pointerdown", env.sum, { pointerId: 1 });
			env.dispatchPointer("pointerup", env.sum, { pointerId: 1 });
			env.dispatchMouseUp(env.sum, { detail: 1 });
			env.advanceAndFlush(500);
			assert.equal(env.selections.length, 0, "clicking <summary> must not resurrect toolbar");

			// Click .select-none with existing selection unchanged
			env.dispatchPointer("pointerdown", env.noselect, { pointerId: 2 });
			env.dispatchPointer("pointerup", env.noselect, { pointerId: 2 });
			env.dispatchMouseUp(env.noselect, { detail: 1 });
			env.advanceAndFlush(500);
			assert.equal(env.selections.length, 0, "clicking .select-none with unchanged selection must not resurrect toolbar");

			// Drag from .select-none into tutor text (selection changes during gesture)
			env.dispatchPointer("pointerdown", env.noselect, { pointerId: 3 });
			env.setSelection(env.p1.firstChild!, 0, 11);
			env.observer.selectionChanged();
			env.dispatchPointer("pointerup", env.p1, { pointerId: 3 });
			env.dispatchMouseUp(env.p1, { detail: 1, clientX: 80, clientY: 90 });
			env.advanceAndFlush(0);
			assert.deepEqual(env.selections, [{ x: 80, y: 90 }], "dragging from .select-none into tutor text must open toolbar");
		} finally {
			env.observer.dispose();
		}
	});

	it("consumes Escape only when shown (leaving selection intact) and lets Escape propagate when only pending", () => {
		const env = setupObserver();
		try {
			let windowEscapeCount = 0;
			env.dom.window.addEventListener("keydown", (event) => {
				if ((event as KeyboardEvent).key === "Escape") windowEscapeCount++;
			});

			env.setSelection(env.p1.firstChild!, 0, 5);
			env.observer.selectionChanged();
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 1);

			// Shown === true: Escape is consumed, window does not see it, selection stays intact
			const evShown = env.dispatchKeyDown(env.p1, "Escape");
			assert.equal(evShown.defaultPrevented, true);
			assert.equal(evShown.cancelBubble, true);
			assert.equal(windowEscapeCount, 0);
			assert.equal(env.hasSelection(), true);

			// Pending timer only (double-click 300ms): Escape cancels timer without swallowing
			env.dispatchPointer("pointerdown", env.p1, { pointerId: 1 });
			env.setSelection(env.p1.firstChild!, 6, 11);
			env.observer.selectionChanged();
			env.dispatchPointer("pointerup", env.p1, { pointerId: 1 });
			env.dispatchMouseUp(env.p1, { detail: 2 });
			const evTimer = env.dispatchKeyDown(env.p1, "Escape");
			assert.equal(evTimer.defaultPrevented, false);
			assert.equal(evTimer.cancelBubble, false);
			assert.equal(windowEscapeCount, 1);
			env.advanceAndFlush(400);
			assert.equal(env.selections.length, 1);

			// Pending scrollTimer only: Escape cancels scrollTimer without swallowing
			env.observer.selectionChanged();
			env.advanceAndFlush(0);
			assert.equal(env.selections.length, 2);
			env.dispatchScroll();
			const evScroll = env.dispatchKeyDown(env.p1, "Escape");
			assert.equal(evScroll.defaultPrevented, false);
			assert.equal(evScroll.cancelBubble, false);
			assert.equal(windowEscapeCount, 2);
			env.advanceAndFlush(200);
			assert.equal(env.selections.length, 2);
		} finally {
			env.observer.dispose();
		}
	});

	it("handles touch pointerup using gesture guard and avoids double-firing on trailing compatibility mouseup", () => {
		const env = setupObserver();
		try {
			// Button touch tap does not open
			env.dispatchPointer("pointerdown", env.btn, { pointerId: 5, pointerType: "touch" });
			env.dispatchPointer("pointerup", env.btn, { pointerId: 5, pointerType: "touch" });
			env.advanceAndFlush(500);
			assert.equal(env.selections.length, 0);

			// Viewport touch gesture opens on pointerup alone (without mouseup)
			env.dispatchPointer("pointerdown", env.p1, { pointerId: 6, pointerType: "touch" });
			env.setSelection(env.p1.firstChild!, 0, 5);
			env.observer.selectionChanged();
			env.dispatchPointer("pointerup", env.p1, { pointerId: 6, pointerType: "touch", clientX: 70, clientY: 80 });
			env.advanceAndFlush(0);
			assert.deepEqual(env.selections, [{ x: 70, y: 80 }], "touch pointerup must open without requiring mouseup");

			// Viewport touch gesture with trailing compatibility mouseup opens only once
			env.dispatchPointer("pointerdown", env.p1, { pointerId: 7, pointerType: "touch" });
			env.setSelection(env.p1.firstChild!, 6, 11);
			env.observer.selectionChanged();
			env.dispatchPointer("pointerup", env.p1, { pointerId: 7, pointerType: "touch", clientX: 75, clientY: 85 });
			env.dispatchMouseUp(env.p1, { detail: 1, clientX: 75, clientY: 85 });
			env.advanceAndFlush(0);
			assert.deepEqual(env.selections, [{ x: 70, y: 80 }, { x: 75, y: 85 }]);
		} finally {
			env.observer.dispose();
		}
	});
});
