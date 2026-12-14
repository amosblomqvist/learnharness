import { createTextSelector, findCitationText, type TextSelector } from "@/src/core";

/**
 * TUTOR TEXT SELECTION (2026-10-31; rules follow T3 Code's assistant text
 * selection, MIT): one source unit is one native tutor message — every
 * element carrying its `data-source-message-id`, in DOM order. The message
 * text follows the rendered prose, skipping controls and hidden nodes. TeX
 * formulas and rendered Markdown blocks read as atomic source chunks.
 */

export const SOURCE_ATTRIBUTE = "data-source-message-id";

const EXCLUDED = "button, input, textarea, select, [role=button], [contenteditable], [hidden], [aria-hidden=true], script, style, template, noscript, svg";
const BLOCKS = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIGCAPTION", "FIGURE", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "TD", "TH", "TR", "UL"]);
const LEGACY_TEX = 'annotation[encoding="application/x-tex"]';

/** A run of message text: a text node, an atomic formula or a Markdown block. */
export interface TextChunk {
	node: Node;
	start: number;
	end: number;
	atomic?: true | "markdown-block";
}
export type BoundaryPoint = { node: Node; offset: number };

function isFormula(element: Element): boolean {
	return element.classList.contains("katex");
}

function isBlock(element: Element): boolean {
	return BLOCKS.has(element.tagName) || element.classList.contains("katex-display");
}

function besideBlock(node: Node): boolean {
	const parent = node.parentElement;
	if (parent && /^(OL|UL|DL|TABLE|THEAD|TBODY|TFOOT|TR)$/.test(parent.tagName)) return true;
	const neighbours = [node.previousSibling, node.nextSibling];
	return neighbours.some((sibling) => sibling?.nodeType === 1 && isBlock(sibling as Element));
}

export function sourceElements(viewport: ParentNode, messageId: string): Element[] {
	return Array.from(viewport.querySelectorAll(`[${SOURCE_ATTRIBUTE}]`)).filter((element) => element.getAttribute(SOURCE_ATTRIBUTE) === messageId);
}

export function readSourceText(sources: readonly Element[]) {
	return projectSourceText(sources, true);
}

/** Without Markdown blocks this must reproduce the pre-block citation text
 * byte for byte, including its single line breaks. */
function projectSourceText(sources: readonly Element[], markdownBlocks: boolean): { text: string; chunks: TextChunk[] } {
	let text = "";
	const chunks: TextChunk[] = [];
	let pendingBreak = 0;
	const lineBreak = (lines = 1) => { pendingBreak = Math.max(pendingBreak, lines); };
	const add = (node: Node, value: string, atomic?: TextChunk["atomic"]) => {
		if (!value) return;
		if (text.length > 0) text += "\n".repeat(pendingBreak);
		pendingBreak = 0;
		chunks.push({ node, start: text.length, end: text.length + value.length, ...(atomic ? { atomic } : {}) });
		text += value;
	};
	const walk = (node: Node) => {
		if (node.nodeType === 3) {
			// Markup indentation between blocks (e.g. "\n" between <li>s) is
			// not text the learner sees; the block boundary already counts.
			if (!/\S/.test((node as Text).data) && besideBlock(node)) return;
			add(node, (node as Text).data);
			return;
		}
		if (node.nodeType !== 1) return;
		const element = node as Element;
		if (isFormula(element)) {
			const tex = element.getAttribute("data-tex") ?? element.querySelector(LEGACY_TEX)?.textContent;
			if (tex) add(element, element.parentElement?.closest(".katex-display") ? `$$${tex}$$` : `$${tex}$`, true);
			return;
		}
		if (element.matches(EXCLUDED)) return;
		const md = markdownBlocks ? element.getAttribute("data-selection-markdown") : null;
		if (md) {
			lineBreak(2);
			add(element, md, "markdown-block");
			lineBreak(2);
			return;
		}
		if (element.tagName === "BR") { lineBreak(); return; }
		const block = isBlock(element);
		if (block) lineBreak();
		for (const child of Array.from(element.childNodes)) walk(child);
		if (block) lineBreak();
	};
	for (const source of sources) {
		lineBreak();
		walk(source);
	}
	return { text, chunks };
}

/** The raw text offset of a DOM boundary, or null when it is not in the
 *  message. A boundary inside an atomic chunk widens to the whole chunk. */
