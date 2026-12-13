/**
 * The plan diagram's refresh contract: once mounted it measures with the
 * real prose font, follows font-load completion, and only geometry (not
 * fresh record identities or status changes) moves its boxes.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act, useRef } from "react";
import { parseHTML } from "linkedom";
import { PlanDiagramSvg, usePlanDiagram, usePlanFont } from "../components/plan-block.tsx";
import type { PlanNodeStatus } from "../src/core/contracts/plan.ts";

const PLAN = {
	nodes: [{ id: "a", title: "Alpha" }, { id: "b", title: "Beta" }],
	edges: [{ from: "a", to: "b" }],
};

const FONT = '"Test Sans", sans-serif';

/** Run `body` with a linkedom document (a controllable font list and a
 *  computed style reporting the test font) installed as the global DOM,
 *  then restore every global it replaced. */
async function withDom(body: (dom: { document: Document; fonts: EventTarget; font: { family: string } }) => Promise<void>) {
	const parsed = parseHTML("<html><body><div id='root'></div></body></html>");
	const fonts = Object.assign(new EventTarget(), { ready: Promise.resolve() });
	Object.defineProperty(parsed.document, "fonts", { value: fonts });
	const font = { family: FONT };
	const globals = {
		React,
		window: parsed.window,
		document: parsed.document,
		IS_REACT_ACT_ENVIRONMENT: true,
		MutationObserver: parsed.window.MutationObserver,
		getComputedStyle: () => ({ fontFamily: font.family, fontSize: "12px" }),
	};
	const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	Object.assign(globalThis, globals);
	try {
		await body({ document: parsed.document as unknown as Document, fonts, font });
	} finally {
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

test("the plan font resolves after mount and bumps its epoch when fonts load", async () => {
	await withDom(async ({ document, fonts, font }) => {
		const { createRoot } = await import("react-dom/client");
		const rootEl = document.querySelector("#root")!;
		const root = createRoot(rootEl as unknown as Element);
		function Harness() {
			const ref = useRef<HTMLDivElement>(null);
			const { fontFamily, epoch } = usePlanFont(ref);
			return <div ref={ref} data-font={fontFamily ?? ""} data-epoch={epoch} />;
		}
		try {
			await act(async () => { root.render(<Harness />); });
			// The layout effect resolves the real font and fonts.ready bumps once.
			assert.equal(rootEl.firstElementChild!.getAttribute("data-font"), FONT);
			const settled = Number(rootEl.firstElementChild!.getAttribute("data-epoch"));
			assert.ok(settled >= 1, "fonts.ready bumps the epoch");
			await act(async () => { fonts.dispatchEvent(new Event("loadingdone")); });
			assert.equal(Number(rootEl.firstElementChild!.getAttribute("data-epoch")), settled + 1);

			// A raw reading-font variable write (what the Appearance provider
			// and the label smoke do) re-reads the family: pele must measure the
			// font the CSS draws.
			font.family = '"Second Font", serif';
			await act(async () => {
				document.documentElement.style.setProperty("--font-prose", font.family);
				await Promise.resolve();
			});
			assert.equal(rootEl.firstElementChild!.getAttribute("data-font"), font.family);
		} finally {
			await act(async () => { root.unmount(); });
		}
	});
});

test("geometry re-renders, statuses only restyle, fresh identities stay put", async () => {
	await withDom(async ({ document }) => {
		const { createRoot } = await import("react-dom/client");
		const rootEl = document.querySelector("#root")!;
		const root = createRoot(rootEl as unknown as Element);
		function Harness({ data, status }: { data: typeof PLAN; status: PlanNodeStatus }) {
			const statuses = new Map<string, PlanNodeStatus>([["a", status], ["b", "upcoming"]]);
			const diagram = usePlanDiagram(data, { statuses, padding: 8 });
			return <div data-width={diagram.width} data-height={diagram.height}><PlanDiagramSvg diagram={diagram} /></div>;
		}
		const width = () => Number(rootEl.firstElementChild!.getAttribute("data-width"));
		const height = () => Number(rootEl.firstElementChild!.getAttribute("data-height"));
		const svgStyle = () => rootEl.querySelector("svg")!.getAttribute("style")!;
		try {
			await act(async () => { root.render(<Harness data={PLAN} status="current" />); });
			// The mounted diagram uses the resolved prose font.
			assert.ok(svgStyle().includes(FONT), "svg carries the resolved font");
			const initial = { w: width(), h: height() };
			assert.ok(initial.w > 16 && initial.h > 16);

			// Statuses restyle the classes without moving a box.
			await act(async () => { root.render(<Harness data={PLAN} status="visited" />); });
			assert.deepEqual({ w: width(), h: height() }, initial);
			assert.match(rootEl.innerHTML, /pele-node pele-shape-rect visited/);

			// A fresh record identity with the same content changes nothing.
			await act(async () => { root.render(<Harness data={structuredClone(PLAN)} status="visited" />); });
			assert.deepEqual({ w: width(), h: height() }, initial);

			// Geometry does.
			const wider = { ...PLAN, nodes: [{ id: "a", title: "A considerably wider first label" }, PLAN.nodes[1]!] };
			await act(async () => { root.render(<Harness data={wider} status="visited" />); });
			assert.ok(width() > initial.w, "a wider title widens the diagram");
		} finally {
			await act(async () => { root.unmount(); });
		}
	});
});
