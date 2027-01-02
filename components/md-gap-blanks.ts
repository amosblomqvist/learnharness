import { fromMarkdown } from "mdast-util-from-markdown";
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";

function parseMarkdown(text: string) {
	return fromMarkdown(text, {
		extensions: [math({ singleDollarTextMath: true })],
		mdastExtensions: [mathFromMarkdown()],
	});
}

/** Does the final underscore run belong to literal fill-in-the-blank prose?
 * Require a standalone run, not an emphasis opener with text attached. A
 * sentence-ending punctuation mark immediately after a blank at the end of
 * a paragraph is also common.
 * Parse the original source to distinguish literal text from delimiters,
 * thematic breaks, code, links and math (including nested Markdown blocks).
 */
function endsWithGap(text: string): boolean {
	const end = text.lastIndexOf("_") + 1;
	let start = end;
	while (start > 0 && text[start - 1] === "_") start--;
	if (end - start < 3) return false;
	if (start > 0 && !/\s/u.test(text[start - 1]!)) return false;
	const tail = text.slice(end);
	if (!/^(?:$|\s)/u.test(tail) && !/^[.!?。！？][ \t]*(?:\r?\n[ \t]*\r?\n|\s*$)/u.test(tail)) return false;

	const tree = parseMarkdown(text);
	// Walk only the branch containing the run. An emphasis delimiter is outside
	// its inner text node; an underscore inside a code/math value isn't text.
	const pending: typeof tree.children[number][] = [...tree.children];
	while (pending.length) {
		const node = pending.pop()!;
		const from = node.position?.start.offset;
		const to = node.position?.end.offset;
		if (from === undefined || to === undefined || start < from || end > to) continue;
		// Unclosed inline math is still ordinary text to the Markdown parser.
		// Be conservative when a possible opener occurs in this paragraph,
		// especially because remend may close a $$ span in a later handler.
		if (node.type === "paragraph" || node.type === "heading") {
			const inline = [...node.children];
			while (inline.length) {
				const child = inline.pop()!;
				const offset = child.position?.start.offset;
				if (offset === undefined || offset >= start) continue;
				const limit = child.position?.end.offset;
				if (child.type === "text" && limit !== undefined && /(?<!\\)(?:\$|\\(?:\(|\[))/u.test(text.slice(offset, Math.min(start, limit)))) return false;
				if ("children" in child) inline.push(...child.children);
			}
		}
		if (node.type === "text") {
			// The appended pair could actually close a real, earlier opener
			// (e.g. `__bold then ___ gap ___ text`). Keep that repair.
			if (/_[^_ \t\r\n]/u.test(text.slice(0, start)) && closesEarlierEmphasis(text, start)) return false;
			return true;
		}
		if (node.type === "link" || node.type === "linkReference") continue;
		if ("children" in node) pending.push(...node.children);
	}
	return false;
}

function closesEarlierEmphasis(text: string, gap: number): boolean {
	const repaired = parseMarkdown(text + "__");
	const pending: typeof repaired.children[number][] = [...repaired.children];
	while (pending.length) {
		const node = pending.pop()!;
		const from = node.position?.start.offset;
		const to = node.position?.end.offset;
		if (from === undefined || to === undefined || from >= gap || to <= text.length) continue;
		if (node.type === "emphasis" || node.type === "strong") return true;
		if ("children" in node) pending.push(...node.children);
	}
	return false;
}

/** Bracket remend 1.3's double-underscore repair, which counts raw `__`
 * pairs and can append a bogus closing `__` after a literal gap. Don't
 * escape or otherwise change the input: the repair's own addition is the
 * only text we may remove. The built-in runs at priority 40, before custom
 * handlers with equal priority. This is deliberately conservative, not a
 * complete underscore repair. On remend upgrades, keep the ordering probe
 * and the streaming render regressions (including partial table rows) passing.
 *
 * The caller exposes these through an options getter: remend reads handlers
 * once per synchronous invocation, giving each invocation its own snapshot.
 */
export function gapBlanksHandlers() {
	let before: string | undefined;
	return [
		{
			name: "gap-blanks-before",
			priority: 39,
			handle(text: string) {
				before = text;
				return text;
			},
		},
		{
			name: "gap-blanks-after",
			priority: 40,
			handle(text: string) {
				try {
					return before !== undefined && text.length === before.length + 2 && text.endsWith("__") && text.startsWith(before) && endsWithGap(before) ? before : text;
				} finally {
					before = undefined;
				}
			},
		},
	];
}
