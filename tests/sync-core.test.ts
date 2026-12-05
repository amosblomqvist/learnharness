import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
	CURRENT_SETTINGS_VERSION,
	CUSTOM_PROVIDER,
	FACTORY_SETTINGS,
	computeSyncDiff,
	decrementTopicAssignInFlight,
	hasActiveAdmittedWrites,
	hasActiveTopicAssigns,
	incrementTopicAssignInFlight,
	isHiddenSystemAuthKey,
	isReservedAuthWriteKey,
	isRestoreBlocked,
	isRestoreSwapping,
	isSyncedDataRelPath,
	isSyncedWatchPath,
	resolveSettings,
	sanitizeUserSettings,
	setRestoreBlocked,
	setRestoreSwapping,
	tryEnterAdmittedWrite,
	type RemoteSyncManifest,
} from "../src/core/index.ts";
import { CUSTOM_AUTH_BINDING } from "../src/core/custom-provider-auth.ts";

describe("isSyncedDataRelPath", () => {
	it("allows exact root files and allowed directory paths", () => {
		for (const rel of [
			"settings.json",
			"chat-organization.json",
			"plugins-state.json",
			"chats/c1.json",
			"graph/ledgers/main.jsonl",
			"workspaces/ws-1/meta.json",
			"study/intervals.jsonl",
			"prompts/teacher.md",
			"styles/user-123456.md",
			"themes/custom.json",
			"plugins/my-plugin/manifest.json",
			"plugin-data/my-plugin/state.json",
			"core-plugin-data/quiz/data.json",
		]) {
			assert.equal(isSyncedDataRelPath(rel), true, `expected allowed: ${rel}`);
		}
	});

	it("rejects non-allowlisted paths, directories without files, backslashes, traversal, and temp/OS basenames", () => {
		for (const rel of [
			"",
			"auth.json",
			"sync/state.json",
			"sources/book.pdf",
			"chats",
			"chats/",
			"/chats/c1.json",
			"C:/chats/c1.json",
			"chats\\c1.json",
			"settings.json\\",
			"../auth.json",
			"chats/../auth.json",
			"chats/./c1.json",
			"chats//c1.json",
			"chats/c1.json/",
			"chats/c1.tmp",
			"chats/c1.tmp-1234",
			"chats/.c1.tmp",
			"chats/.c1.tmp-abc",
			"chats/.DS_Store",
			"chats/Thumbs.db",
			"settings.json.tmp",
		]) {
			assert.equal(isSyncedDataRelPath(rel), false, `expected rejected: ${rel}`);
		}
	});
});

describe("isSyncedWatchPath", () => {
	it("allows dataRoot, allowed top-level directory prefixes, and valid synced files", () => {
		const root = "/home/user/learnharness/data";
		assert.equal(isSyncedWatchPath(root, root), true);
		assert.equal(isSyncedWatchPath(`${root}/`, root), true);
		assert.equal(isSyncedWatchPath(`${root}/chats`, root), true);
		assert.equal(isSyncedWatchPath(`${root}/graph`, root), true);
		assert.equal(isSyncedWatchPath(`${root}/plugin-data`, root), true);
		assert.equal(isSyncedWatchPath(`${root}/settings.json`, root), true);
		assert.equal(isSyncedWatchPath(`${root}/chats/c1.json`, root), true);

		assert.equal(isSyncedWatchPath(`${root}/sync`, root), false);
		assert.equal(isSyncedWatchPath(`${root}/sync/state.json`, root), false);
		assert.equal(isSyncedWatchPath(`${root}/auth.json`, root), false);
		assert.equal(isSyncedWatchPath(`${root}/chats/c1.tmp`, root), false);
		assert.equal(isSyncedWatchPath(`${root}/chats/.DS_Store`, root), false);
		assert.equal(isSyncedWatchPath("/other/path/settings.json", root), false);
	});

	it("handles Windows-style separators cleanly", () => {
		const winRoot = "C:\\Users\\joel\\data";
		assert.equal(isSyncedWatchPath(winRoot, winRoot), true);
		assert.equal(isSyncedWatchPath(`${winRoot}\\chats`, winRoot), true);
		assert.equal(isSyncedWatchPath(`${winRoot}\\chats\\c1.json`, winRoot), true);
		assert.equal(isSyncedWatchPath(`${winRoot}\\sync\\state.json`, winRoot), false);
	});
});

