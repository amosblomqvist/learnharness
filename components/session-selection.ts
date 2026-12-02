/**
 * Multi-select in the sidebar session list: Ctrl+click (Cmd on mac) toggles a
 * row, Shift+click selects the range from the last anchor, a plain click
 * opens the session and clears the selection. Pure helpers over the visible
 * row order, so the rules are testable without the DOM.
 */

export type RowClickAction = "toggle" | "range" | "open";

/** What a click on a session row means, by its modifier keys. Ctrl and Cmd
 *  (meta) both toggle; Shift wins over them for the range. */
export function rowClickAction(e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): RowClickAction {
	if (e.shiftKey) return "range";
	if (e.ctrlKey || e.metaKey) return "toggle";
	return "open";
}

/** Toggle one row; the toggled row becomes the anchor, also when it was
 *  just deselected (the anchor is the last row clicked). */
export function toggleSelection(selected: ReadonlySet<string>, id: string): { selected: Set<string>; anchor: string } {
	const next = new Set(selected);
	if (next.has(id)) next.delete(id); else next.add(id);
	return { selected: next, anchor: id };
}

/** The rows from the anchor to `id`, both included, in visible order. Without
 *  a usable anchor (none, or no longer listed) the range is the row alone. */
export function rangeBetween(order: readonly string[], anchor: string | null, id: string): string[] {
	const to = order.indexOf(id);
	if (to < 0) return [];
	const from = anchor === null ? -1 : order.indexOf(anchor);
	if (from < 0) return [id];
	return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** Shift+click: the selection becomes exactly the range; the anchor stays. */
export function rangeSelection(order: readonly string[], anchor: string | null, id: string): { selected: Set<string>; anchor: string } {
	return { selected: new Set(rangeBetween(order, anchor, id)), anchor: anchor !== null && order.includes(anchor) ? anchor : id };
}

/** Drop selected ids that are no longer listed (moved, deleted, filtered
 *  out). Returns the same set when nothing goes, so state does not churn. */
export function pruneSelection(selected: ReadonlySet<string>, order: readonly string[]): ReadonlySet<string> {
	if (selected.size === 0) return selected;
	const listed = new Set(order);
	const kept = [...selected].filter((id) => listed.has(id));
	return kept.length === selected.size ? selected : new Set(kept);
}

/** The selected ids in visible order. */
export function selectedInOrder(order: readonly string[], selected: ReadonlySet<string>): string[] {
	return order.filter((id) => selected.has(id));
}
