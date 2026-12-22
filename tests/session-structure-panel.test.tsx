import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { OverviewPhase } from "../components/session-overview-model";
import { SessionStructurePanel, type StructureOptions } from "../components/session-structure-panel";

const phases: OverviewPhase[] = [{ phase: "teach", entries: [
	{ kind: "turn", id: "turn", text: "Main heading", preview: "Preview sentence", target: { id: "main", heading: { index: 0, depth: 1 } }, children: [
		{ kind: "heading", text: "Subheading", depth: 2, target: { id: "main", heading: { index: 1, depth: 2 } } },
		{ kind: "question", text: "First question?", status: "incorrect", target: { id: "quiz" } },
		{ kind: "question", text: "Another question?", status: "pending", target: { id: "ask" } },
	] },
	{ kind: "demo", text: "Demo title", target: { id: "demo" } },
] }];

function render(filters: StructureOptions) {
	return parseHTML(renderToStaticMarkup(<SessionStructurePanel phases={phases} filters={filters} onFilters={() => {}} onJump={() => {}} />)).document;
}

describe("session structure presentation", () => {
	it("keeps turns and phase dividers while filters control optional rows and previews", () => {
		const lean = render({ headings: false, previews: false, questions: false, demos: false });
		assert.equal(lean.querySelector("h2")?.textContent, "Teaching");
		assert.equal(lean.querySelector("ol button")?.textContent, "Main heading");
		assert.equal(lean.querySelectorAll("ol button").length, 1);
		assert.equal(lean.querySelectorAll('[aria-pressed="false"]').length, 4);
		const full = render({ headings: true, previews: true, questions: true, demos: true });
		assert.deepEqual(Array.from(full.querySelectorAll("ol button"), row => row.textContent), [
			"Main heading", "Subheading", "Question, incorrect: First question?", "Question, pending: Another question?", "Demo: Demo title",
		]);
		assert.equal(full.querySelector("ol p")?.textContent, "Preview sentence");
		assert.equal(full.querySelector("h3 button")?.textContent, "Main heading");
		assert.equal(full.querySelector("h4 button")?.textContent, "Subheading");
	});
});
