import { raw } from "hast-util-raw";
import { sanitize } from "hast-util-sanitize";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { toHast } from "mdast-util-to-hast";
import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import { gfmStrikethroughCjkFriendly } from "micromark-extension-cjk-friendly-gfm-strikethrough";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import type { Nodes as HtmlNode } from "hast";
import type { FootnoteDefinition, Root, RootContent } from "mdast";
import { repairMathForDisplay, transformMathDelimiters } from "@/src/core";

const markers = /<!--[ \t]*lh:task[ \t]*-->/g;
const forDisplay = (statement: string) => transformMathDelimiters(repairMathForDisplay(statement));

function parse(source: string) {
	return fromMarkdown(source, {
		// Match Streamdown’s tokenizer order, including punctuation-adjacent CJK emphasis.
		extensions: [cjkFriendlyExtension(), gfm(), gfmStrikethroughCjkFriendly(), math({ singleDollarTextMath: true })],
		mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
	});
}

// Display repair can shift offsets and turn a marker into literal code or math.
// A temporary ID ties each parsed comment back to its own original source span.
function tagMarkers(statement: string) {
	let tag = "lhExcerpt";
	while (statement.includes(tag)) tag += "x";
	const originals = new Map<number, string>();
	const source = statement.replace(markers, (original, offset: number) => {
		originals.set(offset, original);
		return `<!-- ${tag}${offset} -->`;
	});
	const restore = (text: string) => text.replace(new RegExp(`<!-- ${tag}(\\d+) -->`, "g"), (match, offset) => originals.get(Number(offset)) ?? match);
	return { tag, source, restore };
}

/** A slim first-attempt bar is plain text. Remove real comment tokens, not
 * adjacent text, HTML attributes, or examples that show the marker literally. */
export function practiceStatementExcerpt(statement: string) {
	if (!statement.includes("lh:task")) return statement;
	const { tag, source } = tagMarkers(statement);
	const display = forDisplay(source);
	const token = new RegExp(`[ \\t]*<!-- ${tag}(\\d+) -->`, "y");
	const hidden = new Set<number>();
	function visit(node: RootContent) {
		if ("children" in node) node.children.forEach(visit);
		if (node.type !== "html") return;
		const start = node.position?.start.offset, end = node.position?.end.offset;
		if (start == null || end == null) return;
		token.lastIndex = start;
		let match;
		while ((match = token.exec(display)) && token.lastIndex <= end) hidden.add(Number(match[1]));
	}
	parse(display).children.forEach(visit);
	return statement.replace(markers, (original, offset: number) => hidden.has(offset) ? "" : original);
}

function hasMaterial(node: RootContent): boolean {
	if (node.type === "text" || node.type === "code" || node.type === "inlineCode"
		|| node.type === "math" || node.type === "inlineMath") return !!node.value.trim();
	if (node.type === "image" || node.type === "imageReference") return true;
	if (node.type === "footnoteDefinition") return false;
	return "children" in node && node.children.some(hasMaterial);
}

function hasHtml(node: RootContent): boolean {
	return node.type === "html" || ("children" in node && node.children.some(hasHtml));
}

function htmlTree(children: RootContent[]) {
	return raw(toHast({ type: "root", children }, { allowDangerousHtml: true }));
}

function hasVisibleHtml(node: HtmlNode): boolean {
	if (node.type === "text") return !!node.value.trim();
	if (node.type === "element" && node.tagName === "img") return true;
	return "children" in node && node.children.some(hasVisibleHtml);
}

