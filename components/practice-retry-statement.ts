import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmStrikethroughCjkFriendly } from "micromark-extension-cjk-friendly-gfm-strikethrough";
import { gfm } from "micromark-extension-gfm";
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
		// Match Streamdown’s tokenizer order, including punctuation-adjacent CJK emphasis.
		extensions: [cjkFriendlyExtension(), gfm(), gfmStrikethroughCjkFriendly(), math({ singleDollarTextMath: true })],
		mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
	});
}

const forDisplay = (statement: string) => transformMathDelimiters(repairMathForDisplay(statement));

/** The slim first-attempt bar is plain text, unlike the Markdown body. Don't
 * print invisible author metadata even when an ambiguous boundary won't fold. */
export function practiceStatementExcerpt(statement: string) {
	if (!statement.includes(marker)) return statement;
	// Repair can shift offsets and even create an extra marker inside math or
	// encoded code. Tag only original occurrences, solely for the display parse.
	let tag = "lhExcerpt";
	while (statement.includes(tag)) tag += "x";
	const tagged = statement.replaceAll(marker, (_, offset: number) => `<!-- ${tag}${offset} -->`);
	const display = forDisplay(tagged);
	const token = new RegExp(`[ \\t]*<!-- ${tag}(\\d+) -->`, "y");
	const hidden = new Set<number>();
	function visit(node: RootContent) {
		if ("children" in node) node.children.forEach(visit);
		if (node.type !== "html") return;
		const start = node.position?.start.offset, end = node.position?.end.offset;
		if (start == null || end == null) return;
		// An HTML block may contain adjacent comments and trailing prose. Only
		// remove leading comment tokens, never the block, attributes or text.
		token.lastIndex = start;
		let match;
		while ((match = token.exec(display)) && token.lastIndex <= end) hidden.add(Number(match[1]));
	}
	parse(display).children.forEach(visit);
	return statement.replaceAll(marker, (original, offset: number) => hidden.has(offset) ? "" : original);
}

function containsRawHtml(node: RootContent): boolean {
	return node.type === "html" || ("children" in node && node.children.some(containsRawHtml));
}

// An inline name can point back to a visible label or code. Expressions
// need an exact, delimited occurrence in code: "x < 3" is not "x < 3.14".
// Bare numbers or operators can introduce a precision or a changed operation.
const identifier = /^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u;
const words = /[$\p{ID_Continue}]+/gu;

function showsReference(node: RootContent, ref: string): boolean {
	if (node.type === "footnoteDefinition" || (node.type === "code" && node.lang === "mermaid")) return false;
	if (node.type === "text" || node.type === "inlineCode" || node.type === "code") {
		if (identifier.test(ref)) return node.value.match(words)?.includes(ref) ?? false;
		if (node.type === "text" || !ref.match(words)?.some(word => identifier.test(word))) return false;
		for (let i = node.value.indexOf(ref); i >= 0; i = node.value.indexOf(ref, i + 1)) {
			const left = node.value[i - 1], right = node.value[i + ref.length];
			if ((!left || /[\s=,;([{]/.test(left)) && (!right || /[\s,;)\]}]/.test(right))) return true;
		}
		return false;
	}
	return "children" in node && node.children.some(child => showsReference(child, ref));
}

/** Only an author's explicit boundary may hide anything. No guessing from prose,
 * Markdown layout, tutor replies, the rubric or the learner's answer. */
function boundary(source: string): { start: number; end: number } | null {
	const offset = source.indexOf(marker);
	if (offset < 0 || offset !== source.lastIndexOf(marker)) return null;
	const { children } = parse(source);
	const i = children.length - 2;
	const node = children[i], task = children[i + 1], material = children.slice(0, i);
	if (i < 1 || node?.type !== "html" || node.value !== marker || node.position?.start.column !== 1
		|| task?.type !== "paragraph" || !task.position || task.position.start.column !== 1
		|| !material.some(hasMaterial) || material.some(containsRawHtml)) return null;
	if (!task.children.some(c => c.type === "text" && c.value.trim())
		|| !task.children.every(c => c.type === "text" || (c.type === "inlineCode" && !!c.value.trim()
			&& c.position?.start.line === c.position?.end.line && material.some(n => showsReference(n, c.value))))) return null;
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
