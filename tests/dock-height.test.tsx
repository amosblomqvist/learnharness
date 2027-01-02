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
	window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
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
		visibility: el.style.visibility || "visible",
		overflowY: el.style.overflowY || (el.classList.contains("overflow-y-auto") ? "auto" : "visible"),
	}),
});
// Install browser globals before importing any UI: the shared Markdown/plugin
// renderer graph can transitively import chat.tsx and dock-height.ts. A static
// dock import would select the hook's SSR effect before this setup ever runs.
const { QuestionDock } = await import("../components/question-dock.tsx");
const { PracticeDock } = await import("../components/practice-dock.tsx");
const { dockHeightBudget, minContentHeight, regionChrome, syncDockHeight, useDockHeight, hasDockScrollbar, forwardDockWheel, isDockScrollKey, dockTouchGesture } = await import("../components/dock-height.ts");

const normal = {
	columnHeight: 900, outsideHeight: 60, beforeShellHeight: 0,
	shellBorderHeight: 2, contentHeight: 800, questionHeight: 600,
	questionPaddingHeight: 12,
};

// The fixture has 306px of non-question chrome: fade (44), toolbar (60),
// borders (2), and answer controls (200). Choose the column at a boundary.
const columnForQuestion = (question: number) => Math.ceil((306 + question) * 6 / 5);

describe("dockHeightBudget — whole dock, not just its question", () => {
	it("fits the fade, controls, toolbar and borders in five sixths of the chat column", () => {
		assert.deepEqual(dockHeightBudget(normal), {
			available: 706, fade: 44, viewportMaxHeight: 646, shellMaxHeight: 646, questionMaxHeight: 444, scrollWholeContent: false, scrollWholeDock: false,
		});
	});
	it("accounts for growing answer fields and the separate reading draft", () => {
		const result = dockHeightBudget({ ...normal, beforeShellHeight: 170, contentHeight: 880 });
		assert.equal(result.questionMaxHeight, 194);
		assert.equal(result.shellMaxHeight, 476);
	});
	it("preserves a computed zero and deliberately selects whole-content scrolling", () => {
		const result = dockHeightBudget({ ...normal, columnHeight: columnForQuestion(0) });
		assert.equal(result.questionMaxHeight, 0);
		assert.equal(result.scrollWholeContent, true);
	});
	it("switches before padding would leave a zero-sized content viewport (no line minimum given)", () => {
		assert.equal(dockHeightBudget({ ...normal, columnHeight: columnForQuestion(12) }).scrollWholeContent, true);
		assert.equal(dockHeightBudget({ ...normal, columnHeight: columnForQuestion(13) }).scrollWholeContent, false);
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
		assert.equal(dockHeightBudget({ ...normal, columnHeight: columnForQuestion(49), questionPaddingHeight: 12 + 37.5 }).scrollWholeContent, true);
		assert.equal(dockHeightBudget({ ...normal, columnHeight: columnForQuestion(50), questionPaddingHeight: 12 + 37.5 }).scrollWholeContent, false);
	});
	it("a clipped scroll area must keep about three lines, or the whole content scrolls", () => {
		// normal: question 600 tall, chrome 12; three 24px lines = 72.
		const min = { ...normal, questionMinContentHeight: 72 };
		// A 13px cap is far below three lines.
		assert.equal(dockHeightBudget({ ...min, columnHeight: columnForQuestion(13) }).scrollWholeContent, true);
		// Cap 12 + 72 = 84 exactly is enough; one pixel less is not.
		assert.equal(dockHeightBudget({ ...min, columnHeight: columnForQuestion(84) }).questionMaxHeight, 84);
		assert.equal(dockHeightBudget({ ...min, columnHeight: columnForQuestion(84) }).scrollWholeContent, false);
		assert.equal(dockHeightBudget({ ...min, columnHeight: columnForQuestion(83) }).scrollWholeContent, true);
		// A question that fits under its cap is never affected: a short one
		// (60px, under three lines of content) keeps its normal layout.
		const short = { ...min, questionHeight: 60, contentHeight: 260 };
		assert.equal(dockHeightBudget({ ...short, columnHeight: columnForQuestion(60) }).questionMaxHeight! >= 60, true);
		assert.equal(dockHeightBudget({ ...short, columnHeight: columnForQuestion(60) }).scrollWholeContent, false);
		// Measured while already capped: the hidden overflow still counts.
		// (Cap 90 for a region currently drawn 90 tall; five lines = 120.)
		const capped = { ...min, questionMinContentHeight: 120, questionHeight: 90, contentHeight: 290, columnHeight: columnForQuestion(90) };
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
		assert.equal(result.scrollWholeDock, true);
		assert.equal(result.fade, 0, "extreme heights prioritize the controls");
	});
	it("collapsed bars use their visible height, and a tall reading draft can still scroll", () => {
		assert.equal(dockHeightBudget({ ...normal, questionHeight: null, contentHeight: 42 }).scrollWholeContent, false);
		assert.equal(dockHeightBudget({ ...normal, questionHeight: null, contentHeight: 42, beforeShellHeight: 800 }).scrollWholeContent, true);
	});
});

