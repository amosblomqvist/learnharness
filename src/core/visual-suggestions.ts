import { fromMarkdown } from "mdast-util-from-markdown";

export interface VisualSuggestion { start: number; end: number; text: string; pending?: boolean }
type SyntaxNode = { type: string; value?: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: SyntaxNode[] };

/** Only standalone, single-line tags in prose are instructions to the UI.
 * Markdown examples, code, HTML containers and comments remain literal content. */
export function visualSuggestions(source: string, streaming = false): VisualSuggestion[] {
	const protectedRanges: Array<[number, number]> = [];
	function visit(node: SyntaxNode) {
		if (["code", "inlineCode"].includes(node.type) || (node.type === "html" && !(/^(?:<\/?visualize>|<visualize>[^<>\n]{1,800}<\/visualize>)\s*$/.test(node.value ?? "")))) {
			const start = node.position?.start.offset, end = node.position?.end.offset;
			if (start !== undefined && end !== undefined) protectedRanges.push([start, end]);
		} else node.children?.forEach(visit);
	}
	visit(fromMarkdown(source));
	const allowed = (start: number, end: number) => !protectedRanges.some(([a, b]) => start < b && end > a);
	const result: VisualSuggestion[] = [];
	for (const match of source.matchAll(/^ {0,3}<visualize>([^<>\r\n]{1,800})<\/visualize>[ \t]*\r?$/gm)) {
		const start = match.index!, end = start + match[0].length;
		if (match[1]!.trim() && allowed(start, end)) result.push({ start, end, text: match[1]!.trim() });
	}
	// An unfinished tag never becomes a clickable request during streaming.
	if (streaming) {
		const tail = /(?:^|\n)( {0,3}<visualize>[^<>\r\n]{0,800})$/.exec(source);
		if (tail) {
			const start = source.length - tail[1]!.length;
			// The Markdown HTML node for this unfinished custom tag is expected;
			// use a completed probe to distinguish it from code and comments.
			if (visualSuggestions(source + "x</visualize>").some(tag => tag.start === start)) result.push({ start, end: source.length, text: "", pending: true });
		}
	}
	return result;
}
