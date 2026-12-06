import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, beforeEach, describe, it } from "node:test";
import type {
	DriveClientLike,
	DriveFileItemLike,
	OAuth2ClientLike,
	OAuthTokensLike,
} from "../src/server/sync/google-drive-provider.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-google-provider-"));
const originalEnv = process.env;
const authFile = path.join(scratch, "auth.json");

process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: scratch,
	LH_DATA_DIR: scratch,
	LH_AUTH_FILE: authFile,
	LH_IGNORE_ENV_KEYS: "1",
};

const { subscribe } = await import("../src/core/events.ts");
const { readSyncAuth, writeSyncAuth } = await import("../src/store/auth.ts");
const { getSyncProvider, listSyncProviderDescriptors } = await import("../src/server/sync/provider.ts");
const {
	createGoogleDriveProvider,
	ENV_GOOGLE_DRIVE_CLIENT_ID,
	ENV_GOOGLE_DRIVE_CLIENT_SECRET,
} = await import("../src/server/sync/google-drive-provider.ts");

class MockOAuth2Client extends EventEmitter implements OAuth2ClientLike {
	public credentials: OAuthTokensLike = {};
	public getTokenCalls: Array<{ code: string; codeVerifier?: string }> = [];
	public authUrlOpts: Record<string, unknown> | undefined;

	constructor(
		public readonly clientId: string,
		public readonly clientSecret: string,
		public readonly redirectUri: string,
	) {
		super();
	}

	async generateCodeVerifierAsync() {
		return { codeVerifier: "verifier-123", codeChallenge: "challenge-abc" };
	}

	generateAuthUrl(opts: Record<string, unknown>): string {
		this.authUrlOpts = opts;
		const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
		url.searchParams.set("redirect_uri", this.redirectUri);
		if (typeof opts.state === "string") url.searchParams.set("state", opts.state);
		if (typeof opts.code_challenge === "string") url.searchParams.set("code_challenge", opts.code_challenge);
		if (typeof opts.code_challenge_method === "string") {
			url.searchParams.set("code_challenge_method", opts.code_challenge_method);
		}
		return url.toString();
	}

	async getToken(options: { code: string; codeVerifier?: string }) {
		this.getTokenCalls.push(options);
		return {
			tokens: {
				access_token: "access-token-1",
				refresh_token: "refresh-token-1",
				expiry_date: 1_900_000_000_000,
				token_type: "Bearer",
				scope: "https://www.googleapis.com/auth/drive.file",
			},
		};
	}

	setCredentials(tokens: OAuthTokensLike) {
		this.credentials = tokens;
	}
}

beforeEach(() => {
	fs.writeFileSync(authFile, "{}\n", { mode: 0o600 });
	delete process.env[ENV_GOOGLE_DRIVE_CLIENT_ID];
	delete process.env[ENV_GOOGLE_DRIVE_CLIENT_SECRET];
	process.env.LH_IGNORE_ENV_KEYS = "1";
});

after(() => {
	process.env = originalEnv;
	fs.rmSync(scratch, { recursive: true, force: true });
});

describe("sync provider registry", () => {
	it("registers google-drive descriptor and pins singleton on globalThis", () => {
		const descriptors = listSyncProviderDescriptors();
		assert.equal(descriptors.length, 1);
		assert.equal(descriptors[0]?.id, "google-drive");

		const a = getSyncProvider("google-drive");
		const b = getSyncProvider("google-drive");
		assert.equal(a, b);
		assert.equal(
			(globalThis as { __lhSyncProviders?: Map<string, unknown> }).__lhSyncProviders?.get("google-drive"),
			a,
		);
	});
});

