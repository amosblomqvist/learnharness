import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { PlanTree } from "../src/core";
import type { OverviewPhase } from "../components/session-overview-model";
import { SessionStructurePanel, SessionStructureTab, type StructureOptions } from "../components/session-structure-panel";

const mainHeading = { kind: "heading", depth: 1, text: "Main heading", markdown: "Main **heading**", target: { id: "main", heading: { index: 0, depth: 1 } } } as const;
const phases: OverviewPhase[] = [{ phase: "probe", entries: [
	{ kind: "learner", id: "opening", text: "Opening request", target: { id: "opening" } },
	{ kind: "turn", id: "probe", items: [
		{ kind: "prose", text: "Probe commentary", markdown: "Probe commentary", target: { id: "probe" } },
		{ kind: "question", text: "Probe question?", markdown: "Probe question?", status: "pending", target: { id: "probe-pose" } },
	] },
] }, { phase: "teach", entries: [
	{ kind: "learner", id: "learner", text: "A learner message", target: { id: "learner" } },
	{ kind: "turn", id: "turn", heading: mainHeading, items: [
		mainHeading,
		{ kind: "prose", text: "Preview sentence", markdown: "Preview sentence", target: { id: "main" } },
		{ kind: "heading", text: "Subheading", markdown: "Subheading", depth: 2, target: { id: "main", heading: { index: 1, depth: 2 } } },
		{ kind: "question", text: "First question?", markdown: "First [question](/chat/test) about $x^2$?", status: "incorrect", target: { id: "quiz" } },
		{ kind: "question", text: "Another question?", markdown: "Another question?", status: "pending", target: { id: "ask" } },
	] },
	{ kind: "demo", text: "Demo title", target: { id: "demo" } },
] }];

function render(filters: StructureOptions, model = phases, plan?: PlanTree) {
	return parseHTML(renderToStaticMarkup(<SessionStructurePanel phases={model} plan={plan} filters={filters} onFilters={() => {}} onJump={() => {}} />)).document;
}

const none = { headings: false, subheadings: false, learner: false, prose: false, questions: false, demos: false };
const enabled = (doc: ReturnType<typeof render>) => Array.from(doc.querySelectorAll("ol button"), row => row.getAttribute("aria-label"));

