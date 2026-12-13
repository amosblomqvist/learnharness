import { placementOf, type SourceDirectory } from "./source-organization.ts";

export interface SourceEntrySelection { sources: ReadonlySet<string>; folders: ReadonlySet<string> }

/** Operation-local so a move or refreshed directory is visible on the next click. */
export function sourceFolderParents(directory: SourceDirectory) {
	const parents = new Map<string, string | null>();
	for (const folder of directory.organization.folders) {
		if (!parents.has(folder.id)) parents.set(folder.id, folder.parentId);
	}
	return parents;
}

export function folderEntries(directory: SourceDirectory, id: string): { sources: string[]; folders: string[] } {
	const folders = new Set([id]);
	const parents = sourceFolderParents(directory);
	for (const folder of directory.organization.folders) {
		let parent = folder.parentId;
		const seen = new Set<string>();
		while (parent !== null && !seen.has(parent)) {
			if (parent === id) { folders.add(folder.id); break; }
			seen.add(parent); parent = parents.get(parent) ?? null;
		}
	}
	return { folders: [...folders], sources: directory.sources.filter((s) => folders.has(placementOf(directory.organization, s.id)?.folderId ?? "")).map((s) => s.id) };
}
export function folderEntryCheck(directory: SourceDirectory, id: string, selected: SourceEntrySelection) {
	const entries = folderEntries(directory, id);
	const count = entries.sources.filter((id) => selected.sources.has(id)).length + entries.folders.filter((id) => selected.folders.has(id)).length;
	const total = entries.sources.length + entries.folders.length;
	return { checked: count === total, indeterminate: count > 0 && count < total };
}
/** One ordinary tree selection, independent of shared global graph-node IDs.
 * Empty entries count too; practice continues using its separate flat node set. */
export function toggleSourceEntries(directory: SourceDirectory, selected: SourceEntrySelection, kind: "source" | "folder", id: string, checked: boolean): SourceEntrySelection {
	const sources = new Set(selected.sources), folders = new Set(selected.folders);
	const apply = (set: Set<string>, ids: string[]) => { for (const id of ids) { if (checked) set.add(id); else set.delete(id); } };
	if (kind === "source") apply(sources, [id]);
	else { const entries = folderEntries(directory, id); apply(sources, entries.sources); apply(folders, entries.folders); }
	// Reconcile children before parents. Keep the existing directory order
	// for siblings (including empty folders) and selected Set insertion order.
	const parents = sourceFolderParents(directory);
	const byFolder = new Map<string, { folders: string[]; sources: string[] }>();
	function addChild(parent: string | null | undefined, kind: "folders" | "sources", child: string) {
		if (parent == null) return;
		let group = byFolder.get(parent);
		if (!group) {
			group = { folders: [], sources: [] };
			byFolder.set(parent, group);
		}
		group[kind].push(child);
	}
	for (const source of directory.sources) addChild(placementOf(directory.organization, source.id)?.folderId, "sources", source.id);
	const ordered = directory.organization.folders.map(({ id, parentId }) => {
		addChild(parentId, "folders", id);
		const seen = new Set<string>();
		for (let p = parents.get(id); p && !seen.has(p); p = parents.get(p)) seen.add(p);
		return { id, depth: seen.size };
	});
	for (const { id } of ordered.sort((a, b) => b.depth - a.depth)) {
		const child = byFolder.get(id);
		if (!child) continue; // empty folders are real selectable entries
		if (child.folders.every((f) => folders.has(f)) && child.sources.every((s) => sources.has(s))) folders.add(id);
		else folders.delete(id);
	}
	return { sources, folders };
}