describe("GoogleDriveProvider env precedence", () => {
	it("overrides auth.json credentials when env is set and LH_IGNORE_ENV_KEYS is unset", async () => {
		const provider = createGoogleDriveProvider();
		await provider.saveClientCredentials({ clientId: "file-id", clientSecret: "file-secret" });

		let status = await provider.getAuthStatus();
		assert.equal(status.configured, true);
		assert.equal(status.credentialSource, "file");
		assert.equal(status.shadowedByEnv, undefined);
		assert.equal(status.envKeysIgnored, true);

		delete process.env.LH_IGNORE_ENV_KEYS;
		process.env[ENV_GOOGLE_DRIVE_CLIENT_ID] = "env-id";
		process.env[ENV_GOOGLE_DRIVE_CLIENT_SECRET] = "env-secret";

		status = await provider.getAuthStatus();
		assert.equal(status.configured, true);
		assert.equal(status.credentialSource, "env");
		assert.equal(status.shadowedByEnv, true);
		assert.equal(status.envKeysIgnored, undefined);

		process.env.LH_IGNORE_ENV_KEYS = "1";
		status = await provider.getAuthStatus();
		assert.equal(status.credentialSource, "file");
		assert.equal(status.shadowedByEnv, undefined);
		assert.equal(status.envKeysIgnored, true);
	});
});

describe("GoogleDriveProvider OAuth2 PKCE loopback", () => {
	it("completes login with valid state, persists tokens, invokes onConnected, and emits sync-changed", async () => {
		let createdOAuth: MockOAuth2Client | undefined;
		const mockDrive: DriveClientLike = {
			about: {
				async get() {
					return {
						data: {
							user: { emailAddress: "learner@example.com", displayName: "Learner" },
						},
					};
				},
			},
			files: {
				async list() {
					return { data: { files: [] } };
				},
				async create() {
					return { data: { id: "id-1" } };
				},
				async update() {
					return { data: { id: "id-1" } };
				},
				async get() {
					return { data: {} };
				},
				async delete() {
					return {};
				},
			},
		};

		const provider = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => {
				createdOAuth = new MockOAuth2Client(cid, csec, redir);
				return createdOAuth;
			},
			driveFactory: () => mockDrive,
		});

		await provider.saveClientCredentials({ clientId: "cid-1", clientSecret: "csec-1" });

		let onConnectedCalled = 0;
		let syncChangedCount = 0;
		const unsub = subscribe((ev) => {
			if (ev.type === "sync-changed") syncChangedCount++;
		});

		try {
			const { authorizeUrl, attemptId } = await provider.startOAuthLogin(async () => {
				onConnectedCalled++;
			});
			assert.ok(attemptId.length > 0);
			assert.equal(createdOAuth?.authUrlOpts?.code_challenge_method, "S256");
			assert.equal(createdOAuth?.authUrlOpts?.access_type, "offline");
			assert.equal(createdOAuth?.authUrlOpts?.prompt, "consent");

			const parsed = new URL(authorizeUrl);
			const redirectUri = parsed.searchParams.get("redirect_uri")!;
			const state = parsed.searchParams.get("state")!;
			assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

			const res = await fetch(`${redirectUri}?code=auth-code-xyz&state=${encodeURIComponent(state)}`);
			assert.equal(res.status, 200);
			const html = await res.text();
			assert.match(html, /Connected to Google Drive/);

			assert.equal(onConnectedCalled, 1);
			assert.ok(syncChangedCount >= 1);
			assert.deepEqual(createdOAuth?.getTokenCalls, [
				{ code: "auth-code-xyz", codeVerifier: "verifier-123" },
			]);

			const saved = readSyncAuth("google-drive");
			assert.equal(saved?.tokens?.access_token, "access-token-1");
			assert.equal(saved?.tokens?.refresh_token, "refresh-token-1");
			assert.equal(saved?.accountEmail, "learner@example.com");
			assert.equal(saved?.accountName, "Learner");
		} finally {
			unsub();
		}
	});

	it("rejects mismatched state with 400 and does not exchange code or save tokens", async () => {
		let createdOAuth: MockOAuth2Client | undefined;
		const provider = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => {
				createdOAuth = new MockOAuth2Client(cid, csec, redir);
				return createdOAuth;
			},
		});
		await provider.saveClientCredentials({ clientId: "cid-1", clientSecret: "csec-1" });

		const { authorizeUrl } = await provider.startOAuthLogin();
		const redirectUri = new URL(authorizeUrl).searchParams.get("redirect_uri")!;

		const res = await fetch(`${redirectUri}?code=auth-code-xyz&state=wrong-state`);
		assert.equal(res.status, 400);
		assert.equal(createdOAuth?.getTokenCalls.length, 0);
		assert.equal(readSyncAuth("google-drive")?.tokens, undefined);
	});

	it("cancels active OAuth loopback server cleanly", async () => {
		const provider = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
		});
		await provider.saveClientCredentials({ clientId: "cid-1", clientSecret: "csec-1" });

		const { authorizeUrl, attemptId } = await provider.startOAuthLogin();
		const redirectUri = new URL(authorizeUrl).searchParams.get("redirect_uri")!;

		await provider.cancelOAuthLogin(attemptId);
		await assert.rejects(() => fetch(`${redirectUri}?code=x&state=y`));
	});
});

