/**
 * Cloud sync contracts: provider descriptors, auth status, status snapshots,
 * remote manifest, and diff plan shapes. Pure, browser-safe.
 */

export type SyncProviderId = "google-drive";

export interface SyncProviderDescriptor {
	id: SyncProviderId;
	label: string;
	description?: string;
}

export interface SyncAuthStatus {
	provider: SyncProviderId;
	configured: boolean;
	connected: boolean;
	credentialSource: "env" | "file" | "none";
	shadowedByEnv?: boolean;
	accountEmail?: string;
	accountName?: string;
	envKeysIgnored?: boolean;
	error?: string;
}

export type SyncResolutionChoice = "use_local" | "use_remote";

export interface SyncStatusSnapshot {
	enabled: boolean;
	autoSync: boolean;
	provider: SyncProviderId;
	auth: SyncAuthStatus;
	phase: "idle" | "syncing" | "restoring" | "needs_resolution" | "error";
	lastSyncedAt?: string;
	lastKnownRemoteRevision?: number;
	remoteRevision?: number;
	pendingChanges?: number;
	restartRequired?: boolean;
	pendingPluginApprovals?: Array<{ id: string; revision: string }>;
	lastError?: string;
}

export interface RemoteSyncFileEntry {
	remoteId: string;
	md5: string;
	size: number;
	mtimeMs: number;
}

export interface RemoteSyncManifest {
	version: 1;
	deviceId: string;
	revision: number;
	updatedAt: string;
	files: Record<string, RemoteSyncFileEntry>;
}

export interface RemoteFileMeta {
	remoteId: string;
	relPath: string;
	md5: string;
	size: number;
	mtimeMs: number;
}

export interface LocalSyncFileMeta {
	relPath?: string;
	md5: string;
	size: number;
	mtimeMs: number;
}

export interface SyncDiffPlan {
	toUpload: string[];
	toUpdate: string[];
	toDeleteRemote: string[];
	toDownload: string[];
	toDeleteLocal: string[];
}
