// What the learner chose to show in each session's Structure navigator: a
// view preference, not learning data, so it lives with the panel layout.
import { readStructureFilters, STRUCTURE_FILTERS_KEY, writeStructureFilters } from "../electron/structure-filters-codec.cjs";
import type { StructureOptions } from "./session-structure-panel";
import { uiPreference } from "./ui-preferences";

export const DEFAULT_STRUCTURE_FILTERS: Readonly<StructureOptions> = Object.freeze({
	headings: true, subheadings: false, learner: true, prose: false, questions: true, demos: false,
});

// Choices that storage hasn't confirmed. They still apply in this document
// when it is full, denied or missing.
const unsaved = new WeakMap<Document, Map<string, StructureOptions>>();

/** Read fresh every time, so another window's choices aren't overwritten. */
function savedSessions(document: Document) {
	try {
		const raw = uiPreference(document, STRUCTURE_FILTERS_KEY).read();
		// Both the browser and the desktop bridge read synchronously.
		return typeof raw === "string" || raw === null ? readStructureFilters(raw) : undefined;
	} catch { return undefined; }
}

export function structureFiltersFor(document: Document, sessionId: string): StructureOptions {
	const held = unsaved.get(document)?.get(sessionId);
	if (held) return held;
	const saved = savedSessions(document)?.get(sessionId);
	const filters = { ...DEFAULT_STRUCTURE_FILTERS };
	for (const name of Object.keys(filters) as (keyof StructureOptions)[]) filters[name] = saved?.[name] ?? filters[name];
	return filters;
}

export function rememberStructureFilters(document: Document, sessionId: string, filters: StructureOptions): void {
	const held = unsaved.get(document) ?? new Map<string, StructureOptions>();
	unsaved.set(document, held.set(sessionId, filters));
	const sessions = savedSessions(document);
	// A damaged or newer saved value is left as it is.
	if (!sessions) return;
	// Keep names a newer build saved; move this session to the recent end.
	const choices = { ...sessions.get(sessionId), ...filters };
	sessions.delete(sessionId);
	sessions.set(sessionId, choices);
	const confirm = () => { if (held.get(sessionId) === filters) held.delete(sessionId); };
	try {
		const written = uiPreference(document, STRUCTURE_FILTERS_KEY).write(writeStructureFilters(sessions));
		if (written) void written.then(confirm, () => {});
		else confirm();
	} catch { /* Held for this document. */ }
}
