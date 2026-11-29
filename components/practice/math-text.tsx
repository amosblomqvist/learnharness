"use client";

import { useMemo } from "react";
import katex from "katex";
import { splitMathText } from "@/src/core";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function proseHtml(s: string): string {
	return escapeHtml(s)
		.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
		.replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<em>$2</em>");
}

/** Math text (prose, `$…$`, `$$…$$`, **bold**, *italic*, blank-line
 *  paragraphs) as HTML. Pure, for tests. */
export function mathTextHtml(text: string): string {
	const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n{2,}/).filter((p) => p.trim());
	return paragraphs.map((p) => {
		const inner = splitMathText(p).map((piece) => {
			if (piece.kind === "text") return proseHtml(piece.value).replace(/\n/g, "<br>");
			try {
				return katex.renderToString(piece.value, { displayMode: piece.kind === "display", throwOnError: false, output: "html" });
			} catch {
				return escapeHtml(piece.value);
			}
		}).join("");
		return `<p>${inner}</p>`;
	}).join("");
}

export function MathText({ text, className }: { text: string; className?: string }) {
	const html = useMemo(() => mathTextHtml(text), [text]);
	return <div className={`jlt-math-text ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** One line of math text, inline (choices, titles). */
export function MathInline({ text, className }: { text: string; className?: string }) {
	const html = useMemo(() => mathTextHtml(text).replace(/^<p>|<\/p>$/g, "").replace(/<\/p><p>/g, " "), [text]);
	return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