describe("session structure presentation", () => {
	it("doesn't project while hidden, retains the painted outline, then catches up on selection", async t => {
		const { window, document } = parseHTML("<html><body><main></main></body></html>");
		Object.defineProperties(window.HTMLElement.prototype, {
			clientHeight: { value: 100 }, scrollHeight: { value: 100 },
		});
		const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true, MutationObserver: window.MutationObserver,
			ResizeObserver: class { observe() {} disconnect() {} } };
		const original = Object.fromEntries(Object.keys(globals).map(key => [key, Reflect.get(globalThis, key)]));
		Object.assign(globalThis, globals);
		const { createRoot } = await import("react-dom/client");
		const host = document.querySelector("main")! as unknown as HTMLElement;
		const root = createRoot(host);
		t.after(async () => {
			await act(async () => root.unmount());
			Object.assign(globalThis, original);
		});
		let projected = 0;
		const update = (visible: boolean, text: string) => act(async () => {
			root.render(<SessionStructureTab visible={visible} messages={[{ id: "opening", role: "user", parts: [{ type: "text", text }] }]}
				sideEntries={new Map()} phaseTimeline={["probe"]} overviewId={source => { projected++; return source.id; }} plan={null}
				filters={{ ...none, learner: true }} onFilters={() => {}} onJump={() => {}} />);
		});
		await update(false, "Restored while hidden");
		assert.equal(projected, 0);
		assert.equal(host.querySelector("nav"), null);
		await update(true, "Selected first time");
		const scroller = host.querySelector(".lh-overlay-scroll");
		assert.ok(scroller?.textContent?.includes("Selected first time"));
		assert.equal(projected, 1);
		await update(false, "Inactive transcript update");
		await update(false, "More transcript text");
		assert.equal(projected, 1);
		assert.equal(host.querySelector(".lh-overlay-scroll"), scroller);
		assert.ok(scroller?.textContent?.includes("Selected first time"));
		await update(true, "More transcript text");
		assert.equal(projected, 2);
		assert.equal(host.querySelector(".lh-overlay-scroll"), scroller);
		assert.ok(scroller?.textContent?.includes("More transcript text"));
	});

	it("lets every entry type be controlled independently and shows only questions in Probing", () => {
		const expected: Record<keyof StructureOptions, string[]> = {
			headings: ["Main heading"], subheadings: ["Subheading"], learner: ["You: A learner message"], prose: ["Preview sentence"],
			questions: ["Question, pending: Probe question?", "Question, incorrect: First question?", "Question, pending: Another question?"], demos: ["Demo: Demo title"],
		};
		for (const key of Object.keys(expected) as (keyof StructureOptions)[]) {
			assert.deepEqual(enabled(render({ ...none, [key]: true })), expected[key], key);
		}
		assert.deepEqual(enabled(render(none)), []);
		assert.equal(render(none).querySelectorAll('[aria-pressed="false"]').length, 6);
		const withLearner = render({ ...none, learner: true });
		assert.equal(withLearner.querySelector("nav button")?.getAttribute("aria-label"), "You: Opening request");
		assert.equal(withLearner.querySelector("section button[aria-label='You: Opening request']"), null);
		assert.equal(render(none).querySelector("button[aria-label='You: Opening request']"), null);
	});

	it("uses transcript formatting without adding nested controls", () => {
		const full = render({ headings: true, subheadings: true, learner: true, prose: true, questions: true, demos: true });
		assert.deepEqual(Array.from(full.querySelectorAll("h2"), row => row.textContent), ["Probing", "Teaching"]);
		assert.ok(full.querySelector('button[aria-label="You: A learner message"]')?.closest("li")?.querySelector(".bg-card"));
		assert.ok(Array.from(full.querySelectorAll(".lh-structure-markdown")).some(label => label.textContent === "Preview sentence"));
		assert.equal(full.querySelector('[role="heading"][aria-level="3"] strong')?.textContent, "heading");
		assert.equal(full.querySelector('[role="heading"][aria-level="4"] button')?.getAttribute("aria-label"), "Subheading");
		const question = full.querySelector('[data-overview-question="incorrect"]')?.parentElement;
		assert.ok(question?.querySelector(".lh-structure-markdown.line-clamp-1 .katex"));
		assert.equal(question?.querySelectorAll("button, a").length, 1, "the transcript link is passive inside an outline row");
		assert.equal(full.querySelectorAll("[role=heading] .line-clamp-1").length, 0, "headings can wrap");
	});

	it("nests teaching entries, preserves revisits, and draws only an actual forward edge", () => {
		const lesson = phases[1]!.entries[1]!;
		const visits = ["a", "b", "a"].map((planNodeId, i) => ({ ...lesson, id: `visit-${i}`, planNodeId }));
		const tree = { version: 1, nodes: ["a", "b", "c"].map(id => ({ id, title: id.toUpperCase() })), edges: [{ from: "a", to: "b" }] };
		const doc = render({ ...none, headings: true, subheadings: true, questions: true }, [{ phase: "teach", entries: visits }], tree);
		const boxes = Array.from(doc.querySelectorAll("[data-overview-plan-node]"));
		assert.deepEqual(boxes.map(box => box.querySelector("h3")?.textContent), ["A", "B", "A"]);
		assert.deepEqual(boxes.map(box => !!box.querySelector("[data-overview-plan-arrow]")), [true, false, false]);
		assert.deepEqual(boxes.map(box => box.querySelector("h3 button")?.getAttribute("aria-label")), ["A: Go to this visit", "B: Go to this visit", "A: Go to this visit"]);
		const onlyBoxes = render(none, [{ phase: "teach", entries: visits }], tree);
		assert.equal(onlyBoxes.querySelectorAll("[data-overview-plan-node] h3 button").length, 3, "filters do not remove node navigation");
		assert.ok(boxes[0]?.querySelector('ol ol [data-overview-question="incorrect"]'));
		assert.ok(boxes[0]?.querySelector('[role="heading"][aria-level="4"]'));
		assert.ok(boxes[0]?.querySelector('[role="heading"][aria-level="5"]'));
	});
});
