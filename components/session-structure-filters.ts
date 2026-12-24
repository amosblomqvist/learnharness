// What the learner chose to show in each session's Structure navigator: a
// view preference, not learning data, so it lives with the panel layout.
import { readStructureFilters, STRUCTURE_FILTERS_KEY, writeStructureFilters } from "../electron/structure-filters-codec.cjs";
import type { StructureFilterSessions } from "../electron/structure-filters-codec.cjs";
import type { StructureOptions } from "./session-structure-panel";
import { uiPreference } from "./ui-preferences";

export const DEFAULT_STRUCTURE_FILTERS: Readonly<StructureOptions> = Object.freeze({
	headings: true, subheadings: false, learner: true, prose: false, questions: true, demos: false,
});

// Choices that storage hasn't confirmed. They still apply in this document when
// it is full, denied or missing, and go out again with every later save.
// `before` is what was saved for the session when the learner chose.
interface Held { filters: StructureOptions; before: string | undefined }
const unsaved = new WeakMap<Document, Map<string, Held>>();

/** The held choice, unless the session has been saved differently since, as by
 * another window. The saved format has no times, so a session changed and then
 * changed back looks untouched, and the held choice wins. */
function heldChoice(held: Map<string, Held> | undefined, sessions: StructureFilterSessions | undefined, sessionId: string) {
	const choice = held?.get(sessionId);
	const saved = sessions?.get(sessionId);
	if (choice && saved && JSON.stringify(saved) !== choice.before) {
		held!.delete(sessionId);
		return;
	}
	return choice;
}

/** Read fresh every time, so another window's choices aren't overwritten. */
function savedSessions(document: Document) {
	try {
		const raw = uiPreference(document, STRUCTURE_FILTERS_KEY).read();
		// Both the browser and the desktop bridge read synchronously.
		return typeof raw === "string" || raw === null ? readStructureFilters(raw) : undefined;
	} catch { return undefined; }
}

export function structureFiltersFor(document: Document, sessionId: string): StructureOptions {
	const sessions = savedSessions(document);
	const held = heldChoice(unsaved.get(document), sessions, sessionId);
	if (held) return held.filters;
	const saved = sessions?.get(sessionId);
	const filters = { ...DEFAULT_STRUCTURE_FILTERS };
	for (const name of Object.keys(filters) as (keyof StructureOptions)[]) filters[name] = saved?.[name] ?? filters[name];
	return filters;
}

export function rememberStructureFilters(document: Document, sessionId: string, filters: StructureOptions): void {
	const held = unsaved.get(document) ?? new Map<string, Held>();
	unsaved.set(document, held);
	const sessions = savedSessions(document);
	// Re-inserted, so the newest choice is also saved as the most recent.
	held.delete(sessionId);
	held.set(sessionId, { filters, before: JSON.stringify(sessions?.get(sessionId)) });
	// A damaged or newer saved value is left as it is.
	if (!sessions) return;
	const sent: [string, Held][] = [];
	for (const id of [...held.keys()]) {
		const choice = heldChoice(held, sessions, id);
		if (!choice) continue;
		// Keep names a newer build saved; move this session to the recent end.
		const choices = { ...sessions.get(id), ...choice.filters };
		sessions.delete(id);
		sessions.set(id, choices);
		sent.push([id, choice]);
	}
	const confirm = () => { for (const [id, choice] of sent) if (held.get(id) === choice) held.delete(id); };
	try {
		const written = uiPreference(document, STRUCTURE_FILTERS_KEY).write(writeStructureFilters(sessions));
		if (written) void written.then(confirm, () => {});
		else confirm();
	} catch { /* Held for this document. */ }
}
