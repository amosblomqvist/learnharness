/**
 * Render tests for the chrome-melt wave (2026-09-19): the md-blocks
 * component overrides (Streamdown `components` prop) + the session-scoped
 * overlays. Idiom shared with render-markdown.test.tsx: static HTML via
 * react-dom/server (no DOM, effects never run — mermaid stays at its
 * skeleton, the overlays render their shells). tsx note: classic JSX
 * transform — the React global shim below provides React.
 */

import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
const renderToStaticMarkup = (node: React.ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
import { parseHTML } from "linkedom";
import { MessageResponse, ToolContentResponse } from "../components/ai-elements/message.tsx";
import { chartSize } from "../components/session-overlay.tsx";
import { renderMermaid, resolvedChartFont } from "../components/mermaid-render.ts";
import { codeSource } from "../components/md-blocks.tsx";

function render(md: string): string {
	return renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
}

describe("md-blocks — mermaid", () => {
	it("renders synchronously as an app-owned SVG block, never a code block, source never leaks", () => {
		const html = render("```mermaid\ngraph TD\nA --> B\n```");
		assert.ok(html.includes('data-testid="md-mermaid"'), "the app-owned mermaid block mounts");
		assert.ok(html.includes("pele-flowchart"), "renders SVG synchronously via Pele");
		assert.ok(
			!html.includes('data-streamdown="code-block"'),
			"mermaid fences must not render as code blocks",
		);
		assert.ok(!html.includes("graph TD"), "chart source is not leaked as text");
		// No chat page mounted → no overlay context → no expand button.
		assert.ok(!html.includes('data-testid="md-mermaid-expand"'), "expand hidden without a session context");
	});

	it("typesets $$...$$ TeX labels, enforces trust:false/maxSize/idPrefix, caps holder in em, and cleans up DOM probe", () => {
		const mathBox = (chart: string, font?: string, idPrefix?: string) => {
			const result = renderMermaid(chart, font, idPrefix);
			assert.equal(result.error, null);
			const match = /<foreignObject class="pele-math"[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/.exec(result.svg ?? "");
			assert.ok(match, "expected pele-math foreignObject with width & height");
			return { w: Number(match[1]), h: Number(match[2]), svg: result.svg! };
		};

		const ok = renderMermaid('flowchart LR\nA["$$\\frac{1}{2}$$"] --> B["$$\\vec{v}$$"]');
		assert.equal(ok.error, null);
		assert.ok(ok.svg?.includes('class="pele-math"'));
		assert.match(ok.svg ?? "", /<mfrac[\s>]/);

		// Inline block emits an `em` max-width cap in SSR so Reading sizes > 16px scale cleanly.
		const blockHtml = render("```mermaid\ngraph TD\nA --> B\n```");
		assert.match(blockHtml, /max-width:[\d.]+em/, "holder uses em max-width cap");

		// Real Temml trust: false gates reject \includegraphics and \style (both pass under trust: true).
		const blockedImg = renderMermaid('flowchart LR\nA["$$\\includegraphics{https://example.invalid/x.png}$$"]');
		assert.equal(blockedImg.error, null);
		assert.ok(!blockedImg.svg?.includes('class="pele-math"'));
		assert.ok(!blockedImg.svg?.includes("<img"));
		const blockedStyle = renderMermaid('flowchart LR\nA["$$\\style{color:red}{x}$$"]');
		assert.equal(blockedStyle.error, null);
		assert.ok(!blockedStyle.svg?.includes('class="pele-math"'));

		// maxSize caps giant \rule dimensions so a single expression cannot shrink the whole diagram.
		const cappedRule = mathBox('flowchart LR\nA["$$\\rule{9999em}{9999em}$$"]');
		assert.ok(cappedRule.svg.includes("25em"), "Temml maxSize clamps huge \\rule width");

		// Distinct idPrefix prevents accTitle ID collisions across charts.
		const titled1 = renderMermaid("flowchart LR\naccTitle: One\nA --> B", undefined, "c1");
		const titled2 = renderMermaid("flowchart LR\naccTitle: Two\nA --> B", undefined, "c2");
		assert.ok(titled1.svg?.includes("c1-title") && titled2.svg?.includes("c2-title"));

		const simpleH = mathBox('flowchart LR\nA["$$x$$"]').h;
		const fracH = mathBox('flowchart LR\nA["$$\\frac{a}{b}$$"]').h;
		const matrixH = mathBox('flowchart LR\nA["$$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$$"]').h;
		assert.ok(fracH > simpleH, `fraction (${fracH}) should be taller than variable (${simpleH})`);
		assert.ok(matrixH > fracH, `matrix (${matrixH}) should be taller than fraction (${fracH})`);

		// Exercise the real post-mount DOM probe path (getComputedStyle + getBoundingClientRect)
		// plus probe cleanup and throw-safe fallback to estimateMathSize.
		const prevDoc = globalThis.document;
		const prevGetCS = globalThis.getComputedStyle;
		const { document: domDoc } = parseHTML('<!doctype html><html><body><div class="lh-prose" id="holder"></div></body></html>');
		const holder = domDoc.getElementById("holder")!;
		let shouldThrow = false;
		const elemProto = Object.getPrototypeOf(Object.getPrototypeOf(holder)) as { getBoundingClientRect?: () => DOMRect };
		const prevRect = elemProto.getBoundingClientRect;
		elemProto.getBoundingClientRect = () => {
			if (shouldThrow) throw new Error("layout unavailable");
			return { width: 73.2, height: 29.4, top: 0, left: 0, bottom: 29.4, right: 73.2, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
		};
		try {
			globalThis.document = domDoc as unknown as Document;
			globalThis.getComputedStyle = ((el: Element) => ({ fontFamily: el === holder ? "Georgia, serif" : "monospace" })) as typeof getComputedStyle;
			const font = resolvedChartFont(holder);
			assert.equal(font, "Georgia, serif", "resolvedChartFont reads the passed holder, not another element");
			const measured = mathBox('flowchart LR\nA["$$x^2$$"]', font);
			assert.equal(measured.w, 76, "measured width (ceil 73.2 + 2px pad) reaches foreignObject");
			assert.equal(measured.h, 32, "measured height (ceil 29.4 + 2px pad) reaches foreignObject");
			assert.equal(domDoc.body.querySelector(".pele-math"), null, "DOM probe is removed after render");

			shouldThrow = true;
			const fallback = mathBox('flowchart LR\nA["$$x^2$$"]', font);
			assert.ok(fallback.w > 0 && fallback.h > 0, "probe error falls back to estimateMathSize instead of failing chart");
			assert.equal(domDoc.body.querySelector(".pele-math"), null, "DOM probe is removed even when measurement throws");
		} finally {
			elemProto.getBoundingClientRect = prevRect;
			globalThis.document = prevDoc;
			globalThis.getComputedStyle = prevGetCS;
		}
	});
});

describe("md-blocks — tables", () => {
	it("keeps the real table, scroller and rich cell contents on both message and tool-content paths", () => {
		const md = "| Topic | Details |\n| --- | --- |\n| `foo_bar` | **Bold** prose that can wrap. |\n| $x^2$ | [Guide](https://example.invalid/guide) |";
		for (const html of [render(md), renderToStaticMarkup(<ToolContentResponse mode="static">{md}</ToolContentResponse>)]) {
			const { document } = parseHTML(html);
			const wrapper = document.querySelector('[data-testid="md-table"]')!;
			const table = wrapper.querySelector('table[data-streamdown="table"]')!;
			assert.equal(table.parentElement?.className, "overflow-x-auto");
			assert.ok(table.classList.contains("w-full"), "the unlayered sizing rule, not a renderer rewrite, controls width");
			assert.equal(table.querySelectorAll("tr").length, 3);
			assert.equal(table.querySelectorAll("th").length, 2);
			assert.equal(table.querySelectorAll("td").length, 4);
			assert.equal(table.querySelector("code")?.textContent, "foo_bar");
			assert.equal(table.querySelector("strong")?.textContent, "Bold");
			assert.equal(table.querySelector(".katex[data-tex]")?.getAttribute("data-tex"), "x^2");
			assert.ok(table.textContent.includes("Guide"), "link text survives the normal link-safety renderer");
			assert.equal(wrapper.querySelectorAll('button[aria-label="Copy table"]').length, 1);
		}
	});

});

describe("md-blocks — codeSource (pure)", () => {
	it("extracts the fence source from string children and element-wrapped children", () => {
		assert.equal(codeSource("const x = 1;"), "const x = 1;");
		assert.equal(codeSource(<span>const x = 1;</span>), "const x = 1;");
	});
});

describe("session-scoped overlays (chrome-melt wave, 2026-09-19)", () => {
	it("chartSize reads the viewBox from a rendered svg (fallback for degenerate ones)", () => {
		assert.deepEqual(
			chartSize('<svg viewBox="0 0 900 700" xmlns="..."></svg>'),
			{ w: 900, h: 700 },
		);
		assert.deepEqual(chartSize("<svg></svg>"), { w: 600, h: 400 });
	});
});

describe("md-blocks — key-idea callouts (GitHub alerts, owner round 2026-10-07)", () => {
	it("all five GitHub markers box identically — one device, one meaning", () => {
		for (const kind of ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]) {
			const html = render(`> [!${kind}]\n> Load-bearing words.`);
			assert.ok(html.includes('data-testid="md-callout"'), `${kind} boxes`);
			assert.ok(html.includes(`data-alert-kind="${kind.toLowerCase()}"`), `${kind} kind recorded`);
			assert.ok(!html.includes(`[!${kind}]`), `${kind} marker never leaks`);
		}
	});

	it("a standalone-marker callout (blank quote line) drops the empty paragraph", () => {
		const html = render("> [!IMPORTANT]\n>\n> The payoff lands here.");
		assert.ok(html.includes('data-testid="md-callout"'));
		assert.match(html, /The payoff lands here\./);
		assert.ok(!html.includes("[!IMPORTANT]"));
	});

	it("multi-paragraph callouts keep their structure", () => {
		const html = render("> [!IMPORTANT]\n> First the truth.\n>\n> Then the payoff.");
		assert.match(html, /First the truth\./);
		assert.match(html, /Then the payoff\./);
		assert.ok((html.match(/<p>/g) ?? []).length >= 2, "both paragraphs render inside the box");
	});

	it("plain blockquotes pass through untouched — no box for ordinary quotes", () => {
		const html = render("> Just an ordinary quote.");
		assert.ok(!html.includes('data-testid="md-callout"'), "no callout box");
		assert.match(html, /Just an ordinary quote\./);
	});
});

describe("parseAlertMarker (pure)", () => {
	it("non-paragraph openers and marker-less text return null", async () => {
		const { parseAlertMarker } = await import("../components/md-blocks.tsx");
		assert.equal(parseAlertMarker("just text"), null);
		assert.equal(parseAlertMarker(null), null);
		// a leading <em> node, not a paragraph: no crash, no alert
		const em = { type: "em", props: { children: "x" } } as never;
		assert.equal(parseAlertMarker(em), null);
	});
});