describe("computeSyncDiff", () => {
	const makeManifest = (revision: number, files: RemoteSyncManifest["files"]): RemoteSyncManifest => ({
		version: 1,
		deviceId: "remote-dev",
		revision,
		updatedAt: "2026-12-01T00:00:00.000Z",
		files,
	});

	it("computes upload, update, deleteRemote, download, and deleteLocal across differing revisions", () => {
		const localFiles = {
			"settings.json": { md5: "m-local-new", size: 10, mtimeMs: 200 },
			"chats/new-local.json": { md5: "m-new", size: 20, mtimeMs: 200 },
			"chats/del-remote.json": { md5: "m-same", size: 20, mtimeMs: 100 },
			"chats/unchanged.json": { md5: "m-u", size: 20, mtimeMs: 100 },
		};
		const remoteManifest = makeManifest(5, {
			"settings.json": { remoteId: "r1", md5: "m-base", size: 10, mtimeMs: 100 },
			"chats/new-remote.json": { remoteId: "r2", md5: "m-rnew", size: 30, mtimeMs: 200 },
			"chats/del-local.json": { remoteId: "r3", md5: "m-dl", size: 30, mtimeMs: 100 },
			"chats/unchanged.json": { remoteId: "r4", md5: "m-u", size: 20, mtimeMs: 100 },
		});
		const baseline = {
			lastKnownRemoteRevision: 4,
			files: {
				"settings.json": { remoteId: "r1", md5: "m-base", size: 10, mtimeMs: 100 },
				"chats/del-remote.json": { remoteId: "r5", md5: "m-same", size: 20, mtimeMs: 100 },
				"chats/del-local.json": { remoteId: "r3", md5: "m-dl", size: 30, mtimeMs: 100 },
				"chats/unchanged.json": { remoteId: "r4", md5: "m-u", size: 20, mtimeMs: 100 },
			},
		};

		const plan = computeSyncDiff(localFiles, remoteManifest, baseline);
		assert.deepEqual(plan, {
			toUpload: ["chats/new-local.json"],
			toUpdate: ["settings.json"],
			toDeleteRemote: ["chats/del-local.json"],
			toDownload: ["chats/new-remote.json"],
			toDeleteLocal: ["chats/del-remote.json"],
		});
	});

	it("suppresses toDownload and toDeleteLocal in auto mode when remote revision matches lastKnownRemoteRevision", () => {
		const localFiles = {
			"plugins-state.json": { md5: "sanitized-md5", size: 15, mtimeMs: 200 },
			"chats/local-only.json": { md5: "m-l", size: 10, mtimeMs: 150 },
		};
		const remoteManifest = makeManifest(7, {
			"plugins-state.json": { remoteId: "r1", md5: "remote-md5", size: 15, mtimeMs: 300 },
			"chats/remote-extra.json": { remoteId: "r2", md5: "m-re", size: 10, mtimeMs: 300 },
		});
		const baseline = {
			lastKnownRemoteRevision: 7,
			files: {
				"plugins-state.json": { remoteId: "r1", md5: "remote-md5", size: 15, mtimeMs: 300 },
				"chats/local-only.json": { remoteId: "r3", md5: "m-l", size: 10, mtimeMs: 150 },
			},
		};

		const autoPlan = computeSyncDiff(localFiles, remoteManifest, baseline, { direction: "auto" });
		assert.deepEqual(autoPlan, {
			toUpload: ["chats/local-only.json"],
			toUpdate: ["plugins-state.json"],
			toDeleteRemote: [],
			toDownload: [],
			toDeleteLocal: [],
		});

		const pullPlan = computeSyncDiff(localFiles, remoteManifest, baseline, { direction: "pull" });
		assert.deepEqual(pullPlan.toDownload, ["chats/remote-extra.json"]);
		assert.deepEqual(pullPlan.toDeleteLocal, ["chats/local-only.json"]);
	});
});

