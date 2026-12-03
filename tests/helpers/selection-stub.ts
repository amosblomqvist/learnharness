/**
 * A text selection for linkedom tests, with the Range and geometry members the
 * selection toolbar reads (linkedom's own Range has neither offsets nor rects).
 * `select()` sets what window.getSelection() reports; `show()` reports it to a
 * mounted SelectionToolbar the way a keyboard selection does (selectionchange),
 * with document.createRange stubbed only while the toolbar measures it.
 */

export type StubRect = { left: number; top: number; right: number; bottom: number };
export interface StubSelectionSpec {
	start: Node;
	startOffset: number;
	end: Node;
	endOffset: number;
	/** The text nodes the range intersects. */
	covered: readonly Node[];
}

const RECT: StubRect = { left: 2, top: 2, right: 30, bottom: 20 };
const box = (r: StubRect) => ({ ...r, width: r.right - r.left, height: r.bottom - r.top, x: r.left, y: r.top, toJSON() {} });

export function stubRange(spec: StubSelectionSpec, rect: StubRect = RECT): Range {
	const range = {
		startContainer: spec.start, startOffset: spec.startOffset, endContainer: spec.end, endOffset: spec.endOffset,
		get commonAncestorContainer() { return range.startContainer === range.endContainer ? range.startContainer : range.startContainer.parentNode!; },
		cloneRange: () => stubRange({ ...spec, start: range.startContainer, startOffset: range.startOffset, end: range.endContainer, endOffset: range.endOffset }, rect),
		intersectsNode: (node: Node) => spec.covered.includes(node),
		setStart(node: Node, offset: number) { range.startContainer = node; range.startOffset = offset; },
		setEnd(node: Node, offset: number) { range.endContainer = node; range.endOffset = offset; },
		setStartBefore(node: Node) { range.startContainer = node; range.startOffset = 0; },
		setEndAfter(node: Node) { range.endContainer = node; range.endOffset = 0; },
		getBoundingClientRect: () => box(rect),
		getClientRects: () => [box(rect)],
		toString: () => spec.covered.map((node) => node.textContent ?? "").join(""),
	};
	return range as unknown as Range;
}

export function installSelectionStub(window: Window & typeof globalThis, document: Document) {
	let spec: StubSelectionSpec | null = null;
	const saved = Object.getOwnPropertyDescriptor(window, "getSelection");
	Object.defineProperty(window, "getSelection", {
		configurable: true,
		value: () => spec
			? { isCollapsed: false, rangeCount: 1, anchorNode: spec.start, anchorOffset: spec.startOffset, focusNode: spec.end, focusOffset: spec.endOffset, getRangeAt: () => stubRange(spec!), toString: () => stubRange(spec!).toString(), removeAllRanges: () => { spec = null; } }
			: { isCollapsed: true, rangeCount: 0, anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0, getRangeAt: () => { throw new Error("no range"); }, toString: () => "", removeAllRanges() {} },
	});
	return {
		select(next: StubSelectionSpec | null) { spec = next; },
		/** Report the selection to the toolbars and let them measure it. */
		async show(settle: () => Promise<void>) {
			const realCreateRange = document.createRange;
			document.createRange = () => {
				let node: Node | null = null, from = 0, to = 0;
				const slice = {
					selectNodeContents(n: Node) { node = n; from = 0; to = n.textContent?.length ?? 0; },
					setStart(_n: Node, offset: number) { from = offset; },
					setEnd(_n: Node, offset: number) { to = offset; },
					toString: () => (node?.textContent ?? "").slice(from, to),
					getClientRects: () => [box(RECT)],
					getBoundingClientRect: () => box(RECT),
				};
				return slice as unknown as Range;
			};
			try {
				document.dispatchEvent(new window.Event("selectionchange"));
				await settle();
			} finally {
				document.createRange = realCreateRange;
			}
		},
		restore() {
			if (saved) Object.defineProperty(window, "getSelection", saved); else Reflect.deleteProperty(window, "getSelection");
		},
	};
}
