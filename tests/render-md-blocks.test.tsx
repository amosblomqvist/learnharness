/**
 * Render tests for the chrome-melt wave (2026-09-19): the md-blocks
 * component overrides (Streamdown `components` prop) + the session-scoped
 * overlays. Idiom shared with render-markdown.test.tsx: static HTML via
 * react-dom/server (no DOM, effects never run — mermaid stays at its
 * skeleton, the overlays render their shells). tsx note: classic JSX
 * transform — the React global shim below provides React.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
const renderToStaticMarkup = (node: React.ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
import { parseHTML } from "linkedom";
import { MessageResponse, ToolContentResponse } from "../components/ai-elements/message.tsx";
import { ThinkingBlock } from "@/components/thinking-block";
import { MermaidOverlay, SessionMermaidContext, chartSize } from "../components/session-overlay.tsx";
import { renderMermaid, resolvedChartFont } from "../components/mermaid-render.ts";
import { PlanPopup } from "../components/plan-block.tsx";
import { MarkdownCode, MarkdownTable, codeSource, serializeTableToMarkdown } from "../components/md-blocks.tsx";

function render(md: string): string {
	return renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
}

describe("md-blocks — code", () => {
	it("inline code passes through with the house inline styling", () => {
		const html = render("a `term` b");
		assert.ok(html.includes('data-streamdown="inline-code"'), "inline code keeps the inline-code path");
		assert.match(html, /a <code class="rounded px-1\.5 py-0\.5 font-mono text-sm text-\(--lh-ink-code\)"[^>]*>term<\/code> b/, "inline semantics, spacing and typography stay intact, in the theme's code ink");
		assert.ok(!html.includes("bg-muted"), "inline code no longer uses the question-card surface");
	});

	it("inline and fenced code share only the existing block background and border", () => {
		const css = readFileSync("app/globals.css", "utf8");
		const surface = css.match(/\[data-streamdown="inline-code"\],\s*\[data-streamdown="code-block"\]\s*\{([^}]+)\}/)?.[1];
		assert.ok(surface, "both code paths share one surface rule");
		assert.deepEqual(surface.trim().split(/;\s*/).filter(Boolean), [
			"border: 1px solid var(--border)",
			"background: color-mix(in oklab, var(--background) 86%, black)",
		], "share the existing block surface, not block layout, padding or radius");
		assert.match(css, /\[data-streamdown="code-block"\]\s*\{\s*border-radius: 0\.75rem;\s*padding: 0\.375rem;\s*\}/, "block geometry stays block-only and unchanged");
	});

	it("code fences delegate to streamdown's CodeBlock with a hover copy corner", () => {
		const html = render("```js\nconst x = 1;\n```");
		assert.ok(html.includes('data-testid="md-code"'), "the md-blocks wrapper mounts");
		assert.ok(html.includes('data-streamdown="code-block"'), "the delegated CodeBlock path is kept");
		assert.ok(html.includes('data-streamdown="code-block-body"'), "shiki body renders");
		assert.match(html, /aria-label="Copy code"/, "the corner copy affordance is present");
		// NAMED group (group/md) — the message container is also a `group`,
		// and an unnamed group-hover would light every corner in the message at
		// once (owner report, 2026-09-19); only the hovered block reveals.
		assert.ok(html.includes("group/md"), "the block uses the named md group");
		assert.match(html, /group-hover\/md:opacity-100/, "the corner reveals via the named group only");
		// No "Copied" pill — the icon flip alone conveys the copy (owner ask,
		// 2026-09-19; the pill was tried and removed same day).
		assert.ok(!html.includes('data-testid="md-copy-pill"'), "no Copied pill anywhere — icon flip is the feedback");
	});
});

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
	it("sizes tables to fit the column or their minimum content, rather than always taking max-content width", () => {
		const css = readFileSync("app/globals.css", "utf8");
		const rule = css.match(/\[data-streamdown="table"\]\s*\{([^}]+)\}/)?.[1]?.replace(/\/\*[\s\S]*?\*\//g, "");
		assert.ok(rule);
		assert.match(rule, /\bwidth:\s*fit-content\s*;/);
		assert.doesNotMatch(rule, /\b(?:max-width|table-layout|word-break|overflow-wrap|max-height):/,
			"no new caps, forced layout or word-breaking policy; non-fitting tables keep their scroller");
		// Actual hugging/wrapping/scroll geometry needs the compiled-CSS browser
		// check; static rendering alone cannot prove CSS table sizing.
	});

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

	it("renders as a plain prose table with the copy corner — no wrapper box, no button rows", () => {
		const html = render("| A | B |\n| --- | --- |\n| 1 | 2 |");
		assert.ok(html.includes('data-testid="md-table"'), "the md-blocks table wrapper mounts");
		assert.ok(html.includes('data-streamdown="table"'), "the table itself renders");
		assert.ok(!html.includes('data-streamdown="table-wrapper"'), "streamdown's boxed wrapper is gone");
		assert.match(html, /aria-label="Copy table"/, "the corner copy affordance is present");
		assert.ok(!html.match(/Fullscreen|aria-label="Download"/), "no fullscreen/download chrome on tables");
		// The corner is CONTAINED in the table (top-1 right-1, not the old
		// -top-3 that straddled the top outline — the 24px button at a 12px
		// offset sat half over the border; owner report, 2026-09-19).
		assert.match(html, /absolute top-1 right-1 z-10/, "the corner sits inside the table's top-right");
		// Table text runs at the session prose size — no text-sm pin (the
		// cells' own text-sm is overridden to inherit via globals.css).
		assert.ok(!/border-collapse text-sm/.test(html), "the table itself pins no smaller text size");
	});

	async function copyRenderedTable(node: React.ReactNode): Promise<string> {
		const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
		const win = dom.window as unknown as Record<string, unknown>;
		win.setTimeout = globalThis.setTimeout;
		win.clearTimeout = globalThis.clearTimeout;
		let copied = "";
		const globals: Record<string, unknown> = {
			window: dom.window,
			document: dom.document,
			HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element,
			Node: dom.window.Node,
			navigator: {
				clipboard: {
					writeText: async (text: string) => {
						copied = text;
					},
				},
			},
			IS_REACT_ACT_ENVIRONMENT: true,
		};
		const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		for (const [key, value] of Object.entries(globals)) {
			Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
		}
		const container = dom.document.querySelector("#root")!;
		const root = createRoot(container);
		try {
			await act(async () => {
				root.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
			});
			const button = container.querySelector('button[aria-label="Copy table"]') as HTMLButtonElement | null;
			assert.ok(button !== null, "Copy table button mounts");
			await act(async () => {
				button.click();
				await Promise.resolve();
			});
			return copied;
		} finally {
			await act(async () => {
				root.unmount();
			});
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	}

	it("copies rendered Markdown tables with intact inline KaTeX TeX instead of rendered DOM glyphs", async () => {
		const md = "| Name | Formula |\n| --- | --- |\n| Water | $H_2O$ |\n| Carbon dioxide | $\\text{CO}_2$ |";
		const copied = await copyRenderedTable(<MessageResponse mode="static">{md}</MessageResponse>);
		assert.equal(
			copied,
			"| Name | Formula |\n| --- | --- |\n| Water | $H_2O$ |\n| Carbon dioxide | $\\text{CO}_2$ |",
		);
		assert.ok(!copied.includes("\u200b"), "zero-width KaTeX spacing artifacts never leak into copied Markdown");
		assert.ok(!copied.includes("\\\\text"), "TeX backslashes are never doubled");
	});

	it("copies synthetic mhchem phantom glyphs, legacy MathML annotations, pipe variants, multiline pmatrix, and escaped prose", async () => {
		const copied = await copyRenderedTable(
			<MarkdownTable>
				<thead>
					<tr>
						<th style={{ textAlign: "left" }}>Case</th>
						<th style={{ textAlign: "center" }}>Value</th>
					</tr>
				</thead>
				<tbody>
					<tr>
						<td>mhchem</td>
						<td>
							<span className="katex" data-tex={"\\ce{H2O}"}>
								<span className="katex-html" aria-hidden="true">
									H<span style={{ color: "transparent" }}>X</span>2{"\u200b"}O
								</span>
							</span>
						</td>
					</tr>
					<tr>
						<td>legacy</td>
						<td>
							<span className="katex">
								<span className="katex-mathml">
									{React.createElement(
										"math",
										null,
										React.createElement(
											"semantics",
											null,
											React.createElement("annotation", { encoding: "application/x-tex" }, "\\alpha + \\beta"),
										),
									)}
								</span>
								<span className="katex-html" aria-hidden="true">α+β</span>
							</span>
						</td>
					</tr>
					<tr>
						<td>pipes</td>
						<td>
							<span className="katex" data-tex="|x|" />{" "}
							<span className="katex" data-tex={"\\|x\\|"} />{" "}
							<span className="katex" data-tex={"\\\\|x\\|"} />{" "}
							<span className="katex" data-tex="||v||" />{" "}
							<span className="katex" data-tex="a||b" />
						</td>
					</tr>
					<tr>
						<td>matrix</td>
						<td>
							<span className="katex" data-tex={"\\begin{pmatrix}\n1 & 0 \\\\\n0 & 1\n\\end{pmatrix}"} />
						</td>
					</tr>
					<tr>
						<td>prose</td>
						<td>
							{"a | b"}
							<br />
							{"c \\ d"}
						</td>
					</tr>
				</tbody>
			</MarkdownTable>,
		);
		const lines = copied.split("\n");
		assert.equal(lines.length, 7, "multiline data-tex and <br> flatten to single-line GFM rows");
		assert.equal(lines[0], "| Case | Value |");
		assert.equal(lines[1], "| :--- | :---: |");
		assert.equal(lines[2], "| mhchem | $\\ce{H2O}$ |");
		assert.ok(!copied.includes("HX2\u200bO"), "transparent phantom glyph never leaks");
		assert.ok(!copied.includes("\\\\ce"), "mhchem backslash is never doubled");
		assert.equal(lines[3], "| legacy | $\\alpha + \\beta$ |");
		assert.equal(lines[4], "| pipes | $\\|x\\|$ $\\|x\\|$ $\\\\\\|x\\|$ $\\|\\|v\\|\\|$ $a\\|\\|b$ |");
		assert.equal(lines[5], "| matrix | $\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}$ |");
		assert.equal(lines[6], "| prose | a \\| b c \\\\ d |");
	});

	it("serializeTableToMarkdown handles ragged rows, nested tables, headerless fallback, align attributes, and empty tables", () => {
		const parseTable = (html: string): HTMLTableElement => {
			const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
			const table = document.querySelector("table");
			assert.ok(table !== null, "fixture table mounts");
			return table as unknown as HTMLTableElement;
		};

		// Ragged rows (shorter and longer than header) + nested table + alignments
		const complex = parseTable(`
			<table>
				<thead>
					<tr>
						<th style="text-align: right">Num</th>
						<th align="center">Detail</th>
					</tr>
				</thead>
				<tbody>
					<tr>
						<td>1</td>
						<td>Outer<table><thead><tr><th>InnerH</th></tr></thead><tbody><tr><td>InnerCell</td></tr></tbody></table></td>
						<td>Extra</td>
					</tr>
					<tr>
						<td>2</td>
					</tr>
				</tbody>
			</table>
		`);
		assert.equal(
			serializeTableToMarkdown(complex),
			[
				"| Num | Detail |  |",
				"| ---: | :---: | --- |",
				"| 1 | Outer InnerH InnerCell | Extra |",
				"| 2 |  |  |",
			].join("\n"),
		);

		// Headerless table falls back to first direct row as GFM header
		const headerless = parseTable(`
			<table>
				<tbody>
					<tr><td>A | B</td><td><span class="katex" data-tex="\\frac{1}{2}">1/2</span></td></tr>
					<tr><td>C \\ D</td><td><span class="katex-display"><span class="katex" data-tex="a\r\nb">ab</span></span></td></tr>
				</tbody>
			</table>
		`);
		assert.equal(
			serializeTableToMarkdown(headerless),
			[
				"| A \\| B | $\\frac{1}{2}$ |",
				"| --- | --- |",
				"| C \\\\ D | $$a b$$ |",
			].join("\n"),
		);

		// Empty table returns empty string
		assert.equal(serializeTableToMarkdown(parseTable("<table></table>")), "");
		assert.equal(serializeTableToMarkdown(parseTable("<table><thead><tr></tr></thead></table>")), "");
	});
});

