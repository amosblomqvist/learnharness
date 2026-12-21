import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import type { RootContent } from "mdast";
import { repairMathForDisplay, transformMathDelimiters } from "@/src/core";

const marker = "<!-- lh:task -->";
const blankLine = /^[ \t]*(?:\r?\n[ \t]*){2,}$/;

function hasMaterial(node: RootContent): boolean {
	if (node.type === "text" || node.type === "code" || node.type === "inlineCode"
		|| node.type === "math" || node.type === "inlineMath") return !!node.value.trim();
	if (node.type === "image" || node.type === "imageReference") return true;
	if (node.type === "heading" || node.type === "definition" || node.type === "html"
		|| node.type === "footnoteDefinition") return false;
	return "children" in node && node.children.some(hasMaterial);
}

function parse(source: string) {
	return fromMarkdown(source, {
		extensions: [math({ singleDollarTextMath: true })], mdastExtensions: [mathFromMarkdown()],
	});
}

const forDisplay = (statement: string) => transformMathDelimiters(repairMathForDisplay(statement));

/** The slim first-attempt bar is plain text, unlike the Markdown body. Don't
 * print invisible author metadata even when an ambiguous boundary won't fold. */
export function practiceStatementExcerpt(statement: string) {
	if (!statement.includes(marker)) return statement;
	const display = forDisplay(statement);
	let excerpt = display;
	for (const node of parse(display).children.reverse()) {
		if (node.type !== "html" || node.value !== marker || !node.position) continue;
		const { start, end } = node.position;
		if (start.offset != null && end.offset != null) excerpt = excerpt.slice(0, start.offset) + excerpt.slice(end.offset);
	}
	return excerpt === display ? statement : excerpt;
}

function containsRawHtml(node: RootContent): boolean {
	return node.type === "html" || ("children" in node && node.children.some(containsRawHtml));
}

/** Only an author's explicit boundary may hide anything. No guessing from prose,
 * Markdown layout, tutor replies, the rubric or the learner's answer. */
function boundary(source: string): { start: number; end: number } | null {
	const offset = source.indexOf(marker);
	if (offset < 0 || offset !== source.lastIndexOf(marker)) return null;
	const { children } = parse(source);
	const i = children.length - 2;
	const node = children[i], task = children[i + 1];
	if (i < 1 || node?.type !== "html" || node.value !== marker || node.position?.start.column !== 1
		|| task?.type !== "paragraph" || !task.position || task.position.start.column !== 1
		|| task.position.start.line !== task.position.end.line
		|| !task.children.every(c => c.type === "text") || !children.slice(0, i).some(hasMaterial)
		|| children.slice(0, i).some(containsRawHtml)) return null;
	const before = children[i - 1]!.position?.end.offset, after = task.position.start.offset;
	const end = offset + marker.length;
	if (node.position.start.offset !== offset || node.position.end.offset !== end || before == null || after == null
		|| !blankLine.test(source.slice(before, offset)) || !blankLine.test(source.slice(end, after))) return null;
	return { start: offset, end: after };
}

/** The saved string stays intact. The optional prefix includes *all* original
 * learner material, including paragraphs, lists, units and narrative captions. */
export function practiceRetryStatement(statement: string): { full: string; context: string | null } {
	const fallback = { full: statement, context: null };
	if (!statement.includes(marker)) return fallback;
	const raw = boundary(statement);
	if (!raw) return fallback;
	// The renderer also recovers legacy Markdown/math. Never fold something
	// that is structural in the raw text but literal in the displayed text.
	const rendered = forDisplay(statement);
	if (rendered !== statement && !boundary(rendered)) return fallback;
	return { full: statement.slice(0, raw.start) + statement.slice(raw.end), context: statement.slice(0, raw.start) };
}
