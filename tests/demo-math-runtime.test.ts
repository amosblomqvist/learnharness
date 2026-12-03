/**
 * The demo formula runtime (plan §5): the committed generated file matches
 * the installed KaTeX and the glue (§5.1), and the glue's rules — delimiters
 * and escapes (§5.7), skip zones, parse errors (§5.3), re-rendering only the
 * changed elements and the per-element budget (§5.8). Real KaTeX, linkedom
 * for the DOM; no browser (tests/demo-math-browser.test.ts covers Chromium).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import katex from "katex";
import { parseHTML } from "linkedom";
import {
	createMathRenderer,
	createRenderBudget,
	mathSkipped,
	mutationTargets,
	renderMathIn,
	splitMath,
} from "../lib/demo-math-glue.mjs";
import { DEMO_MATH_KATEX_VERSION, DEMO_MATH_RUNTIME } from "../lib/demo-math-runtime.generated.js";

const generator = fileURLToPath(new URL("../scripts/build-demo-math.mjs", import.meta.url));

type Part = { type: string; value?: string; tex?: string; display?: boolean };

describe("generated math runtime (§5.1)", () => {
	it("is up to date with the installed KaTeX and the glue (node scripts/build-demo-math.mjs --check)", () => {
		const result = spawnSync(process.execPath, [generator, "--check"], { encoding: "utf8", timeout: 60_000 });
		assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
	});

	it("is built from the chat's KaTeX version", () => {
		const installed = JSON.parse(fs.readFileSync("node_modules/katex/package.json", "utf8")).version;
		const pinned = JSON.parse(fs.readFileSync("package.json", "utf8")).dependencies.katex;
		assert.equal(DEMO_MATH_KATEX_VERSION, installed);
		assert.equal(DEMO_MATH_KATEX_VERSION, pinned);
	});

	it("is offline and self-contained: the 20 woff2 fonts inline, no font URLs, nothing that ends the script early", () => {
		assert.equal(DEMO_MATH_RUNTIME.match(/url\(data:font\/woff2;base64,/g)?.length, 20);
		assert.ok(!DEMO_MATH_RUNTIME.includes("url(fonts/"));
		assert.ok(!/https?:\/\//.test(DEMO_MATH_RUNTIME.replace(/http:\/\/www\.w3\.org\/[\w/.]+/g, "")), "no network URLs");
		const script = DEMO_MATH_RUNTIME.slice(DEMO_MATH_RUNTIME.indexOf("<script"));
		assert.equal(script.match(/<\/script/gi)?.length, 1, "only the closing tag");
		assert.ok(DEMO_MATH_RUNTIME.startsWith("<style data-lh-math>"));
		assert.ok(DEMO_MATH_RUNTIME.endsWith("</script>"));
	});

	it("runs in a document and renders its formulas", () => {
		const { window, document } = parseHTML(String.raw`<!doctype html><html><body><p>$\varphi_F$ lags $u_o$</p></body></html>`);
		const source = DEMO_MATH_RUNTIME.slice(DEMO_MATH_RUNTIME.indexOf("<script data-lh-math>") + "<script data-lh-math>".length, -"</script>".length);
		new Function("window", "document", "console", source)(window, document, { error() {}, warn() {} });
		assert.equal(document.querySelectorAll(".lh-math .katex").length, 2);
		assert.match(document.querySelector("p")!.textContent!, /lags/);
	});
});

describe("splitMath — delimiters and escapes (§5.7)", () => {
	const math = (text: string) => (splitMath(text) as Part[] | null)?.filter((p) => p.type === "math").map((p) => [p.tex, p.display]);

	it("reads $…$ inline and $$…$$ display, keeping the words around them", () => {
		assert.deepEqual(splitMath(String.raw`$u_f$ 滞后 $u_o$`), [
			{ type: "math", tex: "u_f", display: false },
			{ type: "text", value: " 滞后 " },
			{ type: "math", tex: "u_o", display: false },
		]);
		assert.deepEqual(math(String.raw`gain $$A = \frac{1}{2}$$ here`), [[String.raw`A = \frac{1}{2}`, true]]);
	});

	it("also accepts \\(…\\) and \\[…\\]", () => {
		assert.deepEqual(math(String.raw`\(x\) and \[y^2\]`), [["x", false], ["y^2", true]]);
	});

	it("follows the pandoc rule, so prices stay text", () => {
		assert.equal(splitMath("costs $5 and $10"), null);
		assert.equal(splitMath("$ x$"), null, "opener followed by a space");
		assert.equal(splitMath("$x $"), null, "closer preceded by a space");
		assert.equal(splitMath("$x$5"), null, "closer followed by a digit");
		assert.equal(splitMath("no math here"), null);
		assert.deepEqual(math("from $5 to $x$"), [["x", false]]);
	});

	it("makes \\$ a literal dollar, kept apart so a re-render cannot pair it", () => {
		assert.deepEqual(splitMath(String.raw`\$5 for $n$`), [
			{ type: "dollar" },
			{ type: "text", value: "5 for " },
			{ type: "math", tex: "n", display: false },
		]);
		assert.deepEqual(math(String.raw`$\$5$`), [[String.raw`\$5`, false]], "an escaped dollar inside math stays TeX");
	});
});

function dom(body: string) {
	return parseHTML(`<!doctype html><html><body>${body}</body></html>`).document;
}

function renderer(document: Document, errors: string[] = []) {
	return createMathRenderer(document, katex, (tex: string) => errors.push(tex));
}

describe("renderMathIn — the initial pass", () => {
	it("renders formulas with KaTeX's HTML output and records the TeX", () => {
		const document = dom(String.raw`<p id="p">Phase $\varphi_F = -11.6^\circ$ now</p>`);
		assert.equal(renderMathIn(document.body, renderer(document)), 1);
		const span = document.querySelector(".lh-math")!;
		assert.equal(span.getAttribute("data-tex"), String.raw`\varphi_F = -11.6^\circ`);
		assert.ok(span.querySelector(".katex-html"), "html output, like the chat");
		assert.ok(!span.querySelector(".katex-mathml"));
		assert.match(document.querySelector("#p")!.textContent!, /^Phase .* now$/);
	});

	it("leaves skip zones alone: svg, canvas, code, pre, form fields, scripts", () => {
		const document = dom(
			"<svg><text>$x$</text></svg><canvas>$x$</canvas><code>$x$</code><pre>$x$</pre>" +
				"<textarea>$x$</textarea><select><option>$x$</option></select><script>var a='$x$'</script><p>$y$</p>",
		);
		renderMathIn(document.body, renderer(document));
		assert.equal(document.querySelectorAll(".lh-math").length, 1);
		assert.equal(document.querySelector(".lh-math")!.getAttribute("data-tex"), "y");
		assert.equal(mathSkipped(document.querySelector("text")!), true);
		assert.equal(mathSkipped(document.querySelector("p")!), false);
	});

	it("reads adjacent text nodes as one run", () => {
		const document = dom('<p id="p"></p>');
		const p = document.querySelector("#p")!;
		p.appendChild(document.createTextNode("$a"));
		p.appendChild(document.createTextNode("+b$ done"));
		renderMathIn(document.body, renderer(document));
		assert.equal(document.querySelector(".lh-math")!.getAttribute("data-tex"), "a+b");
	});

	it("does not render a formula twice", () => {
		const document = dom("<p>$x$ and $y$</p>");
		const render = renderer(document);
		renderMathIn(document.body, render);
		assert.equal(renderMathIn(document.body, render), 0);
		assert.equal(document.querySelectorAll(".lh-math").length, 2);
	});

	it("an escaped dollar stays literal across re-renders", () => {
		const document = dom(String.raw`<p id="p">\$a\$ and $b$</p>`);
		const render = renderer(document);
		renderMathIn(document.body, render);
		renderMathIn(document.querySelector("#p")!, render);
		assert.deepEqual([...document.querySelectorAll(".lh-math")].map((el) => el.getAttribute("data-tex")), ["b"]);
		assert.match(document.querySelector("#p")!.textContent!, /^\$a\$ and /);
	});
});

describe("createMathRenderer — parse errors (§5.3) and the cache", () => {
	it("reports a formula KaTeX cannot parse once and shows it as red raw TeX", () => {
		const document = dom("<p>$\\frac{1$ and again $\\frac{1$</p>");
		const errors: string[] = [];
		renderMathIn(document.body, renderer(document, errors));
		assert.deepEqual(errors, ["\\frac{1"], "reported once per formula");
		const shown = document.querySelectorAll(".katex-error");
		assert.equal(shown.length, 2);
		assert.match(shown[0]!.getAttribute("style")!, /color:#cc0000/);
		assert.equal(shown[0]!.textContent, "\\frac{1");
	});

	it("reuses rendered HTML and keeps at most 500 formulas", () => {
		const document = dom("");
		const calls: string[] = [];
		const counting = { renderToString: (tex: string, options: object) => (calls.push(tex), katex.renderToString(tex, options)) };
		const render = createMathRenderer(document, counting, () => {});
		render("x", false);
		render("x", false);
		assert.deepEqual(calls, ["x"]);
		for (let i = 0; i < 500; i++) render(`y_{${i}}`, false);
		render("x", false);
		assert.equal(calls.filter((tex) => tex === "x").length, 2, "the oldest entry was evicted");
		render("y_{499}", false);
		assert.equal(calls.filter((tex) => tex === "y_{499}").length, 1, "recent entries stay");
	});
});

describe("mutationTargets — only what the demo changed (§5.8)", () => {
	it("maps characterData to the text's parent and childList to its target, outermost only", () => {
		const document = dom('<div id="outer"><p id="inner">x</p></div><span id="other">y</span>');
		const outer = document.querySelector("#outer")!;
		const inner = document.querySelector("#inner")!;
		const other = document.querySelector("#other")!;
		assert.deepEqual(mutationTargets([{ type: "characterData", target: other.firstChild }]), [other]);
		assert.deepEqual(mutationTargets([{ type: "childList", target: inner }, { type: "childList", target: inner }]), [inner]);
		assert.deepEqual(
			mutationTargets([{ type: "childList", target: inner }, { type: "childList", target: outer }, { type: "characterData", target: other.firstChild }]),
			[outer, other],
		);
	});

	it("drops detached targets", () => {
		const document = dom('<p id="p">x</p>');
		const p = document.querySelector("#p")!;
		const text = p.firstChild!;
		p.remove();
		assert.deepEqual(mutationTargets([{ type: "childList", target: p }]), []);
		assert.deepEqual(mutationTargets([{ type: "characterData", target: document.createTextNode("loose") }]), []);
		assert.equal(text.parentNode, p);
	});
});

describe("createRenderBudget — per element, per second (§5.8)", () => {
	it("pauses an element for the rest of the second, then resumes", () => {
		let now = 10_000;
		const allow = createRenderBudget(3, () => now);
		const a = {};
		const b = {};
		assert.deepEqual([allow(a), allow(a), allow(a), allow(a)], [true, true, true, false]);
		assert.equal(allow(b), true, "other elements keep their own budget");
		now = 10_999;
		assert.equal(allow(a), false);
		now = 11_000;
		assert.equal(allow(a), true, "the next second resumes");
	});
});
