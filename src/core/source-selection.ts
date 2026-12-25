import { placementOf, type SourceDirectory, type SourceFolder } from "./source-organization.ts";

export interface SourceEntrySelection { sources: ReadonlySet<string>; folders: ReadonlySet<string> }
export interface FolderEntryCheck { checked: boolean; indeterminate: boolean }

interface FolderChildren { folders: readonly SourceFolder[]; sources: readonly string[] }
const emptyChildren: FolderChildren = { folders: [], sources: [] };

/** Read-only snapshot for one directory render or selection operation. Parent
 * and child links come from the same directory; search never filters this index. */
export function indexSourceFolders(directory: SourceDirectory) {
	const { organization, sources } = directory;
	const folders = new Map<string, SourceFolder>();
	const sourceParents = new Map<string, string | null>();
	const children = new Map<string | null, { folders: SourceFolder[]; sources: string[] }>();
	const bucket = (parent: string | null) => {
		let direct = children.get(parent);
		if (!direct) children.set(parent, direct = { folders: [], sources: [] });
		return direct;
	};
	for (const folder of organization.folders) {
		folders.set(folder.id, folder);
		bucket(folder.parentId).folders.push(folder);
	}
	for (const source of sources) {
		const parent = placementOf(organization, source.id)?.folderId ?? null;
		sourceParents.set(source.id, parent);
		bucket(parent).sources.push(source.id);
	}
	const childrenOf = (parent: string | null): FolderChildren => children.get(parent) ?? emptyChildren;
	function* ancestors(start: string | null): IterableIterator<SourceFolder> {
		const seen = new Set<string>();
		for (let parent = start; parent !== null && !seen.has(parent);) {
			const folder = folders.get(parent);
			if (!folder) break;
			seen.add(parent);
			yield folder;
			parent = folder.parentId;
		}
	}
	function childFirst() {
		const depth = new Map<string, number>();
		const queue = childrenOf(null).folders.map(folder => ({ id: folder.id, level: 0 }));
		for (const { id, level } of queue) {
			if (depth.has(id)) continue;
			depth.set(id, level);
			for (const child of childrenOf(id).folders) queue.push({ id: child.id, level: level + 1 });
		}
		return [...organization.folders].sort((a, b) => (depth.get(b.id) ?? 0) - (depth.get(a.id) ?? 0)).map(folder => folder.id);
	}
	return {
		organization, childrenOf, ancestors, childFirst,
		// During inventory refresh a graph group can precede its source row.
		sourceParent(id: string) {
			const parent = sourceParents.get(id);
			return parent !== undefined ? parent : placementOf(organization, id)?.folderId ?? null;
		},
		entries(id: string) {
			const subtree = new Set([id]);
			for (const parent of subtree) for (const child of childrenOf(parent).folders) subtree.add(child.id);
			// Membership traversal order is not selection order. The selected
			// folder is first, then its descendants and sources in ledger order.
			return {
				folders: [id, ...organization.folders.filter(folder => folder.id !== id && subtree.has(folder.id)).map(folder => folder.id)],
				sources: sources.filter(source => subtree.has(sourceParents.get(source.id) ?? "")).map(source => source.id),
			};
		},
	};
}

export type SourceFolderIndex = ReturnType<typeof indexSourceFolders>;

export function folderEntries(directory: SourceDirectory, id: string) {
	return indexSourceFolders(directory).entries(id);
}

export function folderEntryChecks(index: SourceFolderIndex, selected: SourceEntrySelection): ReadonlyMap<string, FolderEntryCheck> {
	const totals = new Map<string, { count: number; total: number }>();
	const checks = new Map<string, FolderEntryCheck>();
	for (const id of index.childFirst()) {
		const direct = index.childrenOf(id);
		let total = 1 + direct.sources.length;
		let count = Number(selected.folders.has(id));
		for (const source of direct.sources) if (selected.sources.has(source)) count++;
		for (const folder of direct.folders) {
			const sub = totals.get(folder.id);
			if (sub) { count += sub.count; total += sub.total; }
		}
		totals.set(id, { count, total });
		checks.set(id, { checked: count === total, indeterminate: count > 0 && count < total });
	}
	return checks;
}

export function folderEntryCheck(directory: SourceDirectory, id: string, selected: SourceEntrySelection): FolderEntryCheck {
	return folderEntryChecks(indexSourceFolders(directory), selected).get(id) ?? { checked: selected.folders.has(id), indeterminate: false };
}

/** One ordinary tree selection, independent of shared global graph-node IDs.
 * Empty entries count too; practice continues using its separate flat node set. */
export function toggleSourceEntries(directory: SourceDirectory, selected: SourceEntrySelection, kind: "source" | "folder", id: string, checked: boolean): SourceEntrySelection {
	const index = indexSourceFolders(directory);
	const sources = new Set(selected.sources), folders = new Set(selected.folders);
	const apply = (set: Set<string>, ids: readonly string[]) => { for (const id of ids) { if (checked) set.add(id); else set.delete(id); } };
	if (kind === "source") apply(sources, [id]);
	else { const entries = index.entries(id); apply(sources, entries.sources); apply(folders, entries.folders); }
	for (const id of index.childFirst()) {
		const direct = index.childrenOf(id);
		if (!direct.folders.length && !direct.sources.length) continue; // An empty folder keeps its explicit selection.
		if (direct.folders.every(folder => folders.has(folder.id)) && direct.sources.every(source => sources.has(source))) folders.add(id);
		else folders.delete(id);
	}
	return { sources, folders };
}
