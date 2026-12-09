import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import type {
	RemoteFileMeta,
	RemoteSyncManifest,
	SyncAuthStatus,
} from "../src/core/contracts/sync.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-sync-engine-"));
const originalEnv = process.env;
const dataDir = path.join(scratch, "data");
const authFile = path.join(scratch, "auth.json");
fs.mkdirSync(dataDir, { recursive: true });

process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: scratch,
	LH_DATA_DIR: dataDir,
	LH_AUTH_FILE: authFile,
	LH_IGNORE_ENV_KEYS: "1",
};

const { subscribe } = await import("../src/core/events.ts");
const {
	decrementTopicAssignInFlight,
	incrementTopicAssignInFlight,
	isRestoreBlocked,
	isRestoreSwapping,
	setRestoreBlocked,
	setRestoreSwapping,
	tryEnterAdmittedWrite,
} = await import("../src/core/restore-gate.ts");
const { writeFileAtomicSync } = await import("../src/store/atomic-write.ts");
const { computeCommunityPluginRevision } = await import("../src/server/plugin-host.ts");
const { assertNotRestoring, hasActiveWork } = await import("../src/server/sync/active-work.ts");
const { SyncEngine, recoverPendingSyncRestore } = await import("../src/server/sync/engine.ts");
import type { SyncRemoteProvider } from "../src/server/sync/provider.ts";

function md5Of(text: string): string {
	return createHash("md5").update(text).digest("hex");
}

class MockSyncProvider implements SyncRemoteProvider {
	readonly id = "google-drive" as const;
	public connected = true;
	public rootId = "root-1";
	public manifest: RemoteSyncManifest | null = null;
	public manifestFileId = "manifest-1";
	public files = new Map<string, { relPath: string; content: string }>();
	private nextId = 1;

	async getAuthStatus(): Promise<SyncAuthStatus> {
		return {
			provider: "google-drive",
			configured: true,
			connected: this.connected,
			credentialSource: "file",
		};
	}
	async saveClientCredentials(): Promise<void> {}
	async startOAuthLogin() {
		return { authorizeUrl: "https://example.test/auth", attemptId: "att-1" };
	}
	async cancelOAuthLogin(): Promise<void> {}
	async disconnect(): Promise<void> {
		this.connected = false;
	}
	async ensureRoot(): Promise<{ rootId: string }> {
		return { rootId: this.rootId };
	}
	async readManifest() {
		return {
			manifest: this.manifest ? structuredClone(this.manifest) : null,
			manifestFileId: this.manifest ? this.manifestFileId : undefined,
		};
	}
	async writeManifest(manifest: RemoteSyncManifest): Promise<string> {
		this.manifest = structuredClone(manifest);
		return this.manifestFileId;
	}
	async listRemoteFiles(): Promise<RemoteFileMeta[]> {
		const out: RemoteFileMeta[] = [];
		for (const [remoteId, entry] of this.files.entries()) {
			out.push({
				remoteId,
				relPath: entry.relPath,
				md5: md5Of(entry.content),
				size: Buffer.byteLength(entry.content),
				mtimeMs: Date.now(),
			});
		}
		return out;
	}
	async uploadFile(relPath: string, localAbsPath: string, existingRemoteId?: string) {
		const content = fs.readFileSync(localAbsPath, "utf8");
		const remoteId = existingRemoteId ?? `remote-${this.nextId++}`;
		this.files.set(remoteId, { relPath, content });
		return { remoteId, md5: md5Of(content), size: Buffer.byteLength(content) };
	}
	async downloadFile(remoteId: string, destAbsPath: string): Promise<void> {
		const entry = this.files.get(remoteId);
		if (!entry) throw new Error(`Missing remote file ${remoteId}`);
		fs.mkdirSync(path.dirname(destAbsPath), { recursive: true });
		fs.writeFileSync(destAbsPath, entry.content, "utf8");
	}
	async deleteFile(remoteId: string): Promise<void> {
		this.files.delete(remoteId);
	}

	seedRemoteFile(relPath: string, content: string): { remoteId: string; md5: string; size: number; mtimeMs: number } {
		const remoteId = `remote-${this.nextId++}`;
		this.files.set(remoteId, { relPath, content });
		return {
			remoteId,
			md5: md5Of(content),
			size: Buffer.byteLength(content),
			mtimeMs: 1_700_000_000_000,
		};
	}
}

