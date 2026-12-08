/**
 * Provider abstraction and HMR-safe registry for cloud sync backends.
 */

import { maskKey } from "../../core/auth-keys.ts";
import type {
	RemoteFileMeta,
	RemoteSyncManifest,
	SyncAuthStatus,
	SyncProviderDescriptor,
	SyncProviderId,
} from "../../core/contracts/sync.ts";
import { emit } from "../../core/events.ts";
import { deleteSyncAuth, readSyncAuth } from "../../store/auth.ts";
import { envKeysIgnored } from "../keys.ts";
import {
	createGoogleDriveProvider,
	ENV_GOOGLE_DRIVE_CLIENT_ID,
	ENV_GOOGLE_DRIVE_CLIENT_SECRET,
} from "./google-drive-provider.ts";

/**
 * What this device's sync state says about the remote root it last synced to.
 * Lets a provider adopt a renamed-away root folder only when it belongs to this device.
 */
export interface SyncRootHint {
	rootId?: string;
	manifestFileId?: string;
}

export interface SyncRemoteProvider {
	readonly id: SyncProviderId;
	getAuthStatus(): Promise<SyncAuthStatus>;
	saveClientCredentials(input: { clientId: string; clientSecret?: string }): Promise<void>;
	startOAuthLogin(
		onConnected?: () => Promise<void> | void,
	): Promise<{ authorizeUrl: string; attemptId: string }>;
	cancelOAuthLogin(attemptId?: string): Promise<void>;
	disconnect(): Promise<void>;
	ensureRoot(hint?: SyncRootHint): Promise<{ rootId: string }>;
	readManifest(): Promise<{ manifest: RemoteSyncManifest | null; manifestFileId?: string }>;
	writeManifest(manifest: RemoteSyncManifest, existingFileId?: string): Promise<string>;
	listRemoteFiles(): Promise<RemoteFileMeta[]>;
	uploadFile(
		relPath: string,
		localAbsPath: string,
		existingRemoteId?: string,
		signal?: AbortSignal,
	): Promise<{ remoteId: string; md5: string; size: number }>;
	downloadFile(remoteId: string, destAbsPath: string, signal?: AbortSignal): Promise<void>;
	deleteFile(remoteId: string, signal?: AbortSignal): Promise<void>;
}

const PROVIDER_DESCRIPTORS: readonly SyncProviderDescriptor[] = [
	{
		id: "google-drive",
		label: "Google Drive",
		description:
			"Sync LearnHarness data to a LearnHarness folder in your Google Drive using your own OAuth Desktop App credentials.",
	},
];

interface SyncProvidersGlobal {
	__lhSyncProviders?: Map<SyncProviderId, SyncRemoteProvider>;
}

function registry(): Map<SyncProviderId, SyncRemoteProvider> {
	const g = globalThis as typeof globalThis & SyncProvidersGlobal;
	return (g.__lhSyncProviders ??= new Map());
}

/** Return the singleton provider instance for `id` (pinned on `globalThis`). */
export function getSyncProvider(id: SyncProviderId): SyncRemoteProvider {
	const map = registry();
	const existing = map.get(id);
	if (existing) return existing;

	let created: SyncRemoteProvider;
	switch (id) {
		case "google-drive":
			created = createGoogleDriveProvider();
			break;
		default: {
			const exhaustive: never = id;
			throw new Error(`Unsupported sync provider: ${String(exhaustive)}`);
		}
	}
	map.set(id, created);
	return created;
}

/** Return metadata descriptors for all supported sync providers. */
export function listSyncProviderDescriptors(): SyncProviderDescriptor[] {
	return PROVIDER_DESCRIPTORS.map((d) => ({ ...d }));
}

export interface SyncCredentialMetadata {
	clientId: string | null;
	hasClientSecret: boolean;
	shadowedByEnv: boolean;
}

/**
 * Returns masked credential metadata for `id` without ever exposing
 * `clientSecret` or OAuth tokens.
 */
export function getSyncCredentialMetadata(id: SyncProviderId): SyncCredentialMetadata {
	const fileAuth = (() => {
		try {
			return readSyncAuth(id);
		} catch {
			return undefined;
		}
	})();
	const ignored = envKeysIgnored();
	const envId = !ignored ? process.env[ENV_GOOGLE_DRIVE_CLIENT_ID]?.trim() || undefined : undefined;
	const envSecret = !ignored ? process.env[ENV_GOOGLE_DRIVE_CLIENT_SECRET]?.trim() || undefined : undefined;
	const fileId = fileAuth?.clientId?.trim() || undefined;
	const fileSecret = fileAuth?.clientSecret?.trim() || undefined;
	const effectiveId = envId ?? fileId;
	const effectiveSecret = envSecret ?? fileSecret;
	return {
		clientId: effectiveId ? maskKey(effectiveId) : null,
		hasClientSecret: Boolean(effectiveSecret),
		shadowedByEnv: !ignored && Boolean(envId && envSecret) && Boolean(fileId || fileSecret),
	};
}

/** Disconnects and deletes saved OAuth config/tokens for `id` from `auth.json`. */
export async function deleteSyncCredentials(id: SyncProviderId): Promise<void> {
	const provider = getSyncProvider(id);
	await provider.disconnect();
	deleteSyncAuth(id);
	emit("sync-changed", {});
}
