import { readContentSpans } from "./content-reader.ts";
import { restoreMathEscapes } from "./math-delims.ts";
import { noteSectionHeading, type NoteDocument } from "./session-notes.ts";

/** Notes prose is literal text; preserve TeX while escaping Markdown and raw HTML. */
function text(value: string): string {
	return readContentSpans(restoreMathEscapes(value)).map(span => {
		if (span.kind === "math") return span.display || span.open === "$$"
			? `\n\n$$\n${span.body}\n$$\n\n` : `$${span.body}$`;
		return span.raw.replace(/&/g, "&amp;").replace(/[\\`*_{}[\]<>#!|~.$]/g, "\\$&")
			.replace(/^(\s*)([-+])(?=\s)/gm, "$1\\$2");
	}).join("").trim();
}

/** A portable, editable export of the saved edition; no transcript IDs or HTML renderer output. */
export function noteDocumentMarkdown(doc: NoteDocument): string {
	const parts = [`# ${text(doc.title)}`, text(doc.overview)];
	if (doc.quickReference) {
		parts.push("## Quick reference");
		for (const row of doc.quickReference.decisions) parts.push(`### ${text(row.situation)}`, text(row.approach));
		for (const item of doc.quickReference.essentials) parts.push(`### ${text(item.title)}`, text(item.text));
	}
	for (const [index, section] of doc.sections.entries()) {
		parts.push(`## ${index + 1}. ${text(noteSectionHeading(section.heading))}`);
		let example = 0;
		for (const block of section.blocks) {
			if (block.kind !== "paragraph") {
				const label = block.kind[0]!.toUpperCase() + block.kind.slice(1);
				const numbered = block.kind === "example" ? `${label} ${index + 1}.${++example}` : label;
				parts.push(`### ${numbered}${block.title?.trim() ? ` — ${text(block.title)}` : ""}`);
			}
			if (block.steps?.length) parts.push(block.steps.map((step, i) => {
				const marker = `${i + 1}. `;
				return marker + text(step).replace(/\n/g, "\n" + " ".repeat(marker.length));
			}).join("\n\n"));
			parts.push(text(block.text));
		}
	}
	return parts.filter(Boolean).join("\n\n") + "\n";
}
