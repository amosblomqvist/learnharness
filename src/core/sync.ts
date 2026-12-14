/**
 * Pure lexical sync path allowlist, watcher filter, and diff planner.
 * Zero node:* imports — browser-safe.
 */

import type {
	LocalSyncFileMeta,
	RemoteSyncManifest,
	SyncDiffPlan,
} from "./contracts/sync.ts";

export const SYNCED_ROOT_FILES: ReadonlySet<string> = new Set([
	"settings.json",
	"chat-organization.json",
	"plugins-state.json",
]);

export const SYNCED_DATA_DIRS: ReadonlySet<string> = new Set([
	"chats",
	"graph",
	"workspaces",
	"plugin-pages",
	"study",
	"prompts",
	"styles",
	"themes",
	"plugins",
	"plugin-data",
	"core-plugin-data",
]);

function isExcludedBasename(basename: string): boolean {
	if (basename === ".DS_Store" || basename === "Thumbs.db") return true;
	if (basename.endsWith(".tmp")) return true;
	if (basename.includes(".tmp-")) return true;
	if (basename.startsWith(".") && basename.includes(".tmp")) return true;
	return false;
}

/**
 * Pure lexical allowlist for files under `PATHS.data` eligible for cloud sync.
 * Rejects backslashes, absolute paths, traversal (`..`), empty segments,
 * and temp/OS metadata basenames.
 */
export function isSyncedDataRelPath(relPath: string): boolean {
	if (!relPath || relPath.includes("\\")) return false;
	if (relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) return false;

	const segments = relPath.split("/");
	for (const seg of segments) {
		if (!seg || seg === "." || seg === "..") return false;
	}

	const first = segments[0];
	const basename = segments[segments.length - 1];
	if (!first || !basename || isExcludedBasename(basename)) return false;

	if (segments.length === 1) {
		return SYNCED_ROOT_FILES.has(first);
	}

	return SYNCED_DATA_DIRS.has(first);
}

function stripTrailingSeparators(p: string): string {
	let end = p.length;
	while (end > 1 && (p[end - 1] === "/" || p[end - 1] === "\\")) {
		end--;
	}
	return p.slice(0, end);
}

/**
 * Lexical watcher filter for chokidar: returns true for `dataRoot` itself,
 * allowed top-level directory prefixes (`chats`, `graph`, etc.), and paths
 * passing `isSyncedDataRelPath`.
 */
export function isSyncedWatchPath(absPath: string, dataRoot: string): boolean {
	const root = stripTrailingSeparators(dataRoot);
	const target = stripTrailingSeparators(absPath);
	if (!root || !target) return false;
	if (target === root) return true;

	const prefixSlash = root.endsWith("/") || root.endsWith("\\") ? root : `${root}/`;
	const prefixBackslash = root.endsWith("/") || root.endsWith("\\") ? root : `${root}\\`;

	let rawRel: string;
	if (target.startsWith(prefixSlash)) {
		rawRel = target.slice(prefixSlash.length);
	} else if (target.startsWith(prefixBackslash)) {
		rawRel = target.slice(prefixBackslash.length);
	} else {
		return false;
	}

	// On Windows, normalize native path separators between dataRoot and target to `/`,
	// while still rejecting stray backslashes if any remain on POSIX.
	const relPath = prefixBackslash === `${root}\\` && absPath.includes("\\")
		? rawRel.replace(/\\/g, "/")
		: rawRel;

	if (!relPath) return true;
	if (SYNCED_DATA_DIRS.has(relPath)) return true;
	return isSyncedDataRelPath(relPath);
}

export interface LocalSyncBaseline {
	lastKnownRemoteRevision?: number;
	files: Record<string, { md5: string; size: number; mtimeMs: number; remoteId: string }>;
}

export interface ComputeSyncDiffOptions {
	direction?: "auto" | "push" | "pull";
}

/**
 * Pure sync diff planner producing `{ toUpload, toUpdate, toDeleteRemote, toDownload, toDeleteLocal }`.
 * When `direction === "auto"` (default) and `remoteManifest.revision === localBaseline.lastKnownRemoteRevision`,
 * remote-to-local diffs (`toDownload`, `toDeleteLocal`) are suppressed.
 */
export function computeSyncDiff(
	localFiles: Record<string, LocalSyncFileMeta>,
	remoteManifest: RemoteSyncManifest | null,
	localBaseline: LocalSyncBaseline,
	options?: ComputeSyncDiffOptions,
): SyncDiffPlan {
	const direction = options?.direction ?? "auto";
	const suppressRemoteToLocal =
		direction === "auto" &&
		remoteManifest !== null &&
		localBaseline.lastKnownRemoteRevision !== undefined &&
		remoteManifest.revision === localBaseline.lastKnownRemoteRevision;

	const toUpload: string[] = [];
	const toUpdate: string[] = [];
	const toDeleteRemote: string[] = [];
	const toDownload: string[] = [];
	const toDeleteLocal: string[] = [];

	const allPaths = new Set<string>([
		...Object.keys(localFiles),
		...Object.keys(remoteManifest?.files ?? {}),
		...Object.keys(localBaseline.files),
	]);

	for (const relPath of allPaths) {
		if (!isSyncedDataRelPath(relPath)) continue;

		const local = localFiles[relPath];
		const remote = remoteManifest?.files[relPath];
		const base = localBaseline.files[relPath];

		if (local && !remote) {
			if (base) {
				if (!suppressRemoteToLocal && local.md5 === base.md5) {
					toDeleteLocal.push(relPath);
				} else if (local.md5 !== base.md5 || suppressRemoteToLocal) {
					toUpload.push(relPath);
				}
			} else {
				toUpload.push(relPath);
			}
			continue;
		}

		if (!local && remote) {
			if (base) {
				if (remote.md5 === base.md5) {
					toDeleteRemote.push(relPath);
				} else if (!suppressRemoteToLocal) {
					toDownload.push(relPath);
				}
			} else if (!suppressRemoteToLocal) {
				toDownload.push(relPath);
			}
			continue;
		}

		if (local && remote) {
			if (local.md5 === remote.md5) continue;

			if (base) {
				const localChanged = local.md5 !== base.md5;
				const remoteChanged = remote.md5 !== base.md5;
				if (localChanged && !remoteChanged) {
					toUpdate.push(relPath);
				} else if (!localChanged && remoteChanged) {
					if (!suppressRemoteToLocal) {
						toDownload.push(relPath);
					}
				} else if (suppressRemoteToLocal) {
					toUpdate.push(relPath);
				} else if (remote.mtimeMs >= local.mtimeMs) {
					toDownload.push(relPath);
				} else {
					toUpdate.push(relPath);
				}
			} else if (suppressRemoteToLocal) {
				toUpdate.push(relPath);
			} else if (remote.mtimeMs >= local.mtimeMs) {
				toDownload.push(relPath);
			} else {
				toUpdate.push(relPath);
			}
		}
	}

	toUpload.sort();
	toUpdate.sort();
	toDeleteRemote.sort();
	toDownload.sort();
	toDeleteLocal.sort();

	return {
		toUpload,
		toUpdate,
		toDeleteRemote,
		toDownload,
		toDeleteLocal,
	};
}
