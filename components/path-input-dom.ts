import { parseComposerTokens, quoteFilePath, type ComposerToken } from "@/src/core";

/** Tokens store their complete source, not their abbreviated visual label.
 *  Both token kinds (file paths, tutor citations) use this one attribute. */
export const PATH_SOURCE_ATTRIBUTE = "data-file-path-source";
/** An atomic chip: a quoted file path or a tutor citation link. */
export type ChipToken = Exclude<ComposerToken, { kind: "text" }>;
export type ChipHost = { host: HTMLElement; token: ChipToken };
/** Presentation-only line box for the caret after a final model newline. */
export const PATH_CARET_ATTRIBUTE = "data-file-path-caret";
export type TextSelection = { anchor: number; focus: number };
export type DOMPoint = { node: Node; offset: number };
type Segment = { text: string; start: DOMPoint; end: DOMPoint; node?: Text; token?: Element };

function childIndex(node: Node): number {
	return Array.prototype.indexOf.call(node.parentNode!.childNodes, node);
}

/** Browser editing can leave BR/block nodes; never use innerText (layout/whitespace dependent). */
function segments(root: HTMLElement): Segment[] {
	const result: Segment[] = [];
	function walk(node: Node) {
		if (node.nodeType === 3) {
			const text = node as Text;
			result.push({ text: text.data, start: { node, offset: 0 }, end: { node, offset: text.length }, node: text });
			return;
		}
		if (node.nodeType !== 1) return;
		const element = node as Element;
		if (element.hasAttribute(PATH_CARET_ATTRIBUTE)) return;
		const raw = element.getAttribute(PATH_SOURCE_ATTRIBUTE);
		if (raw !== null) {
			const index = childIndex(node);
			result.push({ text: raw, start: { node: node.parentNode!, offset: index }, end: { node: node.parentNode!, offset: index + 1 }, token: element });
			return;
		}
		if (element.tagName === "BR") {
			// Chromium's lone BR is an empty editor/paragraph placeholder.
			if (node.parentNode?.childNodes.length === 1) return;
			const index = childIndex(node);
			result.push({ text: "\n", start: { node: node.parentNode!, offset: index }, end: { node: node.parentNode!, offset: index + 1 } });
			return;
		}
		Array.from(node.childNodes).forEach((child, index) => {
			const block = child.nodeType === 1 && /^(DIV|P)$/.test((child as Element).tagName);
			const previous = node.childNodes[index - 1];
			const previousBlock = previous?.nodeType === 1 && /^(DIV|P)$/.test((previous as Element).tagName);
			if (index > 0 && (block || previousBlock)) {
				result.push({ text: "\n", start: { node, offset: index }, end: { node, offset: index } });
			}
			walk(child);
		});
	}
	walk(root);
	return result;
}

export function readPathInput(root: HTMLElement): string {
	return segments(root).map((part) => part.text).join("");
}

/** Map a logical UTF-16 offset to a DOM boundary, snapping a chip interior atomically. */
export function pathInputPoint(root: HTMLElement, offset: number): DOMPoint {
	const parts = segments(root);
	const trailing = root.lastChild;
	if (trailing?.nodeType === 1 && (trailing as Element).hasAttribute(PATH_CARET_ATTRIBUTE)
		&& offset >= parts.reduce((length, part) => length + part.text.length, 0)) {
		// A text-node endpoint after its final newline has no line box in Chromium.
		// The boundary immediately before this BR is on the visible final line.
		return { node: root, offset: childIndex(trailing) };
	}
	let remaining = Math.max(0, offset);
	for (const part of parts) {
		if (remaining <= part.text.length) {
			if (part.node) return { node: part.node, offset: remaining };
			return remaining <= part.text.length / 2 ? part.start : part.end;
		}
		remaining -= part.text.length;
	}
	return { node: root, offset: root.childNodes.length };
}

