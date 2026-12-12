/**
 * THE TEXT OF A RENDERED FORMULA (2026-12-06)
 *
 * KaTeX renders HTML ONLY in this app (components/transcript-math.ts passes
 * `output: "html"`), so a formula's rendered text is its GLYPHS: "$x^2$"
 * reads back as "x2" and "$\frac{1}{2}$" as "12". The source lives on the
 * formula's `data-tex` (stamped while rendering), and every place that turns
 * a rendered formula back into TEXT uses the same shape — the message text
 * model writes "$tex$" for an inline formula and "$$tex$$" for a display one
 * (components/selection-text.ts).
 *
 * One helper, so the citation text and the table copy cannot drift apart.
 */

/** The MathML annotation older markup carried the source in. */
const LEGACY_TEX = 'annotation[encoding="application/x-tex"]';

/** The formula's TeX source, or null when there is none to restore. */
export function formulaTex(formula: Element): string | null {
	const source = formula.getAttribute("data-tex") ?? formula.querySelector(LEGACY_TEX)?.textContent ?? null;
	// An EMPTY source is no source: a formula whose source is blank has
	// nothing to restore, and writing it out would leave a bare "$$" behind
	// (a display-math delimiter, not a formula). The old reader treated a
	// blank source the same way — it skipped the formula entirely.
	return source === "" ? null : source;
}

/** The formula as Markdown math: "$tex$" inline, "$$tex$$" for display.
 *  Null when the formula carries no source to restore. */
export function formulaText(formula: Element): string | null {
	const tex = formulaTex(formula);
	if (tex === null) return null;
	return formula.closest(".katex-display") ? `$$${tex}$$` : `$${tex}$`;
}

/** A formula's source as INLINE Markdown math: "$tex$". A table cell is inline
 *  by nature — a display formula written into a cell would break the row. */
export function inlineMathText(tex: string): string {
	return `$${tex}$`;
}
