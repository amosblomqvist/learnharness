/**
 * Google Drive sync provider adapter using `@googleapis/drive` OAuth2 PKCE
 * (loopback callback), `p-queue` concurrency throttling, and `p-retry`.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { auth as googleAuth, drive as googleDrive } from "@googleapis/drive";
import PQueue from "p-queue";
import pRetry, { AbortError } from "p-retry";
import { z } from "zod";
import appIdentity from "../../../electron/app-identity.json";
import type {
	RemoteFileMeta,
	RemoteSyncManifest,
	SyncAuthStatus,
} from "../../core/contracts/sync.ts";
import { emit } from "../../core/events.ts";
import { moveFileRetryingSync } from "../../store/atomic-write.ts";
import {
	readSyncAuth,
	writeSyncAuth,
	type SyncAuthRecord,
} from "../../store/auth.ts";
import type { SyncRemoteProvider, SyncRootHint } from "./provider.ts";

function envKeysIgnored(): boolean {
	return process.env.LH_IGNORE_ENV_KEYS === "1";
}

const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
// Named after the fork's data folder so it never syncs into the original app's Drive folder.
const ROOT_FOLDER_NAME = appIdentity.dataFolder;
// Root folder name used by 0.8.0/0.8.1, adopted only when it belongs to this device's sync state.
const LEGACY_ROOT_FOLDER_NAME = appIdentity.legacyDataFolder;
const MANIFEST_FILE_NAME = ".learnharness-sync-manifest.json";
const DEFAULT_OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
const DRIVE_QUEUE_CONCURRENCY = 3;

export const ENV_GOOGLE_DRIVE_CLIENT_ID = "LH_GOOGLE_DRIVE_CLIENT_ID";
export const ENV_GOOGLE_DRIVE_CLIENT_SECRET = "LH_GOOGLE_DRIVE_CLIENT_SECRET";

const RemoteSyncManifestSchema = z.object({
	version: z.literal(1),
	deviceId: z.string().min(1),
	revision: z.number().int().nonnegative(),
	updatedAt: z.string().min(1),
	files: z.record(
		z.string(),
		z.object({
			remoteId: z.string().min(1),
			md5: z.string(),
			size: z.number().nonnegative(),
			mtimeMs: z.number().nonnegative(),
		}),
	),
});

export interface OAuthTokensLike {
	access_token?: string | null;
	refresh_token?: string | null;
	expiry_date?: number | null;
	token_type?: string | null;
	scope?: string | null;
}

export interface OAuth2ClientLike {
	generateCodeVerifierAsync(): Promise<{ codeVerifier: string; codeChallenge: string }>;
	generateAuthUrl(opts: {
		access_type?: string;
		prompt?: string;
		scope?: string[] | string;
		state?: string;
		code_challenge?: string;
		code_challenge_method?: "S256";
	}): string;
	getToken(options: { code: string; codeVerifier?: string }): Promise<{ tokens: OAuthTokensLike }>;
	setCredentials(tokens: OAuthTokensLike): void;
	on(event: "tokens", listener: (tokens: OAuthTokensLike) => void): unknown;
}

export interface DriveFileItemLike {
	id?: string | null;
	name?: string | null;
	mimeType?: string | null;
	md5Checksum?: string | null;
	size?: string | number | null;
	modifiedTime?: string | null;
}

export interface DriveClientLike {
	about: {
		get(params: { fields: string }): Promise<{
			data: { user?: { emailAddress?: string | null; displayName?: string | null } | null };
		}>;
	};
	files: {
		list(params: {
			q?: string;
			fields?: string;
			spaces?: string;
			pageSize?: number;
			pageToken?: string;
		}): Promise<{
			data: { nextPageToken?: string | null; files?: DriveFileItemLike[] };
		}>;
		create(
			params: {
				requestBody?: { name?: string; mimeType?: string; parents?: string[] };
				media?: { mimeType?: string; body?: unknown };
				fields?: string;
			},
			options?: { signal?: AbortSignal },
		): Promise<{ data: DriveFileItemLike }>;
		update(
			params: {
				fileId: string;
				requestBody?: { name?: string };
				media?: { mimeType?: string; body?: unknown };
				fields?: string;
			},
			options?: { signal?: AbortSignal },
		): Promise<{ data: DriveFileItemLike }>;
		get(
			params: { fileId: string; alt?: string },
			options?: { responseType?: string; signal?: AbortSignal },
		): Promise<{ data: unknown }>;
		delete(
			params: { fileId: string },
			options?: { signal?: AbortSignal },
		): Promise<unknown>;
	};
}

export interface GoogleDriveProviderDeps {
	oauthFactory?: (clientId: string, clientSecret: string, redirectUri: string) => OAuth2ClientLike;
	driveFactory?: (oauthClient: OAuth2ClientLike) => DriveClientLike;
	oauthTimeoutMs?: number;
	retries?: number;
	retryMinTimeoutMs?: number;
	retryMaxTimeoutMs?: number;
}

interface ActiveOAuthAttempt {
	attemptId: string;
	server: http.Server;
	timeout: ReturnType<typeof setTimeout>;
	close(): Promise<void>;
}

function defaultOAuthFactory(
	clientId: string,
	clientSecret: string,
	redirectUri: string,
): OAuth2ClientLike {
	return new googleAuth.OAuth2(clientId, clientSecret, redirectUri) as unknown as OAuth2ClientLike;
}

function defaultDriveFactory(oauthClient: OAuth2ClientLike): DriveClientLike {
	return googleDrive({
		version: "v3",
		auth: oauthClient as unknown as Parameters<typeof googleDrive>[0]["auth"],
	}) as unknown as DriveClientLike;
}

function normalizeTokens(tokens: OAuthTokensLike): NonNullable<SyncAuthRecord["tokens"]> {
	return {
		...(typeof tokens.access_token === "string" ? { access_token: tokens.access_token } : {}),
		...(typeof tokens.refresh_token === "string" ? { refresh_token: tokens.refresh_token } : {}),
		...(typeof tokens.expiry_date === "number" ? { expiry_date: tokens.expiry_date } : {}),
		...(typeof tokens.token_type === "string" ? { token_type: tokens.token_type } : {}),
		...(typeof tokens.scope === "string" ? { scope: tokens.scope } : {}),
	};
}

function escapeDriveQuery(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function extractHttpStatus(error: unknown): number | undefined {
	if (!error || typeof error !== "object") return undefined;
	const err = error as {
		status?: unknown;
		code?: unknown;
		response?: { status?: unknown };
	};
	if (typeof err.status === "number") return err.status;
	if (typeof err.response?.status === "number") return err.response.status;
	if (typeof err.code === "number") return err.code;
	return undefined;
}

function isInvalidGrantError(error: unknown): boolean {
	if (!error || typeof error !== "object") {
		return typeof error === "string" && error.includes("invalid_grant");
	}
	const err = error as {
		message?: unknown;
		code?: unknown;
		response?: { data?: { error?: unknown } };
		cause?: unknown;
	};
	if (err.code === "invalid_grant") return true;
	if (err.response?.data?.error === "invalid_grant") return true;
	if (typeof err.message === "string" && err.message.includes("invalid_grant")) return true;
	if (err.cause) return isInvalidGrantError(err.cause);
	return false;
}

function isAbortLike(error: unknown): boolean {
	if (error instanceof AbortError) return true;
	if (error instanceof Error && error.name === "AbortError") return true;
	if (error && typeof error === "object" && (error as { code?: unknown }).code === "ABORT_ERR") {
		return true;
	}
	return false;
}

function timingSafeStringEqual(a: string, b: string): boolean {
	const bufA = Buffer.from(a, "utf8");
	const bufB = Buffer.from(b, "utf8");
	if (bufA.length !== bufB.length) return false;
	return timingSafeEqual(bufA, bufB);
}

function renderOAuthHtml(title: string, message: string, isError = false): string {
	const safeTitle = title.replace(/[<>&"]/g, "");
	const safeMsg = message.replace(/[<>&"]/g, "");
	const accent = isError ? "#b91c1c" : "#15803d";
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${safeTitle}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 3rem auto; max-width: 28rem; padding: 0 1rem; color: #111827; }
  .card { border: 1px solid #e5e7eb; border-radius: 0.75rem; padding: 1.5rem; }
  h1 { font-size: 1.125rem; margin: 0 0 0.5rem; color: ${accent}; }
  p { margin: 0; font-size: 0.9375rem; line-height: 1.5; color: #4b5563; }
</style>
</head>
<body>
  <div class="card">
    <h1>${safeTitle}</h1>
    <p>${safeMsg}</p>
  </div>
</body>
</html>`;
}

async function computeFileMd5AndSize(filePath: string): Promise<{ md5: string; size: number }> {
	const stat = await fs.promises.stat(/* turbopackIgnore: true */ filePath);
	const hash = createHash("md5");
	await new Promise<void>((resolve, reject) => {
		const stream = fs.createReadStream(/* turbopackIgnore: true */ filePath);
		stream.on("data", (chunk) => hash.update(chunk));
		stream.on("end", () => resolve());
		stream.on("error", reject);
	});
	return { md5: hash.digest("hex"), size: stat.size };
}

