import type { Element, ElementContent, Root } from "hast";

/**
 * BIDI (Hebrew/Arabic) DISPLAY FIX. Each text block decides its own base
 * direction from its first strong character (`dir="auto"`), instead of
 * inheriting the page's LTR. That puts list numbers/bullets and their padding
 * on the right for Hebrew items, and keeps English items left-aligned in the
 * same message. Runs after sanitize (which could strip the attribute) and
 * before rehype-katex, so math is not touched here — it is isolated in CSS
 * (`.katex { unicode-bidi: isolate }`, globals.css).
 *
 * Code blocks are deliberately left alone: source stays LTR.
 */
const AUTO_DIR_TAGS = new Set([
	"p", "ul", "ol", "li", "blockquote",
	"h1", "h2", "h3", "h4", "h5", "h6",
	"th", "td",
]);

function walk(node: Root | Element) {
	for (const child of node.children as ElementContent[]) {
		if (child.type !== "element") continue;
		if (child.tagName === "pre" || child.tagName === "code") continue;
		if (AUTO_DIR_TAGS.has(child.tagName)) {
			child.properties = { ...child.properties, dir: "auto" };
		}
		walk(child);
	}
}

export function rehypeBidi() {
	return (tree: Root) => walk(tree);
}