/** Works without Range: useful in DOM test environments as well as real Selection. */
export function pathInputOffset(root: HTMLElement, node: Node, offset: number): number | null {
	if (node !== root && !root.contains(node)) return null;
	let total = 0;
	for (const part of segments(root)) {
		if (part.node === node) return total + Math.min(Math.max(0, offset), part.text.length);
		if (part.token?.contains(node)) {
			// A mouse/programmatic selection can end inside a noneditable label.
			// Keep distinct interior endpoints so atomicPathRange expands copy/cut
			// to the complete source instead of leaking the abbreviated filename.
			let visualOffset = node.nodeType === 3 ? offset : Array.from(node.childNodes).slice(0, offset).reduce((length, child) => length + (child.textContent?.length ?? 0), 0);
			let cursor = node;
			while (cursor !== part.token) {
				let sibling = cursor.previousSibling;
				while (sibling) { visualOffset += sibling.textContent?.length ?? 0; sibling = sibling.previousSibling; }
				cursor = cursor.parentNode!;
			}
			const visualLength = part.token.textContent?.length ?? 0;
			return total + (visualLength ? Math.round(Math.min(visualLength, visualOffset) / visualLength * part.text.length) : 0);
		}
		if (part.start.node === node && part.start.offset >= offset) return total;
		if (part.end.node === node && part.end.offset <= offset) {
			total += part.text.length;
			continue;
		}
		// A boundary in an ancestor is before/after every descendant segment.
		let ancestor: Node = part.node ?? part.token ?? part.start.node;
		while (ancestor.parentNode && ancestor.parentNode !== node) ancestor = ancestor.parentNode;
		if (ancestor.parentNode === node && childIndex(ancestor) >= offset) return total;
		total += part.text.length;
	}
	return total;
}

/** Validate a browser beforeinput StaticRange before projecting its exact endpoints. */
export function pathInputStaticRange(root: HTMLElement, range: Pick<StaticRange, "startContainer" | "startOffset" | "endContainer" | "endOffset">): TextSelection | null {
	function valid(node: Node, offset: number) {
		return (node === root || root.contains(node)) && Number.isInteger(offset) && offset >= 0
			&& offset <= (node.nodeType === 3 ? (node as Text).length : node.childNodes.length);
	}
	if (!valid(range.startContainer, range.startOffset) || !valid(range.endContainer, range.endOffset)) return null;
	const anchor = pathInputOffset(root, range.startContainer, range.startOffset);
	const focus = pathInputOffset(root, range.endContainer, range.endOffset);
	return anchor === null || focus === null || anchor >= focus ? null : { anchor, focus };
}

export function readPathSelection(root: HTMLElement): TextSelection | null {
	const selection = root.ownerDocument.getSelection?.();
	if (!selection?.anchorNode || !selection.focusNode) return null;
	const anchor = pathInputOffset(root, selection.anchorNode, selection.anchorOffset);
	const focus = pathInputOffset(root, selection.focusNode, selection.focusOffset);
	return anchor === null || focus === null ? null : { anchor, focus };
}

export function restorePathSelection(root: HTMLElement, selection: TextSelection): void {
	const browserSelection = root.ownerDocument.getSelection?.();
	if (!browserSelection) return;
	const anchor = pathInputPoint(root, selection.anchor);
	const focus = pathInputPoint(root, selection.focus);
	browserSelection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
}

/** Keep the native caret when the editable DOM already represents the model. */
export function readNativePathInputChips(root: HTMLElement, value: string, previous: ChipHost[]): ChipHost[] | null {
	// Trailing newlines need the projected caret BR, and the browser can also
	// emit its own placeholder BR when it empties the field.
	if (value.endsWith("\n") || root.firstChild?.nodeType !== 3 || root.lastChild?.nodeType !== 3) return null;
	const tokens = parseComposerTokens(value).filter((part) => part.kind !== "text");
	if (tokens.length !== previous.length) return null;
	const chips: ChipHost[] = [];
	let offset = 0;
	for (const child of root.childNodes) {
		if (child.nodeType === 3) {
			offset += (child as Text).length;
			continue;
		}
		const chip = previous[chips.length];
		const token = tokens[chips.length];
		if (child !== chip?.host || !token || token.start !== offset || token.text !== chip.token.text
			|| chip.host.getAttribute(PATH_SOURCE_ATTRIBUTE) !== token.text) return null;
		chips.push(token.start === chip.token.start ? chip : { host: chip.host, token });
		offset = token.end;
	}
	if (offset !== value.length || chips.length !== tokens.length) return null;
	return chips.every((chip, index) => chip === previous[index]) ? previous : chips;
}

