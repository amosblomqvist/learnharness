import type { Range } from "@tanstack/react-virtual";

interface Position { start: number; end: number }

export function transcriptInteractionRows(
	root: HTMLElement | null,
	focusedElement: Element | null,
	selection: Pick<Selection, "anchorNode" | "focusNode" | "isCollapsed"> | null,
): number[] {
	const rowIndex = (node: Node | null) => {
		const element = node?.nodeType === 1 ? node as Element : node?.parentElement;
		const row = element?.closest<HTMLElement>("[data-transcript-row]");
		return row && root?.contains(row) ? Number(row.dataset.transcriptRow) : null;
	};
	const indexes: number[] = [];
	const focused = rowIndex(focusedElement);
	if (focused !== null) indexes.push(focused);
	if (selection && !selection.isCollapsed) {
		const start = rowIndex(selection.anchorNode);
		const end = rowIndex(selection.focusNode);
		if (start !== null && end !== null) {
			for (let index = Math.min(start, end); index <= Math.max(start, end); index++) indexes.push(index);
		}
	}
	return indexes;
}

/** Capture the passage already on screen before measurements move rows.
 * Use actual DOM boxes: an unmeasured row's estimated end can overlap the
 * viewport even though its real content ends above the reader. */
export function transcriptReadingAnchor(root: HTMLElement | null, scroll: HTMLElement | null): HTMLElement | null {
	if (!root || !scroll) return null;
	const viewport = scroll.getBoundingClientRect();
	for (const child of root.children) {
		const row = child as HTMLElement;
		const rect = row.getBoundingClientRect();
		const gap = Number.parseFloat(row.style.paddingBottom) || 0;
		if (rect.height > gap && rect.bottom - gap > viewport.top && rect.top < viewport.bottom) return row;
	}
	return null;
}

/** A row count alone gives almost no runway around short tool messages.
 * Keep two screens on either side, capped so many tiny rows stay bounded. */
export function transcriptWindow(range: Range, positions: readonly Position[], viewportHeight: number): number[] {
	const first = positions[range.startIndex], last = positions[range.endIndex];
	let start = Math.max(0, range.startIndex - range.overscan);
	let end = Math.min(range.count - 1, range.endIndex + range.overscan);
	if (first && last) {
		const buffer = viewportHeight * 2;
		const lower = Math.max(0, range.startIndex - 24), upper = Math.min(range.count - 1, range.endIndex + 24);
		while (start > lower && positions[start - 1]!.end > first.start - buffer) start--;
		while (end < upper && positions[end + 1]!.start < last.end + buffer) end++;
	}
	return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}
