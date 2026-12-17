import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Element, Root, Text } from "hast";
import {
	applyInlineDecoratorsToTree,
	INLINE_DECORATOR_CLASS,
	MAX_INLINE_DECORATIONS_PER_NODE,
	type InlineDecoratorEntry,
} from "../components/md-inline-decorators.ts";
import type { PluginInlineDecoratorScope } from "../src/core/plugins.ts";

function textNode(value: string): Text {
	return { type: "text", value };
}

function el(tagName: string, properties: Element["properties"], children: Array<Element | Text>): Element {
	return { type: "element", tagName, properties, children };
}

function root(...children: Array<Element | Text>): Root {
	return { type: "root", children };
}

function entry(
	id: string,
	match: InlineDecoratorEntry["decorator"]["match"],
	options: {
		pluginId?: string;
		scopes?: readonly PluginInlineDecoratorScope[];
		onError?: (error: unknown) => void;
	} = {},
): InlineDecoratorEntry {
	const pluginId = options.pluginId ?? "test-plugin";
	return {
		qualifiedId: `${pluginId}/${id}`,
		pluginId,
		scopes: options.scopes ?? ["teaching:settled", "practice:settled"],
		decorator: { id, match },
		reportError: options.onError ?? (() => {}),
	};
}

function findSpans(tree: Root): Element[] {
	const out: Element[] = [];
	const walk = (node: Root | Element) => {
		for (const child of node.children) {
			if (child.type !== "element") continue;
			if (child.tagName === "span" && child.properties?.dataPluginDecorator !== undefined) {
				out.push(child);
			}
			walk(child);
		}
	};
	walk(tree);
	return out;
}

function collectText(node: Root | Element | Text): string {
	if (node.type === "text") return node.value;
	return node.children.map((c) => (c.type === "text" || c.type === "element" ? collectText(c) : "")).join("");
}

