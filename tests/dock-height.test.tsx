import React, { act, useLayoutEffect, useRef, useState } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
// Linkedom omits compatMode; browser-loaded KaTeX expects standards mode.
Object.defineProperty(dom.document, "compatMode", { value: "CSS1Compat" });
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});
const observers: TestObserver[] = [];
class TestObserver {
	elements = new Set<Element>();
	disconnected = false;
	constructor(readonly callback: () => void) { observers.push(this); }
	observe(el: Element) { this.elements.add(el); }
	disconnect() { this.disconnected = true; this.elements.clear(); }
}
Object.assign(globalThis, {
	ResizeObserver: TestObserver,
	getComputedStyle: (el: HTMLElement) => ({
		borderTopWidth: el.dataset.part === "shell" ? "1px" : "0px",
		borderBottomWidth: el.dataset.part === "shell" ? "1px" : "0px",
		paddingTop: el.hasAttribute("data-dock-scroll-area") ? "12px" : "0px",
		paddingBottom: "0px",
		overflowY: el.style.overflowY || (el.classList.contains("overflow-y-auto") ? "auto" : "visible"),
	}),
});
// Install browser globals before importing any UI: the shared Markdown/plugin
// renderer graph can transitively import chat.tsx and dock-height.ts. A static
// dock import would select the hook's SSR effect before this setup ever runs.
const { QuestionDock } = await import("../components/question-dock.tsx");
const { PracticeDock } = await import("../components/practice-dock.tsx");
const { dockHeightBudget, minContentHeight, regionChrome, syncDockHeight, useDockHeight, forwardDockWheel } = await import("../components/dock-height.ts");

const normal = {
	columnHeight: 700, outsideHeight: 60, beforeShellHeight: 0,
	shellBorderHeight: 2, contentHeight: 800, questionHeight: 600,
	questionPaddingHeight: 12,
};

