import { folderDeletionScope, type FolderDeletionScope } from "../core/session-folders.ts";
import type { SourceDirectory } from "../core/source-organization.ts";

interface FolderDeletionScopes { __lhFolderDeletionScopes?: Map<object, { folderId: string; scope: FolderDeletionScope }> }
const host = globalThis as typeof globalThis & FolderDeletionScopes;
const scopes = host.__lhFolderDeletionScopes ??= new Map();
const equalIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
export const equalFolderDeletionScopes = (a: FolderDeletionScope | null, b: FolderDeletionScope) => a !== null &&
	a.parentId === b.parentId && equalIds(a.folderIds, b.folderIds) && equalIds(a.chatIds, b.chatIds) && equalIds(a.noteIds, b.noteIds);

export class FolderDeletionPendingError extends Error {
	readonly code = "folder_deletion_pending";
	readonly status = 409;
	constructor() { super("This change would alter a folder being deleted — try again when deletion finishes."); }
}

/** Test the exact reviewed membership of all other active purges against an
 * operation's proposed directory, before performing any write. */
export function requireFolderScopesUnchanged(next: SourceDirectory | (() => SourceDirectory)): void {
	if (scopes.size === 0) return;
	const directory = typeof next === "function" ? next() : next;
	for (const { folderId, scope } of scopes.values()) {
		if (!equalFolderDeletionScopes(folderDeletionScope(directory, folderId), scope)) throw new FolderDeletionPendingError();
	}
}

export function protectFolderScope(folderId: string, scope: FolderDeletionScope): () => void {
	const owner = {};
	scopes.set(owner, { folderId, scope });
	return () => { scopes.delete(owner); };
}