describe("GoogleDriveProvider token refresh & invalid_grant", () => {
	it("preserves existing refresh_token when tokens event omits it", async () => {
		let activeOAuth: MockOAuth2Client | undefined;
		const mockDrive: DriveClientLike = {
			about: { async get() { return { data: {} }; } },
			files: {
				async list() {
					return { data: { files: [{ id: "root-id", name: "LearnHarness-forked" }] } };
				},
				async create() { return { data: { id: "x" } }; },
				async update() { return { data: { id: "x" } }; },
				async get() { return { data: {} }; },
				async delete() { return {}; },
			},
		};
		const provider = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => {
				activeOAuth = new MockOAuth2Client(cid, csec, redir);
				return activeOAuth;
			},
			driveFactory: () => mockDrive,
		});

		writeSyncAuth("google-drive", {
			clientId: "cid",
			clientSecret: "csec",
			tokens: { access_token: "old-at", refresh_token: "keep-rt" },
		});

		await provider.ensureRoot();
		assert.ok(activeOAuth);

		activeOAuth.emit("tokens", { access_token: "new-at", expiry_date: 2_000_000_000_000 });

		const saved = readSyncAuth("google-drive");
		assert.equal(saved?.tokens?.access_token, "new-at");
		assert.equal(saved?.tokens?.refresh_token, "keep-rt");
	});

	it("clears tokens on invalid_grant while preserving client credentials and emits sync-changed", async () => {
		const mockDrive: DriveClientLike = {
			about: { async get() { return { data: {} }; } },
			files: {
				async list() {
					const err = Object.assign(new Error("invalid_grant: Token has been expired or revoked"), {
						code: "invalid_grant",
					});
					throw err;
				},
				async create() { return { data: { id: "x" } }; },
				async update() { return { data: { id: "x" } }; },
				async get() { return { data: {} }; },
				async delete() { return {}; },
			},
		};
		const provider = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
			driveFactory: () => mockDrive,
			retryMinTimeoutMs: 1,
			retryMaxTimeoutMs: 2,
		});

		writeSyncAuth("google-drive", {
			clientId: "cid",
			clientSecret: "csec",
			tokens: { access_token: "at", refresh_token: "rt" },
			accountEmail: "user@example.com",
		});

		let syncChangedCount = 0;
		const unsub = subscribe((ev) => {
			if (ev.type === "sync-changed") syncChangedCount++;
		});

		try {
			await assert.rejects(() => provider.ensureRoot(), /invalid_grant/);
			assert.ok(syncChangedCount >= 1);

			const saved = readSyncAuth("google-drive");
			assert.equal(saved?.clientId, "cid");
			assert.equal(saved?.clientSecret, "csec");
			assert.equal(saved?.tokens, undefined);

			const status = await provider.getAuthStatus();
			assert.equal(status.connected, false);
			assert.match(status.error ?? "", /invalid_grant/);
		} finally {
			unsub();
		}
	});
});

