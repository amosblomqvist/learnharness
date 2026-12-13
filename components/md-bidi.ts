import type { Element, ElementContent, Root } from "hast";

/**
 * BIDI (Hebrew/Arabic) DISPLAY FIX. Every text block, list, quote and table
 * gets a base direction from its own first strong letter, instead of
 * inheriting the page's LTR. That puts list numbers/bullets, their padding and
 * table column order on the right for Hebrew content, and keeps English
 * blocks left-aligned in the same message. Runs after sanitize (which could
 * strip the attribute) and before rehype-katex.
 *
 * WHY NOT JUST dir="auto": the browser's auto-detection SKIPS descendants
 * that carry their own `dir`. A <ul>/<ol>/<table>/<blockquote> whose children
 * all have dir therefore finds no text and silently resolves LTR (numbers on
 * the wrong side, table columns in the wrong order), and so does a loose
 * list item whose text sits in a <p dir>. So the direction is computed here:
 * the script of the MAJORITY of its words (a word with any Hebrew/Arabic
 * letter counts RTL, a word of other letters counts LTR), skipping code and
 * math. Majority rather than first-strong, because Hebrew prose constantly
 * opens with a Latin term or a formula ("ATP ו-NADPH מניעים…") and must
 * still be RTL. A tie falls back to the first strong letter; where no letter
 * exists the element gets dir="auto".
 *
 * Code blocks are deliberately left alone: source stays LTR.
 */
const DIR_TAGS = new Set([
	"p", "ul", "ol", "li", "blockquote",
	"h1", "h2", "h3", "h4", "h5", "h6",
	"table", "thead", "tbody", "tr", "th", "td",
]);

const RTL_LETTER = /[֐-׿؀-ۿ܀-ࣿיִ-﷿ﹰ-﻿]/;
const LETTER = /\p{L}/u;

function isSkipped(node: Element): boolean {
	if (node.tagName === "pre" || node.tagName === "code" || node.tagName === "svg") return true;
	const cls = node.properties?.className;
	const names = Array.isArray(cls) ? cls : typeof cls === "string" ? cls.split(/\s+/) : [];
	return names.some((c) => typeof c === "string" && /^(math|katex|language-math)/.test(c));
}

type Tally = { rtl: number; ltr: number; first?: "rtl" | "ltr" };

/** Word-level script tally over the text, in document order. */
function tally(node: Element | Root, t: Tally = { rtl: 0, ltr: 0 }): Tally {
	for (const child of node.children as ElementContent[]) {
		if (child.type === "text") {
			for (const word of child.value.split(/\s+/)) {
				let dir: "rtl" | "ltr" | undefined;
				for (const ch of word) {
					if (RTL_LETTER.test(ch)) { dir = "rtl"; break; }
					if (LETTER.test(ch)) dir = "ltr";
				}
				if (!dir) continue;
				t[dir]++;
				t.first ??= dir;
			}
		} else if (child.type === "element" && !isSkipped(child)) {
			tally(child, t);
		}
	}
	return t;
}

function direction(node: Element): "rtl" | "ltr" | "auto" {
	const t = tally(node);
	if (t.rtl > t.ltr) return "rtl";
	if (t.ltr > t.rtl) return "ltr";
	return t.first ?? "auto";
}

function walk(node: Root | Element) {
	for (const child of node.children as ElementContent[]) {
		if (child.type !== "element") continue;
		if (child.tagName === "pre" || child.tagName === "code") continue;
		if (DIR_TAGS.has(child.tagName)) {
			child.properties = { ...child.properties, dir: direction(child) };
		}
		walk(child);
	}
}

export function rehypeBidi() {
	return (tree: Root) => walk(tree);
}