type LayoutPart = { kind: "text"; text: string } | { kind: "chip"; token: ChipToken };
/** Hosts this module created. A browser-made copy (e.g. a dragged chip clone)
 *  carries the attribute too, but must never be adopted as a portal host. */
const chipHosts = new WeakSet<Element>();

/** The projected node sequence: text and chips, with empty boundary text
 *  nodes so a caret can sit immediately before/after an atomic chip. */
function pathInputLayout(value: string): LayoutPart[] {
	const layout = parseComposerTokens(value).map<LayoutPart>((part) => part.kind === "text" ? { kind: "text", text: part.text } : { kind: "chip", token: part });
	if (layout[0]?.kind !== "text") layout.unshift({ kind: "text", text: "" });
	if (layout[layout.length - 1]?.kind !== "text") layout.push({ kind: "text", text: "" });
	return layout;
}

function caretPlaceholder(document: Document): HTMLBRElement {
	// pre-wrap alone collapses the final empty line. This BR supplies its
	// height/caret without adding a second newline to the stored source.
	const caret = document.createElement("br");
	caret.setAttribute(PATH_CARET_ATTRIBUTE, "");
	caret.setAttribute("aria-hidden", "true");
	return caret;
}

/** Replace only the changed range of a text run (one node, or adjacent nodes
 *  left by native editing): Chromium keeps spelling marks outside it. */
function patchTextRun(nodes: Text[], next: string) {
	const previous = nodes.map((node) => node.data).join("");
	if (previous === next) return;
	const limit = Math.min(previous.length, next.length);
	let start = 0;
	while (start < limit && previous.charCodeAt(start) === next.charCodeAt(start)) start++;
	let end = 0;
	while (end < limit - start && previous.charCodeAt(previous.length - 1 - end) === next.charCodeAt(next.length - 1 - end)) end++;
	const removeEnd = previous.length - end;
	const insert = next.slice(start, next.length - end);
	let offset = 0;
	let inserted = false;
	for (const node of nodes) {
		const nodeStart = offset;
		const nodeEnd = offset + node.length;
		offset = nodeEnd;
		const from = Math.max(start, nodeStart);
		const count = Math.max(0, Math.min(removeEnd, nodeEnd) - from);
		if (!inserted && start <= nodeEnd) {
			if (count > 0 || insert) node.replaceData(start - nodeStart, count, insert);
			inserted = true;
		} else if (count > 0) {
			node.deleteData(from - nodeStart, count);
		}
	}
	// Drop emptied extras (they carry no marks) so split runs cannot accumulate.
	const keep = nodes.find((node) => node.length > 0) ?? nodes[0];
	for (const node of nodes) if (node !== keep && node.length === 0) node.remove();
}

/** Update the existing nodes in place when they already have the layout's
 *  shape (same chips in the same order). New text nodes would lose the
 *  browser's spelling marks for the whole field. Null: rebuild instead. */
function patchPathInput(root: HTMLElement, layout: LayoutPart[], value: string): ChipHost[] | null {
	const nodes = Array.from(root.childNodes);
	const last = nodes[nodes.length - 1];
	const caret = last?.nodeType === 1 && (last as Element).hasAttribute(PATH_CARET_ATTRIBUTE) ? last : null;
	if (caret) nodes.pop();
	// Group adjacent text nodes: native typing can split a run (Chromium types
	// beside an empty boundary node rather than into it).
	const groups: (Text[] | Element)[] = [];
	for (const node of nodes) {
		const previous = groups[groups.length - 1];
		if (node.nodeType === 3) {
			if (Array.isArray(previous)) previous.push(node as Text);
			else groups.push([node as Text]);
		} else if (node.nodeType === 1) {
			groups.push(node as Element);
		} else {
			return null;
		}
	}
	if (groups.length !== layout.length) return null;
	const chips: ChipHost[] = [];
	for (const [index, part] of layout.entries()) {
		const group = groups[index]!;
		if (part.kind === "text" ? !Array.isArray(group)
			: Array.isArray(group) || !chipHosts.has(group) || group.getAttribute(PATH_SOURCE_ATTRIBUTE) !== part.token.text) return null;
		if (part.kind === "chip") chips.push({ host: group as HTMLElement, token: part.token });
	}
	layout.forEach((part, index) => { if (part.kind === "text") patchTextRun(groups[index] as Text[], part.text); });
	if (caret && !value.endsWith("\n")) caret.remove();
	else if (!caret && value.endsWith("\n")) root.append(caretPlaceholder(root.ownerDocument));
	return chips;
}

