/**
 * A gap written as underscores ("茶 ___ 水") is not emphasis, but Streamdown's
 * repair for markdown cut off mid-stream (remend) reads it as an unclosed `__`
 * and appends `__` to the text. This handler runs before remend's own and
 * escapes such a run: three or more underscores with no letter or digit on
 * either side, outside code. An escaped run renders as the same underscores.
 *
 * Code follows CommonMark closely enough for this: fenced blocks (``` or ~~~,
 * open until a closing fence of the same character and at least the same
 * length, or to the end while still streaming), indented code blocks (four
 * spaces or a tab, not inside a paragraph) and code spans (a run of N
 * backticks opens, the next run of exactly N closes; a span may cross lines
 * but not a blank line). A line indented by four spaces after a blank line is
 * taken as code even where it continues a list item: the run then stays as
 * written, so no backslash ever shows in code.
 *
 * A thematic break of underscores ("___", " _ _ _ ") stays a rule line. The
 * repair appends `_` after a spaced one, so it is written in its compact form,
 * which draws the same rule.
 */
const WORD = /[\p{L}\p{N}]/u;
const RUN = /_{3,}/g;
const BLANK = /^[ \t]*$/;
/** Up to 3 leading spaces, then 3 or more `_` with only spaces or tabs between and after. */
const THEMATIC_BREAK = /^( {0,3})(?:_[ \t]*){3,}$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const INDENTED = /^(?: {4}| {0,3}\t)/;

/** The [start, end) ranges of the code spans in one paragraph. `last`: the
 *  paragraph ends the text, so an opening run with no closer may still be
 *  closed by text yet to stream; it then runs to the end. */
function codeSpans(paragraph: string, last: boolean): [number, number][] {
	const runs: { start: number; end: number }[] = [];
	for (const match of paragraph.matchAll(/`+/g)) {
		let start = match.index;
		let backslashes = 0;
		while (paragraph[start - 1 - backslashes] === "\\") backslashes++;
		// An escaped backtick is literal; the rest of its run still counts.
		if (backslashes % 2 === 1) start++;
		const end = match.index + match[0].length;
		if (start < end) runs.push({ start, end });
	}
	const spans: [number, number][] = [];
	for (let i = 0; i < runs.length; i++) {
		const opener = runs[i]!;
		const length = opener.end - opener.start;
		const close = runs.findIndex((run, j) => j > i && run.end - run.start === length);
		if (close >= 0) {
			spans.push([opener.start, runs[close]!.end]);
			i = close;
		} else if (last) {
			spans.push([opener.start, paragraph.length]);
			break;
		}
	}
	return spans;
}

/** Escape the gap runs of one paragraph that sit outside its code spans. */
function escapeParagraph(paragraph: string, last: boolean): string {
	if (!paragraph.includes("___")) return paragraph;
	const spans = codeSpans(paragraph, last);
	return paragraph.replace(RUN, (run, offset: number) => {
		const prev = paragraph[offset - 1] ?? "";
		const next = paragraph[offset + run.length] ?? "";
		if (prev === "\\" || WORD.test(prev) || WORD.test(next)) return run;
		if (spans.some(([start, end]) => offset >= start && offset < end)) return run;
		return "\\_".repeat(run.length);
	});
}

function escapeGapBlanks(text: string): string {
	if (!text.includes("_")) return text;
	const out: string[] = [];
	let paragraph: string[] = [];
	let fence: { char: string; length: number } | null = null;
	const flush = (last = false) => {
		if (paragraph.length) out.push(escapeParagraph(paragraph.join("\n"), last));
		paragraph = [];
	};
	for (const line of text.split("\n")) {
		if (fence) {
			out.push(line);
			const close = FENCE_CLOSE.exec(line);
			if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) fence = null;
			continue;
		}
		if (BLANK.test(line)) {
			flush();
			out.push(line);
			continue;
		}
		const open = FENCE_OPEN.exec(line);
		// A backtick fence's info string has no backtick: "```a`" is a code span.
		if (open && !(open[1]![0] === "`" && open[2]!.includes("`"))) {
			flush();
			fence = { char: open[1]![0]!, length: open[1]!.length };
			out.push(line);
			continue;
		}
		// Indented code cannot interrupt a paragraph: inside one, the line continues it.
		if (!paragraph.length && INDENTED.test(line)) {
			out.push(line);
			continue;
		}
		const rule = THEMATIC_BREAK.exec(line);
		if (rule) {
			flush();
			out.push(`${rule[1]}___`);
			continue;
		}
		paragraph.push(line);
	}
	flush(true);
	return out.join("\n");
}

export const gapBlanksHandler = { name: "gap-blanks", priority: -1, handle: escapeGapBlanks };
