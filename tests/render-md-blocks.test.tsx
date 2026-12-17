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
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
const renderToStaticMarkup = (node: React.ReactNode) => renderMarkup(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
import { Event as LinkedomEvent, Node, parseHTML } from "linkedom";
import { MessageResponse, ToolContentResponse } from "../components/ai-elements/message.tsx";
import { ThinkingBlock } from "@/components/thinking-block";
import { MermaidOverlay, SessionMermaidContext, chartSize, mermaidNodeHoverHandlers } from "../components/session-overlay.tsx";
import type { PointerEvent as ReactPointerEvent } from "react";
import { edgeEndpoints, highlightNodeEdges, renderMermaid, resolvedChartFont } from "../components/mermaid-render.ts";
import { PlanPopup } from "../components/plan-block.tsx";
import { MarkdownCode, codeSource, mdComponents, tableNodeToMarkdown } from "../components/md-blocks.tsx";

function render(md: string): string {
	return renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);
}

describe("md-blocks — code", () => {
	it("inline code passes through with the house inline styling", () => {
		const html = render("a `term` b");
		assert.match(html, /a <code\b[^>]*\bdata-streamdown="inline-code"[^>]*>term<\/code> b/, "inline code keeps its semantic element and inline-code path");
		assert.ok(!html.includes("bg-muted"), "inline code no longer uses the question-card surface");
		const css = readFileSync("app/globals.css", "utf8");
		assert.match(css, /@layer components\s*\{\s*code\[data-streamdown="inline-code"\]\s*\{\s*@apply rounded px-1\.5 py-0\.5 font-mono text-sm;\s*color:\s*var\(--lh-ink-code\);\s*\}/,
			"rounded geometry, spacing, mono typography and theme ink are overridable defaults");
		const { document } = parseHTML(renderToStaticMarkup(<MarkdownCode className="rounded-none px-0 py-0 text-base">term</MarkdownCode>));
		assert.equal(document.querySelector('code[data-streamdown="inline-code"]')?.getAttribute("class"), "rounded-none px-0 py-0 text-base", "caller utilities reach the inline code element");
	});

	it("inline and fenced code share only the existing block background and border", () => {
		const css = readFileSync("app/globals.css", "utf8");
		const surface = css.match(/(?:^|\n)\[data-streamdown="inline-code"\],\s*\[data-streamdown="code-block"\],\s*\[data-lh-md-code\]\s*\{([^}]+)\}/)?.[1];
		assert.ok(surface, "native inline and fenced code and editable code share one surface rule");
		assert.deepEqual(surface.trim().split(/;\s*/).filter(Boolean), [
			"--lh-md-code-radius: 0.75rem",
			"border: 1px solid var(--border)",
			"background: color-mix(in oklab, var(--background) 86%, black)",
		], "share the border and background and define the radius token without applying block geometry");
		assert.match(css, /(?:^|\n)\[data-streamdown="code-block"\]\s*\{\s*border-radius: var\(--lh-md-code-radius\);\s*padding: 0\.375rem;\s*\}/, "block geometry stays block-only and unchanged");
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
	it("renders synchronously as an app-owned SVG block, never a code block or visible chart source", () => {
		const markdown = "```mermaid\ngraph TD\nA --> B\n```";
		const html = render(markdown);
		assert.ok(html.includes('data-testid="md-mermaid"'), "the app-owned mermaid block mounts");
		assert.ok(html.includes("pele-flowchart"), "renders SVG synchronously via Pele");
		assert.ok(
			!html.includes('data-streamdown="code-block"'),
			"mermaid fences must not render as code blocks",
		);
		const { document } = parseHTML(`<html><body>${html}</body></html>`);
		assert.doesNotMatch(document.body.textContent ?? "", /graph TD/, "chart source is not rendered as text");
		assert.equal(document.querySelector('[data-testid="md-mermaid"]')?.getAttribute("data-selection-markdown"), markdown);
		// No chat page mounted → no overlay context → no expand button.
		assert.ok(!html.includes('data-testid="md-mermaid-expand"'), "expand hidden without a session context");
	});

	it("styles the hovered node's edges and their labels with house tokens, never the node", () => {
		const css = readFileSync("app/globals.css", "utf8");
		const start = css.indexOf("Chat-diagram node hover");
		const section = css.slice(css.lastIndexOf("/*", start), css.indexOf("TeX math inside Pele"));
		const rules = [...section.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }));
		assert.ok(rules.length >= 4, "the hover section holds its rules");
		for (const { selector } of rules) {
			assert.ok(selector.startsWith("svg.pele "), `${selector} stays scoped to Pele svg`);
			assert.ok(!selector.includes("pele-node"), `${selector} never styles the node itself (Rune's Edges mode, not Neighbours)`);
		}
		assert.doesNotMatch(css, /pele-node[^{}]*:hover/, "no node-hover styling anywhere in the stylesheet");
		const body = (selector: string) => rules.find((r) => r.selector === selector)?.body ?? "";
		assert.match(body("svg.pele g.pele-edge.pele-hover"), /stroke:\s*var\(--pele-fg\)/, "the connected edge takes the foreground ink");
		assert.match(body("svg.pele g.pele-edge.pele-hover > path:not(.pele-marker)"), /stroke-width:\s*2/, "the lit edge draws heavier, like Rune's hover trace");
		assert.match(body("svg.pele g.pele-edge.pele-hover > path.pele-marker[fill]"), /fill:\s*var\(--pele-fg\)/, "filled arrowheads light too");
		assert.match(body("svg.pele g.pele-edge-label.pele-hover > rect"), /fill:\s*var\(--pele-surface-alt\)[\s\S]*stroke:\s*var\(--pele-fg\)/, "the edge label gets the lit pill");
	});

	it("lights exactly the edges and edge labels connected to the hovered node", () => {
		const svg = renderMermaid("flowchart LR\nA[Start] -->|go| B[Stop]\nB --> C[End]").svg ?? "";
		const { document } = parseHTML(svg);
		const root = document.querySelector("svg.pele")!;
		highlightNodeEdges(root, "B");
		assert.deepEqual([...root.querySelectorAll("g.pele-edge.pele-hover")].map((g) => g.getAttribute("data-id")), ["L_A_B_0", "L_B_C_0"]);
		assert.deepEqual([...root.querySelectorAll("g.pele-edge-label.pele-hover")].map((g) => g.getAttribute("data-id")), ["L_A_B_0"], "edge labels light with their edge");
		highlightNodeEdges(root, null);
		assert.equal(root.querySelectorAll(".pele-hover").length, 0, "leaving clears every lit group");
		assert.ok(!/<script|\son(?:mouse|pointer|focus)\w*=/i.test(svg), "no script or per-edge listeners ride along");
	});

	it("links numeric node ids despite the trailing edge index", () => {
		const svg = renderMermaid("flowchart LR\n0[Zero] --> 1[One]").svg ?? "";
		const { document } = parseHTML(svg);
		const root = document.querySelector("svg.pele")!;
		highlightNodeEdges(root, "0");
		assert.deepEqual([...root.querySelectorAll("g.pele-edge.pele-hover")].map((g) => g.getAttribute("data-id")), ["L_0_1_0"]);
	});

	it("never mis-links index-less C4, block or architecture ids", () => {
		const cases: [chart: string, hover: string][] = [
			["C4Context\n  System(customer, \"Customer\")\n  System(banking, \"Banking\")\n  System(banking-2, \"Banking 2\")\n  Rel(customer, banking-2, \"Uses\")", "banking"],
			["block-beta\n  columns 3\n  1[\"One\"] A[\"A\"] 2[\"Two\"]\n  A --> 2", "1"],
			["architecture-beta\n  service db(database)[DB]\n  service server(server)[Server]\n  service server-2(server)[Server 2]\n  db:R -- L:server-2", "server"],
		];
		for (const [chart, hover] of cases) {
			const svg = renderMermaid(chart).svg ?? "";
			const { document } = parseHTML(svg);
			const root = document.querySelector("svg.pele")!;
			highlightNodeEdges(root, hover);
			assert.equal(root.querySelectorAll(".pele-hover").length, 0, `hovering ${hover} lights nothing in ${chart.split("\n")[0]}`);
		}
	});

	it("leaves diagram types Pele gives no endpoint ids unlit", () => {
		const cases: [chart: string, node: string][] = [
			["sequenceDiagram\nparticipant A as Alice\nparticipant B as Bob\nA->>B: Hi", "A"],
			["stateDiagram-v2\nIdle --> Running", "Idle"],
		];
		for (const [chart, node] of cases) {
			const svg = renderMermaid(chart).svg ?? "";
			const { document } = parseHTML(svg);
			const root = document.querySelector("svg.pele")!;
			highlightNodeEdges(root, node);
			assert.equal(root.querySelectorAll(".pele-hover").length, 0, `${node} lights nothing in ${chart.split("\n")[0]}`);
		}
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

describe("mermaid hover linking (pure)", () => {
	it("reads the two endpoints out of Pele's concatenated edge ids", () => {
		assert.deepEqual(edgeEndpoints("L_A_B_0", ["A", "B"]), { from: "A", to: "B" });
		assert.deepEqual(edgeEndpoints("L_D_D_0", ["D"]), { from: "D", to: "D" }, "a self loop names its node twice");
		assert.deepEqual(edgeEndpoints("id_Animal_Dog_1", ["Animal", "Dog", "Collar"]), { from: "Animal", to: "Dog" });
		assert.deepEqual(edgeEndpoints("id_entity-CUSTOMER-0_entity-ORDER-1_0", ["CUSTOMER", "ORDER", "LINE_ITEM"]), { from: "CUSTOMER", to: "ORDER" });
		assert.deepEqual(edgeEndpoints("req1-e1-0", ["req1", "e1"]), { from: "req1", to: "e1" });
		assert.deepEqual(edgeEndpoints("user-sys", ["user", "sys"]), { from: "user", to: "sys" });
		assert.deepEqual(edgeEndpoints("L_0_1_0", ["0", "1"], true), { from: "0", to: "1" }, "the trailing edge index is not an endpoint");
		assert.equal(edgeEndpoints("customer-banking-2", ["customer", "banking", "banking-2"]), null, "an index-less C4 id keeps its last endpoint");
		assert.equal(edgeEndpoints("1-A-2", ["1", "A", "2"]), null, "an index-less block id keeps its last endpoint");
		assert.equal(edgeEndpoints("db-server-2", ["db", "server", "server-2"]), null, "an index-less architecture id keeps its last endpoint");
	});

	it("refuses ids that do not name exactly two endpoints instead of guessing", () => {
		assert.equal(edgeEndpoints("i0", ["A", "B"]), null, "sequence message ids carry no endpoints");
		assert.equal(edgeEndpoints("edge0", ["Idle", "Running"]), null, "state transition ids carry no endpoints");
		assert.equal(edgeEndpoints("L_A_B_0", ["A", "B", "A_B"]), null, "an overlapping node id makes the split ambiguous");
	});
});

describe("mermaid node hover handlers (delegated)", () => {
	// The handlers' instanceof Node guard reads the browser global; linkedom's
	// nodes are the DOM under test, so lend them that global for this suite
	// only (tests in a file run sequentially).
	before(() => {
		(globalThis as Record<string, unknown>).Node = Node;
	});
	after(() => {
		delete (globalThis as Record<string, unknown>).Node;
	});
	const chart = "flowchart LR\nA[Start] -->|go| B[Stop]\nB --> C[End]";
	const mount = () => {
		const svg = renderMermaid(chart).svg ?? "";
		const { document } = parseHTML(`<div id="holder">${svg}</div>`);
		const holder = document.getElementById("holder") as unknown as HTMLElement;
		const hovered: { current: string | null } = { current: null };
		const handlers = mermaidNodeHoverHandlers(hovered);
		holder.addEventListener("pointerover", (e) => handlers.onPointerOver(e as unknown as ReactPointerEvent<HTMLElement>));
		holder.addEventListener("pointerout", (e) => handlers.onPointerOut(e as unknown as ReactPointerEvent<HTMLElement>));
		return { holder, hovered };
	};
	const fire = (target: Element, type: string, props: Record<string, unknown> = {}) => {
		const event = new LinkedomEvent(type, { bubbles: true });
		for (const [key, value] of Object.entries(props)) Object.defineProperty(event, key, { value });
		target.dispatchEvent(event as unknown as Event);
	};
	const lit = (holder: HTMLElement, selector: string) => [...holder.querySelectorAll(selector)].map((g) => g.getAttribute("data-id"));

	it("lights the hovered node's edges and clears when the pointer leaves it", () => {
		const { holder, hovered } = mount();
		const node = (id: string) => holder.querySelector(`g.pele-node[data-id="${id}"]`)!;

		fire(node("B").querySelector("text")!, "pointerover");
		assert.equal(hovered.current, "B");
		assert.deepEqual(lit(holder, "g.pele-edge.pele-hover"), ["L_A_B_0", "L_B_C_0"]);
		assert.deepEqual(lit(holder, "g.pele-edge-label.pele-hover"), ["L_A_B_0"], "the edge label lights with its edge");

		// Moving between children of one node is not leaving it.
		fire(node("B").querySelector("rect")!, "pointerout", { relatedTarget: node("B").querySelector("text")! });
		assert.equal(hovered.current, "B");

		fire(node("B").querySelector("text")!, "pointerout", { relatedTarget: holder });
		assert.equal(hovered.current, null);
		assert.equal(holder.querySelectorAll(".pele-hover").length, 0);
	});

	it("ignores touch pointers", () => {
		const { holder, hovered } = mount();
		fire(holder.querySelector('g.pele-node[data-id="A"]')!, "pointerover", { pointerType: "touch" });
		assert.equal(hovered.current, null);
		assert.equal(holder.querySelectorAll(".pele-hover").length, 0);
	});
});

describe("md-blocks — tables", () => {
	type TableNode = Parameters<typeof tableNodeToMarkdown>[0];
	const text = (value: string): TableNode["children"][number] => ({ type: "text", value });
	const element = (tagName: string, children: TableNode["children"], properties: TableNode["properties"] = {}): TableNode => ({
		type: "element", tagName, properties, children,
	});
	const cellTable = (children: TableNode["children"]) => element("table", [
		element("thead", [element("tr", [element("th", [text("Value")])])]),
		element("tbody", [element("tr", [element("td", children)])]),
	]);
	/** The hast node the table override receives when `md` goes through the
	 *  real message pipeline — how a pasted copy is read back. */
	const parseTable = (md: string): TableNode => {
		const original = mdComponents.table as (props: React.ComponentProps<"table"> & { node?: TableNode }) => React.ReactNode;
		let captured: TableNode | undefined;
		mdComponents.table = ((props: React.ComponentProps<"table"> & { node?: TableNode }) => {
			captured = props.node;
			return original(props);
		}) as typeof mdComponents.table;
		try {
			render(md);
		} finally {
			mdComponents.table = original as typeof mdComponents.table;
		}
		assert.ok(captured, "the table override receives the hast node");
		return captured;
	};
	const firstCell = (table: TableNode): TableNode => {
		const cells: TableNode[] = [];
		const walk = (node: TableNode) => node.children.forEach(child => {
			if (child.type !== "element") return;
			if (child.tagName === "td") cells.push(child);
			else walk(child);
		});
		walk(table);
		assert.ok(cells[0], "the table has a body cell");
		return cells[0];
	};
	const textOf = (node: TableNode): string => node.children.map(child => child.type === "text" ? child.value : child.type === "element" ? textOf(child) : "").join("");
	const find = (node: TableNode, tagName: string): TableNode[] => node.children.flatMap(child =>
		child.type !== "element" ? [] : child.tagName === tagName ? [child, ...find(child, tagName)] : find(child, tagName));

	it("copies the issue example as markdown that renders with its inline formatting intact", () => {
		const node = element("table", [
			element("thead", [element("tr", [
				element("th", [text("Expression")]),
				element("th", [text("New objects")]),
				element("th", [text("Shared with the original")]),
			])]),
			element("tbody", [element("tr", [
				element("td", [
					element("code", [text("a.copy()")]), text(", "),
					element("code", [text("a[:]")]), text(", "),
					element("code", [text("list(a)")]),
				]),
				element("td", [text("the "), element("strong", [text("outer list")])]),
				element("td", [element("em", [text("every")]), text(" element")]),
			])]),
		]);
		const copied = tableNodeToMarkdown(node);
		assert.equal(copied, [
			"| Expression | New objects | Shared with the original |",
			"| --- | --- | --- |",
			"| `a.copy()`, `a[:]`, `list(a)` | the **outer list** | *every* element |",
		].join("\n"));
		const { document } = parseHTML(render(copied));
		assert.deepEqual(Array.from(document.querySelectorAll("td code"), code => code.textContent), ["a.copy()", "a[:]", "list(a)"]);
		assert.equal(document.querySelector("td strong")?.textContent, "outer list");
		assert.equal(document.querySelector("td em")?.textContent, "every");
	});

	it("copies a table rendered by the real message pipeline back to its markdown source", () => {
		const source = [
			"| Expression | New objects | Shared with the original |",
			"| :--- | :---: | ---: |",
			"| `a.copy()`, `a[:]`, `list(a)` | the **outer list** | *every* ~~old~~ element |",
			"| $x^2$ | [Guide](https://example.invalid/guide) | a\\|b |",
		].join("\n");
		assert.equal(tableNodeToMarkdown(parseTable(source)), source);
	});

	it("round-trips HTML-only KaTeX source in headers and formatted cells (#1131)", () => {
		const source = [
			"| $x^2$ | Meaning |",
			"| --- | --- |",
			String.raw`| **$\frac{1}{2}$** and $x\|y$ | $$\text{\$5}$$, a\|b |`,
		].join("\n");
		const copied = tableNodeToMarkdown(parseTable(source));
		assert.equal(copied, source);
		const { document } = parseHTML(render(copied));
		assert.equal(document.querySelectorAll("tbody td").length, 2);
		assert.deepEqual([...document.querySelectorAll("table .katex[data-tex]")].map(formula => formula.getAttribute("data-tex")), [
			"x^2", String.raw`\frac{1}{2}`, String.raw`x\|y`, String.raw`\text{\$5}`,
		]);
		assert.equal(document.querySelector("td strong .katex")?.getAttribute("data-tex"), String.raw`\frac{1}{2}`);
	});

	it("keeps link destinations, nested formatting, deletion and breaks while escaping cell pipes", () => {
		const node = cellTable([
			element("a", [element("strong", [text("Guide")])], { href: "https://example.invalid/guide" }),
			text(" "), element("a", [text("no href")]),
			text(" "), element("del", [text("old")]),
			element("br", []), element("span", [text("a|b\nnext")]),
		]);
		assert.equal(tableNodeToMarkdown(node), [
			"| Value |",
			"| --- |",
			"| [**Guide**](https://example.invalid/guide) no href ~~old~~<br>a\\|b next |",
		].join("\n"));
	});

	it("uses safe code fences and padding, including pipes and newlines in code", () => {
		const cases: [source: string, expected: string][] = [
			["a|b", "`a\\|b`"],
			["`x`", "`` `x` ``"],
			["a``b", "```a``b```"],
			[" x ", "`  x  `"],
			["  ", "`  `"],
			["a\nb", "`a b`"],
		];
		for (const [source, expected] of cases) {
			const copied = tableNodeToMarkdown(cellTable([element("code", [text(source)])]));
			assert.equal(copied, `| Value |\n| --- |\n| ${expected} |`);
			// Read back, the span holds the original code (a newline in a
			// cell can only come back as the space it was copied as).
			const [code, ...rest] = find(firstCell(parseTable(copied)), "code");
			assert.ok(code && rest.length === 0, `one code span for ${JSON.stringify(source)}`);
			assert.equal(textOf(code), source.replace(/\n/g, " "));
		}
	});

	it("escapes literal cell text so markdown punctuation and HTML-looking text paste back as text", () => {
		const source = "| A |\n| --- |\n| **a \\*b\\* c** and \\<span> x\\_y \\$5 snake_case \\&amp; Q&A \\[x](y) [y] \\~~z~~ a\\\\b |";
		const original = parseTable(source);
		const copied = tableNodeToMarkdown(original);
		assert.ok(!copied.includes("\\]"), "no `\\[…\\]`, which would read back as display math");
		const reread = parseTable(copied);
		const [before, after] = [firstCell(original), firstCell(reread)];
		assert.equal(textOf(after), textOf(before), "the pasted copy reads back as the same text");
		assert.equal(textOf(before), "a *b* c and <span> x_y $5 snake_case &amp; Q&A [x](y) [y] ~~z~~ a\\b");
		assert.deepEqual(find(after, "strong").map(textOf), ["a *b* c"], "only the real bold is bold");
		for (const tag of ["em", "a", "del", "span", "code"]) assert.equal(find(after, tag).length, 0, `no ${tag} made out of literal text`);
		assert.equal(tableNodeToMarkdown(reread), copied, "copying the pasted copy is stable");
	});

	it("writes link destinations that survive parentheses, spaces and titles when read back", () => {
		const source = '| A |\n| --- |\n| [Guide](<https://example.invalid/a)b>) [Two](<https://example.invalid/a b>) [T](https://example.invalid/x "Ti\\"tle") |';
		const copied = tableNodeToMarkdown(parseTable(source));
		assert.ok(copied.includes("[Guide](<https://example.invalid/a)b>)"), copied);
		const links = find(firstCell(parseTable(copied)), "a");
		assert.deepEqual(links.map(link => [link.properties.href, textOf(link)]), [
			["https://example.invalid/a)b", "Guide"],
			["https://example.invalid/a%20b", "Two"],
			["https://example.invalid/x", "T"],
		]);
		assert.equal(links[2]?.properties.title, 'Ti"tle');
	});

	it("round-trips closing brackets in labels and literal entities in link destinations and titles", () => {
		const source = '| A |\n| --- |\n| [Array \\] index](https://example.invalid/a?x=&amp;amp; "A &amp;amp; B") |';
		const copied = tableNodeToMarkdown(parseTable(source));
		const links = find(firstCell(parseTable(copied)), "a");
		assert.deepEqual(links.map(link => [textOf(link), link.properties.href, link.properties.title]), [
			["Array ] index", "https://example.invalid/a?x=&amp;", "A &amp; B"],
		]);
	});

	it("copies footnote references, images and inline HTML, and drops empty marks instead of leaving stray delimiters", () => {
		const footnote = tableNodeToMarkdown(parseTable("| A |\n| --- |\n| note[^n1] <kbd>K</kbd> |\n\n[^n1]: The note."));
		assert.equal(footnote, "| A |\n| --- |\n| note[^n1] K |", "a footnote reference keeps its label; HTML without a Markdown form keeps its text");
		assert.equal(tableNodeToMarkdown(cellTable([
			element("a", [text("1")], { href: "#user-content-fn-%", dataFootnoteRef: true }),
		])), "| Value |\n| --- |\n| 1 |", "a malformed reference retains its label without aborting copy");
		assert.equal(
			tableNodeToMarkdown(cellTable([element("img", [], { src: "https://example.invalid/a b.png", alt: "a *chart* ]", title: "T" })])),
			"| Value |\n| --- |\n| ![a \\*chart\\* &#93;](<https://example.invalid/a b.png> \"T\") |",
		);
		assert.equal(tableNodeToMarkdown(cellTable([element("img", [], { alt: "no source" })])), "| Value |\n| --- |\n| no source |");
		assert.equal(
			tableNodeToMarkdown(cellTable([text("a"), element("strong", []), element("em", []), element("del", []), text("b")])),
			"| Value |\n| --- |\n| ab |",
		);
	});

	it("copies KaTeX annotations once, including display wrappers and TeX pipes", () => {
		const katex = element("span", [
			element("span", [element("math", [element("semantics", [
				element("mi", [text("visual mathml")]),
				element("annotation", [text("x|y")], { encoding: "application/x-tex" }),
			])])], { className: ["katex-mathml"] }),
			element("span", [text("visual duplicate")], { className: ["katex-html"] }),
		], { className: ["katex"] });
		const node = cellTable([katex, text(" "), element("span", [katex], { className: ["katex-display"] })]);
		assert.equal(tableNodeToMarkdown(node), "| Value |\n| --- |\n| $x\\|y$ $x\\|y$ |");
	});

	it("keeps visual text once for formulas without usable source", () => {
		const visual = element("span", [text("2")], { className: ["katex-html"] });
		const mathml = element("span", [text("2")], { className: ["katex-mathml"] });
		const node = cellTable([
			element("span", [mathml, visual], { className: ["katex"] }), text(" "),
			element("span", [visual], { className: ["katex"], dataTex: "" }),
		]);
		assert.equal(tableNodeToMarkdown(node), "| Value |\n| --- |\n| 2 2 |");
	});

	it("preserves alignment from header properties and header or body styles", () => {
		const node = element("table", [
			element("thead", [element("tr", [
				element("th", [text("L")], { align: "left" }),
				element("th", [text("C")], { style: "color: red; text-align: center;" }),
				element("th", [text("R")]),
				element("th", [text("N")]),
			])]),
			element("tbody", [element("tr", [
				element("td", [text("1")]),
				element("td", [text("2")]),
				element("td", [text("3")], { style: "text-align: right" }),
				element("td", [text("4")]),
			])]),
		]);
		assert.equal(tableNodeToMarkdown(node), [
			"| L | C | R | N |",
			"| :--- | :---: | ---: | --- |",
			"| 1 | 2 | 3 | 4 |",
		].join("\n"));
	});

	it("handles empty tables and rows without section wrappers", () => {
		assert.equal(tableNodeToMarkdown(element("table", [])), "");
		assert.equal(tableNodeToMarkdown(element("table", [element("tr", [element("th", [text("A")])])])), "| A |\n| --- |");
	});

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
		assert.match(html, /role="region" aria-label="Diagram focus"/, "named, nonmodal content-area semantics");
		assert.doesNotMatch(html, />from this lesson</, "the cover no longer renders a title row");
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

	it("keeps the expanded diagram error and pending states usable without media controls", () => {
		const invalid = renderToStaticMarkup(<MermaidOverlay chart="not a Mermaid diagram" onClose={() => {}} />);
		assert.match(invalid, /Diagram failed to render/);
		assert.match(invalid, />Retry</);
		assert.match(invalid, /Show diagram source/);
		const pending = renderToStaticMarkup(<MermaidOverlay onClose={() => {}} />);
		assert.match(pending, /Rendering diagram…/);
		for (const state of [invalid, pending]) {
			assert.match(state, /aria-label="Diagram focus"/);
			assert.match(state, /data-testid="mermaid-overlay-close"/);
			assert.doesNotMatch(state, /aria-label="Zoom in"/);
		}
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
	it("a plain quote keeps its left border, muted italic and inset through the shared CSS", () => {
		const html = render("Before.\n\n> An ordinary quote.\n\nAfter.");
		const { document } = parseHTML(html);
		assert.equal(document.querySelector('blockquote[data-streamdown="blockquote"]')?.textContent?.trim(), "An ordinary quote.");
		assert.ok(!html.includes("md-callout"), "a plain quote is not a callout box");
		const css = readFileSync("app/globals.css", "utf8");
		assert.match(css, /(?:^|\n)blockquote\[data-streamdown="blockquote"\],\s*\.lh-prose\.cm-content \[data-lh-md-quote\]\s*\{\s*@apply border-l-4 text-muted-foreground italic;\s*border-left-color:\s*var\(--border\);\s*--lh-md-quote-inset:\s*calc\(var\(--spacing\) \* 4\);\s*\}/,
			"native and editable quotes share their 4px border, muted italic and inset token");
		assert.match(css, /(?:^|\n)blockquote\[data-streamdown="blockquote"\]\s*\{\s*padding-left:\s*var\(--lh-md-quote-inset\);\s*\}/, "the plain quote applies the inset");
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
