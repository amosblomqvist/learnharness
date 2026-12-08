import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, beforeEach, describe, it } from "node:test";
import type { RemoteSyncManifest } from "../src/core/contracts/sync.ts";
import type {
	DriveClientLike,
	DriveFileItemLike,
	OAuth2ClientLike,
} from "../src/server/sync/google-drive-provider.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-drive-migration-"));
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

const { writeSyncAuth } = await import("../src/store/auth.ts");
const { createGoogleDriveProvider } = await import("../src/server/sync/google-drive-provider.ts");
const { SyncEngine } = await import("../src/server/sync/engine.ts");

const FOLDER_MIME = "application/vnd.google-apps.folder";
const MANIFEST_NAME = ".learnharness-sync-manifest.json";
const NEW_ROOT_NAME = "LearnHarness-forked";
const LEGACY_ROOT_NAME = "LearnHarness";
const DEVICE_ID = "device-A";

function md5Of(text: string): string {
	return createHash("md5").update(text).digest("hex");
}

interface FakeItem {
	id: string;
	name: string;
	mimeType: string;
	parents: string[];
	content: string;
}

async function readBody(body: unknown): Promise<string> {
	if (typeof body === "string") return body;
	const chunks: Buffer[] = [];
	for await (const chunk of body as Readable) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
	}
	return Buffer.concat(chunks).toString("utf8");
}

function notFound(id: string): Error {
	return Object.assign(new Error(`File not found: ${id}`), { code: 404 });
}

/** In-memory Drive that understands the query shapes the provider sends. */
class FakeDrive implements DriveClientLike {
	items = new Map<string, FakeItem>();
	creates: Array<{ name: string; parents: string[] }> = [];
	updates: Array<{ fileId: string; name?: string; media: boolean }> = [];
	private seq = 1;

	add(item: Omit<FakeItem, "content"> & { content?: string }): FakeItem {
		const full = { content: "", ...item };
		this.items.set(full.id, full);
		return full;
	}

	childrenOf(parentId: string): FakeItem[] {
		return [...this.items.values()].filter((i) => i.parents.includes(parentId));
	}

	toMeta(i: FakeItem): DriveFileItemLike {
		return {
			id: i.id,
			name: i.name,
			mimeType: i.mimeType,
			md5Checksum: i.mimeType === FOLDER_MIME ? null : md5Of(i.content),
			size: String(Buffer.byteLength(i.content)),
			modifiedTime: "2026-01-01T00:00:00.000Z",
		};
	}

	about = {
		get: async () => ({ data: { user: { emailAddress: "learner@example.com" } } }),
	};

	files = {
		list: async (params: { q?: string }) => {
			const q = params.q ?? "";
			const parent = /'([^']*)' in parents/.exec(q)?.[1];
			const name = /name = '([^']*)'/.exec(q)?.[1];
			const mime = /mimeType = '([^']*)'/.exec(q)?.[1];
			const files = [...this.items.values()]
				.filter((i) => (parent === undefined ? true : i.parents.includes(parent)))
				.filter((i) => (name === undefined ? true : i.name === name))
				.filter((i) => (mime === undefined ? true : i.mimeType === mime))
				.map((i) => this.toMeta(i));
			return { data: { files, nextPageToken: null } };
		},
		create: async (params: {
			requestBody?: { name?: string; mimeType?: string; parents?: string[] };
			media?: { body?: unknown };
		}) => {
			const id = `new-${this.seq++}`;
			const item: FakeItem = {
				id,
				name: params.requestBody?.name ?? "",
				mimeType: params.requestBody?.mimeType ?? "application/octet-stream",
				parents: params.requestBody?.parents ?? [],
				content: params.media ? await readBody(params.media.body) : "",
			};
			this.items.set(id, item);
			this.creates.push({ name: item.name, parents: item.parents });
			return { data: this.toMeta(item) };
		},
		update: async (params: {
			fileId: string;
			requestBody?: { name?: string };
			media?: { body?: unknown };
		}) => {
			const item = this.items.get(params.fileId);
			if (!item) throw notFound(params.fileId);
			this.updates.push({
				fileId: params.fileId,
				...(params.requestBody?.name !== undefined ? { name: params.requestBody.name } : {}),
				media: Boolean(params.media),
			});
			if (params.requestBody?.name !== undefined) item.name = params.requestBody.name;
			if (params.media) item.content = await readBody(params.media.body);
			return { data: this.toMeta(item) };
		},
		get: async (params: { fileId: string }) => {
			const item = this.items.get(params.fileId);
			if (!item) throw notFound(params.fileId);
			return { data: item.content };
		},
		delete: async (params: { fileId: string }) => {
			this.items.delete(params.fileId);
			return {};
		},
	};
}

