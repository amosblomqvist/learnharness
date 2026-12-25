import { createMathPlugin } from "@streamdown/math";
import type { Element, Root } from "hast";
import type { Plugin, Transformer } from "unified";
import { BLOCK_INDEX_PROP, BLOCK_KIND_PROP } from "@/components/markdown-block-editor";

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

type MathKind = "display-math" | "inline-math";

const htmlWithSource: Plugin<[], Root> = function () {
	const render = renderKatex.call(this, { ...options, output: "html" });
	return (tree, file) => {
		const sources: { parent: Root | Element; index: number; tex: string; kind: MathKind }[] = [];
		const collect = (parent: Root | Element) => {
			parent.children.forEach((node, index) => {
				if (node.type !== "element") return;
				// Display math is <pre><code class=language-math>; rehype-katex
				// swaps the whole <pre>. Inline math replaces just its own node.
				const displayToken = node.tagName === "pre"
					? node.children.find((child): child is Element => child.type === "element" && child.tagName === "code" && hasClass(child, "language-math"))
					: undefined;
				const token = displayToken ?? node;
				if (hasClass(token, "language-math") || hasClass(token, "math-inline") || hasClass(token, "math-display")) {
					const tex = token.children.map((child) => child.type === "text" ? child.value : "").join("");
					// The TOKEN's markdown context decides the kind, never the
					// KaTeX result: a failed formula renders as span.katex-error
					// with neither .katex nor .katex-display, but the server still
					// counts it as the display/inline math node it parsed from.
					const kind: MathKind = displayToken !== undefined || hasClass(token, "math-display") ? "display-math" : "inline-math";
					sources.push({ parent, index, tex, kind });
				} else collect(node);
			});
		};
		collect(tree);
		// rehype-katex replaces each token with a single span in place. Reuse
		// that span rather than keeping a second tree just to recover the TeX.
		render(tree, file);
		// Edit coordinates (components/markdown-block-editor.tsx): `sources`
		// is in document order, so per-kind counters assigned here match the
		// server's markdown-text scan. Stamped on the RESULT span — the
		// katex-display wrapper for display (what MathDisplay receives) and
		// the katex span itself for inline. A token KaTeX could not render
		// (katex-error) still consumes its kind's index, keeping later blocks
		// aligned with the server count.
		let displayIndex = 0;
		let inlineIndex = 0;
		for (const { parent, index, tex, kind } of sources) {
			const result = parent.children[index];
			if (result?.type !== "element") continue;
			const isDisplay = kind === "display-math";
			result.properties[BLOCK_KIND_PROP] = kind;
			result.properties[BLOCK_INDEX_PROP] = String(isDisplay ? displayIndex++ : inlineIndex++);
			// Successful display math keeps dataTex on its inner .katex span
			// (as before); every other result keeps it on itself. A failed
			// formula has no .katex at all, so its katex-error span carries the
			// source for the copy corner and the editor prefill.
			const formula = isDisplay
				? result.children.find((child): child is Element => child.type === "element" && hasClass(child, "katex"))
				: result;
			if (formula && hasClass(formula, "katex")) formula.properties.dataTex = tex;
			else result.properties.dataTex = tex;
		}
	};
};

export const transcriptMath = { ...math, rehypePlugin: htmlWithSource };