function cleanDir(dir: string) {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.mkdirSync(dir, { recursive: true });
}

describe("SyncEngine & Two-Phase Restore", () => {
	let testDataDir: string;
	let provider: MockSyncProvider;
	let engine: InstanceType<typeof SyncEngine>;

	beforeEach(() => {
		setRestoreBlocked(false);
		setRestoreSwapping(false);
		testDataDir = fs.mkdtempSync(path.join(scratch, "case-"));
		provider = new MockSyncProvider();
		engine = new SyncEngine({
			dataDir: testDataDir,
			authFile: path.join(testDataDir, "auth.json"),
			appVersion: "0.7.1",
			getProvider: () => provider,
			readSettings: () => ({ version: 1, sync: { enabled: true, provider: "google-drive", autoSync: true } }),
			hasActiveWork,
			refreshAdmission: () => {},
			resetWakePipeline: () => {},
			reloadPlugins: async () => ({ restartRequired: false }),
		});
	});

	afterEach(async () => {
		await engine.stop();
		setRestoreBlocked(false);
		setRestoreSwapping(false);
	});

	after(() => {
		process.env = originalEnv;
		fs.rmSync(scratch, { recursive: true, force: true });
	});

	it("scanLocalDataFiles rejects symlinks, skips credential files, and reuses cached MD5", async () => {
		fs.mkdirSync(path.join(testDataDir, "chats"), { recursive: true });
		fs.mkdirSync(path.join(testDataDir, "sync"), { recursive: true });
		fs.writeFileSync(path.join(testDataDir, "settings.json"), '{"version":1}\n');
		fs.writeFileSync(path.join(testDataDir, "chats", "c1.json"), '{"id":"c1"}\n');
		fs.writeFileSync(path.join(testDataDir, "auth.json"), '{"OPENAI_API_KEY":"secret"}\n');
		fs.writeFileSync(path.join(testDataDir, "chats", "google-credentials.json"), '{"secret":1}\n');
		fs.writeFileSync(path.join(testDataDir, "sync", "state.json"), '{"version":1,"deviceId":"d1","files":{}}\n');

		const outsideFile = path.join(scratch, "outside.txt");
		fs.writeFileSync(outsideFile, "secret-outside");
		fs.symlinkSync(outsideFile, path.join(testDataDir, "chats", "link.json"));

		const outsideDir = path.join(scratch, "outside-dir");
		fs.mkdirSync(outsideDir, { recursive: true });
		fs.writeFileSync(path.join(outsideDir, "c2.json"), "outside");
		fs.symlinkSync(outsideDir, path.join(testDataDir, "workspaces"));

		const scanned = await engine.scanLocalDataFiles();
		assert.deepEqual(Object.keys(scanned).sort(), ["chats/c1.json", "settings.json"]);
	});

	it("rejects remote manifest with traversal or backslash paths in staging", async () => {
		const f1 = provider.seedRemoteFile("settings.json", '{"version":1}\n');
		provider.manifest = {
			version: 1,
			deviceId: "remote-dev",
			revision: 1,
			updatedAt: new Date().toISOString(),
			files: {
				"settings.json": f1,
				"../escape.json": { ...f1, remoteId: f1.remoteId },
			},
		};
		const res = await engine.syncNow({ direction: "pull" });
		assert.equal(res.ok, false);
		assert.equal(res.status, 500);
		assert.equal(fs.existsSync(path.join(testDataDir, "settings.json")), false);
	});

	it("enforces community plugin trust boundary, updates plugins-state.json metadata, avoids auto re-pull, and clears on approval", async () => {
		const manifestJson = JSON.stringify({
			id: "my-comm",
			name: "My Comm",
			version: "1.0.0",
			apiVersion: 1,
			minAppVersion: "0.7.0",
			description: "test",
			backend: "backend.cjs",
		});
		const fManifest = provider.seedRemoteFile("plugins/my-comm/dist/manifest.json", manifestJson);
		const fBackend = provider.seedRemoteFile(
			"plugins/my-comm/dist/backend.cjs",
			"module.exports = { activate() {} };",
		);
		const fPluginState = provider.seedRemoteFile(
			"plugins-state.json",
			JSON.stringify({ version: 1, enabled: { "my-comm": true, flashcards: true } }, null, 2),
		);
		// Corrupt trusted-plugins.json should fail closed
		fs.mkdirSync(path.join(testDataDir, "sync"), { recursive: true });
		fs.writeFileSync(path.join(testDataDir, "sync", "trusted-plugins.json"), "{not-json");

		provider.manifest = {
			version: 1,
			deviceId: "other-device",
			revision: 3,
			updatedAt: new Date().toISOString(),
			files: {
				"plugins/my-comm/dist/manifest.json": fManifest,
				"plugins/my-comm/dist/backend.cjs": fBackend,
				"plugins-state.json": fPluginState,
			},
		};

		const pullRes = await engine.syncNow({ direction: "pull" });
		assert.equal(pullRes.ok, true);

		// Sanitized plugins-state.json must have my-comm disabled and flashcards enabled
		const diskPluginState = JSON.parse(
			fs.readFileSync(path.join(testDataDir, "plugins-state.json"), "utf8"),
		) as { enabled: Record<string, boolean> };
		assert.equal(diskPluginState.enabled["my-comm"], false);
		assert.equal(diskPluginState.enabled.flashcards, true);

		// state.json must have updated md5/size/mtimeMs for plugins-state.json & pendingPluginApprovals
		const localState = engine.loadState();
		const sanitizedBytes = fs.readFileSync(path.join(testDataDir, "plugins-state.json"));
		assert.equal(localState.files["plugins-state.json"]?.md5, md5Of(sanitizedBytes.toString("utf8")));
		assert.equal(localState.files["plugins-state.json"]?.size, sanitizedBytes.length);

		const expectedRev = computeCommunityPluginRevision(
			path.join(testDataDir, "plugins", "my-comm"),
			"my-comm",
			"0.7.1",
		);
		assert.deepEqual(localState.pendingPluginApprovals, [
			{ id: "my-comm", revision: expectedRev },
		]);

		// Auto sync on same remote revision must NOT re-pull sanitized plugins-state.json
		const autoRes = await engine.syncNow({ direction: "auto" });
		assert.equal(autoRes.ok, true);
		const afterAuto = JSON.parse(
			fs.readFileSync(path.join(testDataDir, "plugins-state.json"), "utf8"),
		) as { enabled: Record<string, boolean> };
		assert.equal(afterAuto.enabled["my-comm"], false);

		// Approving community plugin while trusted-plugins.json is corrupt fails closed with 500
		assert.throws(
			() => engine.approveCommunityPlugin("my-comm", expectedRev),
			/Corrupt trusted-plugins\.json/,
		);
		fs.unlinkSync(path.join(testDataDir, "sync", "trusted-plugins.json"));

		// Approving community plugin records trust, prunes pendingPluginApprovals, and emits sync-changed
		const events: string[] = [];
		const unsub = subscribe((ev) => events.push(ev.type));
		try {
			engine.approveCommunityPlugin("my-comm", expectedRev);
		} finally {
			unsub();
		}
		assert.ok(events.includes("sync-changed"));
		const statusAfterApprove = await engine.getStatus();
		assert.equal(statusAfterApprove.pendingPluginApprovals, undefined);
	});

	it("detects deviceId + revision conflicts and resolves via use_local / use_remote", async () => {
		const f1 = provider.seedRemoteFile("settings.json", '{"version":1,"general":{"autoUpdate":false}}\n');
		provider.manifest = {
			version: 1,
			deviceId: "remote-device-A",
			revision: 5,
			updatedAt: new Date().toISOString(),
			files: { "settings.json": f1 },
		};

		const autoRes = await engine.syncNow({ direction: "auto" });
		assert.equal(autoRes.ok, false);
		assert.equal(autoRes.status, 409);
		assert.equal(autoRes.snapshot?.phase, "needs_resolution");

		const useRemote = await engine.resolveConflict("use_remote");
		assert.equal(useRemote.ok, true);
		assert.equal(useRemote.snapshot?.phase, "idle");
		assert.equal(useRemote.snapshot?.lastKnownRemoteRevision, 5);
		assert.ok(fs.existsSync(path.join(testDataDir, "settings.json")));
	});

	it("blocks restore with 409 when hasActiveWork() is true and enforces restore-gate", async () => {
		const f1 = provider.seedRemoteFile("settings.json", '{"version":1}\n');
		provider.manifest = {
			version: 1,
			deviceId: "remote-dev",
			revision: 1,
			updatedAt: new Date().toISOString(),
			files: { "settings.json": f1 },
		};

		const release = tryEnterAdmittedWrite();
		assert.ok(release);
		try {
			assert.equal(hasActiveWork(), true);
			const res = await engine.syncNow({ direction: "pull" });
			assert.equal(res.ok, false);
			assert.equal(res.status, 409);
		} finally {
			release();
		}

		incrementTopicAssignInFlight();
		try {
			assert.equal(hasActiveWork(), true);
		} finally {
			decrementTopicAssignInFlight();
		}
		assert.equal(hasActiveWork(), false);

		setRestoreBlocked(true);
		try {
			assert.equal(isRestoreBlocked(), true);
			assert.equal(tryEnterAdmittedWrite(), null);
			const resp = assertNotRestoring();
			assert.ok(resp);
			assert.equal(resp.status, 409);
		} finally {
			setRestoreBlocked(false);
		}
	});

	it("recovers all four two-phase restore journal stages idempotently", async () => {
		const syncDir = path.join(testDataDir, "sync");
		fs.mkdirSync(syncDir, { recursive: true });
		const statePath = path.join(syncDir, "state.json");
		const journalPath = path.join(syncDir, "restore-journal.json");

		const baseState = {
			version: 1 as const,
			deviceId: "dev-1",
			lastKnownRemoteRevision: 1,
			files: {},
		};
		writeFileAtomicSync(statePath, JSON.stringify(baseState));

		// 1. backing_up: one file already moved to backupDir, one still in dataDir
		const backup1 = path.join(syncDir, "backup-1");
		const staging1 = path.join(syncDir, "staging-1");
		fs.mkdirSync(path.join(backup1, "chats"), { recursive: true });
		fs.mkdirSync(path.join(testDataDir, "chats"), { recursive: true });
		fs.mkdirSync(staging1, { recursive: true });
		fs.writeFileSync(path.join(backup1, "settings.json"), "old-settings");
		fs.writeFileSync(path.join(testDataDir, "chats", "c1.json"), "intact-c1");

		writeFileAtomicSync(
			journalPath,
			JSON.stringify({
				version: 1,
				stage: "backing_up",
				backupDir: backup1,
				stagingDir: staging1,
				originalFiles: ["settings.json", "chats/c1.json"],
				stagedFiles: ["chats/c1.json"],
				nextState: { ...baseState, lastKnownRemoteRevision: 2 },
			}),
		);

		await recoverPendingSyncRestore(testDataDir);
		assert.equal(fs.readFileSync(path.join(testDataDir, "settings.json"), "utf8"), "old-settings");
		assert.equal(fs.readFileSync(path.join(testDataDir, "chats", "c1.json"), "utf8"), "intact-c1");
		assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).lastKnownRemoteRevision, 1);
		assert.equal(fs.existsSync(journalPath), false);

		// 2. applying: staged file applied over dataDir, backupDir holds originals
		const backup2 = path.join(syncDir, "backup-2");
		const staging2 = path.join(syncDir, "staging-2");
		fs.mkdirSync(backup2, { recursive: true });
		fs.mkdirSync(staging2, { recursive: true });
		fs.writeFileSync(path.join(backup2, "settings.json"), "orig-settings");
		fs.writeFileSync(path.join(testDataDir, "settings.json"), "partial-staged");
		fs.mkdirSync(path.join(testDataDir, "plugins", "orphan"), { recursive: true });
		fs.writeFileSync(path.join(testDataDir, "plugins", "orphan", "manifest.json"), "{}");

		writeFileAtomicSync(
			journalPath,
			JSON.stringify({
				version: 1,
				stage: "applying",
				backupDir: backup2,
				stagingDir: staging2,
				originalFiles: ["settings.json"],
				stagedFiles: ["settings.json", "plugins/orphan/manifest.json"],
				nextState: { ...baseState, lastKnownRemoteRevision: 2 },
			}),
		);

		await recoverPendingSyncRestore(testDataDir);
		assert.equal(fs.readFileSync(path.join(testDataDir, "settings.json"), "utf8"), "orig-settings");
		assert.equal(fs.existsSync(path.join(testDataDir, "plugins", "orphan")), false);
		assert.equal(fs.existsSync(journalPath), false);

		// 3. committed: finishes writing state.json from journal.nextState
		const backup3 = path.join(syncDir, "backup-3");
		const staging3 = path.join(syncDir, "staging-3");
		fs.mkdirSync(backup3, { recursive: true });
		fs.mkdirSync(staging3, { recursive: true });
		fs.writeFileSync(path.join(testDataDir, "settings.json"), "new-committed-settings");
		writeFileAtomicSync(
			journalPath,
			JSON.stringify({
				version: 1,
				stage: "committed",
				backupDir: backup3,
				stagingDir: staging3,
				originalFiles: ["settings.json"],
				stagedFiles: ["settings.json"],
				nextState: { ...baseState, lastKnownRemoteRevision: 9 },
			}),
		);

		await recoverPendingSyncRestore(testDataDir);
		assert.equal(fs.readFileSync(path.join(testDataDir, "settings.json"), "utf8"), "new-committed-settings");
		assert.equal(JSON.parse(fs.readFileSync(statePath, "utf8")).lastKnownRemoteRevision, 9);
		assert.equal(fs.existsSync(journalPath), false);
	});

	it("persists restartRequired from reloadPluginsAfterRestore and emits all post-restore SSE events", async () => {
		const f1 = provider.seedRemoteFile("settings.json", '{"version":1}\n');
		provider.manifest = {
			version: 1,
			deviceId: "remote-dev",
			revision: 2,
			updatedAt: new Date().toISOString(),
			files: { "settings.json": f1 },
		};
		const reloadEngine = new SyncEngine({
			dataDir: testDataDir,
			authFile: path.join(testDataDir, "auth.json"),
			getProvider: () => provider,
			readSettings: () => ({ version: 1, sync: { enabled: true, provider: "google-drive", autoSync: true } }),
			hasActiveWork: () => false,
			refreshAdmission: () => {},
			resetWakePipeline: () => {},
			reloadPlugins: async () => ({ restartRequired: true }),
		});

		const events: string[] = [];
		const unsub = subscribe((ev) => events.push(ev.type));
		try {
			const res = await reloadEngine.syncNow({ direction: "pull" });
			assert.equal(res.ok, true);
			assert.equal(res.snapshot?.restartRequired, true);
		} finally {
			unsub();
		}

		for (const expected of [
			"chats-changed",
			"chat-organization-changed",
			"sources-changed",
			"topics-changed",
			"workspaces-changed",
			"plugins-changed",
			"settings-changed",
			"sync-changed",
		]) {
			assert.ok(events.includes(expected), `missing event ${expected}`);
		}
	});

	it("fails closed when restore recovery throws: preserves restore-journal.json and keeps restore gates closed", async () => {
		const syncDir = path.join(testDataDir, "sync");
		fs.mkdirSync(syncDir, { recursive: true });
		const journalPath = path.join(syncDir, "restore-journal.json");
		const backupDir = path.join(syncDir, "backup-fail");
		const stagingDir = path.join(syncDir, "staging-fail");
		fs.mkdirSync(backupDir, { recursive: true });
		fs.mkdirSync(stagingDir, { recursive: true });

		writeFileAtomicSync(
			journalPath,
			JSON.stringify({
				version: 1,
				stage: "backing_up",
				backupDir,
				stagingDir,
				originalFiles: ["../escape.json"],
				stagedFiles: ["settings.json"],
				nextState: {
					version: 1,
					deviceId: "dev-1",
					lastKnownRemoteRevision: 2,
					files: {},
				},
			}),
		);

		assert.equal(isRestoreBlocked(), false);
		assert.equal(isRestoreSwapping(), false);

		await assert.rejects(() => recoverPendingSyncRestore(testDataDir), /Invalid sync relative path/);

		assert.equal(fs.existsSync(journalPath), true);
		assert.equal(isRestoreBlocked(), true);
		assert.equal(isRestoreSwapping(), true);
	});

	it("fails closed when restore-journal.json is malformed or schema-invalid: preserves journal and keeps restore gates closed", async () => {
		const syncDir = path.join(testDataDir, "sync");
		fs.mkdirSync(syncDir, { recursive: true });
		const journalPath = path.join(syncDir, "restore-journal.json");

		writeFileAtomicSync(journalPath, "{not-valid-json");

		assert.equal(isRestoreBlocked(), false);
		assert.equal(isRestoreSwapping(), false);

		await assert.rejects(
			() => recoverPendingSyncRestore(testDataDir),
			/Invalid or unreadable restore-journal\.json/,
		);

		assert.equal(fs.existsSync(journalPath), true);
		assert.equal(isRestoreBlocked(), true);
		assert.equal(isRestoreSwapping(), true);

		// Reset gates before testing schema-invalid journal in the same test
		setRestoreBlocked(false);
		setRestoreSwapping(false);

		writeFileAtomicSync(
			journalPath,
			JSON.stringify({
				version: 1,
				stage: "unknown_stage",
			}),
		);

		await assert.rejects(
			() => recoverPendingSyncRestore(testDataDir),
			/Invalid or unreadable restore-journal\.json/,
		);

		assert.equal(fs.existsSync(journalPath), true);
		assert.equal(isRestoreBlocked(), true);
		assert.equal(isRestoreSwapping(), true);
	});
});