const oauthStub = (): OAuth2ClientLike => ({
	async generateCodeVerifierAsync() {
		return { codeVerifier: "v", codeChallenge: "c" };
	},
	generateAuthUrl: () => "https://example.test/auth",
	async getToken() {
		return { tokens: {} };
	},
	setCredentials() {},
	on() {
		return undefined;
	},
});

const SETTINGS = '{"version":1}\n';
const CHAT = '{"id":"c1"}\n';

interface Fixture {
	drive: FakeDrive;
	dataDir: string;
	engine: InstanceType<typeof SyncEngine>;
}

function makeFixture(): Fixture {
	const drive = new FakeDrive();
	const dataDir = fs.mkdtempSync(path.join(scratch, "case-"));
	fs.mkdirSync(path.join(dataDir, "chats"), { recursive: true });
	fs.writeFileSync(path.join(dataDir, "settings.json"), SETTINGS);
	fs.writeFileSync(path.join(dataDir, "chats", "c1.json"), CHAT);
	const provider = createGoogleDriveProvider({
		oauthFactory: oauthStub,
		driveFactory: () => drive,
		retries: 0,
	});
	const engine = new SyncEngine({
		dataDir,
		authFile: path.join(dataDir, "auth.json"),
		appVersion: "0.8.2",
		getProvider: () => provider,
		readSettings: () => ({ version: 1, sync: { enabled: true, provider: "google-drive", autoSync: false } }),
		hasActiveWork: () => false,
		refreshAdmission: () => {},
		resetWakePipeline: () => {},
		reloadPlugins: async () => ({ restartRequired: false }),
	});
	return { drive, dataDir, engine };
}

/**
 * Seeds a Drive root folder holding settings.json, chats/c1.json and a manifest
 * written by DEVICE_ID at `revision`, matching the local files.
 */
function seedSyncedFolder(
	drive: FakeDrive,
	opts: { folderId: string; name: string; manifestId: string; revision: number; deviceId?: string },
): RemoteSyncManifest {
	drive.add({ id: opts.folderId, name: opts.name, mimeType: FOLDER_MIME, parents: ["root"] });
	drive.add({ id: `${opts.folderId}-chats`, name: "chats", mimeType: FOLDER_MIME, parents: [opts.folderId] });
	drive.add({
		id: `${opts.folderId}-settings`,
		name: "settings.json",
		mimeType: "application/octet-stream",
		parents: [opts.folderId],
		content: SETTINGS,
	});
	drive.add({
		id: `${opts.folderId}-c1`,
		name: "c1.json",
		mimeType: "application/octet-stream",
		parents: [`${opts.folderId}-chats`],
		content: CHAT,
	});
	const manifest: RemoteSyncManifest = {
		version: 1,
		deviceId: opts.deviceId ?? DEVICE_ID,
		revision: opts.revision,
		updatedAt: "2026-01-01T00:00:00.000Z",
		files: {
			"settings.json": {
				remoteId: `${opts.folderId}-settings`,
				md5: md5Of(SETTINGS),
				size: Buffer.byteLength(SETTINGS),
				mtimeMs: 1,
			},
			"chats/c1.json": {
				remoteId: `${opts.folderId}-c1`,
				md5: md5Of(CHAT),
				size: Buffer.byteLength(CHAT),
				mtimeMs: 1,
			},
		},
	};
	drive.add({
		id: opts.manifestId,
		name: MANIFEST_NAME,
		mimeType: "application/json",
		parents: [opts.folderId],
		content: JSON.stringify(manifest),
	});
	return manifest;
}

