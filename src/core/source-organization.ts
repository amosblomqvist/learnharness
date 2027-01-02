import type { ChatKind } from "./contracts/chat.ts";
import type { SourceOrganizationStore } from "./ports.ts";

/** Source organization stores names and folder placement: source identity never
 * changes, while a source's root folder serves as a read-time derived boundary
 * for audit-time identity linking (zero JSONL schema changes).
 * A source has one parent; folders have stable IDs independent of names/paths. */
export interface SourceFolder {
	id: string;
	name: string;
	parentId: string | null;
	createdAt: string;
	/** Original picker-relative directory, retained through renames/moves. */
	importPath?: string;
}
export interface SourcePlacement {
	folderId: string | null;
	/** Imported-file display override only; chat titles live in ChatStore. */
	name?: string;
}
export interface SourceOrganization {
	version: 1;
	folders: SourceFolder[];
	placements: Record<string, SourcePlacement>;
}
export interface SourceEntry {
	id: string;
	kind: "chat" | "notes" | "missing";
	/** Read projection only; session records remain the source of truth. */
	chatKind?: ChatKind;
	/** Host projection of a valid no-record plugin binding. */
	hasRecord?: false;
	label: string | null;
	createdAt: string | null;
	filePath?: string;
}
export interface SourceDirectory {
	organization: SourceOrganization;
	sources: SourceEntry[];
}
/** Chains browsing and practice picking share this presentation inventory.
 * Keep the full organization: hidden sessions still own their placements. */
export function chainSourceDirectory(directory: SourceDirectory): SourceDirectory {
	return { ...directory, sources: directory.sources.filter(s => s.chatKind !== "practice" && s.hasRecord !== false) };
}
export type OrganizationAction =
	| { action: "create-folder"; name: string; parentId: string | null }
	| { action: "rename-folder"; id: string; name: string }
	| { action: "rename-source"; id: string; name: string }
	| { action: "move"; kind: "source" | "folder"; id: string; parentId: string | null }
	| { action: "delete-folder"; id: string };

export const emptySourceOrganization = (): SourceOrganization => ({ version: 1, folders: [], placements: {} });
export const placementOf = (state: SourceOrganization, id: string): SourcePlacement | undefined =>
	Object.hasOwn(state.placements, id) ? state.placements[id] : undefined;

export type ChatFolderTarget =
	| { folderId: string | null }
	| { folderName: string };

const normalizeFolderName = (name: string): string => name.trim().normalize("NFC").toLowerCase();

function compareFolderOrder(a: SourceFolder, b: SourceFolder): number {
	if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
	if (a.id !== b.id) return a.id < b.id ? -1 : 1;
	return 0;
}

/** Cycle-guarded root folder ID for a source, or null when unfiled/missing/cyclic. */
export function rootFolderIdOf(org: SourceOrganization, sourceId: string): string | null {
	let current = placementOf(org, sourceId)?.folderId ?? null;
	if (current === null) return null;
	const byId = new Map(org.folders.map((f) => [f.id, f]));
	const seen = new Set<string>();
	let root: SourceFolder | undefined;
	while (current !== null) {
		if (seen.has(current)) return null;
		seen.add(current);
		const folder = byId.get(current);
		if (!folder) return null;
		root = folder;
		current = folder.parentId;
	}
	return root?.id ?? null;
}

/** Cycle-guarded slash-separated folder path ("A/B") for a source, or null when unfiled/invalid. */
export function folderPathOf(org: SourceOrganization, sourceId: string): string | null {
	let current = placementOf(org, sourceId)?.folderId ?? null;
	if (current === null) return null;
	const byId = new Map(org.folders.map((f) => [f.id, f]));
	const seen = new Set<string>();
	const names: string[] = [];
	while (current !== null) {
		if (seen.has(current)) return null;
		seen.add(current);
		const folder = byId.get(current);
		if (!folder) return null;
		names.push(folder.name);
		current = folder.parentId;
	}
	return names.length > 0 ? names.reverse().join("/") : null;
}

/** Non-throwing read helper for read-only projections: logs a warning and returns empty on failure. */
export function readSourceOrganizationSafe(store: Pick<SourceOrganizationStore, "read">): SourceOrganization {
	try {
		return store.read();
	} catch (error) {
		console.warn("[source-organization] could not read source organization; falling back to empty:", error);
		return emptySourceOrganization();
	}
}

/** Validate and normalize optional chat creation folder parameters. */
export function parseChatFolderTarget(raw: { folderId?: unknown; folderName?: unknown }): ChatFolderTarget | null {
	const folderIdPresent = raw.folderId !== undefined && raw.folderId !== null;
	if (folderIdPresent && (typeof raw.folderId !== "string" || !raw.folderId.trim())) {
		throw new Error("folderId must be a non-empty string or null.");
	}
	const folderNamePresent = raw.folderName !== undefined;
	if (folderNamePresent && (typeof raw.folderName !== "string" || !raw.folderName.trim())) {
		throw new Error("folderName must be a non-empty string.");
	}
	if (folderIdPresent && folderNamePresent) {
		throw new Error("Specify either folderId or folderName, not both.");
	}
	if (folderIdPresent) return { folderId: raw.folderId as string };
	if (folderNamePresent) return { folderName: (raw.folderName as string).trim() };
	return null;
}

