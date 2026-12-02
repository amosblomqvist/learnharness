import type { Element, ElementContent, Root, RootContent } from "hast";
import { detectDominantDirection, detectTextDirection } from "@/src/core";

/**
 * Automatic bidi directionality for rendered Markdown (rehype plugin).
 *
 * Runs AFTER sanitize/harden and rehypeGluePunctuation, and BEFORE
 * rehype-katex (transcript-math.ts):
 * - Stamps `dir="ltr"` on `code` and `pre` so inline code and math tokens
 *   are skipped by HTML's `dir="auto"` first-strong scan and render LTR.
 * - Resolves each prose block's direction from its DOMINANT direction (the
 *   majority of its words), not the browser's first-strong guess: a Persian
 *   paragraph that opens with an English label ("**1. Chunking.** …") is
 *   RTL. Leaf blocks (`p`, `h1`–`h6`, `th`, `td`, `dt`, `dd`, tight `li`)
 *   get `dir="rtl"` when dominantly RTL, `dir="ltr"` when dominantly LTR but
 *   their first strong character is RTL, and `dir="auto"` otherwise.
 * - Stamps `dir="rtl"` on dominantly-RTL container blocks (`ul`, `ol`,
 *   `blockquote`, `table`, and `li` with nested blocks) — `dir="auto"` on a
 *   parent skips descendants that carry their own `dir`, which would
 *   otherwise leave RTL lists, blockquotes, and tables stuck in LTR.
 * - Inside RTL blocks, wraps each run of Latin words in
 *   `<span dir="ltr" class="lh-ltr-run">` so brackets, guillemets and quotes
 *   around a term pair deterministically and the term keeps its own order.
 * - Leaves `span.lh-nobreak` without `dir` so glued punctuation inherits its
 *   enclosing paragraph's resolved direction while the math/code inside stays
 *   isolated LTR.
 */

const LEAF_BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "th", "td", "dt", "dd"]);
const CONTAINER_BLOCKS = new Set(["ul", "ol", "blockquote", "table"]);
const LTR_ELEMENTS = new Set(["code", "pre"]);
const BLOCK_CHILDREN = new Set([...LEAF_BLOCKS, ...CONTAINER_BLOCKS, "li", "pre", "div"]);
const NOBREAK_CLASS = "lh-nobreak";
export const LTR_RUN_CLASS = "lh-ltr-run";

/** A run of Latin words: starts with a Latin letter, may contain digits and,
 *  between Latin words, spaces and the connectors terms use ("embedding
 *  model", "scikit-learn", "TF/IDF", "C++"). Trailing punctuation is never
 *  part of the run, so sentence punctuation keeps following the paragraph. */
const LATIN_RUN_RE = /[A-Za-z\u00C0-\u024F](?:[A-Za-z0-9\u00C0-\u024F]|(?:[ \t\-_./+#&:'’]+(?=[A-Za-z0-9\u00C0-\u024F])))*(?:\+\+)?/g;

function hasBlockChild(el: Element): boolean {
	return el.children.some((child) => child.type === "element" && BLOCK_CHILDREN.has(child.tagName));
}

function hasClass(el: Element, name: string): boolean {
	const classes = el.properties?.className;
	return Array.isArray(classes) && classes.includes(name);
}

function proseText(node: Root | RootContent): string {
	if (node.type === "text") return node.value;
	if (node.type === "element") {
		if (LTR_ELEMENTS.has(node.tagName)) return "";
		return node.children.map(proseText).join("");
	}
	if ("children" in node && Array.isArray(node.children)) {
		return node.children.map(proseText).join("");
	}
	return "";
}

/** The explicit direction a LEAF block needs, or "auto" when the browser's
 *  own first-strong resolution already agrees with the dominant direction. */
function leafDirection(text: string): "rtl" | "ltr" | "auto" {
	const dominant = detectDominantDirection(text);
	if (dominant === "rtl") return "rtl";
	if (dominant === "ltr" && detectTextDirection(text) === "rtl") return "ltr";
	return "auto";
}

/** GitHub-style alert prefix consumed by MarkdownBlockquote (md-blocks.tsx);
 *  must remain an intact leading text prefix so callout detection still matches. */
const ALERT_MARKER_RE = /^\[!(?:note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;

function isolateLatinRuns(text: string): ElementContent[] | null {
	const skip = ALERT_MARKER_RE.exec(text)?.[0].length ?? 0;
	const out: ElementContent[] = [];
	let last = 0;
	for (const match of text.slice(skip).matchAll(LATIN_RUN_RE)) {
		const start = skip + match.index!;
		if (start > last) out.push({ type: "text", value: text.slice(last, start) });
		out.push({
			type: "element",
			tagName: "span",
			properties: { dir: "ltr", className: [LTR_RUN_CLASS] },
			children: [{ type: "text", value: match[0] }],
		});
		last = start + match[0].length;
	}
	if (out.length === 0) return null;
	if (last < text.length) out.push({ type: "text", value: text.slice(last) });
	return out;
}

/** Wrap Latin runs in the inline content of an RTL block, stopping at nested
 *  blocks, explicit-direction elements, code, and punctuation-glue groups. */
function wrapLatinRuns(parent: Element): void {
	const next: ElementContent[] = [];
	for (const child of parent.children) {
		if (child.type === "text") {
			next.push(...(isolateLatinRuns(child.value) ?? [child]));
			continue;
		}
		if (
			child.type === "element" &&
			child.properties?.dir === undefined &&
			!LTR_ELEMENTS.has(child.tagName) &&
			!BLOCK_CHILDREN.has(child.tagName) &&
			!hasClass(child, NOBREAK_CLASS)
		) {
			wrapLatinRuns(child);
		}
		next.push(child);
	}
	parent.children = next;
}

function walk(node: Root | Element): void {
	if (node.type === "element") {
		const props = (node.properties ??= {});
		if (LTR_ELEMENTS.has(node.tagName)) {
			if (props.dir === undefined) props.dir = "ltr";
			return;
		}
		if (props.dir === undefined) {
			if (CONTAINER_BLOCKS.has(node.tagName)) {
				if (detectDominantDirection(proseText(node)) === "rtl") props.dir = "rtl";
			} else if (node.tagName === "li" && hasBlockChild(node)) {
				if (detectDominantDirection(proseText(node)) === "rtl") props.dir = "rtl";
			} else if (node.tagName === "li" || LEAF_BLOCKS.has(node.tagName)) {
				props.dir = leafDirection(proseText(node));
			}
		}
		if (props.dir === "rtl" && (LEAF_BLOCKS.has(node.tagName) || node.tagName === "li")) wrapLatinRuns(node);
	}
	for (const child of node.children) {
		if (child.type === "element") walk(child);
	}
}

/** Unified rehype attacher. */
export function rehypeBidi() {
	return (tree: Root) => walk(tree);
}
