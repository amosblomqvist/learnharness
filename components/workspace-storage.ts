"use client";

/**
 * Browser storage scoped to the active client workspace (workspaces wave,
 * Phase 3A): the ONE place that knows the `lh:active-workspace` key and the
 * `lh:ws:<workspaceId>:<key>` namespacing.
 *
 * Zero-regression migration: while the active workspace is "default" and no
 * namespaced value exists yet, reads fall back to the legacy bare `<key>` —
 * pre-workspaces installs keep behaving exactly as before until the first
 * namespaced write. Non-default workspaces never see legacy values.
 */

export const ACTIVE_WORKSPACE_STORAGE_KEY = "lh:active-workspace";
export const NAMESPACED_STORAGE_PREFIX = "lh:ws:";
const DEFAULT_WORKSPACE_ID = "default";

interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

function storage(): StorageLike | null {
	try {
		const g = globalThis as { window?: { localStorage?: StorageLike }; localStorage?: StorageLike };
		return g.window?.localStorage ?? g.localStorage ?? null;
	} catch {
		return null;
	}
}

/** The workspace id this browser tab believes is active ("default" when
 *  nothing is stored yet, or storage is unavailable / SSR). */
export function getActiveClientWorkspaceId(): string {
	try {
		return storage()?.getItem(ACTIVE_WORKSPACE_STORAGE_KEY) || DEFAULT_WORKSPACE_ID;
	} catch {
		return DEFAULT_WORKSPACE_ID;
	}
}

/** Persist the active workspace id for this browser (all tabs share it). */
export function setActiveClientWorkspaceId(id: string): void {
	try {
		storage()?.setItem(ACTIVE_WORKSPACE_STORAGE_KEY, id || DEFAULT_WORKSPACE_ID);
	} catch {
		/* storage unavailable = the in-memory/server truth still works */
	}
}

function namespacedKey(key: string, workspaceId: string): string {
	return `${NAMESPACED_STORAGE_PREFIX}${workspaceId}:${key}`;
}

/** Read a workspace-scoped key. The optional workspace id exists for tests
 *  and boot reconciliation; production callers omit it and get the active
 *  client workspace. */
export function wsStorageGet(key: string, workspaceId: string = getActiveClientWorkspaceId()): string | null {
	const store = storage();
	if (!store) return null;
	try {
		const value = store.getItem(namespacedKey(key, workspaceId));
		if (value !== null) return value;
		// Legacy fallback, "default" only: pre-workspaces keys were bare.
		if (workspaceId === DEFAULT_WORKSPACE_ID) return store.getItem(key);
		return null;
	} catch {
		return null;
	}
}

/** Write a workspace-scoped key under the active client workspace. */
export function wsStorageSet(key: string, value: string, workspaceId: string = getActiveClientWorkspaceId()): void {
	try {
		storage()?.setItem(namespacedKey(key, workspaceId), value);
	} catch {
		/* storage unavailable = nothing persists, defaults keep working */
	}
}

/** Remove a workspace-scoped key (the namespaced entry only — a legacy
 *  bare value in "default" remains the migration fallback on read). */
export function wsStorageRemove(key: string, workspaceId: string = getActiveClientWorkspaceId()): void {
	try {
		storage()?.removeItem(namespacedKey(key, workspaceId));
	} catch {
		/* storage unavailable = nothing to remove */
	}
}
