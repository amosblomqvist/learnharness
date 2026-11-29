import katex from "katex";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text with `$…$` inline math, as HTML: text is escaped, math is
 *  KaTeX. An unmatched `$` and `\$` stay literal. */
export function texHtml(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const open = findDollar(text, i);
		if (open < 0) break;
		const close = findDollar(text, open + 1);
		if (close < 0) break;
		out += escapeHtml(unescapeDollar(text.slice(i, open)));
		const tex = text.slice(open + 1, close);
		out += tex.trim() ? katex.renderToString(tex, { throwOnError: false, output: "html" }) : "$$";
		i = close + 1;
	}
	return out + escapeHtml(unescapeDollar(text.slice(i)));
}

function findDollar(s: string, from: number): number {
	for (let i = from; i < s.length; i++) {
		if (s[i] === "\\") { i++; continue; }
		if (s[i] === "$") return i;
	}
	return -1;
}

const unescapeDollar = (s: string) => s.replace(/\\\$/g, "$");

/** The text with math markers removed, for search and accessible names. */
export function texPlain(text: string): string {
	return text.replace(/\\\$/g, "\u0000").replace(/\$/g, "").replace(/\u0000/g, "$");
}
