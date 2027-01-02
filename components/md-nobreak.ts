import type { Element, ElementContent, Root, RootContent, Text } from "hast";

/**
 * Punctuation glue (owner, session-appearance-layout): on the session page
 * inline code and math move between lines whole unless wider than the
 * column. Chrome may break before a comma after an inline-block, so this
 * groups each span with punctuation directly touching it (no spaces) in a
 * `span.lh-nobreak`. On session surfaces, CSS makes the group the unit that
 * moves whole or wraps internally when overwide; elsewhere it is inert.
 *
 * Runs in Streamdown's rehype list, after sanitize/harden and BEFORE
 * rehype-katex (the math plugin is appended after the list), so inline math
 * is still a `code.language-math` element here; KaTeX renders it in place,
 * inside the wrapper. Inline = any `code` not inside `pre`.
 *
 * A link or emphasis holding only such a span counts as the span itself.
 *
 * Only Unicode punctuation glues (",", ".", ")", "(", quotes, CJK "，。"):
 * letters never do, so text without spaces (CJK) keeps wrapping normally.
 * Punctuation between two spans ("$a$,$b$") joins them into one group.
 */
export const NOBREAK_CLASS = "lh-nobreak";

const LEADING = /^\p{P}+/u;
const TRAILING = /\p{P}+$/u;

/** Inline wrappers that may hold nothing but a span ("[`f`](url)",
 *  "**$x$**"): glued WHOLE, so no text ever moves into or out of a link. */
const WRAPPERS = new Set(["a", "strong", "em", "b", "i", "del", "s"]);

function inlineCode(node: RootContent | undefined): Element | undefined {
	if (node?.type !== "element") return;
	if (node.tagName === "code") return node;
	if (WRAPPERS.has(node.tagName) && node.children.length === 1) return inlineCode(node.children[0]);
}

function glueChildren(parent: Root | Element) {
	const children = parent.children as ElementContent[];
	const out: ElementContent[] = [];
	for (let i = 0; i < children.length; i++) {
		const node = children[i]!;
		if (!inlineCode(node)) {
			out.push(node);
			continue;
		}
		const group: ElementContent[] = [];
		// Leading punctuation: the end of the text just before the span.
		const prev = out.at(-1);
		if (prev?.type === "text") {
			const lead = TRAILING.exec(prev.value)?.[0];
			if (lead) {
				prev.value = prev.value.slice(0, -lead.length);
				if (!prev.value) out.pop();
				group.push({ type: "text", value: lead } satisfies Text);
			}
		}
		group.push(node);
		// Trailing punctuation; a text node made only of punctuation that
		// sits between two spans joins the next span into the same group.
		while (i + 1 < children.length) {
			const next = children[i + 1]!;
			if (next.type !== "text") break;
			const tail = LEADING.exec(next.value)?.[0];
			if (!tail) break;
			if (tail.length === next.value.length && inlineCode(children[i + 2])) {
				group.push(next, children[i + 2]!);
				i += 2;
				continue;
			}
			group.push({ type: "text", value: tail });
			next.value = next.value.slice(tail.length);
			if (!next.value) i++;
			break;
		}
		if (group.length === 1) {
			out.push(node);
			continue;
		}
		// Safari uses this as one flex item inside the scrolling group. Math
		// and punctuation still wrap together as inline content inside it.
		const hasMath = group.some(child => {
			const classes = inlineCode(child)?.properties.className;
			// The sanitizer keeps language-* classes and strips math-inline.
			return Array.isArray(classes) && classes.includes("language-math");
		});
		const contents: ElementContent[] = hasMath
			? [{ type: "element", tagName: "span", properties: { className: ["lh-nobreak-flow"] }, children: group }]
			: group;
		out.push({ type: "element", tagName: "span", properties: { className: [NOBREAK_CLASS] }, children: contents });
	}
	parent.children = out;
}

function isGlue(node: Element): boolean {
	const cls = node.properties?.className;
	return Array.isArray(cls) && cls.includes(NOBREAK_CLASS);
}

function walk(node: Root | Element) {
	if (node.type === "element" && (node.tagName === "pre" || node.tagName === "code" || isGlue(node))) return;
	glueChildren(node);
	for (const child of node.children) if (child.type === "element") walk(child);
}

/** The rehype plugin (unified attacher). */
export function rehypeGluePunctuation() {
	return (tree: Root) => walk(tree);
}