describe("md-inline-decorators HAST transformer", () => {
	it("splits prose text nodes into plain selectable spans with strict attribute allowlist", () => {
		const tree = root(el("p", {}, [textNode("ATP powers active transport of ions.")]));
		const dec = entry("glossary", (text) => {
			const idx = text.indexOf("ATP");
			return idx >= 0 ? [{ start: idx, end: idx + 3, key: "atp" }] : [];
		});

		applyInlineDecoratorsToTree(tree, "teaching:settled", [dec]);

		const spans = findSpans(tree);
		assert.equal(spans.length, 1);
		const span = spans[0]!;
		assert.equal(span.tagName, "span");
		assert.deepEqual(Object.keys(span.properties ?? {}).sort(), [
			"className",
			"dataDecoratorKey",
			"dataDecoratorScope",
			"dataPluginDecorator",
			"tabIndex",
		]);
		assert.deepEqual(span.properties?.className, [INLINE_DECORATOR_CLASS]);
		assert.equal(span.properties?.dataPluginDecorator, "test-plugin/glossary");
		assert.equal(span.properties?.dataDecoratorKey, "atp");
		assert.equal(span.properties?.dataDecoratorScope, "teaching:settled");
		assert.equal(span.properties?.tabIndex, 0);
		assert.equal(span.properties?.role, undefined);
		assert.equal(collectText(span), "ATP");
		assert.equal(collectText(tree), "ATP powers active transport of ions.");
	});

	it("skips katex-display, katex-error, math, code, pre, links, buttons, kbd, svg, form controls, lh-nobreak, and already-decorated spans", () => {
		const tree = root(
			el("p", {}, [
				el("code", {}, [textNode("ATP")]),
				el("pre", {}, [el("code", {}, [textNode("ATP")])]),
				el("a", { href: "https://example.com" }, [textNode("ATP")]),
				el("button", {}, [textNode("ATP")]),
				el("kbd", {}, [textNode("ATP")]),
				el("math", {}, [textNode("ATP")]),
				el("svg", {}, [textNode("ATP")]),
				el("script", {}, [textNode("ATP")]),
				el("style", {}, [textNode("ATP")]),
				el("textarea", {}, [textNode("ATP")]),
				el("input", {}, [textNode("ATP")]),
				el("select", {}, [textNode("ATP")]),
				el("span", { className: ["lh-nobreak"] }, [textNode("ATP")]),
				el("span", { className: ["katex-error"] }, [textNode("ATP")]),
				el("span", { className: "katex-display extra" as unknown as string[] }, [textNode("ATP")]),
				el("span", { className: ["math-inline"] }, [textNode("ATP")]),
				el("span", { dataPluginDecorator: "other/dec" }, [textNode("ATP")]),
				el("span", { "data-plugin-decorator": "other/dec2" }, [textNode("ATP")]),
				el("strong", {}, [textNode("Real ATP prose")]),
			]),
		);

		const dec = entry("glossary", (text) => {
			const idx = text.indexOf("ATP");
			return idx >= 0 ? [{ start: idx, end: idx + 3, key: "atp" }] : [];
		});

		applyInlineDecoratorsToTree(tree, "teaching:settled", [dec]);

		const spans = findSpans(tree).filter((s) => s.properties?.dataPluginDecorator === "test-plugin/glossary");
		assert.equal(spans.length, 1);
		assert.equal(collectText(spans[0]!), "ATP");
	});

	it("resolves overlaps deterministically by start asc, length desc, then registration order", () => {
		const tree = root(el("p", {}, [textNode("ATP synthase complex")]));
		const decA = entry("a", () => [
			{ start: 0, end: 3, key: "short-first" },
			{ start: 13, end: 20, key: "complex-a" },
		]);
		const decB = entry("b", () => [
			{ start: 0, end: 12, key: "longer-wins" },
			{ start: 4, end: 12, key: "overlapped-tail" },
			{ start: 13, end: 20, key: "complex-b" },
		]);

		applyInlineDecoratorsToTree(tree, "teaching:settled", [decA, decB]);

		const spans = findSpans(tree);
		assert.deepEqual(
			spans.map((s) => ({
				dec: s.properties?.dataPluginDecorator,
				key: s.properties?.dataDecoratorKey,
				text: collectText(s),
			})),
			[
				{ dec: "test-plugin/b", key: "longer-wins", text: "ATP synthase" },
				{ dec: "test-plugin/a", key: "complex-a", text: "complex" },
			],
		);
		assert.equal(collectText(tree), "ATP synthase complex");
	});

	it("validates integer bounds, empty/oversized keys, UTF-16 surrogate pairs, and caps at 200 spans per text node", () => {
		const emojiText = "🧬 ATP α-helix";
		const tree = root(el("p", {}, [textNode(emojiText)]));
		const badDec = entry("bounds", () => [
			{ start: -1, end: 2, key: "neg" },
			{ start: 2, end: 2, key: "empty" },
			{ start: 5, end: 3, key: "reversed" },
			{ start: 0, end: 999, key: "oob" },
			{ start: 0.5, end: 2, key: "float" },
			{ start: Number.NaN, end: 2, key: "nan" },
			{ start: 0, end: 1, key: "split-high-surrogate" }, // splits 🧬 (2 UTF-16 code units)
			{ start: 1, end: 2, key: "split-low-surrogate" },
			{ start: 3, end: 6, key: "" }, // empty key
			{ start: 3, end: 6, key: "bad\0nul" },
			{ start: 3, end: 6, key: "x".repeat(257) }, // > 256
			{ start: 0, end: 2, key: "emoji-valid" },
			{ start: 3, end: 6, key: "atp" },
			{ start: 7, end: 14, key: "alpha-helix" },
		]);

		applyInlineDecoratorsToTree(tree, "teaching:settled", [badDec]);
		const spans = findSpans(tree);
		assert.deepEqual(
			spans.map((s) => [s.properties?.dataDecoratorKey, collectText(s)]),
			[
				["emoji-valid", "🧬"],
				["atp", "ATP"],
				["alpha-helix", "α-helix"],
			],
		);

		// Per-node cap test (250 candidates -> capped to 200)
		const repeated = "a ".repeat(250);
		const capTree = root(el("p", {}, [textNode(repeated)]));
		const capDec = entry("cap", () =>
			Array.from({ length: 250 }, (_, i) => ({ start: i * 2, end: i * 2 + 1, key: `k${i}` })),
		);
		applyInlineDecoratorsToTree(capTree, "teaching:settled", [capDec]);
		assert.equal(MAX_INLINE_DECORATIONS_PER_NODE, 200);
		assert.equal(findSpans(capTree).length, 200);
		assert.equal(collectText(capTree), repeated);
	});

	it("isolates throwing matchers and never injects extra properties or raw HTML", () => {
		const errors: unknown[] = [];
		const tree = root(el("p", {}, [textNode("ATP <img src=x onerror=alert(1)>")]));
		const throwing = entry(
			"broken",
			() => {
				throw new Error("matcher boom");
			},
			{ onError: (e) => errors.push(e) },
		);
		const healthy = entry("healthy", (text) => {
			const idx = text.indexOf("ATP");
			return idx >= 0
				? [{ start: idx, end: idx + 3, key: '"><script>alert(1)</script>', extra: "ignored" } as unknown as { start: number; end: number; key: string }]
				: [];
		});

		applyInlineDecoratorsToTree(tree, "teaching:settled", [throwing, healthy]);

		assert.equal(errors.length, 1);
		assert.match(String(errors[0]), /matcher boom/);
		const spans = findSpans(tree);
		assert.equal(spans.length, 1);
		assert.equal((spans[0]!.properties as Record<string, unknown>).extra, undefined);
		assert.equal(spans[0]!.properties?.dataDecoratorKey, '"><script>alert(1)</script>');
		assert.equal(collectText(tree), "ATP <img src=x onerror=alert(1)>");
	});

	function katexSpan(tex: string, htmlChildren: Array<Element | Text>, extraChildren: Array<Element | Text> = []): Element {
		return el("span", { className: ["katex"], dataTex: tex }, [
			...extraChildren,
			el("span", { className: ["katex-html"], ariaHidden: "true" }, htmlChildren),
		]);
	}

	function literalMatcher(id: string, terms: readonly string[]) {
		return entry(id, (text) => {
			const out: Array<{ start: number; end: number; key: string }> = [];
			for (const term of terms) {
				let from = 0;
				while (true) {
					const idx = text.indexOf(term, from);
					if (idx < 0) break;
					out.push({ start: idx, end: idx + term.length, key: term });
					from = idx + term.length;
				}
			}
			return out;
		});
	}

	it("decorates standalone inline KaTeX, hybrid formulas, double formulas, and runs with empty Text nodes while preserving exact KaTeX node references", () => {
		const co2 = katexSpan("CO_2", [el("span", { className: ["base"] }, [textNode("CO2\u200b")])]);
		const hPlus = katexSpan("H^+", [el("span", { className: ["base"] }, [textNode("H+")])]);
		const beta = katexSpan("\\beta", [el("span", { className: ["base"] }, [textNode("β")])]);
		const g0 = katexSpan("G_0", [el("span", { className: ["base"] }, [textNode("G0\u200b")])]);
		const hPlus2 = katexSpan("H^+", [el("span", { className: ["base"] }, [textNode("H+")])]);
		const kPlus = katexSpan("K^+", [el("span", { className: ["base"] }, [textNode("K+")])]);

		const tree = root(
			el("p", {}, [
				textNode("Gas "),
				co2,
				textNode(", "),
				hPlus,
				textNode("-pump, "),
				beta,
				textNode("-oxidation, "),
				g0,
				textNode("-phase, and "),
				hPlus2,
				textNode("/"),
				kPlus,
				textNode("-ATPase."),
			]),
		);

		const dec = literalMatcher("bio", ["CO2", "H+-pump", "β-oxidation", "G0-phase", "H+/K+-ATPase"]);
		applyInlineDecoratorsToTree(tree, "teaching:settled", [dec]);

		const spans = findSpans(tree);
		assert.deepEqual(
			spans.map((s) => s.properties?.dataDecoratorKey),
			["CO2", "H+-pump", "β-oxidation", "G0-phase", "H+/K+-ATPase"],
		);
		for (const span of spans) {
			assert.deepEqual(Object.keys(span.properties ?? {}).sort(), [
				"className",
				"dataDecoratorKey",
				"dataDecoratorScope",
				"dataPluginDecorator",
				"tabIndex",
			]);
		}
		assert.equal(spans[0]!.children[0] === co2, true);
		assert.equal(spans[0]!.children.length, 1);
		assert.equal((spans[0]!.children[0] as Element).properties?.dataTex, "CO_2");
		assert.equal(spans[1]!.children[0] === hPlus, true);
		assert.equal((spans[1]!.children[1] as Text).value, "-pump");
		assert.equal(spans[2]!.children[0] === beta, true);
		assert.equal((spans[2]!.children[1] as Text).value, "-oxidation");
		assert.equal(spans[3]!.children[0] === g0, true);
		assert.equal((spans[3]!.children[1] as Text).value, "-phase");
		assert.equal(spans[4]!.children[0] === hPlus2, true);
		assert.equal((spans[4]!.children[1] as Text).value, "/");
		assert.equal(spans[4]!.children[2] === kPlus, true);
		assert.equal((spans[4]!.children[3] as Text).value, "-ATPase");

		// Open run containing an empty Text("") node between KaTeX and suffix stays one continuous run
		const hPlusEmpty = katexSpan("H^+", [textNode("H+")]);
		const emptyRunTree = root(el("p", {}, [hPlusEmpty, textNode(""), textNode("-pump")]));
		applyInlineDecoratorsToTree(emptyRunTree, "teaching:settled", [literalMatcher("bio", ["H+-pump"])]);
		const emptyRunSpans = findSpans(emptyRunTree);
		assert.equal(emptyRunSpans.length, 1);
		assert.equal(emptyRunSpans[0]!.children[0] === hPlusEmpty, true);
		assert.equal((emptyRunSpans[0]!.children[1] as Text).value, "-pump");

		// Unmatched run with empty Text("") preserves original nodes in original order
		const untouchedEmpty = textNode("");
		const untouchedKatex = katexSpan("H^+", [textNode("H+")]);
		const untouchedTree = root(el("p", {}, [untouchedKatex, untouchedEmpty, textNode("-pump")]));
		applyInlineDecoratorsToTree(untouchedTree, "teaching:settled", [literalMatcher("bio", ["NO_MATCH"])]);
		const pChildren = (untouchedTree.children[0] as Element).children;
		assert.equal(pChildren.length, 3);
		assert.equal(pChildren[0] === untouchedKatex, true);
		assert.equal(pChildren[1] === untouchedEmpty, true);
	});

	it("rejects partial slices inside atomic inline KaTeX before per-entry cap while allowing full-formula matches", () => {
		const mpf = katexSpan("\\text{MPF} = \\text{Cdk1} + \\text{cyclin } B", [
			textNode("MPF=Cdk1+cyclin\u00a0B"),
		]);
		const co2Mix = katexSpan("5\\%\\ \\mathrm{CO_2}", [textNode("5%\u00a0CO2\u200b")]);
		const tree = root(el("p", {}, [textNode("Complex "), mpf, textNode(" and "), co2Mix, textNode(".")]));

		// Partial matches inside atomic formulas must be rejected without touching internals
		const partialDec = literalMatcher("partial", ["MPF", "Cdk1", "cyclin", "CO2"]);
		applyInlineDecoratorsToTree(tree, "teaching:settled", [partialDec]);
		assert.equal(findSpans(tree).length, 0);
		assert.equal(mpf.properties?.dataTex, "\\text{MPF} = \\text{Cdk1} + \\text{cyclin } B");
		assert.equal(co2Mix.properties?.dataTex, "5\\%\\ \\mathrm{CO_2}");

		// Partial rejections happen BEFORE per-entry cap so 205 partial hits do not starve a valid whole match
		const fullDec = entry("full-after-partials", (text) => {
			const idx = text.indexOf("MPF=Cdk1+cyclin B");
			if (idx < 0) return [];
			const partials = Array.from({ length: MAX_INLINE_DECORATIONS_PER_NODE + 5 }, () => ({
				start: idx,
				end: idx + 3,
				key: "mpf-partial",
			}));
			return [...partials, { start: idx, end: idx + "MPF=Cdk1+cyclin B".length, key: "mpf-full" }];
		});
		applyInlineDecoratorsToTree(tree, "teaching:settled", [fullDec]);
		const spans = findSpans(tree);
		assert.equal(spans.length, 1);
		assert.equal(spans[0]!.properties?.dataDecoratorKey, "mpf-full");
		assert.equal(spans[0]!.children[0] === mpf, true);
	});

	it("strips color:transparent phantoms, .katex-mathml, and ZWSP while keeping background-color:transparent and using empty KaTeX as a run barrier", () => {
		// 1. Empty visible-text KaTeX (e.g., \phantom{X}) acts as a run barrier and never merges "CO" + "2" into "CO2"
		const phantom = katexSpan("\\phantom{X}", [
			el("span", { style: "color:transparent;" }, [textNode("X")]),
		]);
		const barrierTree = root(el("p", {}, [textNode("CO"), phantom, textNode("2")]));
		applyInlineDecoratorsToTree(barrierTree, "teaching:settled", [literalMatcher("chem", ["CO2"])]);
		assert.equal(findSpans(barrierTree).length, 0);

		// 2. Strips .katex-mathml, color:transparent (with/without trailing semicolon and extra decls), and \u200b;
		//    preserves background-color:transparent and border-color:transparent text.
		const cleanedKatex = katexSpan("\\vphantom{X}\\mathrm{CO_2}", [
			el("span", { style: "background-color:transparent;" }, [textNode("C")]),
			el("span", { style: "border-color:transparent" }, [textNode("O")]),
			el("span", { style: "margin-right:0.0785em;color:transparent;" }, [textNode("X")]),
			el("span", { style: "color: transparent !important" }, [textNode("Y")]),
			el("span", {}, [textNode("2\u200b")]),
		], [
			el("span", { className: ["katex-mathml"] }, [textNode("CO2")]),
		]);
		const seenInputs: string[] = [];
		const cleanTree = root(
			el("p", {}, [
				cleanedKatex,
				textNode(" "),
				el("span", { className: ["katex-display"] }, [katexSpan("CO_2", [textNode("CO2")])]),
				textNode(" "),
				el("span", { className: ["katex-error"] }, [textNode("CO2")]),
				textNode(" "),
				el("code", {}, [textNode("CO2")]),
			]),
		);
		const probeDec = entry("probe", (text) => {
			seenInputs.push(text);
			const idx = text.indexOf("CO2");
			return idx >= 0 ? [{ start: idx, end: idx + 3, key: "co2" }] : [];
		});
		applyInlineDecoratorsToTree(cleanTree, "teaching:settled", [probeDec]);

		assert.equal(seenInputs.includes("CO2 "), true);
		const spans = findSpans(cleanTree);
		assert.equal(spans.length, 1);
		assert.equal(spans[0]!.children[0] === cleanedKatex, true);

		// 3. Simultaneous ["katex", "katex-display"] classes must never be treated as inline KaTeX and internals stay untouched
		const dualInner = el("span", { className: ["katex-html"], ariaHidden: "true" }, [textNode("CO2")]);
		const dualDisplayNode = el("span", { className: ["katex", "katex-display"], dataTex: "CO_2" }, [dualInner]);
		const dualTree = root(el("p", {}, [dualDisplayNode]));
		applyInlineDecoratorsToTree(dualTree, "teaching:settled", [literalMatcher("chem", ["CO2"])]);
		assert.equal(findSpans(dualTree).length, 0);
		assert.equal((dualTree.children[0] as Element).children[0] === dualDisplayNode, true);
		assert.equal(dualDisplayNode.children[0] === dualInner, true);
		assert.equal(dualDisplayNode.properties?.dataTex, "CO_2");
	});

	it("enforces surrogate-pair, NUL-key, XSS attribute safety, and throwing-matcher isolation across KaTeX runs", () => {
		const errors: unknown[] = [];
		const co2 = katexSpan("CO_2", [textNode("CO2\u200b")]);
		const tree = root(el("p", {}, [textNode("🧬 "), co2, textNode(" α-helix")]));
		const throwing = entry(
			"broken",
			() => {
				throw new Error("katex run boom");
			},
			{ onError: (e) => errors.push(e) },
		);
		const mixed = entry("mixed", (text) => {
			const co2Start = text.indexOf("CO2");
			const helixStart = text.indexOf("α-helix");
			return [
				{ start: 0, end: 1, key: "split-surrogate" },
				{ start: co2Start, end: co2Start + 3, key: "bad\0key" },
				{
					start: co2Start,
					end: co2Start + 3,
					key: '"><script>alert(1)</script>',
					extra: "dropped",
				} as unknown as { start: number; end: number; key: string },
				{ start: helixStart, end: helixStart + "α-helix".length, key: "alpha-helix" },
			];
		});

		applyInlineDecoratorsToTree(tree, "teaching:settled", [throwing, mixed]);

		assert.equal(errors.length, 1);
		assert.match(String(errors[0]), /katex run boom/);
		const spans = findSpans(tree);
		assert.equal(spans.length, 2);
		assert.equal(spans[0]!.children[0] === co2, true);
		assert.equal(spans[0]!.properties?.dataDecoratorKey, '"><script>alert(1)</script>');
		assert.equal((spans[0]!.properties as Record<string, unknown>).extra, undefined);
		assert.deepEqual(Object.keys(spans[0]!.properties ?? {}).sort(), [
			"className",
			"dataDecoratorKey",
			"dataDecoratorScope",
			"dataPluginDecorator",
			"tabIndex",
		]);
		assert.equal(collectText(spans[1]!), "α-helix");
	});

	it("preserves GFM alert markers at the start of a blockquote's first paragraph while decorating body text, inline math, later paragraphs, and nested callouts", () => {
		const alertAndTermDec = entry("alerts", (text) => {
			const out: Array<{ start: number; end: number; key: string }> = [];
			const re = /\b(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION|ATP|H2O)\b/gi;
			let match: RegExpExecArray | null;
			while ((match = re.exec(text)) !== null) {
				out.push({ start: match.index, end: match.index + match[0].length, key: match[0].toLowerCase() });
			}
			return out;
		});

		// 1. Hard <br> break after marker
		const brTree = root(
			el("blockquote", {}, [
				textNode("\n"),
				el("p", {}, [textNode("[!IMPORTANT]"), el("br", {}, []), textNode("\nATP is important.")]),
				textNode("\n"),
			]),
		);
		applyInlineDecoratorsToTree(brTree, "teaching:settled", [alertAndTermDec]);
		const brPara = (brTree.children[0] as Element).children[1] as Element;
		assert.equal((brPara.children[0] as Text).type, "text");
		assert.equal((brPara.children[0] as Text).value, "[!IMPORTANT]");
		assert.deepEqual(
			findSpans(brTree).map((s) => [s.properties?.dataDecoratorKey, collectText(s)]),
			[
				["atp", "ATP"],
				["important", "important"],
			],
		);

		// 2. Same-line inline KaTeX after marker (matches parseAlertMarker lead string "[!IMPORTANT] ")
		const h2o = katexSpan("\\ce{H2O}", [textNode("H2O")]);
		const sameLineTree = root(
			el("blockquote", {}, [el("p", {}, [textNode("[!IMPORTANT] "), h2o])]),
		);
		applyInlineDecoratorsToTree(sameLineTree, "teaching:settled", [alertAndTermDec]);
		const sameLinePara = (sameLineTree.children[0] as Element).children[0] as Element;
		assert.equal((sameLinePara.children[0] as Text).type, "text");
		assert.equal((sameLinePara.children[0] as Text).value, "[!IMPORTANT] ");
		const sameLineSpans = findSpans(sameLineTree);
		assert.equal(sameLineSpans.length, 1);
		assert.equal(sameLineSpans[0]!.properties?.dataDecoratorKey, "h2o");
		assert.equal(sameLineSpans[0]!.children[0] === h2o, true);

		// 3. Soft newline with trailing spaces and lowercase marker
		const softTree = root(
			el("blockquote", {}, [el("p", {}, [textNode("[!note]  \nATP note")])]),
		);
		applyInlineDecoratorsToTree(softTree, "teaching:settled", [alertAndTermDec]);
		const softPara = (softTree.children[0] as Element).children[0] as Element;
		assert.equal((softPara.children[0] as Text).type, "text");
		assert.equal((softPara.children[0] as Text).value, "[!note]  \n");
		assert.deepEqual(
			findSpans(softTree).map((s) => s.properties?.dataDecoratorKey),
			["atp", "note"],
		);

		// 4. Standalone alert paragraph followed by a second paragraph
		const twoParaTree = root(
			el("blockquote", {}, [
				el("p", {}, [textNode("[!WARNING]")]),
				el("p", {}, [textNode("Important ATP")]),
			]),
		);
		applyInlineDecoratorsToTree(twoParaTree, "teaching:settled", [alertAndTermDec]);
		const firstPara = (twoParaTree.children[0] as Element).children[0] as Element;
		assert.equal((firstPara.children[0] as Text).type, "text");
		assert.equal((firstPara.children[0] as Text).value, "[!WARNING]");
		assert.deepEqual(
			findSpans(twoParaTree).map((s) => s.properties?.dataDecoratorKey),
			["important", "atp"],
		);

		// 5. Nested blockquote alert marker
		const nestedTree = root(
			el("blockquote", {}, [
				el("blockquote", {}, [el("p", {}, [textNode("[!CAUTION]\nATP")])]),
			]),
		);
		applyInlineDecoratorsToTree(nestedTree, "teaching:settled", [alertAndTermDec]);
		const innerPara = ((nestedTree.children[0] as Element).children[0] as Element).children[0] as Element;
		assert.equal((innerPara.children[0] as Text).type, "text");
		assert.equal((innerPara.children[0] as Text).value, "[!CAUTION]\n");
		assert.deepEqual(
			findSpans(nestedTree).map((s) => s.properties?.dataDecoratorKey),
			["atp"],
		);
	});
});
