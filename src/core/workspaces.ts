/**
 * Workspace vocabulary (workspaces wave, Phase 1): pure types + helpers for
 * named, switchable data workspaces. A workspace is one data directory's
 * worth of chats/graph/settings under the base data root
 * (config.ts getActiveDataDir()); "default" is the pre-workspaces layout at
 * the base root itself, so existing installs migrate by construction.
 *
 * Browser-safe: pure logic + types only, no node imports. Persistence (the
 * registry file, directory moves) lives in the store/server layers (Phase 2).
 */

import { parseFileAccessSettings } from "./file-access.ts";

/** How a workspace resolves the auth/KEY store: "shared" = the base auth
 *  file (config BASE_AUTH_FILE); "isolated" = its own auth.json inside its
 *  data directory. */
export type WorkspaceAuthMode = "shared" | "isolated";

/** How a new workspace's data starts: "fresh" = empty; "copy-settings" =
 *  the source workspace's settings (sanitized, never folder grants or
 *  credential bindings — sanitizeSettingsForWorkspaceCopy); "clone" = a
 *  full data copy (same sanitization applied to the copied settings). */
export type CreateWorkspaceMode = "fresh" | "copy-settings" | "clone";

export interface WorkspaceRecord {
	id: string;
	name: string;
	createdAt: string;
	authMode: WorkspaceAuthMode;
}

export interface ArchivedWorkspaceRecord {
	archiveId: string;
	id: string;
	name: string;
	archivedAt: string;
	createdAt?: string;
	authMode?: WorkspaceAuthMode;
}

export interface WorkspacesRegistry {
	version: 1;
	activeId: string;
	workspaces: WorkspaceRecord[];
}

/** One registry row plus the list-view counts (sessions = chat files,
 *  nodes = distinct graph nodes) — computed by the Phase 2 list surface. */
export type WorkspaceSummary = WorkspaceRecord & {
	active: boolean;
	sessionCount: number;
	nodeCount: number;
};

/** The pre-workspaces workspace: its data IS the base data root. */
export const DEFAULT_WORKSPACE_ID = "default";
export const DEFAULT_WORKSPACE_NAME = "Default";
/** Non-default workspace directories live under <base>/workspaces/<id>/. */
export const WORKSPACES_DIR_NAME = "workspaces";
/** Deleted workspaces move to <base>/workspaces/_archived/<archiveId>/ —
 *  never hard-deleted, so a delete is always recoverable by hand. */
export const ARCHIVED_DIR_NAME = "_archived";
/** The registry file at <base>/workspaces.json (WorkspacesRegistry). */
export const WORKSPACES_REGISTRY_FILE = "workspaces.json";

export type WorkspaceNameValidation =
	| { ok: true; name: string }
	| { ok: false; error: string };

/** Display-name rules (the id is slugified separately): trimmed, 1–40
 *  characters, no path separators, no "..", no control characters — the
 *  name is shown in chrome and reused in prompts/logs, never as a path. */
export function validateWorkspaceName(name: string): WorkspaceNameValidation {
	if (typeof name !== "string") return { ok: false, error: "Workspace name must be text." };
	const trimmed = name.trim();
	if (trimmed.length < 1 || trimmed.length > 40) {
		return { ok: false, error: "Workspace name must be between 1 and 40 characters." };
	}
	if (/[/\\]/.test(trimmed) || trimmed.includes("..") || /[\u0000-\u001f\u007f]/.test(trimmed)) {
		return { ok: false, error: "Workspace name must not contain /, \\, .. or control characters." };
	}
	return { ok: true, name: trimmed };
}

/** Ids a slug may never take, even when absent from `existingIds`: the
 *  default workspace's own id and the archive directory's name. */
const RESERVED_WORKSPACE_IDS = new Set<string>([DEFAULT_WORKSPACE_ID, ARCHIVED_DIR_NAME]);

/** Directory-safe workspace id for a display name: NFKD-folded, lowercased
 *  `a-z0-9-`, at most 32 chars, with `-2`/`-3`/… suffixes on collision
 *  (including the reserved ids above). A name with no foldable characters
 *  at all (e.g. emoji-only) falls back to "workspace". */
export function slugifyWorkspaceName(name: string, existingIds: Iterable<string>): string {
	const taken = new Set<string>(RESERVED_WORKSPACE_IDS);
	for (const id of existingIds) taken.add(String(id).toLowerCase());
	let slug = typeof name === "string"
		? name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
			.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "")
		: "";
	if (!slug) slug = "workspace";
	let candidate = slug;
	for (let n = 2; taken.has(candidate); n++) {
		const suffix = `-${n}`;
		candidate = `${slug.slice(0, 32 - suffix.length).replace(/-+$/, "")}${suffix}`;
	}
	return candidate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The settings copy a NEW workspace (copy-settings / clone) may start from:
 * the source record minus everything that would silently carry trust or
 * credentials across the boundary.
 *
 *  - `agent.fileAccess` folder grants are stripped (folders: []) — a new
 *    workspace never inherits folder trust; the user re-grants explicitly.
 *    The restricted on/off choice survives (a malformed policy fails closed
 *    to restricted, mirroring core/settings.ts); absent stays absent.
 *  - The custom-provider credential binding is stripped
 *    (`customProvider.credentialBindingId` + `authMode`) — the cloned
 *    endpoint config (base URL, models) is non-secret and kept, but it
 *    matches no credential until the user re-connects it in the new
 *    workspace (customBindingMatches requires both fields).
 *  - Auth-store binding keys are deleted if a caller ever hands this an
 *    auth record by mistake: they are never valid settings keys.
 *
 * The input is not mutated. Everything else rides along verbatim (the
 * settings sanitizer still runs on read/write as usual).
 */
export function sanitizeSettingsForWorkspaceCopy(raw: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = { ...raw };
	delete out["__learnharness_custom_provider_binding"];
	delete out["LH_CUSTOM_STT_AUTH"];
	if (isRecord(raw.agent)) {
		const agent: Record<string, unknown> = { ...raw.agent };
		if (Object.hasOwn(agent, "fileAccess")) {
			const parsed = parseFileAccessSettings(agent.fileAccess);
			agent.fileAccess = { restricted: parsed.ok ? parsed.settings.restricted : true, folders: [] };
		}
		out.agent = agent;
	}
	if (isRecord(raw.customProvider)) {
		const customProvider: Record<string, unknown> = { ...raw.customProvider };
		delete customProvider.credentialBindingId;
		delete customProvider.authMode;
		out.customProvider = customProvider;
	}
	return out;
}
