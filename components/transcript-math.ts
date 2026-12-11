import { createMathPlugin } from "@streamdown/math";
import katex from "katex";
import persianFontMetrics from "./vazirmatn-font-metrics.json";
import type { Element, Root } from "hast";
import type { Plugin, Transformer } from "unified";

type PersianKatex = typeof katex & {
	__setFontMetrics(fontName: string, metrics: Record<string, number[]>): void;
	__defineSymbol(mode: string, font: string, group: string, replace: string, name: string): void;
};
const katexWithPersian = katex as PersianKatex;
// ponytail: KaTeX 0.18.2 has no public extension for custom text metrics; replace this private API when one exists.
for (const [fontName, metrics] of Object.entries(persianFontMetrics)) {
	katexWithPersian.__setFontMetrics(fontName, metrics);
}
for (let codepoint = 0x0600; codepoint <= 0x06ff; codepoint++) {
	const character = String.fromCharCode(codepoint);
	katexWithPersian.__defineSymbol("text", "Vazirmatn", "textord", character, character);
}
katexWithPersian.__defineSymbol("text", "Vazirmatn", "textord", "\u200c", "\u200c");

const math = createMathPlugin({ singleDollarTextMath: true });
type KatexOptions = { output?: "html"; errorColor?: string };
type File = Parameters<Transformer<Root>>[1];
type RenderKatex = (this: ThisParameterType<Plugin>, options: KatexOptions) => (tree: Root, file: File) => void;
// @streamdown/math supplies a [rehype-katex, options] tuple. Keep its
// parsing, error recovery and defaults, changing only the output format.
const [renderKatex, options] = math.rehypePlugin as [RenderKatex, KatexOptions];

function hasClass(node: Element, name: string): boolean {
	const classes = node.properties.className;
	return Array.isArray(classes) && classes.includes(name);
}

const RTL_TEXT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

function containsRtlText(node: Element): boolean {
	return node.children.some((child) => child.type === "text"
		? RTL_TEXT.test(child.value)
		: child.type === "element" && containsRtlText(child));
}

function markRtlText(node: Element): void {
	for (const child of node.children) {
		if (child.type !== "element") continue;
		if (hasClass(child, "text") && containsRtlText(child)) child.properties.dir = "rtl";
		markRtlText(child);
	}
}

const htmlWithSource: Plugin<[], Root> = function () {
	const render = renderKatex.call(this, { ...options, output: "html" });
	return (tree, file) => {
		const sources: { parent: Root | Element; index: number; tex: string }[] = [];
		const collect = (parent: Root | Element) => {
			parent.children.forEach((node, index) => {
				if (node.type !== "element") return;
				// Display math is <pre><code class=language-math>; rehype-katex
				// swaps the whole <pre>. Inline math replaces just its own node.
				const token = node.tagName === "pre"
					? node.children.find((child): child is Element => child.type === "element" && child.tagName === "code" && hasClass(child, "language-math"))
					: node;
				if (token && (hasClass(token, "language-math") || hasClass(token, "math-inline") || hasClass(token, "math-display"))) {
					const tex = token.children.map((child) => child.type === "text" ? child.value : "").join("");
					sources.push({ parent, index, tex });
				} else collect(node);
			});
		};
		collect(tree);
		// rehype-katex replaces each token with a single span in place. Reuse
		// that span rather than keeping a second tree just to recover the TeX.
		render(tree, file);
		for (const { parent, index, tex } of sources) {
			const result = parent.children[index];
			if (result?.type !== "element") continue;
			const formula = hasClass(result, "katex-display")
				? result.children.find((child): child is Element => child.type === "element" && hasClass(child, "katex"))
				: result;
			if (formula && hasClass(formula, "katex")) {
				formula.properties.dataTex = tex;
				markRtlText(formula);
			}
		}
	};
};

export const transcriptMath = { ...math, rehypePlugin: htmlWithSource };