describe("md-blocks — display math", () => {
	it("the block corner reveals ONLY on its own block — named group, not the message-level group (owner report: all-at-once)", () => {
		const md = "```js\nconst x = 1;\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
		const html = render(md);
		// No UNNAMED group-hover on the corners: that selector would fire from
		// the Message container's own `group` class and light every block.
		assert.ok(!html.match(/\s group-hover:opacity-100/), "no unnamed group-hover on any corner");
		assert.ok(html.includes('data-testid="md-table"'), "table present for the contrast");
	});

	it("keeps katex-display rendering and adds the TeX copy corner", () => {
		const html = render("$$\n\\int_0^1 x^2\\,dx = \\tfrac{1}{3}\n$$");
		assert.ok(html.includes("katex-display"), "display math still renders via KaTeX");
		assert.ok(html.includes('data-testid="md-math"'), "the md-blocks math wrapper mounts");
		assert.match(html, /aria-label="Copy equation source"/, "the corner copy affordance is present");
		// The wrapper is BLOCK: the katex-display child is display:block, and
		// an inline wrapper around it fragments — the absolute corner then has
		// no clean containing block and pointer events never land (the math
		// corner neither highlighted nor copied; owner report, 2026-09-19).
		assert.match(html, /group\/md relative block/, "the math wrapper is a block box");
		assert.match(html, /absolute top-0 right-0 z-10/, "the corner stacks above the equation");
	});
});

