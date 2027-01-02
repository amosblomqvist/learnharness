import React, { act, Profiler } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { createSideQuestionActions, SideThreadBody, SideThreadPopover, sideThreadPlaceholder, type SideThreadHandlers } from "../components/side-thread.tsx";
import type { SideThreadState } from "../components/use-side-thread.ts";
import { installModalDom } from "./modal-dom.ts";
import { ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE, ANTIGRAVITY_SIDE_UNSYNCHRONIZED } from "../src/core/contracts/antigravity.ts";

const state: SideThreadState = { threadId: "side_lesson", segmentId: "lesson", messages: [
	{ id: "question", role: "user", text: "Why?", quotes: ["Selected words"], at: "2026-11-05T00:00:01Z" },
	{ id: "answer", role: "assistant", text: "Because it is continuous.", at: "2026-11-05T00:00:02Z" },
], answering: false, streamText: "", mode: "popover", anchor: { kind: "composer" } };
const handlers = { onAsk: async () => true, onStop() {}, onExpand() {}, onFloat() {}, onClose() {} };
const render = (s = state, dictation?: SideThreadHandlers["dictation"], onCurrentStep?: () => void) => parseHTML(`<html><body>${renderToStaticMarkup(<SideThreadBody state={s} dictation={dictation} onCurrentStep={onCurrentStep} {...handlers} />)}</body></html>`).document;