function isReadableStream(value: unknown): value is Readable {
	return (
		value instanceof Readable ||
		(Boolean(value) && typeof value === "object" && typeof (value as { pipe?: unknown }).pipe === "function")
	);
}

async function readStreamToString(stream: Readable): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString("utf8");
}

export function createGoogleDriveProvider(deps: GoogleDriveProviderDeps = {}): SyncRemoteProvider {
	const oauthFactory = deps.oauthFactory ?? defaultOAuthFactory;
	const driveFactory = deps.driveFactory ?? defaultDriveFactory;
	const oauthTimeoutMs = deps.oauthTimeoutMs ?? DEFAULT_OAUTH_TIMEOUT_MS;
	const retries = deps.retries ?? 4;
	const retryMinTimeoutMs = deps.retryMinTimeoutMs ?? 500;
	const retryMaxTimeoutMs = deps.retryMaxTimeoutMs ?? 8000;

	const queue = new PQueue({ concurrency: DRIVE_QUEUE_CONCURRENCY });
	let activeAttempt: ActiveOAuthAttempt | null = null;
	let lastAuthError: string | undefined;
	let rootIdPromise: Promise<string> | null = null;
	const folderCache = new Map<string, Promise<string>>();

	function resetCaches(): void {
		rootIdPromise = null;
		folderCache.clear();
	}

	function resolveCredentials(): {
		clientId?: string;
		clientSecret?: string;
		credentialSource: "env" | "file" | "none";
		shadowedByEnv: boolean;
		envIgnored: boolean;
		fileAuth?: SyncAuthRecord;
		storageError?: string;
	} {
		const envIgnored = envKeysIgnored();
		const envClientId = !envIgnored ? process.env[ENV_GOOGLE_DRIVE_CLIENT_ID]?.trim() || undefined : undefined;
		const envClientSecret = !envIgnored ? process.env[ENV_GOOGLE_DRIVE_CLIENT_SECRET]?.trim() || undefined : undefined;

		let fileAuth: SyncAuthRecord | undefined;
		let storageError: string | undefined;
		try {
			fileAuth = readSyncAuth("google-drive");
		} catch (err) {
			storageError = err instanceof Error ? err.message : "Sync authorization storage unavailable";
		}

		const fileClientId = fileAuth?.clientId?.trim() || undefined;
		const fileClientSecret = fileAuth?.clientSecret?.trim() || undefined;
		const clientId = envClientId ?? fileClientId;
		const clientSecret = envClientSecret ?? fileClientSecret;
		const hasEnv = Boolean(envClientId || envClientSecret);
		const credentialSource: "env" | "file" | "none" = hasEnv
			? "env"
			: fileClientId || fileClientSecret
				? "file"
				: "none";

		return {
			clientId,
			clientSecret,
			credentialSource,
			shadowedByEnv: !envIgnored && hasEnv,
			envIgnored,
			fileAuth,
			storageError,
		};
	}

	function attachTokenListener(oauthClient: OAuth2ClientLike): void {
		oauthClient.on("tokens", (tokens) => {
			try {
				const existing = readSyncAuth("google-drive") ?? {};
				const incoming = normalizeTokens(tokens);
				const mergedTokens: NonNullable<SyncAuthRecord["tokens"]> = {
					...existing.tokens,
					...incoming,
					refresh_token: incoming.refresh_token ?? existing.tokens?.refresh_token,
				};
				writeSyncAuth("google-drive", {
					...existing,
					tokens: mergedTokens,
				});
			} catch (err) {
				console.error("[sync/google-drive] failed to persist refreshed OAuth tokens:", err);
			}
		});
	}

	function handleInvalidGrant(): void {
		try {
			const existing = readSyncAuth("google-drive") ?? {};
			writeSyncAuth("google-drive", {
				...(existing.clientId ? { clientId: existing.clientId } : {}),
				...(existing.clientSecret ? { clientSecret: existing.clientSecret } : {}),
			});
		} catch (err) {
			console.error("[sync/google-drive] failed to clear revoked tokens:", err);
		}
		lastAuthError = "Google Drive authorization expired or was revoked (invalid_grant). Please reconnect.";
		resetCaches();
		emit("sync-changed", {});
	}

	function getAuthenticatedDriveClient(): DriveClientLike {
		const creds = resolveCredentials();
		if (creds.storageError) {
			throw new Error(creds.storageError);
		}
		if (!creds.clientId || !creds.clientSecret) {
			throw new Error("Google Drive OAuth client credentials are not configured.");
		}
		const tokens = creds.fileAuth?.tokens;
		if (!tokens?.refresh_token && !tokens?.access_token) {
			throw new Error("Google Drive is not connected.");
		}
		const oauthClient = oauthFactory(creds.clientId, creds.clientSecret, "http://127.0.0.1/callback");
		attachTokenListener(oauthClient);
		oauthClient.setCredentials(tokens);
		return driveFactory(oauthClient);
	}

	async function runDriveCall<T>(fn: (signal?: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
		const result = await queue.add(
			async ({ signal: queueSignal }) => {
				const activeSignal = signal ?? queueSignal;
				return pRetry(
					async () => {
						if (activeSignal?.aborted) {
							throw new AbortError(
								activeSignal.reason instanceof Error ? activeSignal.reason : new Error("Aborted"),
							);
						}
						return fn(activeSignal);
					},
					{
						retries,
						minTimeout: retryMinTimeoutMs,
						maxTimeout: retryMaxTimeoutMs,
						signal: activeSignal,
						shouldRetry: ({ error }) => {
							if (isAbortLike(error) || activeSignal?.aborted) return false;
							if (isInvalidGrantError(error)) {
								handleInvalidGrant();
								return false;
							}
							const status = extractHttpStatus(error);
							if (status === 400 || status === 401 || status === 403 || status === 404) {
								return false;
							}
							if (status === 429 || (status !== undefined && status >= 500 && status < 600)) {
								return true;
							}
							return status === undefined;
						},
					},
				);
			},
			signal ? { signal } : undefined,
		);
		return result as T;
	}

	async function listRootFolderIds(name: string): Promise<string[]> {
		const driveClient = getAuthenticatedDriveClient();
		const listRes = await runDriveCall(() =>
			driveClient.files.list({
				q: `mimeType = '${DRIVE_FOLDER_MIME}' and 'root' in parents and name = '${escapeDriveQuery(name)}' and trashed = false`,
				fields: "files(id, name)",
				spaces: "drive",
				pageSize: 10,
			}),
		);
		return (listRes.data.files ?? []).flatMap((f) =>
			typeof f.id === "string" && f.id.length > 0 ? [f.id] : [],
		);
	}

	async function folderHoldsManifest(folderId: string, manifestFileId: string): Promise<boolean> {
		const driveClient = getAuthenticatedDriveClient();
		const listRes = await runDriveCall(() =>
			driveClient.files.list({
				q: `name = '${MANIFEST_FILE_NAME}' and '${escapeDriveQuery(folderId)}' in parents and trashed = false`,
				fields: "files(id, name)",
				spaces: "drive",
				pageSize: 10,
			}),
		);
		return (listRes.data.files ?? []).some((f) => f.id === manifestFileId);
	}

	/** Renames the legacy root folder this device synced to, if there is one. */
	async function adoptLegacyRoot(hint: SyncRootHint | undefined): Promise<string | undefined> {
		if (!hint?.rootId && !hint?.manifestFileId) return undefined;
		if (LEGACY_ROOT_FOLDER_NAME === ROOT_FOLDER_NAME) return undefined;
		const legacyIds = await listRootFolderIds(LEGACY_ROOT_FOLDER_NAME);
		let ownedId = legacyIds.find((id) => id === hint.rootId);
		if (!ownedId && hint.manifestFileId) {
			for (const id of legacyIds) {
				if (await folderHoldsManifest(id, hint.manifestFileId)) {
					ownedId = id;
					break;
				}
			}
		}
		if (!ownedId) return undefined;
		const driveClient = getAuthenticatedDriveClient();
		const legacyId = ownedId;
		await runDriveCall(() =>
			driveClient.files.update({
				fileId: legacyId,
				requestBody: { name: ROOT_FOLDER_NAME },
				fields: "id",
			}),
		);
		return legacyId;
	}

	async function ensureRootInternal(hint?: SyncRootHint): Promise<string> {
		if (!rootIdPromise) {
			rootIdPromise = (async () => {
				const driveClient = getAuthenticatedDriveClient();
				const existingId = (await listRootFolderIds(ROOT_FOLDER_NAME))[0];
				if (existingId) return existingId;

				const adoptedId = await adoptLegacyRoot(hint);
				if (adoptedId) return adoptedId;

				const created = await runDriveCall(() =>
					driveClient.files.create({
						requestBody: {
							name: ROOT_FOLDER_NAME,
							mimeType: DRIVE_FOLDER_MIME,
							parents: ["root"],
						},
						fields: "id",
					}),
				);
				if (!created.data.id) {
					throw new Error("Google Drive did not return a root folder ID.");
				}
				return created.data.id;
			})().catch((err) => {
				rootIdPromise = null;
				throw err;
			});
		}
		return rootIdPromise;
	}

	async function ensureFolderSegment(parentId: string, segmentName: string): Promise<string> {
		const driveClient = getAuthenticatedDriveClient();
		const q = `mimeType = '${DRIVE_FOLDER_MIME}' and '${escapeDriveQuery(parentId)}' in parents and name = '${escapeDriveQuery(segmentName)}' and trashed = false`;
		const listRes = await runDriveCall(() =>
			driveClient.files.list({
				q,
				fields: "files(id, name)",
				spaces: "drive",
				pageSize: 10,
			}),
		);
		const existingId = listRes.data.files?.find((f) => typeof f.id === "string" && f.id.length > 0)?.id;
		if (existingId) return existingId;

		const created = await runDriveCall(() =>
			driveClient.files.create({
				requestBody: {
					name: segmentName,
					mimeType: DRIVE_FOLDER_MIME,
					parents: [parentId],
				},
				fields: "id",
			}),
		);
		if (!created.data.id) {
			throw new Error(`Google Drive did not return a folder ID for '${segmentName}'.`);
		}
		return created.data.id;
	}

	async function ensureFolderPath(dirRelPath: string): Promise<string> {
		const rootId = await ensureRootInternal();
		if (!dirRelPath || dirRelPath === ".") return rootId;

		const segments = dirRelPath.split("/").filter(Boolean);
		let parentId = rootId;
		let prefix = "";

		for (const segment of segments) {
			prefix = prefix ? `${prefix}/${segment}` : segment;
			let pending = folderCache.get(prefix);
			if (!pending) {
				const currentParentId = parentId;
				const currentKey = prefix;
				pending = ensureFolderSegment(currentParentId, segment).catch((err) => {
					folderCache.delete(currentKey);
					throw err;
				});
				folderCache.set(currentKey, pending);
			}
			parentId = await pending;
		}
		return parentId;
	}

	return {
		id: "google-drive",

		async getAuthStatus(): Promise<SyncAuthStatus> {
			const creds = resolveCredentials();
			const configured = Boolean(creds.clientId && creds.clientSecret);
			const connected = Boolean(
				configured && (creds.fileAuth?.tokens?.refresh_token || creds.fileAuth?.tokens?.access_token),
			);
			const error = creds.storageError ?? lastAuthError;
			return {
				provider: "google-drive",
				configured,
				connected,
				credentialSource: creds.credentialSource,
				...(creds.shadowedByEnv ? { shadowedByEnv: true } : {}),
				...(creds.fileAuth?.accountEmail ? { accountEmail: creds.fileAuth.accountEmail } : {}),
				...(creds.fileAuth?.accountName ? { accountName: creds.fileAuth.accountName } : {}),
				...(creds.envIgnored ? { envKeysIgnored: true } : {}),
				...(error ? { error } : {}),
			};
		},

		async saveClientCredentials(input: { clientId: string; clientSecret?: string }): Promise<void> {
			const clientId = input.clientId.trim();
			if (!clientId) {
				throw new Error("Google Drive Client ID is required.");
			}
			const existing = readSyncAuth("google-drive") ?? {};
			const clientSecret =
				input.clientSecret !== undefined ? input.clientSecret.trim() : existing.clientSecret;

			writeSyncAuth("google-drive", {
				...existing,
				clientId,
				...(clientSecret ? { clientSecret } : {}),
			});
			lastAuthError = undefined;
			emit("sync-changed", {});
		},

		async startOAuthLogin(
			onConnected?: () => Promise<void> | void,
		): Promise<{ authorizeUrl: string; attemptId: string }> {
			const creds = resolveCredentials();
			if (creds.storageError) {
				throw new Error(creds.storageError);
			}
			if (!creds.clientId || !creds.clientSecret) {
				throw new Error("Configure Google Drive Client ID and Client Secret before connecting.");
			}

			if (activeAttempt) {
				await activeAttempt.close();
				activeAttempt = null;
			}

			const attemptId = randomUUID();
			const expectedState = randomBytes(24).toString("base64url");
			let codeVerifier = "";
			let oauthClient: OAuth2ClientLike;

			const server = http.createServer(async (req, res) => {
				const rawUrl = req.url ?? "/";
				let parsedUrl: URL;
				try {
					parsedUrl = new URL(rawUrl, "http://127.0.0.1");
				} catch {
					res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
					res.end("Bad request");
					return;
				}

				if (req.method !== "GET" || parsedUrl.pathname !== "/callback") {
					res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
					res.end("Not found");
					return;
				}

				const closeThisAttempt = async () => {
					if (activeAttempt?.attemptId === attemptId) {
						const current = activeAttempt;
						activeAttempt = null;
						await current.close();
					}
				};

				const oauthError = parsedUrl.searchParams.get("error");
				if (oauthError) {
					lastAuthError = `Google Drive OAuth error: ${oauthError}`;
					emit("sync-changed", {});
					res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
					res.end(renderOAuthHtml("Authorization Cancelled", `Google returned: ${oauthError}`, true));
					await closeThisAttempt();
					return;
				}

				const stateParam = parsedUrl.searchParams.get("state") ?? "";
				const codeParam = parsedUrl.searchParams.get("code") ?? "";
				if (!stateParam || !timingSafeStringEqual(stateParam, expectedState)) {
					res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
					res.end(
						renderOAuthHtml(
							"Invalid OAuth State",
							"The authorization state did not match. Please restart the connection from LearnHarness.",
							true,
						),
					);
					await closeThisAttempt();
					return;
				}

				if (!codeParam) {
					res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
					res.end(
						renderOAuthHtml(
							"Missing Authorization Code",
							"No authorization code was provided by Google.",
							true,
						),
					);
					await closeThisAttempt();
					return;
				}

				try {
					const { tokens } = await oauthClient.getToken({
						code: codeParam,
						codeVerifier,
					});
					oauthClient.setCredentials(tokens);

					const driveClient = driveFactory(oauthClient);
					const about = await driveClient.about.get({
						fields: "user(emailAddress,displayName)",
					});

					const existing = readSyncAuth("google-drive") ?? {};
					const incoming = normalizeTokens(tokens);
					const mergedTokens: NonNullable<SyncAuthRecord["tokens"]> = {
						...existing.tokens,
						...incoming,
						refresh_token: incoming.refresh_token ?? existing.tokens?.refresh_token,
					};

					writeSyncAuth("google-drive", {
						...existing,
						tokens: mergedTokens,
						...(about.data.user?.emailAddress ? { accountEmail: about.data.user.emailAddress } : {}),
						...(about.data.user?.displayName ? { accountName: about.data.user.displayName } : {}),
					});

					lastAuthError = undefined;
					resetCaches();
					if (onConnected) {
						await onConnected();
					}
					emit("sync-changed", {});

					res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
					res.end(
						renderOAuthHtml(
							"Connected to Google Drive",
							"LearnHarness is now linked to your Google Drive account. You can close this window.",
						),
					);
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					lastAuthError = `Google Drive connection failed: ${message}`;
					emit("sync-changed", {});
					res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
					res.end(renderOAuthHtml("Connection Failed", message, true));
				} finally {
					await closeThisAttempt();
				}
			});

			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(0, "127.0.0.1", () => {
					server.off("error", reject);
					resolve();
				});
			});

			const addr = server.address();
			if (!addr || typeof addr === "string") {
				server.close();
				throw new Error("Failed to bind local OAuth loopback server.");
			}

			const redirectUri = `http://127.0.0.1:${addr.port}/callback`;
			oauthClient = oauthFactory(creds.clientId, creds.clientSecret, redirectUri);
			attachTokenListener(oauthClient);

			const pkce = await oauthClient.generateCodeVerifierAsync();
			codeVerifier = pkce.codeVerifier;

			const authorizeUrl = oauthClient.generateAuthUrl({
				access_type: "offline",
				prompt: "consent",
				scope: [DRIVE_FILE_SCOPE],
				state: expectedState,
				code_challenge: pkce.codeChallenge,
				code_challenge_method: "S256",
			});

			let closed = false;
			const closeServer = async () => {
				if (closed) return;
				closed = true;
				clearTimeout(timeout);
				await new Promise<void>((resolve) => {
					server.close(() => resolve());
					server.closeAllConnections?.();
				});
			};

			const timeout = setTimeout(() => {
				if (activeAttempt?.attemptId === attemptId) {
					activeAttempt = null;
				}
				void closeServer();
			}, oauthTimeoutMs);
			timeout.unref();

			activeAttempt = {
				attemptId,
				server,
				timeout,
				close: closeServer,
			};

			return { authorizeUrl, attemptId };
		},

		async cancelOAuthLogin(attemptId?: string): Promise<void> {
			if (!activeAttempt) return;
			if (attemptId && activeAttempt.attemptId !== attemptId) return;
			const current = activeAttempt;
			activeAttempt = null;
			await current.close();
		},

		async disconnect(): Promise<void> {
			if (activeAttempt) {
				const current = activeAttempt;
				activeAttempt = null;
				await current.close();
			}
			const existing = readSyncAuth("google-drive");
			if (existing) {
				writeSyncAuth("google-drive", {
					...(existing.clientId ? { clientId: existing.clientId } : {}),
					...(existing.clientSecret ? { clientSecret: existing.clientSecret } : {}),
				});
			}
			lastAuthError = undefined;
			resetCaches();
			emit("sync-changed", {});
		},

		async ensureRoot(hint?: SyncRootHint): Promise<{ rootId: string }> {
			const rootId = await ensureRootInternal(hint);
			return { rootId };
		},

		async readManifest(): Promise<{ manifest: RemoteSyncManifest | null; manifestFileId?: string }> {
			const rootId = await ensureRootInternal();
			const driveClient = getAuthenticatedDriveClient();
			const q = `name = '${MANIFEST_FILE_NAME}' and '${escapeDriveQuery(rootId)}' in parents and trashed = false`;
			const listRes = await runDriveCall(() =>
				driveClient.files.list({
					q,
					fields: "files(id, name)",
					spaces: "drive",
					pageSize: 10,
				}),
			);
			const manifestFileId = listRes.data.files?.find((f) => typeof f.id === "string" && f.id.length > 0)?.id;
			if (!manifestFileId) {
				return { manifest: null };
			}

			const getRes = await runDriveCall(() =>
				driveClient.files.get({ fileId: manifestFileId, alt: "media" }, { responseType: "json" }),
			);

			let rawData: unknown = getRes.data;
			if (isReadableStream(rawData)) {
				const text = await readStreamToString(rawData);
				rawData = JSON.parse(text);
			} else if (typeof rawData === "string") {
				rawData = JSON.parse(rawData);
			} else if (Buffer.isBuffer(rawData)) {
				rawData = JSON.parse(rawData.toString("utf8"));
			}

			const parsed = RemoteSyncManifestSchema.safeParse(rawData);
			if (!parsed.success) {
				throw new Error(`Invalid remote sync manifest: ${parsed.error.message}`);
			}
			return { manifest: parsed.data, manifestFileId };
		},

		async writeManifest(manifest: RemoteSyncManifest, existingFileId?: string): Promise<string> {
			const parsed = RemoteSyncManifestSchema.parse(manifest);
			const json = JSON.stringify(parsed);
			const driveClient = getAuthenticatedDriveClient();

			if (existingFileId) {
				const updated = await runDriveCall(() =>
					driveClient.files.update({
						fileId: existingFileId,
						media: {
							mimeType: "application/json",
							body: Readable.from([json]),
						},
						fields: "id",
					}),
				);
				return updated.data.id ?? existingFileId;
			}

			const rootId = await ensureRootInternal();
			const created = await runDriveCall(() =>
				driveClient.files.create({
					requestBody: {
						name: MANIFEST_FILE_NAME,
						parents: [rootId],
					},
					media: {
						mimeType: "application/json",
						body: Readable.from([json]),
					},
					fields: "id",
				}),
			);
			if (!created.data.id) {
				throw new Error("Google Drive did not return a manifest file ID.");
			}
			return created.data.id;
		},

		async listRemoteFiles(): Promise<RemoteFileMeta[]> {
			const rootId = await ensureRootInternal();
			const driveClient = getAuthenticatedDriveClient();
			const results: RemoteFileMeta[] = [];
			const folderQueue: Array<{ folderId: string; prefix: string }> = [{ folderId: rootId, prefix: "" }];

			while (folderQueue.length > 0) {
				const current = folderQueue.shift()!;
				let pageToken: string | undefined;

				do {
					const token = pageToken;
					const res = await runDriveCall(() =>
						driveClient.files.list({
							q: `'${escapeDriveQuery(current.folderId)}' in parents and trashed = false`,
							fields: "nextPageToken, files(id, name, mimeType, md5Checksum, size, modifiedTime)",
							spaces: "drive",
							pageSize: 1000,
							...(token ? { pageToken: token } : {}),
						}),
					);

					for (const item of res.data.files ?? []) {
						if (!item.id || !item.name) continue;
						const relPath = current.prefix ? `${current.prefix}/${item.name}` : item.name;
						if (item.mimeType === DRIVE_FOLDER_MIME) {
							folderQueue.push({ folderId: item.id, prefix: relPath });
							continue;
						}
						if (current.prefix === "" && item.name === MANIFEST_FILE_NAME) {
							continue;
						}
						const parsedMtime = item.modifiedTime ? Date.parse(item.modifiedTime) : 0;
						results.push({
							remoteId: item.id,
							relPath,
							md5: item.md5Checksum ?? "",
							size: item.size !== undefined && item.size !== null ? Number(item.size) : 0,
							mtimeMs: Number.isFinite(parsedMtime) ? parsedMtime : 0,
						});
					}

					pageToken = res.data.nextPageToken ?? undefined;
				} while (pageToken);
			}

			return results;
		},

		async uploadFile(
			relPath: string,
			localAbsPath: string,
			existingRemoteId?: string,
			signal?: AbortSignal,
		): Promise<{ remoteId: string; md5: string; size: number }> {
			const { md5: localMd5, size: localSize } = await computeFileMd5AndSize(localAbsPath);
			const driveClient = getAuthenticatedDriveClient();

			if (existingRemoteId) {
				const updated = await runDriveCall(
					(activeSignal) =>
						driveClient.files.update(
							{
								fileId: existingRemoteId,
								media: {
									mimeType: "application/octet-stream",
									body: fs.createReadStream(/* turbopackIgnore: true */ localAbsPath),
								},
								fields: "id, md5Checksum, size",
							},
							activeSignal ? { signal: activeSignal } : undefined,
						),
					signal,
				);
				return {
					remoteId: updated.data.id ?? existingRemoteId,
					md5: updated.data.md5Checksum ?? localMd5,
					size:
						updated.data.size !== undefined && updated.data.size !== null
							? Number(updated.data.size)
							: localSize,
				};
			}

			const dirRel = path.posix.dirname(relPath);
			const parentId = await ensureFolderPath(dirRel === "." ? "" : dirRel);
			const fileName = path.posix.basename(relPath);

			const created = await runDriveCall(
				(activeSignal) =>
					driveClient.files.create(
						{
							requestBody: {
								name: fileName,
								parents: [parentId],
							},
							media: {
								mimeType: "application/octet-stream",
								body: fs.createReadStream(/* turbopackIgnore: true */ localAbsPath),
							},
							fields: "id, md5Checksum, size",
						},
						activeSignal ? { signal: activeSignal } : undefined,
					),
				signal,
			);
			if (!created.data.id) {
				throw new Error(`Google Drive did not return a file ID for '${relPath}'.`);
			}
			return {
				remoteId: created.data.id,
				md5: created.data.md5Checksum ?? localMd5,
				size:
					created.data.size !== undefined && created.data.size !== null
						? Number(created.data.size)
						: localSize,
			};
		},

		async downloadFile(remoteId: string, destAbsPath: string, signal?: AbortSignal): Promise<void> {
			const driveClient = getAuthenticatedDriveClient();
			const destDir = path.dirname(destAbsPath);
			await fs.promises.mkdir(/* turbopackIgnore: true */ destDir, { recursive: true });
			const tmpPath = path.join(/* turbopackIgnore: true */ destDir, `.${path.basename(destAbsPath)}.tmp-${randomUUID()}`);

			try {
				await runDriveCall(async (activeSignal) => {
					const res = await driveClient.files.get(
						{ fileId: remoteId, alt: "media" },
						{
							responseType: "stream",
							...(activeSignal ? { signal: activeSignal } : {}),
						},
					);
					const data = res.data;
					if (isReadableStream(data)) {
						if (activeSignal) {
							await pipeline(data, fs.createWriteStream(/* turbopackIgnore: true */ tmpPath), { signal: activeSignal });
						} else {
							await pipeline(data, fs.createWriteStream(/* turbopackIgnore: true */ tmpPath));
						}
					} else if (Buffer.isBuffer(data) || typeof data === "string") {
						await fs.promises.writeFile(/* turbopackIgnore: true */ tmpPath, data);
					} else {
						await fs.promises.writeFile(/* turbopackIgnore: true */ tmpPath, JSON.stringify(data));
					}
				}, signal);

				moveFileRetryingSync(tmpPath, destAbsPath);
			} catch (err) {
				await fs.promises.unlink(/* turbopackIgnore: true */ tmpPath).catch(() => {});
				throw err;
			}
		},

		async deleteFile(remoteId: string, signal?: AbortSignal): Promise<void> {
			const driveClient = getAuthenticatedDriveClient();
			await runDriveCall(
				(activeSignal) =>
					driveClient.files.delete(
						{ fileId: remoteId },
						activeSignal ? { signal: activeSignal } : undefined,
					),
				signal,
			);
		},
	};
}
