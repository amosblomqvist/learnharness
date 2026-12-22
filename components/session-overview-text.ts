import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { transformMathDelimiters } from "@/src/core";

interface TextNode {
	type: string;
	children?: readonly TextNode[];
	value?: string;
	alt?: string | null;
}

export interface OverviewHeading {
	depth: number;
	/** Position among this passage's top-level Markdown headings. */
	index: number;
	text: string;
}

const parserOptions = { extensions: [math({ singleDollarTextMath: true })], mdastExtensions: [mathFromMarkdown()] };

function inlineText(node: TextNode): string {
	switch (node.type) {
		case "text":
		case "inlineCode":
		case "inlineMath": return node.value ?? "";
		case "image":
		case "imageReference": return node.alt ?? "";
		case "break": return " ";
		case "html": return "";
		default: return node.children?.map(inlineText).join("") ?? "";
	}
}

function* proseLines(nodes: readonly TextNode[], inQuote = false): Generator<string> {
	for (const [index, node] of nodes.entries()) {
		if (node.type === "paragraph") {
			const text = inlineText(node);
			const line = inQuote && index === 0 ? text.replace(/^\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n|$)/i, "") : text;
			for (const raw of line.split(/\r?\n/)) if (raw.trim()) yield raw.trim();
		} else if (node.type === "blockquote" || node.type === "list" || node.type === "listItem") {
			yield* proseLines(node.children ?? [], node.type === "blockquote");
		}
	}
}

// Keep summaries bounded independently of CSS line clamping; tool questions
// and generated prose can both contain very long individual lines.
export function compactOverviewText(text: string): string {
	const line = text.replace(/\s+/gu, " ").trim();
	if (line.length <= 200) return line;
	const chars = Array.from(line);
	return chars.length > 200 ? `${chars.slice(0, 199).join("").trimEnd()}…` : line;
}

/** Inspect source Markdown, not strings that only look like headings inside
 * examples, quotes or lists. Use the same legacy math input as the transcript. */
export function readOverviewText(markdown: string) {
	const { children } = fromMarkdown(transformMathDelimiters(markdown), parserOptions);
	let headingIndex = 0;
	const headings = children.flatMap((node): OverviewHeading[] => {
		if (node.type !== "heading") return [];
		const index = headingIndex++;
		const text = compactOverviewText(inlineText(node));
		return text ? [{ depth: node.depth, index, text }] : [];
	});
	const lines = [];
	for (const line of proseLines(children)) {
		lines.push(line);
		if (lines.length === 2) break;
	}
	return { headings, preview: compactOverviewText(lines.join(" ")) };
}