function rawOffset(chunks: readonly TextChunk[], point: BoundaryPoint, side: "start" | "end"): number | null {
	for (const chunk of chunks) {
		if (chunk.atomic) {
			if (chunk.node === point.node || chunk.node.contains(point.node)) return side === "start" ? chunk.start : chunk.end;
		} else if (chunk.node === point.node) {
			return chunk.start + Math.min(Math.max(0, point.offset), chunk.end - chunk.start);
		}
	}
	return null;
}

/** The selector for a selection already tightened to chunk boundaries. */
export function selectorFromBoundaries(text: string, chunks: readonly TextChunk[], start: BoundaryPoint, end: BoundaryPoint): TextSelector | null {
	const rawStart = rawOffset(chunks, start, "start");
	const rawEnd = rawOffset(chunks, end, "end");
	if (rawStart === null || rawEnd === null || rawEnd <= rawStart) return null;
	return createTextSelector(text, rawStart, rawEnd);
}

/** Normalised → raw offsets. Start: the last raw index at that normalised
 *  length (after a collapsed run); end: the first. */
export function rawRangeFor(text: string, selector: TextSelector): { start: number; end: number } | null {
	const found = findCitationText(text, selector);
	if (!found) return null;
	const lengths = [0];
	for (let i = 0; i < text.length; i++) {
		const collapsed = /\s/.test(text[i]!) && i > 0 && /\s/.test(text[i - 1]!);
		lengths.push(lengths[i]! + (collapsed ? 0 : 1));
	}
	const start = lengths.lastIndexOf(found.start);
	const end = lengths.indexOf(found.end);
	return start === -1 || end === -1 || end <= start ? null : { start, end };
}

/** The DOM point for a raw offset; separators resolve to the next (start)
 *  or previous (end) chunk. Atomic chunks resolve around their element. */
export function chunkPoint(chunks: readonly TextChunk[], offset: number, side: "start" | "end"): (BoundaryPoint & { atomic?: Node }) | null {
	if (side === "start") {
		const chunk = chunks.find((c) => offset < c.end);
		if (!chunk) return null;
		if (chunk.atomic) return { node: chunk.node, offset: 0, atomic: chunk.node };
		return { node: chunk.node, offset: Math.max(0, offset - chunk.start) };
	}
	const chunk = [...chunks].reverse().find((c) => offset > c.start);
	if (!chunk) return null;
	if (chunk.atomic) return { node: chunk.node, offset: 0, atomic: chunk.node };
	return { node: chunk.node, offset: Math.min(chunk.end - chunk.start, offset - chunk.start) };
}

// ─── browser-only: live selections and ranges ────────────────────────────────

export interface CapturedSelection {
	messageId: string;
	range: Range;
	selector: TextSelector;
}

/** Compare detached identity, not the live Range object (which the browser
 * can adjust when nodes change). A later selection must never retarget a click. */
export function sameSelection(a: CapturedSelection, b: CapturedSelection): boolean {
	return a.messageId === b.messageId && a.selector.text === b.selector.text && a.selector.start === b.selector.start &&
		a.selector.end === b.selector.end && a.selector.prefix === b.selector.prefix && a.selector.suffix === b.selector.suffix;
}

function selectableSlice(chunk: TextChunk, range: Range, requireText = false): boolean {
	if (!range.intersectsNode(chunk.node)) return false;
	const element = chunk.node.nodeType === 1 ? (chunk.node as Element) : chunk.node.parentElement;
	const view = element?.ownerDocument.defaultView;
	if (element && view && view.getComputedStyle(element).userSelect === "none") return false;
	if (chunk.atomic) return true;
	const length = chunk.end - chunk.start;
	const from = chunk.node === range.startContainer ? range.startOffset : 0;
	const to = chunk.node === range.endContainer ? range.endOffset : length;
	return to > from && (!requireText || /\S/.test((chunk.node as Text).data.slice(from, to)));
}