describe("dockHeightBudget — whole dock, not just its question", () => {
	it("subtracts answer controls, toolbar, borders and breathing gap", () => {
		assert.deepEqual(dockHeightBudget(normal), {
			viewportMaxHeight: 608, shellMaxHeight: 608, questionMaxHeight: 406, scrollWholeContent: false,
		});
	});
	it("accounts for growing answer fields and the separate reading draft", () => {
		const result = dockHeightBudget({ ...normal, beforeShellHeight: 170, contentHeight: 880 });
		assert.equal(result.questionMaxHeight, 156);
		assert.equal(result.shellMaxHeight, 438);
	});
	it("preserves a computed zero and deliberately selects whole-content scrolling", () => {
		const result = dockHeightBudget({ ...normal, columnHeight: 292 });
		assert.equal(result.questionMaxHeight, 0);
		assert.equal(result.scrollWholeContent, true);
	});
	it("switches before padding would leave a zero-sized content viewport (no line minimum given)", () => {
		assert.equal(dockHeightBudget({ ...normal, columnHeight: 306 }).scrollWholeContent, true);
		assert.equal(dockHeightBudget({ ...normal, columnHeight: 307 }).scrollWholeContent, false);
	});
	it("two columns: the region's chrome is the costliest column's padding and pinned rows, not the row's zero padding", () => {
		// The review's case: a positive budget that only fits the answer
		// column's padding left it 0px of options, yet passed the check.
		const region = document.createElement("div");
		region.setAttribute("data-dock-height-region", "");
		const left = document.createElement("div");
		left.setAttribute("data-dock-scroll-area", "");
		const frame = document.createElement("div");
		const scroller = document.createElement("div");
		scroller.setAttribute("data-dock-scroll-area", "");
		const pinned = document.createElement("div");
		Object.defineProperty(pinned, "getBoundingClientRect", { value: () => ({ height: 37.5 }) });
		frame.append(scroller, pinned);
		region.append(left, frame);
		assert.equal(regionChrome(region), 12 + 37.5, "answer column: scroller padding + the pinned row");
		pinned.remove();
		assert.equal(regionChrome(region), 12);
		// Stacked: the single scroll area's own padding, as before.
		assert.equal(regionChrome(left), 12);
		// A positive cap that cannot hold the chrome scrolls the whole content.
		assert.equal(dockHeightBudget({ ...normal, columnHeight: 306 + 37.5, questionPaddingHeight: 12 + 37.5 }).scrollWholeContent, true);
		assert.equal(dockHeightBudget({ ...normal, columnHeight: 307 + 37.5, questionPaddingHeight: 12 + 37.5 }).scrollWholeContent, false);
	});
	it("a clipped scroll area must keep about three lines, or the whole content scrolls", () => {
		// normal: question 600 tall, chrome 12; three 24px lines = 72.
		const min = { ...normal, questionMinContentHeight: 72 };
		// The cap is columnHeight - 294 here; 307 → 13: far below three lines.
		assert.equal(dockHeightBudget({ ...min, columnHeight: 307 }).scrollWholeContent, true);
		// Cap 12 + 72 = 84 exactly is enough; one pixel less is not.
		assert.equal(dockHeightBudget({ ...min, columnHeight: 294 + 84 }).questionMaxHeight, 84);
		assert.equal(dockHeightBudget({ ...min, columnHeight: 294 + 84 }).scrollWholeContent, false);
		assert.equal(dockHeightBudget({ ...min, columnHeight: 293 + 84 }).scrollWholeContent, true);
		// A question that fits under its cap is never affected: a short one
		// (60px, under three lines of content) keeps its normal layout.
		const short = { ...min, questionHeight: 60, contentHeight: 260 };
		assert.equal(dockHeightBudget({ ...short, columnHeight: 400 }).questionMaxHeight! >= 60, true);
		assert.equal(dockHeightBudget({ ...short, columnHeight: 400 }).scrollWholeContent, false);
		// Measured while already capped: the hidden overflow still counts.
		// (Cap 90 for a region currently drawn 90 tall; five lines = 120.)
		const capped = { ...min, questionMinContentHeight: 120, questionHeight: 90, contentHeight: 290, columnHeight: 384 };
		assert.equal(dockHeightBudget(capped).questionMaxHeight, 90);
		assert.equal(dockHeightBudget(capped).scrollWholeContent, false, "looks unclipped without it");
		assert.equal(dockHeightBudget({ ...capped, questionNaturalHeight: 600 }).scrollWholeContent, true);
	});
	it("three lines are measured from the region's reading text", () => {
		const region = document.createElement("div");
		const prose = document.createElement("div");
		prose.className = "lh-prose";
		region.append(prose);
		const saved = globalThis.getComputedStyle;
		globalThis.getComputedStyle = ((el: Element) => ({ lineHeight: el === prose ? "24px" : "normal", fontSize: "16px" })) as typeof getComputedStyle;
		try {
			assert.equal(minContentHeight(region), 72);
			prose.remove();
			assert.equal(minContentHeight(region), 72, "line-height normal: 1.5 × the font size");
		} finally { globalThis.getComputedStyle = saved; }
	});
	it("never creates negative caps, even if the toolbar exceeds the column", () => {
		const result = dockHeightBudget({ ...normal, columnHeight: 20 });
		assert.equal(result.viewportMaxHeight, 0);
		assert.equal(result.shellMaxHeight, 0);
		assert.equal(result.questionMaxHeight, 0);
		assert.equal(result.scrollWholeContent, true);
	});
	it("collapsed bars use their visible height, and a tall reading draft can still scroll", () => {
		assert.equal(dockHeightBudget({ ...normal, questionHeight: null, contentHeight: 42 }).scrollWholeContent, false);
		assert.equal(dockHeightBudget({ ...normal, questionHeight: null, contentHeight: 42, beforeShellHeight: 650 }).scrollWholeContent, true);
	});
});

// These mocked dimensions test the DOM/lifecycle seam, not real CSS layout.
// Live-browser checks separately exercise actual field sizing and WAAPI.
const sizes: Record<string, number> = {};
let animating = false;
dom.window.HTMLElement.prototype.getAnimations = () => animating ? [{} as Animation] : [];
const resetSizes = () => Object.assign(sizes, { column: 700, block: 862, viewport: 802, body: 802, shell: 802, status: 0, content: 800, question: 600 });
const originalRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
	const part = this.hasAttribute("data-dock-scroll-area") ? "question" : this.dataset.part;
	if (part && part in sizes) return { height: sizes[part]!, width: 700, x: 0, y: 0, top: 0, left: 0, bottom: sizes[part]!, right: 700, toJSON() {} };
	return originalRect.call(this);
};
Object.defineProperty(dom.window.HTMLElement.prototype, "clientHeight", { configurable: true, get() { return this.dataset.part === "column" ? sizes.column : Number(this.dataset.clientHeight ?? 0); } });
Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.dataset.part === "column" ? 680 : 700; } });
Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return 700; } });
Object.defineProperty(dom.window.HTMLElement.prototype, "scrollHeight", { configurable: true, get() { return Number(this.dataset.scrollHeight ?? 0); } });