describe("floating/docked raw side conversation", () => {
	it("shows raw questions and replies, with no summary, tutor toggle, or delete action", () => {
		const doc = render();
		assert.equal(doc.querySelector('[data-testid="side-learner-message"]')!.textContent, "Selected wordsWhy?");
		assert.match(doc.querySelector('[data-testid="side-helper-message"]')!.textContent!, /Because it is continuous/);
		assert.equal(doc.querySelector('[data-testid="side-context-status"]'), null);
		assert.ok(doc.querySelector('[data-testid="side-learner-message"]')!.classList.contains("max-w-[70%]"));
		assert.ok(doc.querySelector('[data-testid="side-learner-message"]')!.classList.contains("ml-auto"));
		assert.equal(doc.querySelector('[data-testid="side-helper-message"]')!.classList.contains("bg-muted"), false);
		assert.ok(doc.querySelector('[aria-label="Send side question"]')!.classList.contains("bg-primary"));
		assert.ok(doc.querySelector('[title="Pin to side"] svg.lucide-pin'));
		assert.ok(doc.querySelector('[aria-label="Close side conversation"]'));
		assert.ok(doc.querySelector('[aria-label="Dock side conversation"]'));
		assert.equal(doc.querySelector('[data-testid="side-note"]'), null);
		assert.doesNotMatch(doc.body.textContent!, /Tell tutor|Send to tutor|Delete/);
	});
	it("keeps an old conversation editable without adding a context-status line", () => {
		const doc = render(state, undefined, () => {});
		assert.equal(doc.querySelector('[data-testid="side-context-status"]'), null);
		assert.equal(doc.querySelector('textarea')!.hasAttribute("disabled"), false);
		assert.equal(doc.querySelector('[data-testid="side-current-step"]')!.textContent?.trim(), "Go to current step");
		assert.equal(render().querySelector('[data-testid="side-current-step"]'), null, "current conversations need no navigation row");
	});
	it("offers Stop while streaming, never blocks the main answer, and preserves draft editing", () => {
		const doc = render({ ...state, answering: true, streamText: "Partial helper reply" });
		assert.match(doc.querySelector('[data-testid="side-streaming-answer"]')!.textContent!, /Partial helper reply/);
		assert.ok(doc.querySelector('[aria-label="Stop side answer"]'));
		assert.equal(doc.querySelector('textarea')!.hasAttribute("disabled"), false);
	});
	it("repairs only the arriving helper reply, not finished or stopped history", () => {
		const text = "a **bold";
		const reply = { id: "partial", role: "assistant" as const, text, at: "" };
		const live = render({ ...state, messages: [...state.messages, reply], answering: true, streamText: text });
		assert.equal(live.querySelector('[data-testid="side-streaming-answer"] strong')?.textContent, "bold");
		assert.equal(live.querySelectorAll('[data-testid="side-helper-message"] strong').length, 0);
		assert.equal([...live.querySelectorAll('[data-testid="side-helper-message"]')].at(-1)?.textContent, text);
		const stopped = render({ ...state, messages: [...state.messages, { ...reply, stopped: true }] });
		assert.equal(stopped.querySelector('[data-testid="side-streaming-answer"]'), null);
		assert.equal(stopped.querySelectorAll('[data-testid="side-helper-message"] strong').length, 0);
		assert.ok(stopped.body.textContent?.includes(text));
	});
	it("can return a docked conversation to its floating window", () => {
		const doc = render({ ...state, mode: "panel" });
		assert.ok(doc.querySelector('[aria-label="Float side conversation"]'));
		assert.ok(doc.querySelector('[title="Unpin to float"] svg.lucide-pin-off'));
	});
	it("places the side microphone inside the input and uses the error token while recording", () => {
		const dictation = { phase: "idle" as const, active: false, blocked: false, error: null, clearError() {}, toggle() {}, finish: async () => {} };
		const idle = render(state, dictation);
		assert.ok(idle.querySelector("textarea")!.parentElement!.querySelector('[aria-label="Start side dictation"]'));
		const active = render(state, { ...dictation, phase: "recording", active: true });
		assert.equal(active.querySelector('[data-testid="side-dictation-toggle"]')!.getAttribute("aria-pressed"), "true");
		assert.ok(active.querySelector('[data-testid="side-dictation-toggle"]')!.classList.contains("text-error"));
	});
	it("keeps failed partial replies and offers an explicit retry", () => {
		const doc = render({ ...state, messages: [...state.messages, { id: "failed", role: "assistant", text: "Partial…", error: "Request failed", at: "" }] });
		assert.match(doc.body.textContent!, /Partial…/);
		assert.match(doc.querySelector('[role="alert"]')!.textContent!, /Request failed/);
		assert.ok(Array.from(doc.querySelectorAll("button")).some((button) => button.textContent === "Retry answer"));
	});
	it("keeps a historical native failure visible without blocking Retry", () => {
		for (const error of [ANTIGRAVITY_SIDE_METADATA_UNAVAILABLE, ANTIGRAVITY_SIDE_UNSYNCHRONIZED]) {
			const unavailable = { id: "native-answer", role: "assistant" as const, text: "Completed native answer", model: "antigravity:fixture", error, at: "" };
			for (const extra of [[], [{ id: "local-question", role: "user" as const, text: "Pending local question", at: "" }]]) {
				const doc = render({ ...state, messages: [...state.messages, unavailable, ...extra] });
				assert.match(doc.body.textContent!, /Completed native answer/);
				assert.match(doc.querySelector('[role="alert"]')!.textContent!, /could not be linked to a reusable Antigravity session/);
				assert.doesNotMatch(doc.body.textContent!, /Refresh the model catalog|cannot be continued/);
				assert.ok(Array.from(doc.querySelectorAll("button")).some(button => button.textContent === "Retry answer"));
			}
		}
	});
	it("uses short contextual placeholders without a create-new-thread limit", () => {
		assert.equal(sideThreadPlaceholder({ ...state, messages: [] }), "Ask a side question…");
		assert.equal(sideThreadPlaceholder(state), "Ask a follow-up…");
		assert.equal(sideThreadPlaceholder({ ...state, pendingPassage: { text: "Quote", sourceMessageId: "lesson" } }), "Ask about this passage…");
	});
});

