import type { parseHTML } from "linkedom";

/** Linkedom supplies actual markup/events, not browser Selection geometry.
 * This shim models offsets in the test's text nodes, never captures preset
 * DTOs: the real captureSelection/readSourceText path still runs. */
export function selectionDom(dom: ReturnType<typeof parseHTML>) {
	const doc = dom.document;
	const rect = { left: 4, top: 4, right: 20, bottom: 16, width: 16, height: 12, x: 4, y: 4, toJSON() {} };
	const range = (start?: Node, from = 0, end = start, to = from, between: Node[] = []) => ({
		startContainer: start!, startOffset: from, endContainer: end!, endOffset: to,
		get commonAncestorContainer() { return this.startContainer === this.endContainer ? this.startContainer : doc.body; },
		cloneRange() { return range(this.startContainer, this.startOffset, this.endContainer, this.endOffset, between); },
		intersectsNode(node: Node) {
			return [this.startContainer, ...between, this.endContainer].some(point => node === point || node.contains(point));
		},
		setStart(node: Node, offset: number) { this.startContainer = node; this.startOffset = offset; },
		setEnd(node: Node, offset: number) { this.endContainer = node; this.endOffset = offset; },
		setStartBefore(node: Node) { this.setStart(node.parentNode!, Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode)); },
		selectNodeContents(node: Node) { this.setStart(node, 0); this.setEnd(node, node.textContent?.length ?? 0); },
		toString() { return this.startContainer.textContent?.slice(this.startOffset, this.endOffset) ?? ""; },
		getBoundingClientRect() { return rect; }, getClientRects() { return [rect]; },
	});
	let selected: ReturnType<typeof range> | null = null;
	const selection = { get rangeCount() { return selected ? 1 : 0; }, get isCollapsed() { return !selected; }, getRangeAt() { return selected!; }, removeAllRanges() { selected = null; } };
	Object.assign(dom.window, { getSelection: () => selection });
	Object.assign(doc, { createRange: () => range() });
	const old = globalThis.getComputedStyle;
	const style = (element: Element) => ({ ...old(element), overflowX: "visible", overflowY: "visible", userSelect: "text" });
	Object.assign(globalThis, { getComputedStyle: style, NodeFilter: { ...globalThis.NodeFilter, SHOW_TEXT: 4 } });
	Object.assign(dom.window, { getComputedStyle: style });
	return { select(node: Node, from: number, to: number, end = node, ...between: Node[]) { selected = range(node, from, end, to, between); }, clear: () => { selected = null; }, selected: () => selected?.toString() ?? "" };
}
