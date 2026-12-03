import { fuzzyScore } from "./fuzzy.ts";
import { placementOf, type SourceDirectory, type SourceFolder, type SourceOrganization } from "./source-organization.ts";

export interface SidebarSession {
	id: string;
	title: string;
	updatedAt: string;
}

export type SessionTreeNode<T extends SidebarSession> =
	| { type: "session"; session: T; score: number }
	| { type: "folder"; folder: SourceFolder; children: SessionTreeNode<T>[]; activity: string | null; score: number };

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/**
 * - unknown/absent placements are unfiled; folders sit above sessions at every level;
 * - outside search, folders order by newest visible session (subfolders included),
 *   then folders without visible sessions A–Z; while searching, each level ranks by match score;
 * - while searching, folders without matches are hidden; otherwise empty folders always
 *   show, and a folder whose sessions `include` hides is hidden unless it leads to a shown folder.
 */
export function buildSessionTree<T extends SidebarSession>(
	sessions: readonly T[],
	organization: SourceOrganization | undefined,
	options: { query: string; include?: (session: T) => boolean },
): SessionTreeNode<T>[] {
	const query = options.query.trim();
	const folders = organization?.folders ?? [];
	const folderIds = new Set(folders.map((f) => f.id));
	const sessionsByFolder = new Map<string | null, SessionTreeNode<T>[]>();
	const occupied = new Set<string>(); // folders directly holding any session
	for (const session of sessions) {
		const placed = organization ? placementOf(organization, session.id)?.folderId ?? null : null;
		const parent = placed !== null && folderIds.has(placed) ? placed : null;
		if (parent !== null) occupied.add(parent);
		if (options.include && !options.include(session)) continue;
		const score = query ? fuzzyScore(query, session.title) : 0;
		if (score === null) continue;
		const list = sessionsByFolder.get(parent) ?? [];
		list.push({ type: "session", session, score });
		sessionsByFolder.set(parent, list);
	}
	const activityOf = (node: SessionTreeNode<T>) => node.type === "session" ? node.session.updatedAt : node.activity;
	const nameOf = (node: SessionTreeNode<T>) => node.type === "session" ? node.session.title : node.folder.name;
	const idOf = (node: SessionTreeNode<T>) => node.type === "session" ? node.session.id : node.folder.id;
	const compare = (a: SessionTreeNode<T>, b: SessionTreeNode<T>): number => {
		if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
		const aa = activityOf(a), ba = activityOf(b);
		// Folders without visible sessions follow the other folders, A–Z.
		if (aa === null || ba === null) {
			if (aa !== ba) return aa === null ? 1 : -1;
			return collator.compare(nameOf(a), nameOf(b)) || idOf(a).localeCompare(idOf(b));
		}
		if (query && a.score !== b.score) return b.score - a.score;
		return ba.localeCompare(aa) || idOf(a).localeCompare(idOf(b));
	};
	const holdsSessions = (id: string, seen: Set<string>): boolean => occupied.has(id)
		|| folders.some((f) => f.parentId === id && !seen.has(f.id) && holdsSessions(f.id, new Set([...seen, f.id])));
	const build = (parentId: string | null, seen: Set<string>): SessionTreeNode<T>[] => {
		const children: SessionTreeNode<T>[] = [...(sessionsByFolder.get(parentId) ?? [])];
		for (const folder of folders) {
			if (folder.parentId !== parentId || seen.has(folder.id)) continue;
			const within = new Set([...seen, folder.id]);
			const inner = build(folder.id, within);
			let activity: string | null = null;
			let score = 0;
			for (const child of inner) {
				const childActivity = activityOf(child);
				if (childActivity !== null && (activity === null || childActivity > activity)) activity = childActivity;
				if (childActivity !== null) score = Math.max(score, child.score);
			}
			if (activity === null && (query
				|| (holdsSessions(folder.id, within) && !inner.some((child) => child.type === "folder")))) continue;
			children.push({ type: "folder", folder, children: inner, activity, score });
		}
		return children.sort(compare);
	};
	return build(null, new Set());
}

export type SessionTreeRow<T extends SidebarSession> =
	| { type: "session"; session: T; depth: number }
	| { type: "folder"; folder: SourceFolder; depth: number; open: boolean; hasChildren: boolean };

/** Flatten for rendering/keyboard walking: closed folders hide their contents. */
export function flattenSessionTree<T extends SidebarSession>(
	nodes: readonly SessionTreeNode<T>[],
	isOpen: (folderId: string) => boolean,
	depth = 0,
	rows: SessionTreeRow<T>[] = [],
): SessionTreeRow<T>[] {
	for (const node of nodes) {
		if (node.type === "session") { rows.push({ type: "session", session: node.session, depth }); continue; }
		const open = isOpen(node.folder.id);
		rows.push({ type: "folder", folder: node.folder, depth, open, hasChildren: node.children.length > 0 });
		if (open) flattenSessionTree(node.children, isOpen, depth + 1, rows);
	}
	return rows;
}

// Cycle-safe.
export function folderAndDescendants(organization: SourceOrganization, id: string): string[] {
	const out = [id];
	const seen = new Set(out);
	for (let i = 0; i < out.length; i++) {
		for (const folder of organization.folders) {
			if (folder.parentId === out[i] && !seen.has(folder.id)) { seen.add(folder.id); out.push(folder.id); }
		}
	}
	return out;
}

export interface FolderDeletionScope {
	parentId: string | null;
	folderIds: string[];
	chatIds: string[];
	noteIds: string[];
}

/** The sidebar confirmation and server guard use the same unfiltered inventory.
 * Sort IDs so ordinary directory reordering (e.g. session activity) is irrelevant. */
export function folderDeletionScope(directory: SourceDirectory, folderId: string): FolderDeletionScope | null {
	const { organization, sources } = directory;
	const folder = organization.folders.find((f) => f.id === folderId);
	if (!folder) return null;
	const folderIds = folderAndDescendants(organization, folderId).sort();
	const inside = new Set(folderIds);
	const chatIds: string[] = [], noteIds: string[] = [];
	for (const source of sources) {
		const placed = placementOf(organization, source.id)?.folderId;
		if (placed == null || !inside.has(placed)) continue;
		if (source.kind === "chat") chatIds.push(source.id);
		if (source.kind === "notes") noteIds.push(source.id);
	}
	return { parentId: folder.parentId, folderIds, chatIds: chatIds.sort(), noteIds: noteIds.sort() };
}