const ignoreHeight = () => {};
function Fixture({ expanded = true, practice = false, enabled = true, inspected, onHeight = ignoreHeight, onLayout }: {
	expanded?: boolean; practice?: boolean; enabled?: boolean; inspected?: (block: HTMLDivElement) => void;
	onHeight?: (height: number) => void;
	onLayout?: () => void;
}) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const blockRef = useRef<HTMLDivElement>(null);
	const viewportRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const shellRef = useRef<HTMLDivElement>(null);
	const statusRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const [inset, setInset] = useState(0);
	useDockHeight({ scrollRef, blockRef, viewportRef, bodyRef, shellRef, statusRef, contentRef,
		expanded, enabled, mode: practice ? "practice:p1" : "question:q1", onScrollbarInset: setInset, onHeight, onLayout });
	// Like DockOverlay's later morph/reserve layout effect: constraints must
	// already be applied in this same commit, not an after-paint correction.
	useLayoutEffect(() => { if (blockRef.current) inspected?.(blockRef.current); });
	return <><div ref={scrollRef} data-part="column" /><div ref={blockRef} data-part="block" data-inset={inset}>
		<div ref={viewportRef} data-part="viewport"><div ref={bodyRef} data-part="body">
			<div ref={shellRef} data-part="shell">{practice && <div ref={statusRef} data-part="status" />}<div ref={contentRef} data-part="content" key={practice ? "practice" : "question"}>
				{practice ? <PracticeDock problemCallId="p1" input={{ statement: "Long practice problem" }} expanded={expanded} onExpand={() => {}} onSubmit={() => {}} />
					: <QuestionDock toolName="probe" toolCallId="q1" input={{ question: "Long teaching question", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "A is correct." }} expanded={expanded} dictationClaim={false} onExpand={() => {}} onSubmit={() => {}} />}
			</div></div>
		</div></div><div data-testid="toolbar" />
	</div></>;
}

async function withFixture(run: (host: HTMLElement, render: (props?: React.ComponentProps<typeof Fixture>) => Promise<void>) => Promise<void>) {
	resetSizes();
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const render = async (props = {}) => { await act(async () => root.render(<Fixture {...props} />)); };
	try { await run(host, render); }
	finally { await act(async () => root.unmount()); host.remove(); }
}
const part = (host: HTMLElement, name: string) => host.querySelector<HTMLElement>(`[data-part="${name}"]`)!;

