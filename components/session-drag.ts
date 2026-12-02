/**
 * Dragging sessions out of the sidebar. A session row drags with the source
 * payload the folders already read ({ kind: "source", id }); the project
 * switcher also needs to know it is a SESSION (the types list is all a
 * dragover can see) and, when the row belongs to a multi-selection, which
 * ids go together. Both ride along without changing what the folders read:
 * `ids` is an extra field of the same JSON, SESSION_DRAG_TYPE an extra type.
 */

export const SESSION_DRAG_TYPE = "application/x-learnharness-session";

/** The ids a drag of `id` carries: the whole selection (in visible order)
 *  when the dragged row is part of a multi-selection, else just the row. */
export function dragSessionIds(order: readonly string[], selected: ReadonlySet<string>, id: string): string[] {
	if (selected.size < 2 || !selected.has(id)) return [id];
	return order.filter((x) => selected.has(x));
}

/** The JSON of a source/folder drag; `ids` only for a multi-session drag. */
export function sourceDragPayload(kind: "source" | "folder", id: string, ids?: readonly string[]): string {
	return JSON.stringify(ids && ids.length > 1 ? { kind, id, ids } : { kind, id });
}

/** The session ids a drop carries, or null when it is not a session drag
 *  (a folder, or unparseable). A payload without `ids` is the single row. */
export function parseSessionDrag(raw: string): string[] | null {
	let item: { kind?: unknown; id?: unknown; ids?: unknown };
	try { item = JSON.parse(raw); } catch { return null; }
	if (!item || typeof item !== "object" || item.kind !== "source" || typeof item.id !== "string") return null;
	if (Array.isArray(item.ids) && item.ids.length > 0 && item.ids.every((x) => typeof x === "string")) return item.ids as string[];
	return [item.id];
}

export function isSessionDrag(types: Iterable<string>): boolean {
	return Array.from(types).includes(SESSION_DRAG_TYPE);
}
