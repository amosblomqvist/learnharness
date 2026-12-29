import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { PeleError, render } from "pele";
import { renderMermaid } from "../components/mermaid-render.ts";

const REPORT = "sequenceDiagram\n  K->>K: containerd: pull the image; CNI: assign an IP";
const LABEL = "containerd: pull the image; CNI: assign an IP";

function svgFor(chart: string) {
	const result = renderMermaid(chart);
	assert.ok(result.svg !== null, result.error ?? undefined);
	return result.svg;
}

function readSvg(svg: string) {
	const { document } = parseHTML(`<html><body>${svg}</body></html>`);
	return {
		title: document.querySelector(".pele-title")?.textContent,
		messages: Array.from(document.querySelectorAll(".pele-edge-label"), node => node.textContent),
	};
}

function assertOriginalError(chart: string) {
	assert.throws(() => render(chart), (error: unknown) => {
		assert.ok(error instanceof PeleError);
		assert.deepEqual(renderMermaid(chart), { svg: null, error: error.message });
		return true;
	});
}

test("recovers the exact Kubernetes self-message with its literal semicolon", () => {
	assert.throws(() => render(REPORT), PeleError);
	const recovered = svgFor(REPORT);
	assert.deepEqual(readSvg(recovered).messages, [LABEL]);
	assert.equal(recovered, svgFor(REPORT.replace("; CNI", "#59; CNI")));
});

test("a recovery preserves adjacent statements, the chart title, and an existing entity", () => {
	const chart = [
		"sequenceDiagram",
		"  K->>A: start; title Overview",
		`  K->>K: ${LABEL}; A-->>K: registered #lt; 2`,
	].join("\n");
	const recovered = svgFor(chart);
	assert.deepEqual(readSvg(recovered), {
		title: "Overview",
		messages: ["start", LABEL, "registered < 2"],
	});
	assert.equal(recovered, svgFor(chart.replace("; CNI", "#59; CNI")));
});

test("an already valid sequence renders with its original separators and escaped punctuation", () => {
	const first = "  K->>A: start#59; check";
	const second = "A-->>K: ready";
	const svg = svgFor(`sequenceDiagram\n${first}; ${second}`);
	assert.deepEqual(readSvg(svg).messages, ["start; check", "ready"]);
	assert.equal(svg, svgFor(`sequenceDiagram\n${first}\n  ${second}`));
});

test("keeps the original error for ambiguous text or an unsuccessful retry", () => {
	assertOriginalError("sequenceDiagram\n  K->>A: one; more text");
	assertOriginalError("sequenceDiagram\n  A->>B: first; B: ->>A: second");
	assertOriginalError("sequenceDiagram\n  Note over K: one; CNI: two");
	assertOriginalError(`${REPORT}\n  K ??? A`);
});
