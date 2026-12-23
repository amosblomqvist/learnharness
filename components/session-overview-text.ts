import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import { transformMathDelimiters } from "@/src/core";

interface TextNode {
	type: string;
	children?: readonly TextNode[];
	value?: string;
	alt?: string | null;
	position?: { start: { offset?: number }; end: { offset?: number } };
}

interface OverviewSnippet {
	text: string;
	markdown: string;
	offset: number;
}

export interface OverviewHeading extends OverviewSnippet {
	depth: number;
	/** Position among this passage's top-level Markdown headings. */
	index: number;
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

const alert = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n|$)/i;

export const OVERVIEW_PREVIEW_SOURCE_LIMIT = 512;

function inlineSource(node: TextNode, source: string, limit = Infinity) {
	const first = node.children?.[0]?.position?.start.offset;
	const last = node.children?.at(-1)?.position?.end.offset;
	if (first === undefined || last === undefined) return "";
	if (last - first <= limit) return source.slice(first, last);
	const cap = first + limit - 1;
	let end = first;
	for (const child of node.children ?? []) {
		const start = child.position?.start.offset;
		const stop = child.position?.end.offset;
		if (start === undefined || stop === undefined) break;
		if (stop <= cap) { end = stop; continue; }
		// Clip only plain text; keep whole links, code, emphasis and math.
		if (start < cap && child.type === "text") end = cap;
		break;
	}
	const prefix = source.slice(first, end).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
	return prefix ? `${prefix}…` : "";
}

function* proseParagraphs(nodes: readonly TextNode[], source: string, inQuote = false): Generator<OverviewSnippet> {
	for (const [index, node] of nodes.entries()) {
		if (node.type === "paragraph") {
			let text = inlineText(node);
			let markdown = inlineSource(node, source, OVERVIEW_PREVIEW_SOURCE_LIMIT);
			if (inQuote) {
				markdown = markdown.replace(/(\r?\n)(?: {0,3}>[ \t]?)+/g, "$1");
				if (index === 0) { text = text.replace(alert, ""); markdown = markdown.replace(alert, ""); }
			}
			if (text.trim()) yield { text, markdown: markdown.trim(), offset: node.position?.start.offset ?? 0 };
		} else if (node.type === "blockquote" || node.type === "list" || node.type === "listItem") {
			yield* proseParagraphs(node.children ?? [], source, inQuote || node.type === "blockquote");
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
	const source = transformMathDelimiters(markdown);
	const { children } = fromMarkdown(source, parserOptions);
	let headingIndex = 0;
	const headings = children.flatMap((node): OverviewHeading[] => {
		if (node.type !== "heading") return [];
		const index = headingIndex++;
		const text = inlineText(node).replace(/\s+/gu, " ").trim();
		return text ? [{ depth: node.depth, index, text, markdown: inlineSource(node, source), offset: node.position?.start.offset ?? 0 }] : [];
	});
	const lines: string[] = [];
	let previewMarkdown = "";
	let previewOffset = 0;
	for (const paragraph of proseParagraphs(children, source)) {
		if (lines.length === 0) { previewMarkdown = paragraph.markdown; previewOffset = paragraph.offset; }
		lines.push(...paragraph.text.split(/\r?\n/).filter(line => line.trim()).slice(0, 2 - lines.length));
		if (lines.length === 2) break;
	}
	return { headings, preview: compactOverviewText(lines.join(" ")), previewMarkdown, previewOffset };
}
