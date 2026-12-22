import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { OverviewPhase } from "../components/session-overview-model";
import { SessionStructurePanel, type StructureOptions } from "../components/session-structure-panel";

const phases: OverviewPhase[] = [{ phase: "probe", entries: [
	{ kind: "learner", id: "opening", text: "Opening request", target: { id: "opening" } },
	{ kind: "turn", id: "probe", prose: { text: "Probe commentary", markdown: "Probe commentary", target: { id: "probe" } }, children: [
		{ kind: "question", text: "Probe question?", markdown: "Probe question?", status: "pending", target: { id: "probe-pose" } },
	] },
] }, { phase: "teach", entries: [
	{ kind: "learner", id: "learner", text: "A learner message", target: { id: "learner" } },
	{ kind: "turn", id: "turn", heading: { kind: "heading", depth: 1, text: "Main heading", markdown: "Main **heading**", target: { id: "main", heading: { index: 0, depth: 1 } } },
		prose: { text: "Preview sentence", markdown: "Preview sentence", target: { id: "main" } }, children: [
		{ kind: "heading", text: "Subheading", markdown: "Subheading", depth: 2, target: { id: "main", heading: { index: 1, depth: 2 } } },
		{ kind: "question", text: "First question?", markdown: "First [question](/chat/test) about $x^2$?", status: "incorrect", target: { id: "quiz" } },
		{ kind: "question", text: "Another question?", markdown: "Another question?", status: "pending", target: { id: "ask" } },
	] },
	{ kind: "demo", text: "Demo title", target: { id: "demo" } },
] }];

function render(filters: StructureOptions) {
	return parseHTML(renderToStaticMarkup(<SessionStructurePanel phases={phases} filters={filters} onFilters={() => {}} onJump={() => {}} />)).document;
}

const none = { headings: false, subheadings: false, learner: false, prose: false, questions: false, demos: false };
const enabled = (doc: ReturnType<typeof render>) => Array.from(doc.querySelectorAll("ol button"), row => row.getAttribute("aria-label"));

describe("session structure presentation", () => {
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
	});

	it("uses transcript formatting without adding nested controls", () => {
		const full = render({ headings: true, subheadings: true, learner: true, prose: true, questions: true, demos: true });
		assert.deepEqual(Array.from(full.querySelectorAll("h2"), row => row.textContent), ["Probing", "Teaching"]);
		assert.ok(full.querySelector('button[aria-label="You: A learner message"]')?.closest("li")?.classList.contains("bg-card"));
		assert.ok(Array.from(full.querySelectorAll(".lh-structure-markdown")).some(label => label.textContent === "Preview sentence"));
		assert.equal(full.querySelector('[role="heading"][aria-level="3"] strong')?.textContent, "heading");
		assert.equal(full.querySelector('[role="heading"][aria-level="4"] button')?.getAttribute("aria-label"), "Subheading");
		const question = full.querySelector('[data-overview-question="incorrect"]')?.parentElement;
		assert.ok(question?.querySelector(".lh-structure-markdown.truncate .katex"));
		assert.equal(question?.querySelectorAll("button, a").length, 1, "the transcript link is passive inside an outline row");
	});
});