/** Writes the state.json a 0.8.0/0.8.1 fork install left behind after syncing `manifest`. */
function writeState(
	dataDir: string,
	opts: { remoteRootId?: string; manifestFileId?: string; manifest: RemoteSyncManifest },
): void {
	const files: Record<string, { md5: string; size: number; mtimeMs: number; remoteId: string }> = {};
	for (const [relPath, entry] of Object.entries(opts.manifest.files)) {
		const stat = fs.statSync(path.join(dataDir, relPath));
		files[relPath] = { remoteId: entry.remoteId, md5: entry.md5, size: stat.size, mtimeMs: stat.mtimeMs };
	}
	fs.mkdirSync(path.join(dataDir, "sync"), { recursive: true });
	fs.writeFileSync(
		path.join(dataDir, "sync", "state.json"),
		JSON.stringify({
			version: 1,
			deviceId: DEVICE_ID,
			...(opts.remoteRootId ? { remoteRootId: opts.remoteRootId } : {}),
			...(opts.manifestFileId ? { manifestFileId: opts.manifestFileId } : {}),
			lastKnownRemoteRevision: opts.manifest.revision,
			lastSyncedAt: "2026-01-01T00:00:00.000Z",
			files,
		}),
	);
}

function readManifestIn(drive: FakeDrive, folderId: string): RemoteSyncManifest | null {
	const item = drive.childrenOf(folderId).find((i) => i.name === MANIFEST_NAME);
	return item ? (JSON.parse(item.content) as RemoteSyncManifest) : null;
}

function rootFolders(drive: FakeDrive): FakeItem[] {
	return drive.childrenOf("root").filter((i) => i.mimeType === FOLDER_MIME);
}

beforeEach(() => {
	fs.writeFileSync(authFile, "{}\n", { mode: 0o600 });
	writeSyncAuth("google-drive", {
		clientId: "cid",
		clientSecret: "csec",
		tokens: { access_token: "at", refresh_token: "rt" },
	});
});

after(() => {
	process.env = originalEnv;
	fs.rmSync(scratch, { recursive: true, force: true });
});