// GFM definitions are document-scoped: a cut can invalidate a retained link
// or make a visible footnote disappear, including one reached via another note.
function keepsReferences(before: RootContent[], after: RootContent[]): boolean {
	const notes = new Map<string, FootnoteDefinition>();
	const linksBefore = new Set<string>(), notesBefore = new Set<string>();
	function collect(node: RootContent, retained: boolean) {
		if (node.type === "definition" && retained) linksBefore.add(node.identifier);
		if (node.type === "footnoteDefinition") {
			if (!notes.has(node.identifier)) notes.set(node.identifier, node);
			if (retained) notesBefore.add(node.identifier);
		}
		if ("children" in node) node.children.forEach(child => collect(child, retained));
	}
	before.forEach(n => collect(n, true)); after.forEach(n => collect(n, false));
	function used(nodes: RootContent[]) {
		const links = new Set<string>(), footnotes = new Set<string>();
		function visit(n: RootContent) {
			if (n.type === "footnoteDefinition") return; // Visible only if referenced.
			if (n.type === "linkReference" || n.type === "imageReference") links.add(n.identifier);
			if (n.type === "footnoteReference" && !footnotes.has(n.identifier)) {
				footnotes.add(n.identifier); notes.get(n.identifier)?.children.forEach(visit);
			}
			if ("children" in n) n.children.forEach(visit);
		}
		nodes.forEach(visit);
		return { links, footnotes };
	}
	const retained = used(before);
	if ([...retained.links].some(id => !linksBefore.has(id)) || [...retained.footnotes].some(id => !notesBefore.has(id))) return false;
	return ![...used(after).footnotes].some(id => notesBefore.has(id) && !retained.footnotes.has(id));
}

function boundary(tree: Root, tag: string) {
	const token = new RegExp(`^[ \\t]*<!-- (${tag}(\\d+)) -->[ \\t]*$`);
	const candidates = tree.children.flatMap((node, i) => {
		const match = node.type === "html" && token.exec(node.value);
		const start = node.position?.start.offset;
		return match && start != null ? [{ i, id: match[1]!, offset: Number(match[2]), start }] : [];
	});
	if (!candidates.length) return null;
	const candidateIndices = new Set(candidates.map(c => c.i));
	// CommonMark can end an HTML block at a blank line even when an actual
	// element stays open. Accept balanced markup; never split inside an element.
	const withHtml = tree.children.some((n, i) => !candidateIndices.has(i) && hasHtml(n));
	const html = withHtml ? htmlTree(tree.children) : null;
	const rootComments = html?.type === "root" ? new Set(html.children.flatMap(n => n.type === "comment" ? [n.value.trim()] : [])) : null;
	const actual = rootComments ? candidates.filter(c => rootComments.has(c.id)) : candidates;
	if (actual.length !== 1) return null;
	const cut = actual[0]!;
	const before = tree.children.slice(0, cut.i), after = tree.children.slice(cut.i + 1);
	const visible = (nodes: RootContent[]) => !nodes.some(hasHtml) && nodes.some(hasMaterial)
		|| (nodes.length > 0 && hasVisibleHtml(sanitize(htmlTree(nodes))));
	return visible(before) && visible(after) && keepsReferences(before, after) ? cut : null;
}

/** Only an explicit author boundary can fold the dock. Its suffix is the task,
 * regardless of how its questions are worded or formatted. Full Markdown (also
 * used by the transcript) is never reconstructed from the two halves. */
export function practiceRetryStatement(statement: string): { full: string; context: string | null } {
	const result = { full: statement, context: null as string | null };
	if (!statement.includes("lh:task")) return result;
	const { tag, source, restore } = tagMarkers(statement);
	const display = forDisplay(source);
	const cut = boundary(parse(display), tag);
	if (!cut) return result;
	// If recovery changed the Markdown, it cannot turn originally literal text
	// into metadata. Other original literals need not invalidate the real cut.
	if (source !== display && !parse(source).children.some(n => n.type === "html" && n.value.trim() === `<!-- ${cut.id} -->`)) return result;
	const start = Math.max(statement.lastIndexOf("\n", cut.offset - 1), statement.lastIndexOf("\r", cut.offset - 1)) + 1;
	const context = statement.slice(0, start);
	if (source === display) return { full: statement, context };
	// Layout recovery can depend on evidence on both sides. If the prefix
	// would render differently alone, retain its already-recovered display.
	const renderedContext = restore(display.slice(0, cut.start));
	if (forDisplay(context) === renderedContext) return { full: statement, context };
	return forDisplay(renderedContext) === renderedContext ? { full: statement, context: renderedContext } : result;
}
