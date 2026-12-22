import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React, { act, useState, type ReactNode } from "react";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { clearPlanLayoutCache, PlanBlock, usePlanLayout } from "../components/plan-block.tsx";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import type { PlanBlockData, PlanTree } from "../src/core/contracts.ts";
import { DEFAULT_THEME } from "../src/core/themes.ts";

const renderToStaticMarkup = (node: ReactNode) =>
	renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);

const TREE: PlanTree = {
	nodes: [
		{ id: "a", title: "Alpha concept" },
		{ id: "b", title: "Beta synthesis and proof" },
	],
	edges: [{ from: "a", to: "b" }],
	version: 1,
};

describe("plan layout containment and caching", () => {
	it("isolates PlanLayoutProbe with CSS contain: strict", () => {
		const data: PlanBlockData = {
			kind: "full",
			at: "2026-09-09T12:00:00Z",
			current: null,
			nodes: [
				{ id: "a", title: "Alpha concept", status: "visited" },
				{ id: "b", title: "Beta synthesis", status: "upcoming" },
			],
			edges: [{ from: "a", to: "b" }],
		};
		const html = renderToStaticMarkup(<PlanBlock data={data} onOpen={() => {}} />);
		const probe = html.match(/<svg ([^>]*data-plan-probe=""[^>]*)>/);
		assert.ok(probe, "PlanLayoutProbe SVG should render");
		assert.match(probe[1]!, /contain:strict/, "PlanLayoutProbe must set contain: strict to avoid full-document layout invalidation");
	});

	it("shares measured layouts across diagrams, skips redundant rAF/fonts.ready work, and invalidates on loadingdone and fontFamily change", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const fonts = Object.assign(new EventTarget(), {
			status: "loaded" as const,
			ready: Promise.resolve(),
		});
		Object.defineProperty(dom.document, "fonts", { value: fonts });
		let rectCalls = 0;
		Object.defineProperty(dom.document, "createRange", {
			value: () => ({
				setStart() {},
				setEnd() {},
				getClientRects: () => {
					rectCalls++;
					return [{ top: 0, width: 8, height: 12 }];
				},
			}),
		});
		const frames = new Map<number, FrameRequestCallback>();
		let nextFrame = 0;
		let computedFont = '500 12px "Source Sans 3"';
		let computedFontFamily = '"Source Sans 3", sans-serif';
		let paintWidth = 6;
		let measurerCalls = 0;

		class ResizeObserverStub {
			observe() {}
			disconnect() {}
		}

		const globals = {
			React,
			window: dom.window,
			document: dom.document,
			IS_REACT_ACT_ENVIRONMENT: true,
			getComputedStyle: () => ({ font: computedFont, fontFamily: computedFontFamily, fontSize: "12px" }),
			ResizeObserver: ResizeObserverStub,
			requestAnimationFrame: (callback: FrameRequestCallback) => {
				frames.set(++nextFrame, callback);
				return nextFrame;
			},
			cancelAnimationFrame: (id: number) => {
				frames.delete(id);
			},
		};
		const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
		Object.assign(globalThis, globals);

		const { createRoot } = await import("react-dom/client");
		const rootEl = dom.document.querySelector("#root")!;
		const root = createRoot(rootEl as unknown as Element);

		function DiagramProbe({ testId, data }: { testId: string; data: typeof TREE }) {
			const { layout, probe } = usePlanLayout(data);
			return (
				<div data-testid={testId} data-width={layout.nodeW.get("b")} data-font={layout.fontSize}>
					<svg>
						<text
							ref={(element) => {
								probe.sentinel.current = element;
								if (element) {
									element.getComputedTextLength = () => 100;
									element.getBBox = () => ({
										x: 0, y: 0, top: 0, left: 0, width: 100, height: 12, right: 100, bottom: 12,
										toJSON: () => ({ width: 100, height: 12 }),
									});
								}
							}}
						/>
						<text
							ref={(element) => {
								probe.measurer.current = element;
								if (element) {
									element.getComputedTextLength = () => {
										measurerCalls++;
										return (element.textContent?.length ?? 0) * paintWidth;
									};
								}
							}}
						/>
					</svg>
					<div ref={probe.breaker} />
				</div>
			);
		}

		let showSecond!: (open: boolean) => void;
		let changeFont!: (font: "sans" | "serif") => void;

		function Harness() {
			const [secondOpen, setSecondOpen] = useState(false);
			const { onAppearanceChange } = useAppearance();
			showSecond = setSecondOpen;
			changeFont = (fontFamily) => {
				computedFont = fontFamily === "serif" ? '500 12px "Newsreader"' : '500 12px "Source Sans 3"';
				computedFontFamily = fontFamily === "serif" ? '"Newsreader", serif' : '"Source Sans 3", sans-serif';
				onAppearanceChange({ fontFamily });
			};
			return (
				<>
					<DiagramProbe testId="first" data={TREE} />
					{secondOpen && <DiagramProbe testId="second" data={{ nodes: TREE.nodes.map((n) => ({ ...n })), edges: TREE.edges.map((e) => ({ ...e })), version: 1 }} />}
				</>
			);
		}

		const flushFrames = () => act(async () => {
			const pending = [...frames.values()];
			frames.clear();
			for (const callback of pending) callback(0);
		});

		try {
			clearPlanLayoutCache();
			await act(async () => {
				root.render(
					<AppearanceProvider initialAppearance={{ fontFamily: "sans" }} initialTheme={DEFAULT_THEME}>
						<Harness />
					</AppearanceProvider>,
				);
			});

			const afterInitialMountMeasures = measurerCalls;
			const afterInitialMountRects = rectCalls;
			assert.ok(afterInitialMountMeasures > 0, "first diagram should measure labels on mount");
			assert.ok(afterInitialMountRects > 0, "first diagram should measure line breaks on mount");

			// Flushing rAF and already-loaded fonts.ready must not re-measure when layout key is unchanged.
			await flushFrames();
			assert.equal(measurerCalls, afterInitialMountMeasures, "unchanged rAF must not re-run measurer.getComputedTextLength()");
			assert.equal(rectCalls, afterInitialMountRects, "unchanged rAF must not re-run Range.getClientRects()");

			// Mounting a second diagram (e.g. PlanPopup) with identical geometry + font hits the shared cache.
			await act(async () => { showSecond(true); });
			await flushFrames();
			const firstWidth = Number(rootEl.querySelector('[data-testid="first"]')!.getAttribute("data-width"));
			const secondWidth = Number(rootEl.querySelector('[data-testid="second"]')!.getAttribute("data-width"));
			assert.equal(secondWidth, firstWidth, "second diagram should adopt the exact cached layout width");
			assert.equal(measurerCalls, afterInitialMountMeasures, "second diagram must hit shared layout cache with 0 extra getComputedTextLength() calls");
			assert.equal(rectCalls, afterInitialMountRects, "second diagram must hit shared layout cache with 0 extra getClientRects() calls");

			// loadingdone invalidates the cache even when sentinel dimensions do not change.
			paintWidth = 8;
			const beforeLoadingDone = measurerCalls;
			await act(async () => { fonts.dispatchEvent(new Event("loadingdone")); });
			assert.ok(measurerCalls > beforeLoadingDone, "loadingdone must invalidate cache and re-measure");
			const widthAfterLoad = Number(rootEl.querySelector('[data-testid="first"]')!.getAttribute("data-width"));
			assert.ok(widthAfterLoad > firstWidth, "re-measured width after loadingdone should reflect wider glyphs");
			assert.equal(
				Number(rootEl.querySelector('[data-testid="second"]')!.getAttribute("data-width")),
				widthAfterLoad,
				"second diagram must also reflect the post-loadingdone layout",
			);

			// Switching fontFamily invalidates and re-measures on rAF, sharing the fresh layout across diagrams.
			paintWidth = 10;
			const beforeFontSwitch = measurerCalls;
			await act(async () => { changeFont("serif"); });
			await flushFrames();
			assert.ok(measurerCalls > beforeFontSwitch, "fontFamily change must re-measure in the new font");
			const widthAfterSerif = Number(rootEl.querySelector('[data-testid="first"]')!.getAttribute("data-width"));
			assert.ok(widthAfterSerif > widthAfterLoad, "new fontFamily layout should reflect wider glyphs");
			assert.equal(
				Number(rootEl.querySelector('[data-testid="second"]')!.getAttribute("data-width")),
				widthAfterSerif,
				"second diagram should share the new fontFamily layout",
			);
		} finally {
			clearPlanLayoutCache();
			await act(async () => { root.unmount(); });
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});

	it("disambiguates cached layouts by computed fontFamily when style.font shorthand is empty", async () => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const fonts = Object.assign(new EventTarget(), {
			status: "loaded" as const,
			ready: Promise.resolve(),
		});
		Object.defineProperty(dom.document, "fonts", { value: fonts });
		Object.defineProperty(dom.document, "createRange", {
			value: () => ({
				setStart() {},
				setEnd() {},
				getClientRects: () => [{ top: 0, width: 8, height: 12 }],
			}),
		});
		const frames = new Map<number, FrameRequestCallback>();
		let nextFrame = 0;
		let computedFontFamily = '"Source Sans 3", sans-serif';
		let paintWidth = 6;
		let measurerCalls = 0;

		class ResizeObserverStub {
			observe() {}
			disconnect() {}
		}

		const globals = {
			React,
			window: dom.window,
			document: dom.document,
			IS_REACT_ACT_ENVIRONMENT: true,
			// Simulates an ancestor with non-shorthand font-variant-* where CSS style.font returns "".
			getComputedStyle: () => ({ font: "", fontFamily: computedFontFamily, fontSize: "12px" }),
			ResizeObserver: ResizeObserverStub,
			requestAnimationFrame: (callback: FrameRequestCallback) => {
				frames.set(++nextFrame, callback);
				return nextFrame;
			},
			cancelAnimationFrame: (id: number) => {
				frames.delete(id);
			},
		};
		const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
		Object.assign(globalThis, globals);

		const { createRoot } = await import("react-dom/client");
		const rootEl = dom.document.querySelector("#root")!;
		const root = createRoot(rootEl as unknown as Element);

		function DiagramProbe({ testId }: { testId: string }) {
			const { layout, probe } = usePlanLayout(TREE);
			return (
				<div data-testid={testId} data-width={layout.nodeW.get("b")}>
					<svg>
						<text
							ref={(element) => {
								probe.sentinel.current = element;
								if (element) {
									element.getComputedTextLength = () => 100;
									element.getBBox = () => ({
										x: 0, y: 0, top: 0, left: 0, width: 100, height: 12, right: 100, bottom: 12,
										toJSON: () => ({ width: 100, height: 12 }),
									});
								}
							}}
						/>
						<text
							ref={(element) => {
								probe.measurer.current = element;
								if (element) {
									element.getComputedTextLength = () => {
										measurerCalls++;
										return (element.textContent?.length ?? 0) * paintWidth;
									};
								}
							}}
						/>
					</svg>
					<div ref={probe.breaker} />
				</div>
			);
		}

		let showSecond!: (open: boolean) => void;

		function Harness() {
			const [secondOpen, setSecondOpen] = useState(false);
			showSecond = setSecondOpen;
			return (
				<>
					<DiagramProbe testId="first" />
					{secondOpen && <DiagramProbe testId="second" />}
				</>
			);
		}

		const flushFrames = () => act(async () => {
			const pending = [...frames.values()];
			frames.clear();
			for (const callback of pending) callback(0);
		});

		try {
			clearPlanLayoutCache();
			await act(async () => {
				root.render(
					<AppearanceProvider initialAppearance={{ fontFamily: "sans" }} initialTheme={DEFAULT_THEME}>
						<Harness />
					</AppearanceProvider>,
				);
			});
			await flushFrames();
			const firstWidth = Number(rootEl.querySelector('[data-testid="first"]')!.getAttribute("data-width"));
			const afterFirstMeasures = measurerCalls;

			// Mount a second diagram with a different computed fontFamily while style.font === "".
			computedFontFamily = '"Newsreader", serif';
			paintWidth = 9;
			await act(async () => { showSecond(true); });
			await flushFrames();

			const secondWidth = Number(rootEl.querySelector('[data-testid="second"]')!.getAttribute("data-width"));
			assert.ok(measurerCalls > afterFirstMeasures, "distinct computed fontFamily must miss the cache when style.font is empty");
			assert.ok(secondWidth > firstWidth, "second diagram must measure using the new fontFamily metrics");
		} finally {
			clearPlanLayoutCache();
			await act(async () => { root.unmount(); });
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});
});