describe("Drive root folder migration from the legacy LearnHarness name", () => {
	it("renames the legacy folder this device synced to (matched by remoteRootId) and keeps syncing in place", async () => {
		const { drive, dataDir, engine } = makeFixture();
		const manifest = seedSyncedFolder(drive, {
			folderId: "legacy-root",
			name: LEGACY_ROOT_NAME,
			manifestId: "legacy-manifest",
			revision: 3,
		});
		writeState(dataDir, { remoteRootId: "legacy-root", manifestFileId: "legacy-manifest", manifest });

		fs.writeFileSync(path.join(dataDir, "settings.json"), '{"version":1,"changed":true}\n');
		const res = await engine.syncNow({ direction: "auto" });
		assert.equal(res.ok, true, res.error);

		assert.deepEqual(
			rootFolders(drive).map((f) => [f.id, f.name]),
			[["legacy-root", NEW_ROOT_NAME]],
		);
		assert.deepEqual(drive.creates, [], "no folder, file or manifest is created");
		assert.ok(drive.updates.some((u) => u.fileId === "legacy-manifest" && u.media));
		assert.ok(drive.updates.some((u) => u.fileId === "legacy-root-settings" && u.media));
		const remote = readManifestIn(drive, "legacy-root");
		assert.equal(remote?.revision, 4);
		assert.deepEqual(Object.keys(remote?.files ?? {}).sort(), ["chats/c1.json", "settings.json"]);

		const state = engine.loadState();
		assert.equal(state.remoteRootId, "legacy-root");
		assert.equal(state.manifestFileId, "legacy-manifest");
		assert.deepEqual(Object.keys(state.files).sort(), ["chats/c1.json", "settings.json"]);
	});

	it("renames the legacy folder when only the manifest id matches the sync state", async () => {
		const { drive, dataDir, engine } = makeFixture();
		const manifest = seedSyncedFolder(drive, {
			folderId: "legacy-root",
			name: LEGACY_ROOT_NAME,
			manifestId: "legacy-manifest",
			revision: 3,
		});
		writeState(dataDir, { manifestFileId: "legacy-manifest", manifest });

		const res = await engine.syncNow({ direction: "auto" });
		assert.equal(res.ok, true, res.error);
		assert.deepEqual(
			rootFolders(drive).map((f) => [f.id, f.name]),
			[["legacy-root", NEW_ROOT_NAME]],
		);
		assert.deepEqual(drive.creates, []);
		assert.equal(engine.loadState().remoteRootId, "legacy-root");
	});

	it("leaves a legacy folder alone when there is no sync state (fresh import) and creates the fork folder", async () => {
		const { drive, engine } = makeFixture();
		seedSyncedFolder(drive, {
			folderId: "legacy-root",
			name: LEGACY_ROOT_NAME,
			manifestId: "legacy-manifest",
			revision: 7,
			deviceId: "original-app-device",
		});
		const legacyBefore = JSON.stringify(drive.childrenOf("legacy-root"));

		const res = await engine.syncNow({ direction: "auto" });
		assert.equal(res.ok, true, res.error);

		const folders = rootFolders(drive);
		assert.equal(folders.length, 2);
		assert.equal(drive.items.get("legacy-root")?.name, LEGACY_ROOT_NAME);
		assert.equal(JSON.stringify(drive.childrenOf("legacy-root")), legacyBefore);
		assert.ok(!drive.updates.some((u) => u.fileId.startsWith("legacy-")));
		const newRoot = folders.find((f) => f.name === NEW_ROOT_NAME);
		assert.ok(newRoot);
		assert.deepEqual(
			Object.keys(readManifestIn(drive, newRoot.id)?.files ?? {}).sort(),
			["chats/c1.json", "settings.json"],
		);
	});

	it("leaves a legacy folder alone when it does not belong to this device's sync state", async () => {
		const { drive, dataDir, engine } = makeFixture();
		const foreign = seedSyncedFolder(drive, {
			folderId: "legacy-root",
			name: LEGACY_ROOT_NAME,
			manifestId: "legacy-manifest",
			revision: 7,
		});
		writeState(dataDir, { remoteRootId: "other-root", manifestFileId: "other-manifest", manifest: foreign });
		const legacyBefore = JSON.stringify(drive.childrenOf("legacy-root"));

		const res = await engine.syncNow({ direction: "auto" });
		assert.equal(res.ok, true, res.error);

		assert.equal(drive.items.get("legacy-root")?.name, LEGACY_ROOT_NAME);
		assert.equal(JSON.stringify(drive.childrenOf("legacy-root")), legacyBefore);
		assert.ok(!drive.updates.some((u) => u.fileId.startsWith("legacy-") || u.fileId === "other-manifest"));
		const newRoot = rootFolders(drive).find((f) => f.name === NEW_ROOT_NAME);
		assert.ok(newRoot);
		assert.deepEqual(
			Object.keys(readManifestIn(drive, newRoot.id)?.files ?? {}).sort(),
			["chats/c1.json", "settings.json"],
		);
	});

	it("uses the fork folder when both exist and never touches the legacy one", async () => {
		const { drive, dataDir, engine } = makeFixture();
		const legacy = seedSyncedFolder(drive, {
			folderId: "legacy-root",
			name: LEGACY_ROOT_NAME,
			manifestId: "legacy-manifest",
			revision: 3,
		});
		seedSyncedFolder(drive, {
			folderId: "fork-root",
			name: NEW_ROOT_NAME,
			manifestId: "fork-manifest",
			revision: 2,
		});
		writeState(dataDir, { remoteRootId: "legacy-root", manifestFileId: "legacy-manifest", manifest: legacy });
		const legacyBefore = JSON.stringify(drive.childrenOf("legacy-root"));

		fs.writeFileSync(path.join(dataDir, "settings.json"), '{"version":1,"changed":true}\n');
		const res = await engine.syncNow({ direction: "push" });
		assert.equal(res.ok, true, res.error);

		assert.equal(drive.items.get("legacy-root")?.name, LEGACY_ROOT_NAME);
		assert.equal(JSON.stringify(drive.childrenOf("legacy-root")), legacyBefore);
		assert.ok(!drive.updates.some((u) => u.fileId.startsWith("legacy-")));
		assert.equal(readManifestIn(drive, "fork-root")?.revision, 3);
		const state = engine.loadState();
		assert.equal(state.remoteRootId, "fork-root");
		assert.equal(state.manifestFileId, "fork-manifest");
	});

	it("resets the manifest id and base when the root changed, creating the manifest in the current root", async () => {
		const { drive, dataDir, engine } = makeFixture();
		const gone: RemoteSyncManifest = {
			version: 1,
			deviceId: DEVICE_ID,
			revision: 9,
			updatedAt: "2026-01-01T00:00:00.000Z",
			files: {
				"settings.json": { remoteId: "gone-settings", md5: md5Of(SETTINGS), size: 1, mtimeMs: 1 },
				"chats/c1.json": { remoteId: "gone-c1", md5: md5Of(CHAT), size: 1, mtimeMs: 1 },
			},
		};
		drive.add({ id: "gone-manifest", name: MANIFEST_NAME, mimeType: "application/json", parents: ["trash"] });
		drive.add({ id: "fork-root", name: NEW_ROOT_NAME, mimeType: FOLDER_MIME, parents: ["root"] });
		writeState(dataDir, { remoteRootId: "gone-root", manifestFileId: "gone-manifest", manifest: gone });

		const res = await engine.syncNow({ direction: "auto" });
		assert.equal(res.ok, true, res.error);

		assert.ok(!drive.updates.some((u) => u.fileId === "gone-manifest"), "old manifest is never written");
		const remote = readManifestIn(drive, "fork-root");
		assert.ok(remote, "manifest is created in the current root");
		assert.deepEqual(Object.keys(remote.files).sort(), ["chats/c1.json", "settings.json"]);
		const state = engine.loadState();
		assert.equal(state.remoteRootId, "fork-root");
		assert.notEqual(state.manifestFileId, "gone-manifest");
		assert.deepEqual(Object.keys(state.files).sort(), ["chats/c1.json", "settings.json"]);
		assert.ok(fs.existsSync(path.join(dataDir, "settings.json")));
		assert.ok(fs.existsSync(path.join(dataDir, "chats", "c1.json")));
	});

	it("regression: after the 0.8.2 rename, sync no longer rewrites the old folder's manifest or re-uploads every run", async () => {
		const { drive, dataDir, engine } = makeFixture();
		const legacy = seedSyncedFolder(drive, {
			folderId: "legacy-root",
			name: LEGACY_ROOT_NAME,
			manifestId: "legacy-manifest",
			revision: 3,
		});
		// Left behind by the buggy run: an empty fork folder and state still pointing at the legacy ids.
		drive.add({ id: "fork-root", name: NEW_ROOT_NAME, mimeType: FOLDER_MIME, parents: ["root"] });
		writeState(dataDir, { remoteRootId: "legacy-root", manifestFileId: "legacy-manifest", manifest: legacy });
		const legacyManifestBefore = drive.items.get("legacy-manifest")?.content;

		const first = await engine.syncNow({ direction: "auto" });
		assert.equal(first.ok, true, first.error);
		assert.equal(drive.items.get("legacy-manifest")?.content, legacyManifestBefore);
		assert.ok(!drive.updates.some((u) => u.fileId === "legacy-manifest"));
		const remote = readManifestIn(drive, "fork-root");
		assert.ok(remote, "the fork folder gets its own manifest");
		assert.deepEqual(Object.keys(remote.files).sort(), ["chats/c1.json", "settings.json"]);

		const createsAfterFirst = drive.creates.length;
		const second = await engine.syncNow({ direction: "auto" });
		assert.equal(second.ok, true, second.error);
		assert.equal(drive.creates.length, createsAfterFirst, "second sync creates nothing");
		assert.equal(drive.items.get("legacy-root")?.name, LEGACY_ROOT_NAME);
	});
});