/** Place a chat into an existing folder by ID, or match/create a root folder by name
 * (NFC + case-insensitive, deterministic createdAt asc, id asc tie-break). */
export function placeChatInFolder(
	state: SourceOrganization,
	chatId: string,
	target: ChatFolderTarget,
	makeFolder: () => { id: string; createdAt: string },
): SourceOrganization {
	const next = structuredClone(state);
	if ("folderId" in target) {
		if (target.folderId !== null && !next.folders.some((f) => f.id === target.folderId)) {
			throw new Error("Folder no longer exists.");
		}
		next.placements = { ...next.placements, [chatId]: { ...placementOf(next, chatId), folderId: target.folderId } };
		return next;
	}
	const trimmed = target.folderName.trim();
	if (!trimmed) throw new Error("Folder name must be a non-empty string.");
	const key = normalizeFolderName(trimmed);
	const matches = next.folders
		.filter((f) => f.parentId === null && normalizeFolderName(f.name) === key)
		.sort(compareFolderOrder);
	let folderId: string;
	if (matches.length > 0) {
		folderId = matches[0]!.id;
	} else {
		const created: SourceFolder = { ...makeFolder(), name: trimmed, parentId: null };
		next.folders.push(created);
		folderId = created.id;
	}
	next.placements = { ...next.placements, [chatId]: { ...placementOf(next, chatId), folderId } };
	return next;
}

export function folderIsEmpty(state: SourceOrganization, id: string, sourceIds: ReadonlySet<string>): boolean {
	return !state.folders.some((f) => f.parentId === id)
		&& ![...sourceIds].some((sourceId) => placementOf(state, sourceId)?.folderId === id);
}

/** Also used to validate drops server-side, including stale/crafted clients. */
export function canMoveFolder(state: SourceOrganization, id: string, parentId: string | null): boolean {
	const seen = new Set<string>([id]);
	for (let next = parentId; next !== null;) {
		if (seen.has(next)) return false;
		seen.add(next);
		const folder = state.folders.find((f) => f.id === next);
		if (!folder) return false;
		next = folder.parentId;
	}
	return true;
}

/** Reject unsupported/corrupt data rather than overwrite organization on a write. */
export function parseSourceOrganization(raw: unknown): SourceOrganization {
	const fail = (): never => { throw new Error("Could not read source organization. Its data is invalid or newer than this app."); };
	if (!raw || typeof raw !== "object") return fail();
	const r = raw as Partial<SourceOrganization>;
	if (r.version !== 1 || !Array.isArray(r.folders) || !r.placements || typeof r.placements !== "object" || Array.isArray(r.placements)) return fail();
	const ids = new Set<string>();
	for (const f of r.folders) {
		if (!f || typeof f.id !== "string" || !f.id || ids.has(f.id) || typeof f.name !== "string" || !f.name.trim()
			|| (f.parentId !== null && typeof f.parentId !== "string") || typeof f.createdAt !== "string"
			|| (f.importPath !== undefined && typeof f.importPath !== "string")) return fail();
		ids.add(f.id);
	}
	const state = r as SourceOrganization;
	for (const f of state.folders) if (!canMoveFolder(state, f.id, f.parentId)) return fail();
	for (const p of Object.values(state.placements)) {
		if (!p || typeof p !== "object" || (p.folderId !== null && !ids.has(p.folderId))
			|| (p.name !== undefined && (typeof p.name !== "string" || !p.name.trim()))) return fail();
	}
	return state;
}

export function parseOrganizationAction(raw: unknown): OrganizationAction {
	if (!raw || typeof raw !== "object") throw new Error("Invalid source organization action.");
	const r = raw as Record<string, unknown>;
	const id = () => { if (typeof r.id !== "string" || !r.id) throw new Error("A source or folder ID is required."); return r.id; };
	const name = () => { if (typeof r.name !== "string" || !r.name.trim()) throw new Error("Name must be a non-empty string."); return r.name.trim(); };
	const parent = () => { if (r.parentId !== null && typeof r.parentId !== "string") throw new Error("Invalid parent folder."); return r.parentId; };
	switch (r.action) {
		case "create-folder": return { action: r.action, name: name(), parentId: parent() };
		case "rename-folder": case "rename-source": return { action: r.action, id: id(), name: name() };
		case "delete-folder": return { action: r.action, id: id() };
		case "move":
			if (r.kind !== "source" && r.kind !== "folder") throw new Error("Invalid move kind.");
			return { action: r.action, id: id(), kind: r.kind, parentId: parent() };
		default: throw new Error("Unknown source organization action.");
	}
}