// These mocked dimensions test the DOM/lifecycle seam, not real CSS layout.
// Live-browser checks separately exercise actual field sizing and WAAPI.
const sizes: Record<string, number> = {};
let animating = false;
dom.window.HTMLElement.prototype.getAnimations = () => animating ? [{} as Animation] : [];
const resetSizes = () => Object.assign(sizes, { column: 900, block: 862, viewport: 802, body: 802, shell: 802, status: 0, content: 800, question: 600 });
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
function Fixture({ expanded = true, practice = false, composer = false, inspected, onHeight = ignoreHeight, onLayout }: {
	expanded?: boolean; practice?: boolean; composer?: boolean; inspected?: (block: HTMLDivElement) => void;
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
		expanded: expanded && !composer, mode: composer ? "chat" : practice ? "practice:p1" : "question:q1", onScrollbarInset: setInset, onHeight, onLayout });
	// Like DockOverlay's later morph/reserve layout effect: constraints must
	// already be applied in this same commit, not an after-paint correction.
	useLayoutEffect(() => { if (blockRef.current) inspected?.(blockRef.current); });
	return <><div ref={scrollRef} data-part="column" /><div ref={blockRef} data-part="block" data-inset={inset}>
		<div ref={viewportRef} data-part="viewport"><div ref={bodyRef} data-part="body">
			<div ref={shellRef} data-part="shell">{practice && <div ref={statusRef} data-part="status" />}<div ref={contentRef} data-part="content" key={composer ? "chat" : practice ? "practice" : "question"}>
				{composer ? <textarea aria-label="Message" /> : practice ? <PracticeDock problemCallId="p1" input={{ statement: "Long practice problem" }} expanded={expanded} onExpand={() => {}} onSubmit={() => {}} />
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
			await render({ inspected: block => assert.equal(block.style.getPropertyValue("--dock-max-h"), "444px") });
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
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "444px");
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
			await render({ expanded: true, inspected: block => assert.equal(block.style.getPropertyValue("--dock-max-h"), "444px") });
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
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "444px");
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

				await measureAt(627);
				assert.equal(viewport.style.overflowY, "visible", "shrinking the column must not leave the whole dock scrolling on a stale field height");
				assert.ok(thinkingHeight() < 256);
				assert.ok(Number.parseFloat(block.style.getPropertyValue("--dock-max-h")) >= readableProblemHeight, "the label and its margin do not consume a reading line");

				const beforeChrome = thinkingHeight();
				chrome += 40; // e.g. a pasted image preview above the editor
				await measureAt(627);
				assert.ok(thinkingHeight() < beforeChrome);
				assert.equal(viewport.style.overflowY, "visible");

				const beforeNotice = thinkingHeight();
				assert.ok(observers.at(-1)!.elements.has(part(host, "status")), "notice height is observed independently of the clamped shell");
				sizes.status = 40; // a preparation notice outside the keyed content
				await measureAt(627);
				assert.equal(thinkingHeight(), beforeNotice - 40, "the notice takes space from the draft, not the Submit row");
				assert.equal(viewport.style.overflowY, "visible");
				assert.ok(Number.parseFloat(block.style.getPropertyValue("--dock-max-h")) >= readableProblemHeight);

				sizes.status = 0;
				await measureAt(627);
				assert.equal(thinkingHeight(), beforeNotice, "clearing the notice returns its space to the draft");
				// At 521px the five-sixths budget leaves exactly 330px below the fade and toolbar:
				// 162 fixed + 64 minimum input + 104 readable problem.
				await measureAt(521);
				assert.equal(thinkingHeight(), 64);
				assert.equal(viewport.style.overflowY, "visible");
				assert.equal(block.style.getPropertyValue("--dock-max-h"), `${readableProblemHeight}px`);
				await measureAt(520);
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
					await measureAt(627);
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
			sizes.column = 365;
			await render();
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "none");
			assert.equal(part(host, "viewport").style.overflowY, "auto");
			assert.equal(part(host, "viewport").style.maxHeight, "200px");
			assert.equal(part(host, "viewport").style.overscrollBehaviorY, "contain");
			assert.equal(part(host, "block").hasAttribute("data-dock-contained-questions"), false);
			assert.equal(part(host, "shell").style.maxHeight, "none");
			sizes.column = 900;
			await act(async () => observers.at(-1)!.callback());
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h"), "444px");
			assert.equal(part(host, "viewport").style.overflowY, "visible");
			assert.equal(part(host, "block").hasAttribute("data-dock-contained-questions"), true);
		});
	});
	it("bounds a composer without a question region, while a short composer fits without scrolling", async () => {
		let last: TestObserver;
		await withFixture(async (host, render) => {
			await render();
			await render({ composer: true });
			assert.equal(part(host, "block").style.getPropertyValue("--dock-max-h") || "", "");
			assert.equal(part(host, "viewport").style.maxHeight, "646px");
			assert.equal(part(host, "viewport").getAttribute("tabindex"), "0");
			assert.equal(part(host, "viewport").style.overflowY, "auto");
			assert.equal(part(host, "shell").style.maxHeight, "none");
			sizes.content = 38;
			await act(async () => observers.at(-1)!.callback());
			assert.equal(part(host, "viewport").style.overflowY, "visible");
			last = observers.at(-1)!;
		});
		assert.equal(last!.disconnected, true);
	});
	it("scrolls the full dock when even the toolbar would displace its editor", async () => {
		await withFixture(async (host, render) => {
			sizes.column = 96;
			await render({ composer: true });
			const block = part(host, "block");
			assert.equal(block.style.maxHeight, "44px");
			assert.equal(block.style.overscrollBehaviorY, "contain");
			assert.equal(block.style.overflowY, "auto");
			assert.equal(block.getAttribute("tabindex"), "0", "the only scroller is keyboard accessible");
			assert.equal(part(host, "viewport").style.maxHeight, "none");
			assert.ok(block.contains(host.querySelector('[data-testid="toolbar"]')));
		});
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
				sizes.column = 615;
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

describe("intent to return to the dock", () => {
	it("does not claim key presses from native, editable or ARIA controls", () => {
		const host = document.createElement("div");
		host.innerHTML = '<div>Plain text</div><details><summary>Summary</summary></details><div contenteditable="">Editable</div><div contenteditable="plaintext-only">Plain editable</div><div role="slider" tabindex="0">Range</div><div role="tab" tabindex="0">Tab</div><div role="textbox" tabindex="0"><span>Text editor</span></div>';
		const key = (target: EventTarget | null, value = "ArrowDown", extra: Partial<KeyboardEvent> = {}) =>
			isDockScrollKey({ target, key: value, ...extra } as KeyboardEvent);
		for (const selector of ["summary", "[contenteditable='']", "[contenteditable='plaintext-only']", "[role=slider]", "[role=tab]", "[role=textbox] span"]) {
			assert.equal(key(host.querySelector(selector)), false, selector);
		}
		assert.equal(key(host.querySelector("summary"), " "), false);
		for (const value of ["ArrowDown", "PageDown", "End", " "]) assert.equal(key(host.firstElementChild, value), true);
		assert.equal(key(host.firstElementChild, "End", { defaultPrevented: true }), false);
		assert.equal(key(host.firstElementChild, "ArrowDown", { shiftKey: true }), false);
		for (const value of ["ArrowUp", "PageUp", "Home"]) {
			assert.equal(isDockScrollKey({ target: host.firstElementChild, key: value } as unknown as KeyboardEvent, "up"), true);
			assert.equal(isDockScrollKey({ target: host.querySelector("[role=slider]"), key: value } as unknown as KeyboardEvent, "up"), false);
		}
		assert.equal(isDockScrollKey({ target: host.firstElementChild, key: " ", shiftKey: true } as unknown as KeyboardEvent, "up"), true);
	});
	it("requires an ongoing single-finger vertical gesture, not a pinch or horizontal swipe", () => {
		const gesture = dockTouchGesture();
		const touch = (identifier: number, x: number, y: number) => ({ identifier, clientX: x, clientY: y });
		const event = (...touches: ReturnType<typeof touch>[]) => ({ touches, defaultPrevented: false }) as unknown as TouchEvent;
		gesture.start(event(touch(1, 100, 100)));
		assert.deepEqual(gesture.move(event(touch(1, 200, 80))), { deltaY: 0, vertical: false });
		gesture.start(event(touch(1, 100, 100)));
		assert.deepEqual(gesture.move(event(touch(1, 104, 85))), { deltaY: 15, vertical: true });
		gesture.start(event(touch(1, 100, 100), touch(2, 200, 200)));
		assert.equal(gesture.move(event(touch(2, 200, 80))), null);
		gesture.start(event(touch(1, 100, 100)));
		assert.equal(gesture.move(event(touch(2, 100, 50))), null);
		gesture.start(event(touch(1, 100, 100)));
		gesture.reset();
		assert.equal(gesture.move(event(touch(1, 100, 50))), null);
		gesture.start(event(touch(1, 100, 100)));
		assert.equal(gesture.move({ ...event(touch(1, 100, 50)), defaultPrevented: true }), null);
		assert.equal(gesture.move(event(touch(1, 100, 50))), null, "canceled plugin gesture is not revived");
		gesture.start(event(touch(1, 100, 100)));
		assert.deepEqual(gesture.move(event(touch(1, 101, 105))), { deltaY: -5, vertical: true });
		assert.deepEqual(gesture.move(event(touch(1, 102, 125))), { deltaY: -20, vertical: true });
		// Once acquired, the vertical axis survives stationary or equal-axis
		// jitter, and a genuine vertical reversal across the starting point.
		gesture.start(event(touch(1, 100, 200)));
		assert.deepEqual(gesture.move(event(touch(1, 100, 280))), { deltaY: -80, vertical: true });
		assert.deepEqual(gesture.move(event(touch(1, 101, 281))), { deltaY: 0, vertical: true });
		assert.deepEqual(gesture.move(event(touch(1, 101, 281))), { deltaY: 0, vertical: true });
		assert.deepEqual(gesture.move(event(touch(1, 101, 320))), { deltaY: -39, vertical: true });
		assert.deepEqual(gesture.move(event(touch(1, 101, 190))), { deltaY: 130, vertical: true });
		assert.equal(gesture.move(event(touch(1, 102, 125), touch(2, 200, 200))), null);
		assert.equal(gesture.move(event(touch(2, 200, 230))), null, "remaining finger cannot resume a pull");
	});
});

describe("wheel routing — question, short-window content, then transcript", () => {
	it("needs two folding gestures only while an actual dock surface overflows vertically", () => {
		const block = document.createElement("div");
		block.innerHTML = '<div data-dock-viewport><div data-dock-scroll-area></div><div data-dock-scroll-area></div></div>';
		const surfaces = [block, ...block.querySelectorAll<HTMLElement>("div")];
		for (const surface of surfaces) {
			surface.style.overflowY = "auto";
			surface.dataset.scrollHeight = surface.dataset.clientHeight = "100";
		}
		assert.equal(hasDockScrollbar(block), false, "CSS auto or a reserved gutter is not overflow");
		for (const surface of surfaces) {
			surface.dataset.scrollHeight = "101";
			Object.defineProperty(surface, "scrollTopMax", { configurable: true, value: 0 });
			assert.equal(hasDockScrollbar(block), false, "one rounded pixel need not be real");
			Object.defineProperty(surface, "scrollTopMax", { configurable: true, value: 1 });
			assert.equal(hasDockScrollbar(block), true, "one real pixel remains a scroll range");
			Reflect.deleteProperty(surface, "scrollTopMax");
			surface.dataset.scrollHeight = "180";
			assert.equal(hasDockScrollbar(block), true, "also recognize the outer block, viewport and second column");
			surface.style.visibility = "hidden";
			assert.equal(hasDockScrollbar(block), false, "an invisible panel can still have layout dimensions");
			surface.style.visibility = "visible";
			surface.style.overflowY = "hidden";
			assert.equal(hasDockScrollbar(block), false, "clipped is not scrollable");
			surface.style.overflowY = "auto";
			surface.dataset.clientHeight = "0";
			assert.equal(hasDockScrollbar(block), false, "a hidden surface has no scrollbar");
			surface.dataset.clientHeight = surface.dataset.scrollHeight = "180";
			assert.equal(hasDockScrollbar(block), false, "resize returns to single fold");
		}
		// CodeMirror and other plugin editors scroll a parent of the editable node.
		const editor = document.createElement("div");
		editor.innerHTML = '<div contenteditable="true"></div>';
		editor.style.overflowY = "auto";
		editor.dataset.clientHeight = "100";
		editor.dataset.scrollHeight = "300";
		block.append(editor);
		assert.equal(hasDockScrollbar(block), true, "also double-fold from padding outside a scrollable editor");
	});

	it("keeps native wheel input in the question and then the whole-content viewport", () => {
		const root = document.createElement("div");
		root.innerHTML = '<div data-viewport style="overflow-y:auto"><div data-question style="overflow-y:auto"><span>text</span></div></div>';
		const viewport = root.firstElementChild as HTMLElement;
		const question = viewport.firstElementChild as HTMLElement;
		const transcript = document.createElement("div"); transcript.scrollTop = 100;
		for (const el of [viewport, question]) { el.dataset.scrollHeight = "400"; el.dataset.clientHeight = "100"; el.scrollTop = 50; }
		const wheel = (deltaY: number, deltaMode = 0) => {
			let prevented = false;
			forwardDockWheel({ target: question.firstElementChild, deltaX: 0, deltaY, deltaMode, cancelable: true, preventDefault() { prevented = true; } } as unknown as WheelEvent, root, transcript);
			return prevented;
		};
		assert.equal(wheel(-20), false, "question can scroll up");
		question.scrollTop = 0;
		assert.equal(wheel(-20), false, "whole content can scroll up when question is at its edge");
		viewport.scrollTop = 0;
		assert.equal(wheel(-20), false, "inner and whole-content top remain owned by the dock");
		assert.equal(transcript.scrollTop, 100);
		question.scrollTop = viewport.scrollTop = 300;
		assert.equal(wheel(1, 1), false, "bottom also belongs to the dock scrollport");
		assert.equal(transcript.scrollTop, 100);
		viewport.style.overflowY = "visible"; viewport.scrollTop = 50;
		assert.equal(wheel(-20), false, "question still consumes upward movement");
		question.style.overflowY = "hidden";
		assert.equal(wheel(-20), true, "hidden and visible boxes are not scroll containers");
		assert.equal(transcript.scrollTop, 80);
		assert.equal(wheel(1, 1), true);
		assert.equal(transcript.scrollTop, 96, "line-mode wheel is normalized on non-scrollable chrome");
		assert.equal(wheel(0), false);
	});
	it("preserves nested text scrolling, plugin-handled events and non-vertical gestures", () => {
		const root = document.createElement("div");
		root.innerHTML = '<div style="overflow-y:auto">Scrollable text</div>';
		const child = root.firstElementChild as HTMLElement;
		const transcript = document.createElement("div"); transcript.scrollTop = 0;
		child.dataset.scrollHeight = "400";
		child.dataset.clientHeight = "100";
		child.scrollTop = 100;
		const wheel = (extra: Partial<WheelEvent> = {}) => {
			let prevented = false;
			const forwarded = forwardDockWheel({ target: child.firstChild, deltaX: 0, deltaY: 20,
				deltaMode: 0, cancelable: true, defaultPrevented: false, preventDefault() { prevented = true; }, ...extra } as WheelEvent, root, transcript);
			return { forwarded, prevented };
		};
		assert.deepEqual(wheel(), { forwarded: false, prevented: false }, "text-node targets keep their containing scroller");
		child.scrollTop = 300;
		assert.deepEqual(wheel({ cancelable: false }), { forwarded: false, prevented: false }, "uncancelable inner tail cannot become a manual transcript scroll");
		for (const gesture of [{ defaultPrevented: true }, { ctrlKey: true }, { shiftKey: true }, { deltaX: 40 }, { deltaX: 20 }]) {
			assert.deepEqual(wheel(gesture), { forwarded: false, prevented: false }, JSON.stringify(gesture));
		}
		assert.equal(transcript.scrollTop, 0);
		assert.deepEqual(wheel(), { forwarded: false, prevented: false }, "an overflowing text region owns wheel at its edge");
		assert.equal(transcript.scrollTop, 0);
		child.dataset.scrollHeight = "100";
		assert.deepEqual(wheel(), { forwarded: true, prevented: true }, "non-overflowing chrome still forwards");
		assert.equal(transcript.scrollTop, 20);
	});
});