describe("measured question/practice DOM and observer lifecycle", () => {
	it("applies constraints before the morph layout effect and handles classic scrollbar insets", async () => {
		await withFixture(async (host, render) => {
			await render({ inspected: block => assert.equal(block.style.getPropertyValue("--dock-max-h"), "406px") });
			assert.equal(part(host, "block").dataset.inset, "10");
			assert.equal(part(host, "viewport").style.overflowY, "visible");
			assert.ok(!part(host, "viewport").contains(host.querySelector('[data-testid="toolbar"]')));
		});
	});
	it("excludes the animated/clamped shell height rather than treating it as answer chrome", async () => {
		await withFixture(async (host, render) => {
			await render();
			Object.assign(sizes, { block: 160, viewport: 100, body: 100, shell: 100 });
			await act(async () => observers.at(-1)!.callback());
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "406px");
		});
	});
	it("ignores the still-mounted hidden teaching form and sizes it synchronously on reveal", async () => {
		await withFixture(async (host, render) => {
			Object.assign(sizes, { block: 104, viewport: 44, body: 44, shell: 44, content: 42, question: 2000 });
			await render({ expanded: false });
			assert.ok(host.querySelector('[data-dock-scroll-area]'), "teaching form remains mounted");
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h") || "", "");
			assert.equal(part(host, "viewport").style.overflowY, "visible");
			resetSizes();
			await render({ expanded: true, inspected: block => assert.equal(block.style.getPropertyValue("--dock-max-h"), "406px") });
		});
	});
	it("reconnects to practice's newly mounted question after collapsing and revealing", async () => {
		await withFixture(async (host, render) => {
			Object.assign(sizes, { block: 104, viewport: 44, body: 44, shell: 44, content: 42 });
			await render({ practice: true, expanded: false });
			const collapsedObserver = observers.at(-1)!;
			assert.equal(host.querySelector('[data-dock-scroll-area]'), null);
			resetSizes();
			await render({ practice: true, expanded: true });
			assert.equal(collapsedObserver.disconnected, true);
			assert.ok(observers.at(-1)!.elements.has(host.querySelector('[data-dock-scroll-area]')!));
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "406px");
		});
	});
	it("re-budgets overflowing Practice thinking before choosing which region scrolls", async () => {
		const oldStyle = globalThis.getComputedStyle;
		globalThis.getComputedStyle = el => ({ ...oldStyle(el), lineHeight: "24px", marginBottom: el.hasAttribute("data-dock-problem-label") ? "4px" : "0px" });
		try {
			await withFixture(async (host, render) => {
				await render({ practice: true });
				const block = part(host, "block");
				const viewport = part(host, "viewport");
				const content = part(host, "content");
				const thinking = host.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [role="textbox"]')!;
				const label = host.querySelector<HTMLElement>("[data-dock-problem-label]")!;
				Object.defineProperty(label, "getBoundingClientRect", { value: () => ({ height: 16 }) });
				const readableProblemHeight = 12 + 16 + 4 + 3 * 24; // padding, label, its margin, reading lines
				// Simulate the height of a long draft under the current CSS max
				// and 64px min. Keep dimensions live when the observer writes a cap.
				const thinkingHeight = () => Math.max(64, Number.parseFloat(block.style.getPropertyValue("--dock-thinking-max-h")) || 0);
				let chrome = 120;
				Object.defineProperty(thinking, "getBoundingClientRect", { value: () => ({ height: thinkingHeight() }) });
				Object.defineProperty(content, "getBoundingClientRect", { value: () => ({ height: sizes.question! + chrome + thinkingHeight() }) });
				const measureAt = async (column: number) => {
					sizes.column = column;
					await act(async () => observers.at(-1)!.callback());
				};

				await measureAt(960);
				assert.ok(thinkingHeight() > 256, "a tall window lets the long answer grow past the old cap");
				assert.equal(viewport.style.overflowY, "visible");

				await measureAt(510);
				assert.equal(viewport.style.overflowY, "visible", "shrinking the column must not leave the whole dock scrolling on a stale field height");
				assert.ok(thinkingHeight() < 256);
				assert.ok(Number.parseFloat(block.style.getPropertyValue("--dock-max-h")) >= readableProblemHeight, "the label and its margin do not consume a reading line");

				const beforeChrome = thinkingHeight();
				chrome += 40; // e.g. a pasted image preview above the editor
				await measureAt(510);
				assert.ok(thinkingHeight() < beforeChrome);
				assert.equal(viewport.style.overflowY, "visible");

				const beforeNotice = thinkingHeight();
				assert.ok(observers.at(-1)!.elements.has(part(host, "status")), "notice height is observed independently of the clamped shell");
				sizes.status = 40; // a preparation notice outside the keyed content
				await measureAt(510);
				assert.equal(thinkingHeight(), beforeNotice - 40, "the notice takes space from the draft, not the Submit row");
				assert.equal(viewport.style.overflowY, "visible");
				assert.ok(Number.parseFloat(block.style.getPropertyValue("--dock-max-h")) >= readableProblemHeight);

				sizes.status = 0;
				await measureAt(510);
				assert.equal(thinkingHeight(), beforeNotice, "clearing the notice returns its space to the draft");
				// 92 outside + 162 fixed + 64 minimum input + 104 readable problem.
				await measureAt(422);
				assert.equal(thinkingHeight(), 64);
				assert.equal(viewport.style.overflowY, "visible");
				assert.equal(block.style.getPropertyValue("--dock-max-h"), `${readableProblemHeight}px`);
				await measureAt(421);
				assert.equal(viewport.style.overflowY, "auto", "scroll the whole dock when the visible label would cut into the reserved prose");
				assert.equal(block.style.getPropertyValue("--dock-max-h"), "none");
			});
		} finally { globalThis.getComputedStyle = oldStyle; }
	});
	it("keeps a visible Practice caret in its own scrollport when the cap shrinks", async () => {
		await withFixture(async (host, render) => {
			await render({ practice: true });
			const block = part(host, "block");
			const viewport = part(host, "viewport");
			const field = host.querySelector<HTMLElement>("[data-dock-thinking-height]")!;
			const clientHeight = () => Number.parseFloat(block.style.getPropertyValue("--dock-thinking-max-h"));
			Object.defineProperties(field, {
				clientTop: { value: 0 },
				clientHeight: { get: clientHeight },
				getBoundingClientRect: { value: () => ({ top: 100, height: clientHeight() }) },
			});
			Object.defineProperty(part(host, "content"), "getBoundingClientRect", { value: () => ({ height: sizes.question! + 120 + clientHeight() }) });
			const caret = { startContainer: field, getBoundingClientRect: () => ({ top: 620 - field.scrollTop, bottom: 640 - field.scrollTop, height: 20 }) };
			const selection = { rangeCount: 1, isCollapsed: true, getRangeAt: () => caret };
			const descriptors = Object.getOwnPropertyDescriptors(document);
			let active: Element = field;
			Object.defineProperties(document, {
				activeElement: { configurable: true, get: () => active },
				getSelection: { configurable: true, value: () => selection },
			});
			const measureAt = async (column: number) => {
				sizes.column = column;
				await act(async () => observers.at(-1)!.callback());
			};
			try {
				viewport.scrollTop = 37;
				for (const [focused, initial, shouldReveal] of [[true, 200, true], [true, 0, false], [false, 200, false]] as const) {
					active = focused ? field : document.body;
					field.scrollTop = initial;
					await measureAt(960);
					assert.equal(field.scrollTop, initial, "growing does not scroll the draft");
					await measureAt(510);
					assert.equal(field.scrollTop, shouldReveal ? 540 - clientHeight() : initial);
					assert.equal(viewport.scrollTop, 37, "leave the outer dock scroll alone");
					assert.equal(document.activeElement, active);
					assert.equal(document.getSelection(), selection);
				}
			} finally {
				for (const key of ["activeElement", "getSelection"] as const) {
					const original = descriptors[key];
					if (original) Object.defineProperty(document, key, original);
					else Reflect.deleteProperty(document, key);
				}
			}
		});
	});
	it("intentionally uncaps the question for a short window, then restores the measured cap on growth", async () => {
		await withFixture(async (host, render) => {
			sizes.column = 292;
			await render();
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "none");
			assert.equal(part(host, "viewport").style.overflowY, "auto");
			assert.equal(part(host, "viewport").style.maxHeight, "200px");
			assert.equal(part(host, "shell").style.maxHeight, "none");
			sizes.column = 700;
			await act(async () => observers.at(-1)!.callback());
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "406px");
			assert.equal(part(host, "viewport").style.overflowY, "visible");
		});
	});
	it("removes constraints in composer mode and disconnects observers on unmount", async () => {
		let last: TestObserver;
		await withFixture(async (host, render) => {
			await render();
			await render({ enabled: false });
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h") || "", "");
			assert.equal(part(host, "shell").style.maxHeight || "", "");
			last = observers.at(-1)!;
		});
		assert.equal(last!.disconnected, true);
	});
	it("reports child-only resize heights to the reserve, but never mid-morph values", async () => {
		await withFixture(async (_host, render) => {
			const heights: number[] = [];
			await render({ onHeight: h => heights.push(h) });
			assert.equal(heights.at(-1), 862);
			animating = true;
			try {
				sizes.block = 900;
				await act(async () => observers.at(-1)!.callback());
				assert.equal(heights.at(-1), 862, "animated block height was not reserved");
			} finally { animating = false; }
			await act(async () => observers.at(-1)!.callback());
			assert.equal(heights.at(-1), 900, "settled child resize reaches the reserve without a parent render");
		});
	});
	it("reconnects to a new keyed mode even when expansion is unchanged", async () => {
		await withFixture(async (host, render) => {
			await render();
			const previous = observers.at(-1)!;
			const oldContent = part(host, "content");
			await render({ practice: true });
			assert.equal(previous.disconnected, true);
			assert.notEqual(part(host, "content"), oldContent);
			assert.ok(observers.at(-1)!.elements.has(part(host, "content")));
		});
	});
	it("notifies the morph after constraints for child-only growth, even during a height animation", async () => {
		await withFixture(async (host, render) => {
			const measuredCaps: string[] = [];
			const reserves: number[] = [];
			await render({ onLayout: () => measuredCaps.push(part(host, "shell").style.maxHeight), onHeight: h => reserves.push(h) });
			const before = measuredCaps.length;
			const previousReserve = reserves.at(-1);
			animating = true;
			try {
				// Late editor/preparation DOM changes: no Fixture/parent render.
				sizes.content = sizes.content! + 150;
				sizes.column = 500;
				await act(async () => observers.at(-1)!.callback());
				assert.equal(measuredCaps.length, before + 1);
				assert.equal(measuredCaps.at(-1), "408px", "constraints precede the opening retarget notification");
				assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "56px");
				assert.equal(reserves.at(-1), previousReserve, "mid-morph reserve remains suppressed");
			} finally { animating = false; }
		});
	});
	it("ignores queued callbacks from replaced observers and after unmount", async () => {
		let old: TestObserver;
		let current: TestObserver;
		let count = 0;
		await withFixture(async (_host, render) => {
			const onLayout = () => { count++; };
			await render({ onLayout });
			old = observers.at(-1)!;
			await render({ practice: true, onLayout });
			current = observers.at(-1)!;
			const before = count;
			await act(async () => old.callback());
			assert.equal(count, before);
			await act(async () => current.callback());
			assert.equal(count, before + 1);
		});
		const before = count;
		await act(async () => current!.callback());
		assert.equal(count, before);
	});
	it("disconnects on Activity hide, retains the DOM, and reconnects on show", async () => {
		resetSizes();
		const host = document.createElement("div"); document.body.append(host);
		const root = createRoot(host);
		let count = 0;
		const onLayout = () => { count++; };
		const render = async (hidden: boolean) => {
			await act(async () => root.render(<React.Activity mode={hidden ? "hidden" : "visible"}><Fixture onLayout={onLayout} /></React.Activity>));
		};
		try {
			await render(false);
			const content = part(host, "content");
			const old = observers.at(-1)!;
			await render(true);
			assert.equal(old.disconnected, true);
			assert.equal(part(host, "content"), content);
			const before = count;
			await act(async () => old.callback());
			assert.equal(count, before);
			await render(false);
			assert.notEqual(observers.at(-1), old);
			assert.equal(part(host, "content"), content);
			assert.ok(count > before);
		} finally { await act(async () => root.unmount()); host.remove(); }
	});
	it("keeps the DOM synchronizer deterministic when observed again with the same dimensions", async () => {
		await withFixture(async (host, render) => {
			await render();
			const elements = { column: part(host, "column"), block: part(host, "block"), viewport: part(host, "viewport"),
				body: part(host, "body"), shell: part(host, "shell"), status: host.querySelector<HTMLElement>('[data-part="status"]'), content: part(host, "content") };
			assert.deepEqual(syncDockHeight(elements, true), syncDockHeight(elements, true));
		});
	});
});