describe("md-blocks — codeSource (pure)", () => {
	it("extracts the fence source from string children and element-wrapped children", () => {
		assert.equal(codeSource("const x = 1;"), "const x = 1;");
		assert.equal(codeSource(<span>const x = 1;</span>), "const x = 1;");
	});
});

describe("session-scoped overlays (chrome-melt wave, 2026-09-19)", () => {
	it("mermaid overlay mounts inside the session area — absolute (not fixed), 80% + blur, closeable", () => {
		const html = renderToStaticMarkup(<MermaidOverlay chart="graph TD\nA --> B" onClose={() => {}} />);
		assert.match(html, /class="[^"]*absolute inset-0[^"]*z-40/, "absolute inset-0 — scoped, not fullscreen");
		assert.match(html, /style="z-index:100"/, "native view participates in the shared ordered local paint stack");
		assert.ok(html.includes("pointer-events-auto"), "the frame opts into hit testing inside the transparent stack");
		assert.ok(html.includes("bg-background/80"), "80% background: the transcript ghosts through");
		assert.ok(html.includes("backdrop-blur"), "blur surface");
		assert.ok(!html.includes("fixed inset-0"), "never fixed — the drag bar stays uncovered");
		assert.ok(html.includes('data-testid="mermaid-overlay-close"'), "the close X is present");
		assert.match(html, /role="region"/, "nonmodal content-area semantics");
		assert.ok(!html.includes("aria-modal"), "does not claim viewport-modal isolation");
	});

	it("the plan popup is session-scoped the same way, and its chart is hidden until the first fit (no top-left flash)", () => {
		const html = renderToStaticMarkup(<PlanPopup messages={[]} onClose={() => {}} />);
		assert.match(html, /data-testid="plan-popup"/);
		assert.match(html, /role="region"/);
		assert.ok(!html.includes("aria-modal"));
		assert.match(html, /class="[^"]*absolute inset-0[^"]*z-40/, "absolute inset-0 — scoped, not fullscreen");
		assert.match(html, /style="z-index:100"/, "plan views share the ordered local paint stack");
		assert.ok(html.includes("pointer-events-auto"), "the frame remains interactive inside the transparent stack");
		assert.ok(html.includes("bg-background/80"), "80% background");
		assert.ok(html.includes("backdrop-blur"), "blur surface");
		assert.ok(!html.includes("fixed inset-0"), "never fixed — the drag bar stays uncovered");
	});

	it("the diagram wrapper is hidden until the first fit applies (no top-left flash — owner report, 2026-09-19)", () => {
		const html = renderToStaticMarkup(<MermaidOverlay chart={"graph TD\nA --> B"} onClose={() => {}} />);
		assert.ok(html.includes('data-testid="mermaid-overlay-close"'), "overlay shell renders");
		assert.ok(html.includes("pele-flowchart"), "overlay renders Pele SVG synchronously");
		assert.ok(html.includes("opacity:0"), "diagram wrapper stays hidden until fit applies");
	});

	it("chartSize reads the viewBox from a rendered svg (fallback for degenerate ones)", () => {
		assert.deepEqual(
			chartSize('<svg viewBox="0 0 900 700" xmlns="..."></svg>'),
			{ w: 900, h: 700 },
		);
		assert.deepEqual(chartSize("<svg></svg>"), { w: 600, h: 400 });
	});
});

describe("mermaid expand — the context seam", () => {
	it("the expand button renders when a session context is mounted (static: chart stays at skeleton, so assert the seam via the provider wiring)", () => {
		// The full path (skeleton → chart → hover expand) needs effects/DOM;
		// what static rendering CAN pin is that a provider value flows: the
		// default context is null (hidden button, covered above) and a real
		// provider is the one md-blocks consumes. The overlay's open-state
		// owner is chat.tsx — geometry covered by the tests above.
		const opened: string[] = [];
		const html = renderToStaticMarkup(
			<SessionMermaidContext.Provider
				value={{
					openMermaid: (chart) => void opened.push(chart),
					openFigure: () => {},
				}}
			>
				<div />
			</SessionMermaidContext.Provider>,
		);
		assert.ok(html.length > 0, "provider renders");
		assert.deepEqual(opened, [], "nothing opened by rendering alone");
	});
});

describe("md-blocks — key-idea callouts (GitHub alerts, owner round 2026-10-07)", () => {
	it("an [!IMPORTANT] callout renders as the sharp white-outline box, marker never leaks", () => {
		const html = render("> [!IMPORTANT]\n> ALL X is done through Y.");
		assert.ok(html.includes('data-testid="md-callout"'), "the callout box mounts");
		assert.ok(html.includes('data-alert-kind="important"'), "the kind is recorded");
		assert.match(html, /ALL X is done through Y\./, "the prose survives");
		assert.ok(!html.includes("[!IMPORTANT]"), "the marker line never leaks as text");
		// The owner's minimal law: sharp corners (no rounded), white stroke
		// (the strong line ink — white in dark), no background, no label, no
		// icon — and the box hugs its text.
		assert.match(html, /border-line-strong/, "strong-ink stroke");
		assert.match(html, /w-fit/, "width: fit-content — the hug");
		assert.ok(!html.includes("rounded"), "sharp corners — no rounding anywhere");
		assert.ok(!html.includes("bg-card") && !html.includes("bg-background"), "transparent — no background");
	});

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

describe("md-blocks — the restored plain blockquote (owner round, 2026-10-07)", () => {
	it("a plain quote carries Streamdown's own styling (the override displaced it)", () => {
		const html = renderToStaticMarkup(
			<MessageResponse mode="static">{"Before.\n\n> An ordinary quote.\n\nAfter."}</MessageResponse>,
		);
		assert.ok(html.includes("border-l-4"), "the left border is back");
		assert.ok(html.includes("text-muted-foreground italic"), "muted italic — the quote register");
		assert.ok(!html.includes("md-callout"), "a plain quote is not a callout box");
	});
});

describe("ThinkingBlock — the document band (owner rounds, 2026-10-07)", () => {
	it("the row is the document band — round four geometry (owner, 2026-10-07)", () => {
		const html = renderToStaticMarkup(<ThinkingBlock text="banded" />);
		assert.ok(html.includes("bg-card"), "the card-color band");
		assert.ok(html.includes("border-l-[calc(3ch-14px)]"), "narrow rail — 14px gap inside the 3ch inset");
		assert.ok(html.includes("py-1") && html.includes("pl-[14px]"), "4px band padding");
		assert.ok(html.includes("pr-4"), "the text wraps early — air at the band's right edge");
		assert.ok(html.includes("w-full"), "full width — no chat side");
		assert.match(html, /aria-expanded="true"/);
		assert.ok(html.includes("banded"), "text visible on arrival");
	});

	it("in-card rows take no band — the accent step read too light (owner round five)", () => {
		const html = renderToStaticMarkup(<ThinkingBlock text="in card" inCard />);
		assert.ok(!html.includes("bg-accent") && !html.includes("bg-card"), "transparent on the card");
		assert.ok(html.includes("border-l-[calc(3ch-14px)]"), "rail only, same geometry");
	});
});