/** Operation-based updates preserve unrelated edits; no whole-state client writes. */
export function applyOrganizationAction(state: SourceOrganization, action: Exclude<OrganizationAction, { action: "rename-source" }>,
	sourceIds: ReadonlySet<string>, newFolder: { id: string; createdAt: string }): SourceOrganization {
	const next = structuredClone(state);
	if ("parentId" in action && action.parentId !== null && !next.folders.some((f) => f.id === action.parentId)) throw new Error("Parent folder no longer exists.");
	if (action.action === "create-folder") {
		next.folders.push({ ...newFolder, name: action.name, parentId: action.parentId });
		return next;
	}
	if (action.action === "move" && action.kind === "source") {
		if (!sourceIds.has(action.id)) throw new Error("Source no longer exists.");
		next.placements = { ...next.placements, [action.id]: { ...placementOf(next, action.id), folderId: action.parentId } };
		return next;
	}
	const folder = next.folders.find((f) => f.id === action.id);
	if (!folder) throw new Error("Folder no longer exists.");
	if (action.action === "rename-folder") folder.name = action.name;
	else if (action.action === "move") {
		if (!canMoveFolder(next, action.id, action.parentId)) throw new Error("A folder cannot be moved into itself or its descendants.");
		folder.parentId = action.parentId;
	} else {
		if (!folderIsEmpty(next, action.id, sourceIds)) throw new Error("Only empty folders can be removed. Move their entries out first.");
		next.folders = next.folders.filter((f) => f.id !== action.id);
		for (const [id, p] of Object.entries(next.placements)) if (p.folderId === action.id) next.placements[id] = { ...p, folderId: null };
	}
	return next;
}

function descendantsOf(folders: readonly SourceFolder[], ancestorId: string): Set<string> {
	const byId = new Map(folders.map((f) => [f.id, f]));
	const result = new Set<string>();
	for (const folder of folders) {
		const seen = new Set<string>([folder.id]);
		let current = folder.parentId;
		while (current !== null) {
			if (current === ancestorId) {
				result.add(folder.id);
				break;
			}
			if (seen.has(current)) break;
			seen.add(current);
			current = byId.get(current)?.parentId ?? null;
		}
	}
	return result;
}

/** Reconstruct only directories needed by eligible files. Associations follow
 * stable folder IDs, not current names/parents; existing placements always win.
 * When targetFolderId is provided, importPath lookup and manual sibling folder
 * reuse run strictly within targetFolderId's subtree. */
export function placeImportedSource(
	state: SourceOrganization,
	sourceId: string,
	filePath: string,
	makeFolder: () => { id: string; createdAt: string },
	targetFolderId?: string | null,
): SourceOrganization {
	if (placementOf(state, sourceId)) return state;
	const next = structuredClone(state);
	const directories = filePath.split("/").slice(0, -1);
	if (targetFolderId !== undefined && targetFolderId !== null) {
		if (!next.folders.some((f) => f.id === targetFolderId)) {
			throw new Error("Folder no longer exists.");
		}
		const subtree = descendantsOf(next.folders, targetFolderId);
		let parentId: string = targetFolderId;
		let start = 0;
		for (let i = directories.length - 1; i >= 0; i--) {
			const relPath = directories.slice(0, i + 1).join("/");
			const matches = next.folders
				.filter((f) => subtree.has(f.id) && f.importPath === relPath)
				.sort(compareFolderOrder);
			if (matches.length > 0) {
				parentId = matches[0]!.id;
				start = i + 1;
				break;
			}
		}
		for (let i = start; i < directories.length; i++) {
			const segment = directories[i]!;
			const key = normalizeFolderName(segment);
			const manualMatches = next.folders
				.filter((f) => f.parentId === parentId && f.importPath === undefined && normalizeFolderName(f.name) === key)
				.sort(compareFolderOrder);
			if (manualMatches.length > 0) {
				parentId = manualMatches[0]!.id;
			} else {
				const folder: SourceFolder = { ...makeFolder(), name: segment, parentId, importPath: directories.slice(0, i + 1).join("/") };
				next.folders.push(folder);
				parentId = folder.id;
			}
		}
		next.placements = { ...next.placements, [sourceId]: { folderId: parentId } };
		return next;
	}
	let parentId: string | null = null;
	let start = 0;
	// Reuse the deepest association first. Its original ancestors might have
	// been moved/deleted; do not recreate now-unused empty ancestors.
	for (let i = directories.length - 1; i >= 0; i--) {
		const existing = next.folders.find((f) => f.importPath === directories.slice(0, i + 1).join("/"));
		if (existing) { parentId = existing.id; start = i + 1; break; }
	}
	for (let i = start; i < directories.length; i++) {
		const folder: SourceFolder = { ...makeFolder(), name: directories[i]!, parentId, importPath: directories.slice(0, i + 1).join("/") };
		next.folders.push(folder);
		parentId = folder.id;
	}
	next.placements = { ...next.placements, [sourceId]: { folderId: parentId } };
	return next;
}