describe("GoogleDriveProvider pagination, folder deduplication, download, and retries", () => {
	it("paginates >100 files across nextPageToken and subfolders", async () => {
		const page1Files: DriveFileItemLike[] = Array.from({ length: 100 }, (_, i) => ({
			id: `f-${i}`,
			name: `file-${i}.json`,
			mimeType: "application/json",
			md5Checksum: `md5-${i}`,
			size: "10",
			modifiedTime: "2026-01-01T00:00:00.000Z",
		}));
		const page2Files: DriveFileItemLike[] = [
			...Array.from({ length: 49 }, (_, i) => ({
				id: `f-${100 + i}`,
				name: `file-${100 + i}.json`,
				mimeType: "application/json",
				md5Checksum: `md5-${100 + i}`,
				size: "20",
				modifiedTime: "2026-01-01T00:00:00.000Z",
			})),
			{
				id: "manifest-id",
				name: ".learnharness-sync-manifest.json",
				mimeType: "application/json",
				md5Checksum: "m-md5",
				size: "50",
			},
			{
				id: "chats-folder",
				name: "chats",
				mimeType: "application/vnd.google-apps.folder",
			},
		];
		const chatsFiles: DriveFileItemLike[] = [
			{
				id: "chat-1",
				name: "c1.json",
				mimeType: "application/json",
				md5Checksum: "c1-md5",
				size: "30",
				modifiedTime: "2026-01-02T00:00:00.000Z",
			},
		];

		const mockDrive: DriveClientLike = {
			about: { async get() { return { data: {} }; } },
			files: {
				async list(params) {
					if (params.q?.includes("name = 'LearnHarness-forked'")) {
						return { data: { files: [{ id: "root-id", name: "LearnHarness-forked" }] } };
					}
					if (params.q?.includes("'root-id' in parents")) {
						if (!params.pageToken) {
							return { data: { nextPageToken: "tok-2", files: page1Files } };
						}
						return { data: { nextPageToken: null, files: page2Files } };
					}
					if (params.q?.includes("'chats-folder' in parents")) {
						return { data: { files: chatsFiles } };
					}
					return { data: { files: [] } };
				},
				async create() { return { data: { id: "x" } }; },
				async update() { return { data: { id: "x" } }; },
				async get() { return { data: {} }; },
				async delete() { return {}; },
			},
		};

		const provider = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
			driveFactory: () => mockDrive,
		});
		writeSyncAuth("google-drive", {
			clientId: "cid",
			clientSecret: "csec",
			tokens: { access_token: "at", refresh_token: "rt" },
		});

		const files = await provider.listRemoteFiles();
		assert.equal(files.length, 150);
		assert.ok(files.some((f) => f.relPath === "chats/c1.json" && f.remoteId === "chat-1"));
		assert.ok(!files.some((f) => f.relPath === ".learnharness-sync-manifest.json"));
	});

	it("deduplicates concurrent folder creation under p-queue uploads", async () => {
		let folderCreateCount = 0;
		let createdFolderExists = false;
		let fileSeq = 0;

		const mockDrive: DriveClientLike = {
			about: { async get() { return { data: {} }; } },
			files: {
				async list(params) {
					if (params.q?.includes("name = 'LearnHarness-forked'")) {
						return { data: { files: [{ id: "root-id", name: "LearnHarness-forked" }] } };
					}
					if (params.q?.includes("name = 'chats'")) {
						return {
							data: {
								files: createdFolderExists ? [{ id: "chats-id", name: "chats" }] : [],
							},
						};
					}
					return { data: { files: [] } };
				},
				async create(params) {
					if (params.requestBody?.mimeType === "application/vnd.google-apps.folder") {
						folderCreateCount++;
						await new Promise((r) => setTimeout(r, 15));
						createdFolderExists = true;
						return { data: { id: "chats-id" } };
					}
					fileSeq++;
					return { data: { id: `file-${fileSeq}`, md5Checksum: "abc", size: "5" } };
				},
				async update() { return { data: { id: "x" } }; },
				async get() { return { data: {} }; },
				async delete() { return {}; },
			},
		};

		const provider = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
			driveFactory: () => mockDrive,
		});
		writeSyncAuth("google-drive", {
			clientId: "cid",
			clientSecret: "csec",
			tokens: { access_token: "at", refresh_token: "rt" },
		});

		const sampleFile = path.join(scratch, "sample.json");
		fs.writeFileSync(sampleFile, '{"ok":1}');

		await Promise.all([
			provider.uploadFile("chats/1.json", sampleFile),
			provider.uploadFile("chats/2.json", sampleFile),
			provider.uploadFile("chats/3.json", sampleFile),
			provider.uploadFile("chats/4.json", sampleFile),
			provider.uploadFile("chats/5.json", sampleFile),
		]);

		assert.equal(folderCreateCount, 1);
	});

	it("retries 429 and 5xx errors, and fast-fails on 401 and 404", async () => {
		let attempts = 0;
		const createMockDrive = (statusToThrow: number, succeedOnAttempt?: number): DriveClientLike => ({
			about: { async get() { return { data: {} }; } },
			files: {
				async list() {
					return { data: { files: [{ id: "root-id", name: "LearnHarness-forked" }] } };
				},
				async create() { return { data: { id: "x" } }; },
				async update() { return { data: { id: "x" } }; },
				async get() { return { data: {} }; },
				async delete() {
					attempts++;
					if (succeedOnAttempt !== undefined && attempts >= succeedOnAttempt) {
						return {};
					}
					throw Object.assign(new Error(`HTTP ${statusToThrow}`), { status: statusToThrow });
				},
			},
		});

		writeSyncAuth("google-drive", {
			clientId: "cid",
			clientSecret: "csec",
			tokens: { access_token: "at", refresh_token: "rt" },
		});

		// 429 retries and succeeds
		attempts = 0;
		const p429 = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
			driveFactory: () => createMockDrive(429, 3),
			retries: 3,
			retryMinTimeoutMs: 1,
			retryMaxTimeoutMs: 2,
		});
		await p429.deleteFile("remote-1");
		assert.equal(attempts, 3);

		// 503 retries and succeeds
		attempts = 0;
		const p503 = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
			driveFactory: () => createMockDrive(503, 2),
			retries: 3,
			retryMinTimeoutMs: 1,
			retryMaxTimeoutMs: 2,
		});
		await p503.deleteFile("remote-1");
		assert.equal(attempts, 2);

		// 401 fast-fails on first attempt
		attempts = 0;
		const p401 = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
			driveFactory: () => createMockDrive(401),
			retries: 3,
			retryMinTimeoutMs: 1,
			retryMaxTimeoutMs: 2,
		});
		await assert.rejects(() => p401.deleteFile("remote-1"), /HTTP 401/);
		assert.equal(attempts, 1);

		// 404 fast-fails on first attempt
		attempts = 0;
		const p404 = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
			driveFactory: () => createMockDrive(404),
			retries: 3,
			retryMinTimeoutMs: 1,
			retryMaxTimeoutMs: 2,
		});
		await assert.rejects(() => p404.deleteFile("remote-1"), /HTTP 404/);
		assert.equal(attempts, 1);
	});

	it("downloads via temp file + atomic rename and leaves destination untouched on stream failure", async () => {
		let shouldFail = false;
		const mockDrive: DriveClientLike = {
			about: { async get() { return { data: {} }; } },
			files: {
				async list() { return { data: { files: [] } }; },
				async create() { return { data: { id: "x" } }; },
				async update() { return { data: { id: "x" } }; },
				async get() {
					if (shouldFail) {
						return {
							data: new Readable({
								read() {
									this.destroy(new Error("stream-error"));
								},
							}),
						};
					}
					return { data: Readable.from(["new-content"]) };
				},
				async delete() { return {}; },
			},
		};

		const provider = createGoogleDriveProvider({
			oauthFactory: (cid, csec, redir) => new MockOAuth2Client(cid, csec, redir),
			driveFactory: () => mockDrive,
			retries: 0,
		});
		writeSyncAuth("google-drive", {
			clientId: "cid",
			clientSecret: "csec",
			tokens: { access_token: "at", refresh_token: "rt" },
		});

		const dest = path.join(scratch, "dl", "target.txt");
		await provider.downloadFile("r1", dest);
		assert.equal(fs.readFileSync(dest, "utf8"), "new-content");
		assert.deepEqual(fs.readdirSync(path.dirname(dest)), ["target.txt"]);

		shouldFail = true;
		await assert.rejects(() => provider.downloadFile("r1", dest), /stream-error/);
		assert.equal(fs.readFileSync(dest, "utf8"), "new-content");
		assert.deepEqual(fs.readdirSync(path.dirname(dest)), ["target.txt"]);
	});
});