describe("side entry points", () => {
	it("has one quiet selection Ask action, independent of whether a companion is already open", () => {
		const actions = createSideQuestionActions({ open() {} });
		assert.deepEqual(actions.map((action) => action.name), ["Ask"]);
		const doc = render();
		assert.deepEqual(actions[0]!.availability({ viewport: doc.body, messageId: "lesson", range: doc.createRange(), selector: { text: "Words", start: 0, end: 5, prefix: "", suffix: "" } }), { disabledLabel: null, busy: false });
	});
	it("the shared action preserves Ask's exact live range anchor and canonical passage", () => {
		const range = {} as Range;
		const capture = { viewport: render().body, messageId: "lesson", range: { cloneRange: () => range } as Range, selector: { text: "Words", start: 3, end: 8, prefix: "A: ", suffix: "." } };
		const opened: unknown[] = [];
		const ask = createSideQuestionActions({ open: args => opened.push(args) })[0]!;
		assert.equal(ask.invoke(capture), true);
		assert.deepEqual(opened, [{ anchor: { kind: "range", range }, passage: { text: "Words", sourceMessageId: "lesson", selector: { start: 3, end: 8, prefix: "A: ", suffix: "." } } }]);
	});
});

describe("SideThreadPopover resize handles and overflow", () => {
	it("keeps overflow-visible, zIndex 60, body as first child, and border-straddling -1.5 resize handles", () => {
		const doc = parseHTML(`<html><body>${renderToStaticMarkup(
			<SideThreadPopover state={state} chatId="chat_1" composer={() => null} {...handlers} />,
		)}</body></html>`).document;
		const popover = doc.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		assert.ok(popover, "popover must render");
		const classes = popover.getAttribute("class")!.split(/\s+/);
		assert.ok(classes.includes("overflow-visible"), `expected overflow-visible in: ${classes.join(" ")}`);
		assert.ok(!classes.includes("overflow-hidden"), `must not contain overflow-hidden in: ${classes.join(" ")}`);
		assert.equal(popover.style.zIndex, "60");
		assert.equal(popover.firstElementChild?.getAttribute("data-testid"), "side-thread");

		const handles = Array.from(popover.querySelectorAll<HTMLElement>("[data-floating-resize]"));
		assert.equal(handles.length, 8);
		const byEdge = new Map(handles.map((el) => [el.getAttribute("data-floating-resize")!, el.getAttribute("class")!.split(/\s+/)]));
		const forbidden = new Set(["top-0", "bottom-0", "left-0", "right-0"]);
		for (const [edge, tokens] of byEdge) {
			for (const token of tokens) {
				assert.ok(!forbidden.has(token), `handle ${edge} must not use ${token}`);
			}
			assert.ok(tokens.some((t) => t.endsWith("-1.5")), `handle ${edge} must use -1.5 border-straddling offset: ${tokens.join(" ")}`);
		}
		assert.ok(byEdge.get("n")!.includes("inset-x-1.5") && byEdge.get("n")!.includes("-top-1.5"));
		assert.ok(byEdge.get("s")!.includes("inset-x-1.5") && byEdge.get("s")!.includes("-bottom-1.5"));
		assert.ok(byEdge.get("w")!.includes("inset-y-1.5") && byEdge.get("w")!.includes("-left-1.5"));
		assert.ok(byEdge.get("e")!.includes("inset-y-1.5") && byEdge.get("e")!.includes("-right-1.5"));
		assert.ok(byEdge.get("nw")!.includes("-left-1.5") && byEdge.get("nw")!.includes("-top-1.5"));
		assert.ok(byEdge.get("ne")!.includes("-right-1.5") && byEdge.get("ne")!.includes("-top-1.5"));
		assert.ok(byEdge.get("sw")!.includes("-bottom-1.5") && byEdge.get("sw")!.includes("-left-1.5"));
		assert.ok(byEdge.get("se")!.includes("-bottom-1.5") && byEdge.get("se")!.includes("-right-1.5"));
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

function trackPointerListeners(el: HTMLElement) {
	const tracked = new Set(["pointermove", "pointerup", "pointercancel", "lostpointercapture"]);
	const active = new Map<string, Set<EventListenerOrEventListenerObject>>();
	const origAdd = el.addEventListener.bind(el);
	const origRemove = el.removeEventListener.bind(el);
	el.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
		if (tracked.has(type) && listener) {
			let set = active.get(type);
			if (!set) { set = new Set(); active.set(type, set); }
			set.add(listener);
		}
		return origAdd(type, listener as EventListenerOrEventListenerObject, options);
	}) as typeof el.addEventListener;
	el.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
		if (tracked.has(type) && listener) active.get(type)?.delete(listener);
		return origRemove(type, listener as EventListenerOrEventListenerObject, options);
	}) as typeof el.removeEventListener;
	return {
		activeCount: () => {
			let total = 0;
			for (const set of active.values()) total += set.size;
			return total;
		},
		countOf: (type: string) => active.get(type)?.size ?? 0,
	};
}