describe("restore-gate", () => {
	afterEach(() => {
		setRestoreBlocked(false);
		setRestoreSwapping(false);
		while (hasActiveTopicAssigns()) decrementTopicAssignInFlight();
	});

	it("tracks blocked, swapping, admittedWrites, and topicAssignInFlight", () => {
		assert.equal(isRestoreBlocked(), false);
		assert.equal(isRestoreSwapping(), false);
		assert.equal(hasActiveAdmittedWrites(), false);
		assert.equal(hasActiveTopicAssigns(), false);

		const release1 = tryEnterAdmittedWrite();
		assert.ok(release1);
		assert.equal(hasActiveAdmittedWrites(), true);

		setRestoreBlocked(true);
		assert.equal(isRestoreBlocked(), true);
		assert.equal(tryEnterAdmittedWrite(), null);

		// Double-calling release1 is idempotent
		release1();
		release1();
		assert.equal(hasActiveAdmittedWrites(), false);

		setRestoreSwapping(true);
		assert.equal(isRestoreSwapping(), true);

		incrementTopicAssignInFlight();
		assert.equal(hasActiveTopicAssigns(), true);
		decrementTopicAssignInFlight();
		assert.equal(hasActiveTopicAssigns(), false);
	});
});

describe("auth-keys predicates", () => {
	it("distinguishes hidden system keys from reserved write keys", () => {
		assert.equal(isHiddenSystemAuthKey(CUSTOM_AUTH_BINDING), true);
		assert.equal(isHiddenSystemAuthKey("SYNC_GOOGLE_DRIVE_AUTH"), true);
		assert.equal(isHiddenSystemAuthKey(CUSTOM_PROVIDER.envVar), false);
		assert.equal(isHiddenSystemAuthKey("OPENAI_API_KEY"), false);

		assert.equal(isReservedAuthWriteKey(CUSTOM_AUTH_BINDING), true);
		assert.equal(isReservedAuthWriteKey("SYNC_GOOGLE_DRIVE_AUTH"), true);
		assert.equal(isReservedAuthWriteKey(CUSTOM_PROVIDER.envVar), true);
		assert.equal(isReservedAuthWriteKey("OPENAI_API_KEY"), false);
		assert.equal(isReservedAuthWriteKey("TAVILY_API_KEY"), false);
	});
});

describe("settings sync resolution and sanitization", () => {
	it("keeps CURRENT_SETTINGS_VERSION at 1 and resolves factory defaults", () => {
		assert.equal(CURRENT_SETTINGS_VERSION, 1);
		assert.deepEqual(FACTORY_SETTINGS.sync, {
			enabled: false,
			provider: "google-drive",
			autoSync: true,
		});
		const resolved = resolveSettings(null);
		assert.deepEqual(resolved.sync, {
			enabled: false,
			provider: "google-drive",
			autoSync: true,
		});
	});

	it("sanitizes valid sync fields and drops invalid ones", () => {
		const sanitized = sanitizeUserSettings({
			version: 1,
			sync: {
				enabled: true,
				provider: "google-drive",
				autoSync: false,
				extra: "ignored",
			},
		});
		assert.deepEqual(sanitized?.sync, {
			enabled: true,
			provider: "google-drive",
			autoSync: false,
		});

		const invalid = sanitizeUserSettings({
			version: 1,
			sync: {
				enabled: "yes",
				provider: "unknown-provider",
				autoSync: 123,
			},
		});
		assert.deepEqual(invalid?.sync, {});
		assert.deepEqual(resolveSettings(invalid).sync, FACTORY_SETTINGS.sync);
	});
});