export function captureSelection(viewport: Element, selection: Selection | null): CapturedSelection | null {
	if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
	const range = selection.getRangeAt(0).cloneRange();
	if (!viewport.contains(range.startContainer) || !viewport.contains(range.endContainer)) return null;
	const startElement = range.startContainer.nodeType === 1 ? (range.startContainer as Element) : range.startContainer.parentElement;
	// The start decides the source, like T3; a selection that begins outside
	// any message (e.g. a triple-click from the row above) resolves via its
	// first selected text instead.
	let source = startElement?.closest(`[${SOURCE_ATTRIBUTE}]`) ?? null;
	if (!source) {
		source = Array.from(viewport.querySelectorAll(`[${SOURCE_ATTRIBUTE}]`)).find((element) => range.intersectsNode(element)) ?? null;
	}
	if (!source || !viewport.contains(source)) return null;
	const messageId = source.getAttribute(SOURCE_ATTRIBUTE);
	// Live (still streaming) messages carry c_ ids replaced at persist.
	if (!messageId || messageId.startsWith("c_")) return null;
	const sources = sourceElements(viewport, messageId);
	const { text, chunks } = readSourceText(sources);
	const selected = chunks.filter((chunk) => selectableSlice(chunk, range));
	const first = selected[0];
	const last = selected.at(-1);
	if (!first || !last) return null;
	// Atomic source does not make an SVG-only selection eligible. A partial
	// table cell (or a plugin rendering with selectable text) still counts.
	if (selected.some(chunk => chunk.atomic === "markdown-block") &&
		!selected.some(chunk => chunk.atomic !== "markdown-block" && selectableSlice(chunk, range, true)) &&
		!projectSourceText(sources, false).chunks.some(chunk => selectableSlice(chunk, range, true))) return null;
	// The end must not leave this message (another message or the page).
	const endElement = range.endContainer.nodeType === 1 ? (range.endContainer as Element) : range.endContainer.parentElement;
	const endSource = endElement?.closest(`[${SOURCE_ATTRIBUTE}]`);
	if (endSource && endSource.getAttribute(SOURCE_ATTRIBUTE) !== messageId) return null;
	// Ending in whitespace after another message must not silently truncate
	// a cross-message selection to the first message.
	for (const other of viewport.querySelectorAll(`[${SOURCE_ATTRIBUTE}], [data-learner-passage]`)) {
		if (other.getAttribute(SOURCE_ATTRIBUTE) !== messageId && range.intersectsNode(other) &&
			readSourceText([other]).chunks.some(chunk => selectableSlice(chunk, range))) return null;
	}
	const start: BoundaryPoint = first.node === range.startContainer ? { node: first.node, offset: range.startOffset } : { node: first.node, offset: 0 };
	const end: BoundaryPoint = last.node === range.endContainer ? { node: last.node, offset: range.endOffset } : { node: last.node, offset: last.end - last.start };
	const selector = selectorFromBoundaries(text, chunks, start, end);
	if (!selector) return null;
	const tight = range.cloneRange();
	if (first.atomic) tight.setStartBefore(first.node); else tight.setStart(start.node, start.offset);
	if (last.atomic) tight.setEndAfter(last.node); else tight.setEnd(end.node, end.offset);
	return { messageId, range: tight, selector };
}

/** Re-find a quote in the live transcript; null when gone or ambiguous. */
export function resolveCitationRange(viewport: Element, messageId: string, selector: TextSelector): Range | null {
	const sources = sourceElements(viewport, messageId);
	if (sources.length === 0) return null;
	for (const markdownBlocks of [true, false]) {
		const { text, chunks } = projectSourceText(sources, markdownBlocks);
		const raw = rawRangeFor(text, selector);
		if (!raw) continue;
		// A new citation cannot begin or end inside a Markdown block. For
		// instance, an old single-cell quote can match inside the GFM; map
		// that hit using legacy text instead of expanding it to the table.
		if (markdownBlocks && chunks.some(chunk => chunk.atomic === "markdown-block" &&
			((chunk.start < raw.start && raw.start < chunk.end) || (chunk.start < raw.end && raw.end < chunk.end)))) continue;
		const start = chunkPoint(chunks, raw.start, "start");
		const end = chunkPoint(chunks, raw.end, "end");
		if (!start || !end) continue;
		const range = viewport.ownerDocument.createRange();
		if (start.atomic) range.setStartBefore(start.atomic); else range.setStart(start.node, start.offset);
		if (end.atomic) range.setEndAfter(end.atomic); else range.setEnd(end.node, end.offset);
		return range;
	}
	return null;
}