function pointerEvent(win: ReturnType<typeof parseHTML>["window"], type: string, props: Record<string, unknown>) {
	const ev = new win.Event(type, { bubbles: true, cancelable: true });
	return Object.assign(ev, props);
}

async function withPopoverDom(run: (ctx: {
	dom: ReturnType<typeof parseHTML>;
	composerA: HTMLElement;
	composerB: HTMLElement;
	renderPopover: (nextState: SideThreadState, composer: () => HTMLElement | null) => Promise<void>;
	unmountPopover: () => Promise<void>;
	flushRaf: () => Promise<void>;
	counts: {
		observerConstructs: () => number;
		observerDisconnects: () => number;
		windowAdds: () => number;
		windowRemoves: () => number;
		renders: () => number;
		resetRenders: () => void;
		capturedCalls: number[];
		releasedCalls: number[];
	};
}) => Promise<void>) {
	const dom = parseHTML(`<html><body><div id="composer-a"></div><div id="composer-b"></div><div id="root"></div></body></html>`);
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

	let observerConstructs = 0;
	let observerDisconnects = 0;
	const NativeObserver = dom.window.MutationObserver;
	class CountingMutationObserver {
		private inner: MutationObserver;
		constructor(callback: MutationCallback) {
			observerConstructs++;
			this.inner = new NativeObserver(callback);
		}
		observe(target: Node, options?: MutationObserverInit) { this.inner.observe(target, options); }
		disconnect() { observerDisconnects++; this.inner.disconnect(); }
		takeRecords() { return this.inner.takeRecords(); }
	}
	const prevGlobalObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
	Object.assign(globalThis, { MutationObserver: CountingMutationObserver });

	let windowAdds = 0;
	let windowRemoves = 0;
	const origWinAdd = dom.window.addEventListener.bind(dom.window);
	const origWinRemove = dom.window.removeEventListener.bind(dom.window);
	dom.window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
		if (type === "scroll" || type === "resize") windowAdds++;
		return origWinAdd(type, listener as EventListenerOrEventListenerObject, options);
	}) as typeof dom.window.addEventListener;
	dom.window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
		if (type === "scroll" || type === "resize") windowRemoves++;
		return origWinRemove(type, listener as EventListenerOrEventListenerObject, options);
	}) as typeof dom.window.removeEventListener;

	const proto = dom.window.HTMLElement.prototype as HTMLElement & {
		setPointerCapture?: (id: number) => void;
		hasPointerCapture?: (id: number) => boolean;
		releasePointerCapture?: (id: number) => void;
	};
	const savedProto = {
		setPointerCapture: Object.getOwnPropertyDescriptor(proto, "setPointerCapture"),
		hasPointerCapture: Object.getOwnPropertyDescriptor(proto, "hasPointerCapture"),
		releasePointerCapture: Object.getOwnPropertyDescriptor(proto, "releasePointerCapture"),
		getBoundingClientRect: Object.getOwnPropertyDescriptor(proto, "getBoundingClientRect"),
	};
	const activeCaptures = new Set<number>();
	const capturedCalls: number[] = [];
	const releasedCalls: number[] = [];
	proto.setPointerCapture = (id: number) => { activeCaptures.add(id); capturedCalls.push(id); };
	proto.hasPointerCapture = (id: number) => activeCaptures.has(id);
	proto.releasePointerCapture = (id: number) => { activeCaptures.delete(id); releasedCalls.push(id); };
	proto.getBoundingClientRect = function (this: HTMLElement) {
		if (this.id === "composer-a") return rectOf(100, 650, 500, 720) as DOMRect;
		if (this.id === "composer-b") return rectOf(100, 600, 500, 670) as DOMRect;
		return rectOf(100, 100, 500, 340) as DOMRect;
	};

	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);
	let mounted = true;
	let renders = 0;

	const renderPopover = async (nextState: SideThreadState, composer: () => HTMLElement | null) => {
		await act(async () => {
			root.render(
				<Profiler id="side-thread-popover" onRender={() => { renders++; }}>
					<SideThreadPopover state={nextState} chatId="chat_1" composer={composer} {...handlers} />
				</Profiler>,
			);
		});
	};
	const unmountPopover = async () => {
		if (!mounted) return;
		mounted = false;
		await act(async () => {
			root.unmount();
		});
	};
	const flushRaf = async () => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 25));
		});
	};

	try {
		const composerA = dom.document.querySelector<HTMLElement>("#composer-a")!;
		const composerB = dom.document.querySelector<HTMLElement>("#composer-b")!;
		await renderPopover(state, () => composerA);
		await run({
			dom,
			composerA,
			composerB,
			renderPopover,
			unmountPopover,
			flushRaf,
			counts: {
				observerConstructs: () => observerConstructs,
				observerDisconnects: () => observerDisconnects,
				windowAdds: () => windowAdds,
				windowRemoves: () => windowRemoves,
				renders: () => renders,
				resetRenders: () => { renders = 0; },
				capturedCalls,
				releasedCalls,
			},
		});
	} finally {
		await unmountPopover();
		for (const [key, desc] of Object.entries(savedProto)) {
			if (desc) Object.defineProperty(proto, key, desc);
			else Reflect.deleteProperty(proto, key);
		}
		if (prevGlobalObserver) Object.defineProperty(globalThis, "MutationObserver", prevGlobalObserver);
		else Reflect.deleteProperty(globalThis, "MutationObserver");
		restoreModal();
		for (const [key, desc] of saved) {
			if (desc) Object.defineProperty(globalThis, key, desc);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

describe("SideThreadPopover observer stability and placement diffing", () => {
	it("does not recreate observers or redundantly setPlacement on inline composer re-renders, while updating when bottom changes", async () => withPopoverDom(async ({ dom, composerA, composerB, renderPopover, flushRaf, counts }) => {
		const popover = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		assert.equal(popover.style.bottom, "158px");
		assert.equal(counts.observerConstructs(), 2);
		assert.equal(counts.observerDisconnects(), 0);
		const initialWindowAdds = counts.windowAdds();
		const initialWindowRemoves = counts.windowRemoves();

		// Re-render with a fresh inline composer callback and unchanged geometry.
		counts.resetRenders();
		await renderPopover(state, () => composerA);
		assert.equal(counts.observerConstructs(), 2, "must not recreate MutationObservers on new composer closure");
		assert.equal(counts.observerDisconnects(), 0, "must not tear down MutationObservers on new composer closure");
		assert.equal(counts.windowAdds(), initialWindowAdds, "must not re-register window listeners on new composer closure");
		assert.equal(counts.windowRemoves(), initialWindowRemoves, "must not remove window listeners on new composer closure");
		assert.equal(counts.renders(), 1, "must not trigger an extra setPlacement render when geometry is unchanged");

		// Trigger place() directly via window resize with identical 5 placement fields.
		counts.resetRenders();
		await act(async () => {
			dom.window.dispatchEvent(new dom.window.Event("resize"));
		});
		await flushRaf();
		assert.equal(counts.renders(), 0, "must skip setPlacement when all 5 placement fields match");

		// Switch composer callback to an element whose rect changes ONLY bottom (158 -> 208; left/width/top/maxHeight identical).
		await renderPopover(state, () => composerB);
		assert.equal(popover.style.bottom, "208px", "must update placement via latest composer ref when bottom changes");
		assert.equal(counts.observerConstructs(), 2, "composer switch must not recreate MutationObservers");
		assert.equal(counts.observerDisconnects(), 0, "composer switch must not disconnect MutationObservers");

		// A subsequent geometry shift affecting ONLY bottom (208 -> 248) updates on resize with a single render.
		composerB.getBoundingClientRect = () => rectOf(100, 560, 500, 630) as DOMRect;
		counts.resetRenders();
		await act(async () => {
			dom.window.dispatchEvent(new dom.window.Event("resize"));
		});
		await flushRaf();
		assert.equal(popover.style.bottom, "248px", "must update placement on resize when only bottom changes");
		assert.equal(counts.renders(), 1, "must re-render once when bottom changes");

		// Changing state.anchor triggers synchronous re-placement without recreating observers.
		await renderPopover({ ...state, anchor: { kind: "element", element: composerA } }, () => composerB);
		assert.equal(counts.observerConstructs(), 2, "anchor change must not recreate MutationObservers");
		assert.equal(counts.observerDisconnects(), 0, "anchor change must not disconnect MutationObservers");
		assert.equal(popover.style.width, "416px", "element anchor must apply rect placement synchronously");
	}));
});

describe("SideThreadPopover pointer capture and drag/resize cleanup", () => {
	it("removes drag listeners on lostpointercapture so subsequent pointermoves cannot move the popover", async () => withPopoverDom(async ({ dom }) => {
		const popover = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		const header = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-header"]')!;
		const listeners = trackPointerListeners(header);

		await act(async () => {
			header.dispatchEvent(pointerEvent(dom.window, "pointerdown", { isPrimary: true, button: 0, pointerId: 1, clientX: 150, clientY: 120 }));
			header.dispatchEvent(pointerEvent(dom.window, "pointermove", { isPrimary: true, pointerId: 1, clientX: 190, clientY: 160 }));
		});
		assert.equal(popover.style.left, "140px");
		assert.equal(popover.style.top, "140px");
		assert.ok(listeners.activeCount() > 0, "drag listeners should be attached during active drag");

		await act(async () => {
			header.dispatchEvent(pointerEvent(dom.window, "lostpointercapture", { pointerId: 1 }));
		});
		assert.equal(listeners.activeCount(), 0, "lostpointercapture must remove all drag listeners");

		await act(async () => {
			header.dispatchEvent(pointerEvent(dom.window, "pointermove", { isPrimary: true, pointerId: 1, clientX: 300, clientY: 300 }));
		});
		assert.equal(popover.style.left, "140px", "pointermove after lostpointercapture must not move popover");
		assert.equal(popover.style.top, "140px", "pointermove after lostpointercapture must not move popover");
	}));

	it("cleans up resize listeners and releases pointer capture on unmount mid-drag", async () => withPopoverDom(async ({ dom, unmountPopover, counts }) => {
		const handle = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-resize-se"]')!;
		const listeners = trackPointerListeners(handle);

		await act(async () => {
			handle.dispatchEvent(pointerEvent(dom.window, "pointerdown", { isPrimary: true, button: 0, pointerId: 7, clientX: 500, clientY: 340 }));
		});
		assert.deepEqual(counts.capturedCalls, [7]);
		assert.ok(listeners.activeCount() > 0, "resize listeners should be attached mid-drag");

		await unmountPopover();
		assert.equal(listeners.activeCount(), 0, "unmount mid-drag must remove all drag/resize listeners");
		assert.deepEqual(counts.releasedCalls, [7], "unmount mid-drag must release active pointer capture");
	}));

	it("ignores non-primary pointers and mismatched pointerId events during drag", async () => withPopoverDom(async ({ dom, counts }) => {
		const popover = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		const header = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-header"]')!;
		const resizeHandle = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-resize-e"]')!;
		const headerListeners = trackPointerListeners(header);
		const resizeListeners = trackPointerListeners(resizeHandle);

		// Non-primary pointerdown must be ignored on both header and resize handles.
		await act(async () => {
			header.dispatchEvent(pointerEvent(dom.window, "pointerdown", { isPrimary: false, button: 0, pointerId: 2, clientX: 150, clientY: 120 }));
			resizeHandle.dispatchEvent(pointerEvent(dom.window, "pointerdown", { isPrimary: false, button: 0, pointerId: 3, clientX: 500, clientY: 200 }));
		});
		assert.deepEqual(counts.capturedCalls, [], "non-primary pointer must not capture");
		assert.equal(headerListeners.activeCount(), 0, "non-primary header pointer must not attach listeners");
		assert.equal(resizeListeners.activeCount(), 0, "non-primary resize pointer must not attach listeners");
		assert.equal(popover.style.bottom, "158px", "non-primary pointer must keep anchored placement");

		// Start a primary drag with pointerId 1, then send mismatched pointerId 2 events.
		await act(async () => {
			header.dispatchEvent(pointerEvent(dom.window, "pointerdown", { isPrimary: true, button: 0, pointerId: 1, clientX: 150, clientY: 120 }));
			header.dispatchEvent(pointerEvent(dom.window, "pointermove", { isPrimary: false, pointerId: 2, clientX: 350, clientY: 320 }));
			header.dispatchEvent(pointerEvent(dom.window, "pointerup", { isPrimary: false, pointerId: 2, clientX: 350, clientY: 320 }));
			header.dispatchEvent(pointerEvent(dom.window, "pointercancel", { isPrimary: false, pointerId: 2 }));
			header.dispatchEvent(pointerEvent(dom.window, "lostpointercapture", { pointerId: 2 }));
		});
		assert.equal(popover.style.left, "100px", "mismatched pointerId move must be ignored");
		assert.equal(popover.style.top, "100px", "mismatched pointerId move must be ignored");
		assert.ok(headerListeners.activeCount() > 0, "mismatched pointerId end events must not cancel active drag");

		// Tracked pointerId 1 still moves cleanly.
		await act(async () => {
			header.dispatchEvent(pointerEvent(dom.window, "pointermove", { isPrimary: true, pointerId: 1, clientX: 180, clientY: 150 }));
		});
		assert.equal(popover.style.left, "130px");
		assert.equal(popover.style.top, "130px");

		// Re-entry with a new primary pointer cleans up the prior drag before tracking the new handle.
		await act(async () => {
			resizeHandle.dispatchEvent(pointerEvent(dom.window, "pointerdown", { isPrimary: true, button: 0, pointerId: 9, clientX: 500, clientY: 200 }));
		});
		assert.equal(headerListeners.activeCount(), 0, "re-entry must remove prior drag listeners");
		assert.ok(counts.releasedCalls.includes(1), "re-entry must release prior pointer capture");
		assert.ok(resizeListeners.activeCount() > 0, "re-entry must attach listeners on the new handle");

		await act(async () => {
			resizeHandle.dispatchEvent(pointerEvent(dom.window, "pointerup", { isPrimary: true, pointerId: 9, clientX: 520, clientY: 200 }));
		});
		assert.equal(resizeListeners.activeCount(), 0, "tracked pointerup must clean up listeners");
	}));

	it("ends active drag and releases pointer capture on window blur while keeping data-lh-floating-window", async () => withPopoverDom(async ({ dom, counts }) => {
		const popover = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-popover"]')!;
		const header = dom.document.querySelector<HTMLElement>('[data-testid="side-thread-header"]')!;
		const listeners = trackPointerListeners(header);

		assert.equal(popover.getAttribute("data-lh-floating-window"), "", "floating window marker must be preserved");
		await act(async () => {
			header.dispatchEvent(pointerEvent(dom.window, "pointerdown", { isPrimary: true, button: 0, pointerId: 4, clientX: 150, clientY: 120 }));
			header.dispatchEvent(pointerEvent(dom.window, "pointermove", { isPrimary: true, pointerId: 4, clientX: 180, clientY: 150 }));
		});
		assert.deepEqual(counts.capturedCalls, [4]);
		assert.equal(popover.style.left, "130px");

		await act(async () => {
			dom.window.dispatchEvent(new dom.window.Event("blur"));
		});
		assert.equal(listeners.activeCount(), 0, "window blur must remove drag listeners");
		assert.deepEqual(counts.releasedCalls, [4], "window blur must release pointer capture");

		await act(async () => {
			header.dispatchEvent(pointerEvent(dom.window, "pointermove", { isPrimary: true, pointerId: 4, clientX: 300, clientY: 300 }));
		});
		assert.equal(popover.style.left, "130px", "pointermove after window blur must not move popover");
	}));
});