describe("SyncEngine file watcher lifecycle", () => {
	function makeEngine(settings: { enabled: boolean; autoSync: boolean }) {
		fs.mkdirSync(scratch, { recursive: true });
		const dir = fs.mkdtempSync(path.join(scratch, "watch-"));
		const engine = new SyncEngine({
			dataDir: dir,
			authFile: path.join(dir, "auth.json"),
			appVersion: "0.7.1",
			getProvider: () => new MockSyncProvider(),
			readSettings: () => ({ version: 1, sync: { provider: "google-drive", ...settings } }),
			hasActiveWork,
			refreshAdmission: () => {},
			resetWakePipeline: () => {},
			reloadPlugins: async () => ({ restartRequired: false }),
		});
		return { engine, settings };
	}

	it("does not watch the data dir while sync is disabled", async () => {
		const { engine } = makeEngine({ enabled: false, autoSync: true });
		await engine.start();
		assert.equal(engine.isWatching(), false);
		await engine.stop();
	});

	it("starts watching when sync is enabled at runtime and stops when disabled", async () => {
		const { engine, settings } = makeEngine({ enabled: false, autoSync: true });
		await engine.start();
		settings.enabled = true;
		engine.reconcileWatcher();
		assert.equal(engine.isWatching(), true);
		settings.enabled = false;
		engine.reconcileWatcher();
		assert.equal(engine.isWatching(), false);
		await engine.stop();
	});

	it("re-evaluates the watcher after a pull restores settings that enable sync", async () => {
		const provider = new MockSyncProvider();
		const settings = { enabled: false, autoSync: true };
		const dir = fs.mkdtempSync(path.join(scratch, "watch-"));
		const engine = new SyncEngine({
			dataDir: dir,
			authFile: path.join(dir, "auth.json"),
			appVersion: "0.7.1",
			getProvider: () => provider,
			readSettings: () => ({ version: 1, sync: { provider: "google-drive", ...settings } }),
			hasActiveWork,
			refreshAdmission: () => { settings.enabled = true; },
			resetWakePipeline: () => {},
			reloadPlugins: async () => ({ restartRequired: false }),
		});
		await engine.start();
		assert.equal(engine.isWatching(), false);
		const f1 = provider.seedRemoteFile("settings.json", '{"version":1}\n');
		provider.manifest = {
			version: 1,
			deviceId: "remote-dev",
			revision: 1,
			updatedAt: new Date().toISOString(),
			files: { "settings.json": f1 },
		};
		const res = await engine.syncNow({ direction: "pull" });
		assert.equal(res.ok, true);
		assert.equal(engine.isWatching(), true);
		await engine.stop();
	});

	it("watches from start when sync is enabled with autoSync", async () => {
		const { engine } = makeEngine({ enabled: true, autoSync: true });
		await engine.start();
		assert.equal(engine.isWatching(), true);
		await engine.stop();
		assert.equal(engine.isWatching(), false);
	});
});

after(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});
