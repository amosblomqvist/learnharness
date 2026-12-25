import { citationTextMatches, createTextSelector, findCitationText, type TextSelector } from "@/src/core";

/**
 * TUTOR TEXT SELECTION (2026-10-31; rules follow T3 Code's assistant text
 * selection, MIT): one source unit is one native tutor message — every
 * element carrying its `data-source-message-id`, in DOM order. The message
 * text follows the rendered prose, skipping controls and hidden nodes. TeX
 * formulas and rendered Markdown blocks read as atomic source chunks, except
 * that a partly selected table reads as its selected cells.
 */

export const SOURCE_ATTRIBUTE = "data-source-message-id";

const NON_CONTENT = "button, input, textarea, select, [role=button], [contenteditable], [hidden], [aria-hidden=true], script, style, template, noscript";
const SOURCE_NON_CONTENT = `${NON_CONTENT}, svg`;
const BLOCKS = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT", "FIGCAPTION", "FIGURE", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "TD", "TH", "TR", "UL"]);
const LEGACY_TEX = 'annotation[encoding="application/x-tex"]';
/** Native Streamdown link safety renders links as buttons. */
const LINK = 'button[data-streamdown="link"]';

/** What a break inside a cell reads as. A quote of several cells uses a space,
 * so that each of its lines is one table row. */
type CellBreak = "\n" | " ";

/** A run of message text: a text node, an atomic formula or a Markdown block. */
export interface TextChunk {
	node: Node;
	start: number;
	end: number;
	atomic?: true | "markdown-block";
	/** Set only inside a table that reads as its cells. */
	cell?: Element;
}
export type BoundaryPoint = { node: Node; offset: number };

function isFormula(element: Element): boolean {
	return element.classList.contains("katex");
}

function isDisplayFormula(element: Element): boolean {
	return !!element.parentElement?.closest(".katex-display");
}

function isBlock(element: Element): boolean {
	return BLOCKS.has(element.tagName) || element.classList.contains("katex-display");
}

function isTable(chunk: TextChunk): chunk is TextChunk & { node: Element } {
	return chunk.atomic === "markdown-block" && (chunk.node as Element).tagName === "TABLE";
}