describe("wheel routing — question, short-window content, then transcript", () => {
	it("keeps native wheel input in the question and then the whole-content viewport", () => {
		const root = document.createElement("div");
		root.innerHTML = '<div data-viewport style="overflow-y:auto"><div data-question style="overflow-y:auto"><span>text</span></div></div>';
		const viewport = root.firstElementChild as HTMLElement;
		const question = viewport.firstElementChild as HTMLElement;
		const transcript = document.createElement("div"); transcript.scrollTop = 100;
		for (const el of [viewport, question]) { el.dataset.scrollHeight = "400"; el.dataset.clientHeight = "100"; el.scrollTop = 50; }
		const wheel = (deltaY: number, deltaMode = 0) => {
			let prevented = false;
			forwardDockWheel({ target: question.firstElementChild, deltaY, deltaMode, preventDefault() { prevented = true; } } as unknown as WheelEvent, root, transcript);
			return prevented;
		};
		assert.equal(wheel(-20), false, "question can scroll up");
		question.scrollTop = 0;
		assert.equal(wheel(-20), false, "whole content can scroll up when question is at its edge");
		viewport.scrollTop = 0;
		assert.equal(wheel(-20), true);
		assert.equal(transcript.scrollTop, 80);
		question.scrollTop = viewport.scrollTop = 300;
		assert.equal(wheel(1, 1), true);
		assert.equal(transcript.scrollTop, 96, "line-mode wheel is normalized");
		viewport.style.overflowY = "visible"; viewport.scrollTop = 50;
		assert.equal(wheel(-20), false, "question still consumes upward movement");
		question.style.overflowY = "hidden";
		assert.equal(wheel(-20), true, "hidden and visible boxes are not scroll containers");
		assert.equal(wheel(0), false);
	});
});