/** Returns portal hosts. React owns only their visual contents, never the editable tree. */
export function renderPathInput(root: HTMLElement, value: string): ChipHost[] {
	const document = root.ownerDocument;
	const layout = pathInputLayout(value);
	let chips = patchPathInput(root, layout, value);
	if (!chips) {
		const fragment = document.createDocumentFragment();
		chips = [];
		for (const part of layout) {
			if (part.kind === "text") {
				fragment.append(document.createTextNode(part.text));
			} else {
				const host = document.createElement("span");
				host.contentEditable = "false";
				host.setAttribute("contenteditable", "false");
				host.setAttribute(PATH_SOURCE_ATTRIBUTE, part.token.text);
				chipHosts.add(host);
				fragment.append(host);
				chips.push({ host, token: part.token });
			}
		}
		if (value.endsWith("\n")) fragment.append(caretPlaceholder(document));
		root.replaceChildren(fragment);
	}
	root.dataset.empty = value.length === 0 ? "true" : "false";
	return chips;
}

export function clampPathSelection(value: string, selection: TextSelection): TextSelection {
	const clamp = (offset: number) => Math.min(value.length, Math.max(0, offset));
	return { anchor: clamp(selection.anchor), focus: clamp(selection.focus) };
}

/** A selection intersecting any part of a chip edits/copies that complete source. */
export function atomicPathRange(value: string, selection: TextSelection): { start: number; end: number } {
	const clamped = clampPathSelection(value, selection);
	let start = Math.min(clamped.anchor, clamped.focus);
	let end = Math.max(clamped.anchor, clamped.focus);
	for (const part of parseComposerTokens(value)) {
		if (part.kind === "text") continue;
		if (start > part.start && start < part.end) start = part.start;
		if (end > part.start && end < part.end) end = part.end;
	}
	return { start, end };
}

export function replacePathSelection(value: string, selection: TextSelection, text: string) {
	const { start, end } = atomicPathRange(value, selection);
	return { value: value.slice(0, start) + text + value.slice(end), selection: { anchor: start + text.length, focus: start + text.length } };
}

/** A list item's leading marker: indentation, then `1.`, `1)`, `-`, `*` or `•`, then spacing. */
const LIST_MARKER = /^(?<indent>[ \t]*)(?:(?<number>\d{1,9})(?<delimiter>[.)])|(?<bullet>[-*•]))(?<spacing>[ \t\u00a0]+)/;

/** The learner's line break: a newline that continues the list item it is typed
 *  in, or, on an item that holds only its marker, removes the marker to end the list. */
export function insertLineBreak(value: string, selection: TextSelection): PathEditSnapshot {
	const { start, end } = atomicPathRange(value, selection);
	const lineStart = value.lastIndexOf("\n", start - 1) + 1;
	const beforeCaret = value.slice(lineStart, start);
	const marker = LIST_MARKER.exec(beforeCaret);
	if (!marker) return replacePathSelection(value, selection, "\n");
	const lineEnd = value.indexOf("\n", end);
	const afterCaret = value.slice(end, lineEnd === -1 ? value.length : lineEnd);
	if (start === end && marker[0] === beforeCaret && /^\s*$/.test(afterCaret)) {
		return replacePathSelection(value, { anchor: lineStart, focus: end }, "");
	}
	const { indent, number, delimiter, bullet, spacing } = marker.groups!;
	const nextMarker = bullet ?? `${Number(number) + 1}${delimiter}`;
	// Splitting mid-item: the moved text's leading spaces would double the marker's spacing.
	const movedSpaces = /^[ \t\u00a0]*/.exec(afterCaret)![0].length;
	return replacePathSelection(value, { anchor: start, focus: end + movedSpaces }, `\n${indent}${nextMarker}${spacing}`);
}