/** The table's own cells by row, not those of a table nested in a cell. */
export function tableRows(table: Element): Element[][] {
	return Array.from(table.querySelectorAll(":scope > tr, :scope > :is(thead, tbody, tfoot) > tr"),
		row => Array.from(row.children).filter(child => child.matches("td, th")));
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
 * byte for byte, including its single line breaks. Tables in `expanded` read
 * as cells separated by " | " with one line per row, not as their Markdown. */
function projectSourceText(sources: readonly Element[], markdownBlocks: boolean, expanded?: ReadonlyMap<Element, CellBreak>): { text: string; chunks: TextChunk[] } {
	let text = "";
	const chunks: TextChunk[] = [];
	let pendingGap = "";
	let cell: { node: Element; first: number; lineBreak: CellBreak } | undefined;
	const lineBreak = (lines = 1) => {
		if (cell) {
			if (chunks.length > cell.first) pendingGap = cell.lineBreak;
		} else if (pendingGap.length < lines) pendingGap = "\n".repeat(lines);
	};
	const add = (node: Node, value: string, atomic?: TextChunk["atomic"]) => {
		if (!value) return;
		if (text.length > 0) text += pendingGap;
		pendingGap = "";
		chunks.push({ node, start: text.length, end: text.length + value.length, ...(atomic && { atomic }), ...(cell && { cell: cell.node }) });
		text += value;
	};
	const walkTable = (table: Element, breaks: CellBreak) => {
		const first = chunks.length;
		let gap = "";
		tableRows(table).forEach((row, rowIndex) => row.forEach((node, column) => {
			if (chunks.length > first) gap += column ? " | " : rowIndex ? "\n" : "";
			const start = text.length, count = chunks.length;
			cell = { node, first: count, lineBreak: breaks };
			const before = pendingGap;
			pendingGap = gap || before;
			walk(node);
			if (chunks.slice(count).some(chunk => chunk.atomic || /\S/.test((chunk.node as Text).data))) { gap = pendingGap = ""; return; }
			// A blank cell is only its separators.
			chunks.length = count;
			text = text.slice(0, start);
			pendingGap = before;
		}));
		cell = undefined;
	};
	const walk = (node: Node) => {
		if (node.nodeType === 3) {
			// Markup indentation between blocks (e.g. "\n" between <li>s) is
			// not text the learner sees; the block boundary already counts.
			const value = (node as Text).data;
			if (!/\S/.test(value) && besideBlock(node)) return;
			add(node, cell?.lineBreak === " " ? value.replace(/[\r\n]/g, " ") : value);
			return;
		}
		if (node.nodeType !== 1) return;
		const element = node as Element;
		if (isFormula(element)) {
			const tex = element.getAttribute("data-tex") ?? element.querySelector(LEGACY_TEX)?.textContent;
			if (tex) add(element, isDisplayFormula(element) ? `$$${tex}$$` : `$${tex}$`, true);
			return;
		}
		if (element.matches(SOURCE_NON_CONTENT) && !(cell && element.matches(LINK))) return;
		const md = markdownBlocks ? element.getAttribute("data-selection-markdown") : null;
		if (md) {
			const breaks = cell ? undefined : expanded?.get(element);
			lineBreak(2);
			if (breaks) walkTable(element, breaks);
			else add(element, md, "markdown-block");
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
function rawOffsets(text: string) {
	const first = [0], last = [0];
	for (let i = 0; i < text.length; i++) {
		const collapsed = /\s/.test(text[i]!) && i > 0 && /\s/.test(text[i - 1]!);
		if (collapsed) last[last.length - 1] = i + 1;
		else { first.push(i + 1); last.push(i + 1); }
	}
	return ({ start, end }: { start: number; end: number }) => {
		const from = last[start], to = first[end];
		return from !== undefined && to !== undefined && to > from ? { start: from, end: to } : null;
	};
}

export function rawRangeFor(text: string, selector: TextSelector) {
	const found = findCitationText(text, selector);
	return found ? rawOffsets(text)(found) : null;
}

/** The DOM point for a raw offset; separators resolve to the next (start)
 *  or previous (end) chunk. Atomic chunks resolve around their element. */
export function chunkPoint(chunks: readonly TextChunk[], offset: number, side: "start" | "end"): (BoundaryPoint & { atomic?: Node }) | null {
	let low = 0, high = chunks.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		const chunk = chunks[mid]!;
		if (side === "start" ? chunk.end <= offset : chunk.start < offset) low = mid + 1;
		else high = mid;
	}
	const chunk = chunks[side === "start" ? low : low - 1];
	if (!chunk) return null;
	// No new quote can end inside its atomic Markdown. A legacy cell quote
	// matching only a substring of the GFM must map via the legacy projection.
	if (chunk.atomic === "markdown-block" && chunk.start < offset && offset < chunk.end) return null;
	if (chunk.atomic) return { node: chunk.node, offset: 0, atomic: chunk.node };
	return { node: chunk.node, offset: Math.max(0, Math.min(chunk.end, offset) - chunk.start) };
}

// ─── browser-only: live selections and ranges ────────────────────────────────

export interface CapturedSelection {
	viewport: Element;
	messageId: string;
	range: Range;
	/** Only rich reconstruction consults the original selection before the
	 * projection tightens it past excluded content at the ends. */
	originalRange?: Range;
	selector: TextSelector;
}

type QuoteIdentity = Pick<CapturedSelection, "messageId" | "selector">;
/** Compare detached identity, not the live Range object (which the browser
 * can adjust when nodes change). A later selection must never retarget a click. */
export function sameSelection(a: QuoteIdentity, b: QuoteIdentity): boolean {
	return a.messageId === b.messageId && a.selector.text === b.selector.text && a.selector.start === b.selector.start &&
		a.selector.end === b.selector.end && a.selector.prefix === b.selector.prefix && a.selector.suffix === b.selector.suffix;
}

function selectableSlice(chunk: TextChunk, range: Range, requireText = false): boolean {
	if (!range.intersectsNode(chunk.node)) return false;
	const element = chunk.node.nodeType === 1 ? (chunk.node as Element) : chunk.node.parentElement;
	const view = element?.ownerDocument.defaultView;
	if (element && view && view.getComputedStyle(element).userSelect === "none") return false;
	if (chunk.atomic === "markdown-block") return touchesMarkdownText(chunk.node as Element, range);
	if (chunk.atomic) return !chunk.cell || touchesMarkdownText(chunk.node as Element, range);
	const length = chunk.end - chunk.start;
	const from = chunk.node === range.startContainer ? range.startOffset : 0;
	const to = chunk.node === range.endContainer ? range.endOffset : length;
	return to > from && (!requireText || /\S/.test((chunk.node as Text).data.slice(from, to)));
}

function touchesMarkdownText(block: Element, range: Range): boolean {
	// A fully crossed diagram participates even if it has no text nodes.
	if (!block.contains(range.startContainer) && !block.contains(range.endContainer)) return true;
	// intersectsNode(block) also reports a hit when a range stops at the
	// first text node's offset zero (or starts at the last one's end).
	const walker = block.ownerDocument.createTreeWalker(block, 4 /* SHOW_TEXT */);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const hidden = node.parentElement?.closest(NON_CONTENT);
		// KaTeX's visible HTML is hidden from assistive tech, not from selection.
		// A table's Markdown and cell text both carry its link labels.
		if (hidden && !hidden.matches(".katex-html") && !(block.tagName === "TABLE" && hidden.matches(LINK))) continue;
		if (selectableSlice({ node, start: 0, end: (node as Text).data.length }, range, true)) return true;
	}
	return false;
}

/** How a break inside a cell reads if the range covers only part of the table's
 * text; undefined if it covers all of it. A touched formula counts as covered. */
function partialTable(table: Element, range: Range): CellBreak | undefined {
	if (!table.contains(range.startContainer) && !table.contains(range.endContainer)) return;
	const { chunks } = projectSourceText([table], true, new Map([[table, "\n"]]));
	const cells = new Set<Element | undefined>();
	let whole = true;
	for (const chunk of chunks) {
		const value = chunk.atomic ? "" : (chunk.node as Text).data;
		if (!chunk.atomic && !/\S/.test(value)) continue;
		if (!selectableSlice(chunk, range, true)) { whole = false; continue; }
		cells.add(chunk.cell);
		if (chunk.node === range.startContainer && /\S/.test(value.slice(0, range.startOffset))) whole = false;
		if (chunk.node === range.endContainer && /\S/.test(value.slice(range.endOffset))) whole = false;
	}
	return whole ? undefined : cells.size > 1 ? " " : "\n";
}

function projectSelection(viewport: Element, range: Range) {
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
	let projection = readSourceText(sources);
	const expanded = new Map<Element, CellBreak>();
	for (const chunk of projection.chunks) {
		const breaks = isTable(chunk) && selectableSlice(chunk, range) ? partialTable(chunk.node, range) : undefined;
		if (breaks) expanded.set(chunk.node as Element, breaks);
	}
	if (expanded.size) projection = projectSourceText(sources, true, expanded);
	const { text, chunks } = projection;
	const selected = chunks.filter((chunk) => selectableSlice(chunk, range));
	// Whitespace in an otherwise unselected edge cell must not pull in a
	// separator. Keep it when the range also includes text from that cell.
	const selectedCells = new Set(selected.filter(chunk => chunk.cell && selectableSlice(chunk, range, true)).map(chunk => chunk.cell));
	while (selected[0]?.cell && !selectedCells.has(selected[0].cell)) selected.shift();
	for (let tail = selected.at(-1); tail?.cell && !selectedCells.has(tail.cell); tail = selected.at(-1)) selected.pop();
	const first = selected[0];
	const last = selected.at(-1);
	if (!first || !last) return null;
	// Atomic source does not make an SVG-only selection eligible. A table (or
	// a plugin rendering with selectable text) still counts.
	if (selected.some(chunk => chunk.atomic === "markdown-block") &&
		!selected.some(chunk => isTable(chunk) || (chunk.atomic !== "markdown-block" && selectableSlice(chunk, range, true))) &&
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
	return selector && { messageId, selector, text, chunks, sources, selected, first, last, start, end, expanded };
}

export function captureSelection(viewport: Element, selection: Selection | null): CapturedSelection | null {
	if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
	const range = selection.getRangeAt(0).cloneRange();
	const projected = projectSelection(viewport, range);
	if (!projected) return null;
	const { first, last, start, end, messageId, selector } = projected;
	const tight = range.cloneRange();
	if (first.atomic) tight.setStartBefore(first.node); else tight.setStart(start.node, start.offset);
	if (last.atomic) tight.setEndAfter(last.node); else tight.setEnd(end.node, end.offset);
	return { viewport, messageId, range: tight, originalRange: range, selector };
}

type SelectedContent = { node: Node; value: string } & (
	{ kind: "text" | "markdown-block" } | { kind: "formula"; display: boolean }
);

const RICH_NON_CONTENT = `${SOURCE_NON_CONTENT}, img, iframe, object, embed, video, audio, source, [data-streamdown="code-block-header"]`;

// The UA hides every direct child of a closed details except its first
// summary element. Descendants can still report visible computed styles.
function isClosedDetailsBody(node: Node): boolean {
	const parent = node.parentElement;
	return !!parent?.matches("details:not([open])") && parent.querySelector(":scope > summary") !== node;
}

/** Recognize hidden styles, including Streamdown's screen-reader clipping,
 * without mistaking offscreen scroller content for hidden text. */
function isHiddenForSelectionMarkdown(element: Element): boolean {
	const style = element.ownerDocument.defaultView?.getComputedStyle(element);
	return !!style && (style.userSelect === "none" || style.display === "none" ||
		style.visibility === "hidden" || style.visibility === "collapse" ||
		style.opacity === "0" || style.contentVisibility === "hidden" ||
		style.clipPath === "inset(50%)" || style.clip === "rect(0px, 0px, 0px, 0px)");
}

export function excludesSelectionMarkdown(element: Element, inCell = false): boolean {
	return (element.matches(RICH_NON_CONTENT) && !(inCell && element.matches(LINK))) || isClosedDetailsBody(element) || isHiddenForSelectionMarkdown(element);
}

/** Outside tables a link label is not in the quote, so a selected label
 * cannot claim a rich match either.
 * Check text slices, not whether the Range touches the button element. */
function selectsUnprojectedLink(sources: Element[], selected: TextChunk[], range: Range): boolean {
	const projected = new Set(selected.map(chunk => chunk.node));
	const atomic = selected.filter(chunk => chunk.atomic);
	for (const source of sources) {
		for (const link of source.querySelectorAll(LINK)) {
			if (!range.intersectsNode(link) || atomic.some(chunk => chunk.node.contains(link))) continue;
			const walker = link.ownerDocument.createTreeWalker(link, 4 /* SHOW_TEXT */);
			for (let text = walker.nextNode(); text; text = walker.nextNode()) {
				if (projected.has(text) || !selectableSlice({ node: text, start: 0, end: (text as Text).length }, range, true)) continue;
				let node: Node | null = text;
				for (; node; node = node.parentElement) {
					if (isClosedDetailsBody(node) || (node.nodeType === 1 && isHiddenForSelectionMarkdown(node as Element))) break;
				}
				if (!node) return true;
			}
		}
	}
	return false;
}

/** The rich serializer uses the same content and boundaries as the quote.
 * A live Range may move after capture: revalidate even identical quote text
 * at a different location before letting the serializer see it. */
export function selectedContent(capture: CapturedSelection): { sources: Element[]; parts: SelectedContent[]; expanded: ReadonlyMap<Element, CellBreak> } | null {
	const projected = projectSelection(capture.viewport, capture.range);
	if (!projected || !sameSelection(projected, capture)) return null;
	const { chunks, selected, sources, text, first, last, start, end, expanded } = projected;
	// The quote is a contiguous text slice. Don't claim a rich match
	// if it crosses a chunk the browser couldn't select (e.g. user-select: none).
	if (chunks.indexOf(last) - chunks.indexOf(first) + 1 !== selected.length) return null;
	// Validate the projected chunks themselves, not all DOM inside their
	// range. In particular, formula/block internals are not projected chunks.
	const checked = new Set<Node>();
	for (const chunk of selected) {
		for (let node: Node | null = chunk.node; node && !checked.has(node); node = node.parentElement) {
			if (node.nodeType === 1 ? excludesSelectionMarkdown(node as Element, !!chunk.cell) : isClosedDetailsBody(node)) return null;
			checked.add(node);
		}
	}
	if (selectsUnprojectedLink(sources, selected, capture.originalRange ?? capture.range)) return null;
	return { sources, expanded, parts: selected.map(chunk => {
		const { node } = chunk;
		if (chunk.atomic === "markdown-block") return { node, kind: "markdown-block", value: text.slice(chunk.start, chunk.end) };
		if (chunk.atomic) {
			const display = isDisplayFormula(node as Element);
			const delimiter = display ? 2 : 1;
			return { node, kind: "formula", display, value: text.slice(chunk.start + delimiter, chunk.end - delimiter) };
		}
		const from = chunk === first ? start.offset : 0;
		const to = chunk === last ? end.offset : chunk.end - chunk.start;
		return { node, kind: "text", value: text.slice(chunk.start + from, chunk.start + to) };
	}) };
}

type RangePoints = { start: BoundaryPoint; end: BoundaryPoint };

function citationPoint(chunks: readonly TextChunk[], offset: number, side: "start" | "end"): BoundaryPoint | null {
	const point = chunkPoint(chunks, offset, side);
	if (!point?.atomic) return point;
	const node = point.atomic.parentNode;
	if (!node) return null;
	const index = Array.prototype.indexOf.call(node.childNodes, point.atomic);
	return { node, offset: index + (side === "end" ? 1 : 0) };
}

function sameRange(a: RangePoints, b: RangePoints): boolean {
	return a.start.node === b.start.node && a.start.offset === b.start.offset &&
		a.end.node === b.end.node && a.end.offset === b.end.offset;
}

/** Re-find a quote in the live transcript; null when gone or ambiguous. */
export function resolveCitationRange(viewport: Element, messageId: string, selector: TextSelector): Range | null {
	const sources = sourceElements(viewport, messageId);
	if (sources.length === 0) return null;
	// undefined = unseen; null = multiple distinct locations. A weak hit in
	// one projection must not hide a stronger hit (or a tie) in the other.
	const candidates: { exact?: RangePoints | null; weak?: RangePoints | null } = {};
	function* projections() {
		const current = projectSourceText(sources, true);
		yield current;
		if (!current.chunks.some(chunk => chunk.atomic === "markdown-block")) return; // identical projections
		yield projectSourceText(sources, false);
		// A quote reads at most two tables as cells: where it starts and ends.
		const tables = current.chunks.filter(isTable).map(chunk => chunk.node);
		for (const [index, first] of tables.entries()) {
			for (const last of tables.slice(index)) yield projectSourceText(sources, true, new Map([[first, " "], [last, " "]]));
		}
	}
	for (const { text, chunks } of projections()) {
		let toRaw: ReturnType<typeof rawOffsets> | undefined;
		for (const match of citationTextMatches(text, selector)) {
			const tier = match.exact ? "exact" : "weak";
			const previous = candidates[tier];
			if (previous === null || (!match.exact && candidates.exact)) continue;
			const raw = (toRaw ??= rawOffsets(text))(match);
			if (!raw) continue;
			const start = citationPoint(chunks, raw.start, "start");
			const end = citationPoint(chunks, raw.end, "end");
			if (!start || !end) continue;
			const points = { start, end };
			candidates[tier] = previous && !sameRange(previous, points) ? null : points;
			if (candidates.exact === null) return null;
		}
	}
	const points = candidates.exact ?? candidates.weak;
	if (!points) return null;
	const range = viewport.ownerDocument.createRange();
	range.setStart(points.start.node, points.start.offset);
	range.setEnd(points.end.node, points.end.offset);
	return range;
}
