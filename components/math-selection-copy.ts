"use client";

import katex from "katex";
import type { ClipboardEvent as ReactClipboardEvent } from "react";

type SavedRangeBoundary = {
	range: Range;
	startContainer: Node;
	startOffset: number;
	endContainer: Node;
	endOffset: number;
};

/** Temporarily make MathML visible to the browser's native selection-copy
 *  serializer. KaTeX's normal DOM keeps MathML omitted/clipped and the visual
 *  HTML hidden from assistive tech; rich-text targets such as OneNote drop
 *  visual-only spans and collapse table cell widths. Only formulas
 *  intersecting the selection ranges are expanded, and the exact DOM state
 *  (and any widened selection range boundaries) is restored after the copy. */
export function exposeMathMLForSelectionCopy(
	root: HTMLElement,
	selectionRanges: Range | readonly Range[]
): () => void {
	const ranges = Array.isArray(selectionRanges)
		? selectionRanges
		: [selectionRanges as Range];
	if (ranges.length === 0) return () => {};

	const doc = root.ownerDocument;
	const changed: { html: HTMLElement; mathml: HTMLElement; htmlStyle: string | null }[] = [];
	const savedRanges = new Map<Range, SavedRangeBoundary>();

	const rememberRange = (range: Range) => {
		if (savedRanges.has(range)) return;
		if (!("startContainer" in range) || typeof range.setStartBefore !== "function") return;
		savedRanges.set(range, {
			range,
			startContainer: range.startContainer,
			startOffset: range.startOffset,
			endContainer: range.endContainer,
			endOffset: range.endOffset,
		});
	};

	for (const formula of root.querySelectorAll<HTMLElement>(".katex[data-tex]")) {
		const intersectingRanges: Range[] = [];
		for (const range of ranges) {
			try {
				if (range.intersectsNode(formula)) intersectingRanges.push(range);
			} catch {
				// Ignore detached or cross-document ranges.
			}
		}
		if (intersectingRanges.length === 0) continue;
		if (formula.querySelector(".katex-mathml")) continue;

		const tex = formula.getAttribute("data-tex");
		const visual = formula.querySelector<HTMLElement>(".katex-html");
		if (!tex || !visual) continue;

		let rendered: string;
		try {
			rendered = katex.renderToString(tex, {
				output: "mathml",
				displayMode: Boolean(formula.closest(".katex-display")),
			});
		} catch {
			continue;
		}

		const probe = doc.createElement("span");
		probe.innerHTML = rendered;
		const mathNode = probe.querySelector("math");
		if (!mathNode) continue;

		const mathml = doc.createElement("span");
		mathml.className = "katex-mathml";
		mathml.appendChild(mathNode);

		// If a range starts or ends inside the hidden .katex-html subtree,
		// Blink skips the newly inserted .katex-mathml sibling because it lies
		// outside [start, end]. Widen to encompass the formula for copy, then
		// restore the original endpoints afterward.
		for (const range of intersectingRanges) {
			if (!("startContainer" in range) || typeof range.setStartBefore !== "function") continue;
			if (formula.contains(range.startContainer)) {
				rememberRange(range);
				range.setStartBefore(formula);
			}
			if (formula.contains(range.endContainer)) {
				rememberRange(range);
				range.setEndAfter(formula);
			}
		}

		changed.push({ html: visual, mathml, htmlStyle: visual.getAttribute("style") });
		visual.style.display = "none";
		mathml.style.position = "static";
		mathml.style.clip = "auto";
		mathml.style.clipPath = "none";
		mathml.style.setProperty("-webkit-clip-path", "none");
		mathml.style.width = "auto";
		mathml.style.height = "auto";
		mathml.style.overflow = "visible";
		formula.insertBefore(mathml, formula.firstChild);
	}

	let restored = false;
	return () => {
		if (restored) return;
		restored = true;
		for (const { html, mathml, htmlStyle } of changed) {
			mathml.remove();
			if (htmlStyle === null) html.removeAttribute("style");
			else html.setAttribute("style", htmlStyle);
		}
		for (const saved of savedRanges.values()) {
			try {
				saved.range.setStart(saved.startContainer, saved.startOffset);
				saved.range.setEnd(saved.endContainer, saved.endOffset);
			} catch {
				// Selection may have moved or nodes may have unmounted before restore.
			}
		}
	};
}

/** The copied selection remains the browser's native rich HTML/table payload;
 *  expose only the selected formula MathML nodes until that payload has been
 *  captured by the browser's copy step. */
export function prepareMathMLForSelectionCopy(event: ReactClipboardEvent<HTMLElement>): void {
	const root = event.currentTarget;
	const selection = root.ownerDocument.getSelection();
	if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

	const ranges: Range[] = [];
	for (let i = 0; i < selection.rangeCount; i++) {
		ranges.push(selection.getRangeAt(i));
	}

	const restore = exposeMathMLForSelectionCopy(root, ranges);
	const view = root.ownerDocument.defaultView;
	if (view) view.setTimeout(restore, 0);
	else setTimeout(restore, 0);
}