export function insertFilePaths(value: string, selection: TextSelection, paths: string[]) {
	const { start, end } = atomicPathRange(value, selection);
	const text = paths.map(quoteFilePath).join(" ");
	if (!text) return { value, selection };
	const before = start > 0 && !/\s/.test(value[start - 1]!) ? " " : "";
	const after = end < value.length && !/\s/.test(value[end]!) ? " " : "";
	return replacePathSelection(value, selection, before + text + after);
}

/** Insert a citation link at the saved range: a separating space before it
 *  when needed, and one space after it that replaces an existing one. */
export function insertCitation(value: string, selection: TextSelection, link: string) {
	const { start, end: rangeEnd } = atomicPathRange(value, selection);
	const spaceBefore = start > 0 && !/\s/.test(value[start - 1]!);
	const swallow = value[rangeEnd] === " ";
	const end = swallow ? rangeEnd + 1 : rangeEnd;
	const next = replacePathSelection(value, { anchor: start, focus: end }, `${spaceBefore ? " " : ""}${link} `);
	const linkStart = start + (spaceBefore ? 1 : 0);
	return { ...next, inserted: { start: linkStart, end: linkStart + link.length, spaceBefore, spaceAfter: !swallow } };
}

/** Where a citation link sits now: its recorded offsets when they still hold
 *  the same source, otherwise its only occurrence; null when gone or ambiguous. */
export function locateToken(value: string, start: number, source: string): { start: number; end: number } | null {
	if (value.slice(start, start + source.length) === source) return { start, end: start + source.length };
	const first = value.indexOf(source);
	if (first === -1 || value.indexOf(source, first + 1) !== -1) return null;
	return { start: first, end: first + source.length };
}

export function adjacentPathRange(value: string, selection: TextSelection, direction: "backward" | "forward"): TextSelection | null {
	if (selection.anchor !== selection.focus) return selection;
	const caret = selection.focus;
	for (const part of parseComposerTokens(value)) {
		if (part.kind !== "text" && (direction === "backward" ? caret > part.start && caret <= part.end : caret >= part.start && caret < part.end)) {
			return { anchor: part.start, focus: part.end };
		}
	}
	return null;
}

export type PathEditSnapshot = { value: string; selection: TextSelection };

/** Match the text input value sanitization algorithm: remove CR/LF, not spaces. */
export function normalizePathInputValue(value: string, singleLine: boolean): string {
	return singleLine ? value.replace(/[\r\n]/g, "") : value;
}

export function normalizePathEdit(snapshot: PathEditSnapshot, singleLine: boolean): PathEditSnapshot {
	if (!singleLine) return snapshot;
	const selection = clampPathSelection(snapshot.value, snapshot.selection);
	return {
		value: normalizePathInputValue(snapshot.value, true),
		selection: {
			anchor: normalizePathInputValue(snapshot.value.slice(0, selection.anchor), true).length,
			focus: normalizePathInputValue(snapshot.value.slice(0, selection.focus), true).length,
		},
	};
}

/** Independent of the browser's DOM undo stack (normalization replaces native nodes). */
export class PathInputHistory {
	private undoStack: PathEditSnapshot[] = [];
	private redoStack: PathEditSnapshot[] = [];
	push(snapshot: PathEditSnapshot) {
		this.undoStack.push({ value: snapshot.value, selection: { ...snapshot.selection } });
		this.redoStack = [];
	}
	reset() { this.undoStack = []; this.redoStack = []; }
	undo(current: PathEditSnapshot): PathEditSnapshot | null {
		const previous = this.undoStack.pop();
		if (!previous) return null;
		this.redoStack.push(current);
		return previous;
	}
	redo(current: PathEditSnapshot): PathEditSnapshot | null {
		const next = this.redoStack.pop();
		if (!next) return null;
		this.undoStack.push(current);
		return next;
	}
}
