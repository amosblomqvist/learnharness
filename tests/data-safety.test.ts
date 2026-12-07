import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "lh-data-safety-"));
const HOME_DIR = path.join(TMP_ROOT, "home");
const DATA_DIR = path.join(TMP_ROOT, "data");
const AUTH_PATH = path.join(TMP_ROOT, "auth.json");
fs.mkdirSync(HOME_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const priorEnv = {
	HOME: process.env.HOME,
	USERPROFILE: process.env.USERPROFILE,
	LH_DATA_DIR: process.env.LH_DATA_DIR,
	LH_AUTH_FILE: process.env.LH_AUTH_FILE,
};
process.env.HOME = HOME_DIR;
process.env.USERPROFILE = HOME_DIR;
process.env.LH_DATA_DIR = DATA_DIR;
process.env.LH_AUTH_FILE = AUTH_PATH;

const config = await import("../config.ts");
const { CURRENT_CHAT_VERSION } = await import("../src/core/contracts.ts");
const { DEFAULT_STUDY_SCHEDULE } = await import("../src/core/study-schedule.ts");
const { emptySourceOrganization } = await import("../src/core/source-organization.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { authStore } = await import("../src/store/auth.ts");
const { readStudySchedule, writeStudySchedule } = await import("../src/store/study-schedule.ts");
const { sourceOrganizationStore } = await import("../src/store/source-organization.ts");
const {
	CorruptStoreError,
	DataDirectoryLockError,
	acquireDataDirectoryLock,
	getStorageHealthSnapshot,
	resetStorageHealthForTests,
} = await import("../src/store/storage-safety.ts");
const { storageHealthGetResponse, storageHealthPostResponse } = await import("../src/server/storage-health.ts");
const { isSensitivePath } = await import("../src/agent/tools/fs-shared.ts");

function cleanDataDir(): void {
	resetStorageHealthForTests();
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
	fs.mkdirSync(DATA_DIR, { recursive: true });
	for (const f of fs.readdirSync(TMP_ROOT)) {
		if (f.startsWith("auth.json")) fs.rmSync(path.join(TMP_ROOT, f), { force: true });
	}
}

beforeEach(() => {
	cleanDataDir();
});

after(() => {
	for (const [k, v] of Object.entries(priorEnv)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
	fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

describe("data safety: rolling backups, quarantine, lockfile, and health API", () => {
	it("sources.json auto-restores from .bak, refuses silent overwrite without backup, and deletes .bak on deleteSources", () => {
		const s1 = { id: "src_1", filePath: "/notes/a.md", importedAt: "2026-12-01T00:00:00.000Z" };
		const s2 = { id: "src_2", filePath: "/notes/b.md", importedAt: "2026-12-02T00:00:00.000Z" };
		graphStore.upsertSource(s1);
		graphStore.upsertSource(s2);
		assert.equal(fs.existsSync(`${config.SOURCES_FILE}.bak`), true);

		// Primary gets corrupted -> auto-restores previous backup (s1) & quarantines corrupt file.
		fs.writeFileSync(config.SOURCES_FILE, "{corrupt-sources", "utf-8");
		const recovered = graphStore.readSources();
		assert.deepEqual(recovered.map((s) => s.id), ["src_1"]);
		const graphDirFiles = fs.readdirSync(path.dirname(config.SOURCES_FILE));
		assert.equal(graphDirFiles.some((f) => f.startsWith("sources.json.corrupt-")), true);
		assert.equal(getStorageHealthSnapshot().incidents[0]?.kind, "restored_from_backup");

		// Remove .bak and corrupt again -> read returns [] and writes refuse without wiping primary bytes.
		fs.rmSync(`${config.SOURCES_FILE}.bak`, { force: true });
		fs.writeFileSync(config.SOURCES_FILE, "{broken-no-bak", "utf-8");
		assert.deepEqual(graphStore.readSources(), []);
		assert.throws(() => graphStore.upsertSource(s2), { name: "CorruptStoreError" });
		assert.throws(() => graphStore.deleteSources(new Set(["src_1"])), { name: "CorruptStoreError" });
		assert.equal(fs.readFileSync(config.SOURCES_FILE, "utf-8"), "{broken-no-bak");

		// Repair cleanly and test deleteSources cleanup of .bak.
		fs.rmSync(config.SOURCES_FILE, { force: true });
		graphStore.upsertSource(s1);
		graphStore.upsertSource(s2);
		assert.equal(fs.existsSync(`${config.SOURCES_FILE}.bak`), true);
		assert.equal(graphStore.deleteSources(new Set(["src_1"])), 1);
		assert.equal(fs.existsSync(`${config.SOURCES_FILE}.bak`), false);
	});

	it("chats/*.json recovers from .bak, blocks corrupt writes, leaves future schema versions untouched, and logs listChats directory errors", (t) => {
		const chat = chatStore.createChat("Calculus");
		chatStore.saveMessages(chat.id, [{ role: "user", content: "step 1", timestamp: 1 }] as never);
		const chatPath = path.join(config.PATHS.chats, `${chat.id}.json`);
		assert.equal(fs.existsSync(`${chatPath}.bak`), true);

		// Corrupting primary restores .bak snapshot.
		fs.writeFileSync(chatPath, "{corrupt-chat", "utf-8");
		const restored = chatStore.getChat(chat.id);
		assert.ok(restored);
		assert.equal(restored.title, "Calculus");
		assert.equal(fs.readdirSync(config.PATHS.chats).some((f) => f.startsWith(`${chat.id}.json.corrupt-`)), true);

		// Without .bak: read returns null, writes throw CorruptStoreError leaving primary untouched.
		fs.rmSync(`${chatPath}.bak`, { force: true });
		fs.writeFileSync(chatPath, "{no-bak-chat", "utf-8");
		assert.equal(chatStore.getChat(chat.id), null);
		assert.throws(() => chatStore.renameChat(chat.id, "New Title"), { name: "CorruptStoreError" });
		assert.throws(() => chatStore.updateSideChats(chat.id, () => []), { name: "CorruptStoreError" });
		assert.equal(fs.readFileSync(chatPath, "utf-8"), "{no-bak-chat");

		// Future schema version is NOT quarantined and NOT overwritten via .bak.
		const futureFile = path.join(config.PATHS.chats, "chat_future.json");
		const futurePayload = JSON.stringify({ version: CURRENT_CHAT_VERSION + 10, id: "chat_future", title: "Future", createdAt: "2026-12-07T00:00:00.000Z", updatedAt: "2026-12-07T00:00:00.000Z", messages: [] });
		fs.writeFileSync(futureFile, futurePayload, "utf-8");
		assert.equal(chatStore.getChat("chat_future"), null);
		assert.equal(fs.readdirSync(config.PATHS.chats).some((f) => f.startsWith("chat_future.json.corrupt-")), false);
		assert.equal(fs.readFileSync(futureFile, "utf-8"), futurePayload);

		// deleteChat clears .bak.
		const chat2 = chatStore.createChat("Clean Delete");
		chatStore.renameChat(chat2.id, "Clean Delete 2");
		assert.equal(fs.existsSync(path.join(config.PATHS.chats, `${chat2.id}.json.bak`)), true);
		assert.equal(chatStore.deleteChat(chat2.id), true);
		assert.equal(fs.existsSync(path.join(config.PATHS.chats, `${chat2.id}.json.bak`)), false);

		// listChats records directory_error on EACCES instead of masking silently.
		const origReaddir = fs.readdirSync;
		t.mock.method(fs, "readdirSync", (...args: Parameters<typeof origReaddir>) => {
			if (String(args[0]) === config.PATHS.chats) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
			return origReaddir(...args);
		});
		assert.deepEqual(chatStore.listChats(), []);
		assert.equal(getStorageHealthSnapshot().incidents.some((i) => i.kind === "directory_error" && i.store === "chats"), true);
	});

	it("settings.json backup recovery preserves non-security preferences while failing closed on fileAccess", () => {
		const studyFolder = path.join(HOME_DIR, "Notes");
		fs.mkdirSync(studyFolder, { recursive: true });
		writeSettings({
			version: 1,
			appearance: { theme: "catppuccin-latte" },
			agent: { fileAccess: { restricted: false, folders: [studyFolder] } },
		});
		writeSettings({
			version: 1,
			appearance: { theme: "default" },
			agent: { fileAccess: { restricted: false, folders: [studyFolder] } },
		});
		assert.equal(fs.existsSync(`${config.SETTINGS_FILE}.bak`), true);

		fs.writeFileSync(config.SETTINGS_FILE, "{corrupt-settings", "utf-8");
		const recovered = readSettings();
		assert.ok(recovered);
		assert.equal(recovered.appearance?.theme, "catppuccin-latte");
		assert.deepEqual(recovered.agent?.fileAccess, { restricted: true, folders: [] });
	});

	it("auth.json protects secrets in .bak/.corrupt-*, blocks tool reads, and refuses overwrite without backup", () => {
		authStore.setAuthVar("OPENAI_API_KEY", "sk-first-secret");
		authStore.setAuthVar("OPENAI_API_KEY", "sk-second-secret");
		assert.equal(fs.existsSync(`${AUTH_PATH}.bak`), true);
		assert.equal(isSensitivePath(`${AUTH_PATH}.bak`, HOME_DIR, AUTH_PATH), true);
		assert.equal(isSensitivePath(`${AUTH_PATH}.corrupt-2026-12-07T00-00-00-000Z-abcd1234`, HOME_DIR, AUTH_PATH), true);

		// Corrupt -> auto-restores .bak, never exposes secret in storage health incident.
		fs.writeFileSync(AUTH_PATH, "{corrupt-auth", "utf-8");
		assert.equal(authStore.authVars().OPENAI_API_KEY, "sk-first-secret");
		const healthJson = JSON.stringify(getStorageHealthSnapshot());
		assert.equal(healthJson.includes("sk-first-secret"), false);
		assert.equal(healthJson.includes("{corrupt-auth"), false);

		// Without .bak -> authVars() is {} safely, set/delete refuse overwrite.
		fs.rmSync(`${AUTH_PATH}.bak`, { force: true });
		fs.writeFileSync(AUTH_PATH, "{corrupt-auth-no-bak", "utf-8");
		assert.deepEqual(authStore.authVars(), {});
		assert.throws(() => authStore.setAuthVar("OPENAI_API_KEY", "sk-new"), { name: "CorruptStoreError" });
		assert.throws(() => authStore.deleteAuthVar("OPENAI_API_KEY"), { name: "CorruptStoreError" });
		assert.equal(fs.readFileSync(AUTH_PATH, "utf-8"), "{corrupt-auth-no-bak");
	});

	it("study-schedule.json and source-organization.json recover from .bak and isolate corrupt states", () => {
		writeStudySchedule({ ...DEFAULT_STUDY_SCHEDULE, enabled: true, time: "18:00" });
		writeStudySchedule({ ...DEFAULT_STUDY_SCHEDULE, enabled: true, time: "21:30" });
		fs.writeFileSync(config.STUDY_SCHEDULE_FILE, "{corrupt-sched", "utf-8");
		assert.equal(readStudySchedule().time, "18:00");

		const baseOrg = emptySourceOrganization();
		sourceOrganizationStore.write({
			...baseOrg,
			folders: [{ id: "fld_1", name: "Math", parentId: null, createdAt: "2026-12-07T00:00:00.000Z" }],
		});
		sourceOrganizationStore.write({
			...baseOrg,
			folders: [{ id: "fld_2", name: "Physics", parentId: null, createdAt: "2026-12-07T00:00:00.000Z" }],
		});
		fs.writeFileSync(config.SOURCE_ORGANIZATION_FILE, "{corrupt-org", "utf-8");
		assert.equal(sourceOrganizationStore.read().folders[0]?.name, "Math");

		// Future version refuses cleanly without quarantining.
		fs.writeFileSync(config.SOURCE_ORGANIZATION_FILE, JSON.stringify({ version: 2, folders: [], placements: {} }));
		assert.throws(() => sourceOrganizationStore.read(), /invalid or newer/);
		assert.equal(
			fs.readdirSync(path.dirname(config.SOURCE_ORGANIZATION_FILE)).filter((f) => f.startsWith("source-organization.json.corrupt-")).length,
			1,
		);
	});

	it("graph JSONL skips torn lines while reporting corruptLineCount to /api/storage/health and dismisses cleanly", async () => {
		graphStore.appendNode({
			id: "n1",
			name: "Basis",
			statement: "Linearly independent spanning set.",
			aliases: [],
			createdAt: "2026-12-07T00:00:00.000Z",
			provenance: [{ chatId: "c1", messageId: "m1" }],
		});
		fs.appendFileSync(config.LEDGER_FILES.nodes, "{torn-line-1\n{torn-line-2\n", "utf-8");

		const nodes = graphStore.readNodes();
		assert.equal(nodes.length, 1);

		const res1 = await storageHealthGetResponse();
		assert.equal(res1.status, 200);
		const snap1 = await res1.json() as { incidents: Array<{ store: string; kind: string; corruptLineCount?: number }> };
		const ledgerIncident = snap1.incidents.find((i) => i.store === "graph-ledger" && i.kind === "corrupt_lines");
		assert.ok(ledgerIncident);
		assert.equal(ledgerIncident.corruptLineCount, 2);

		// Dismiss clears and stays suppressed on identical repeat read.
		const dismissRes = await storageHealthPostResponse(
			new Request("http://localhost/api/storage/health", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ op: "dismiss" }),
			}),
		);
		assert.equal(dismissRes.status, 200);
		const snap2 = await dismissRes.json() as { incidents: unknown[] };
		assert.equal(snap2.incidents.length, 0);
		assert.equal(graphStore.readNodes().length, 1);
		assert.equal(getStorageHealthSnapshot().incidents.length, 0);
	});

	it("acquireDataDirectoryLock skips under NODE_ENV=test by default, blocks live foreign PID, and cleans stale lock", (t) => {
		const lockDir = path.join(TMP_ROOT, "lock-case");
		assert.equal(acquireDataDirectoryLock(lockDir), null);

		const handle = acquireDataDirectoryLock(lockDir, { force: true });
		assert.ok(handle);
		assert.equal(fs.existsSync(handle.lockFile), true);
		assert.equal(getStorageHealthSnapshot().lockHeld, true);

		// Same PID is idempotent.
		const second = acquireDataDirectoryLock(lockDir, { force: true });
		assert.ok(second);
		handle.release();
		assert.equal(fs.existsSync(handle.lockFile), false);

		// Simulate live foreign PID owning the lockfile.
		fs.writeFileSync(path.join(lockDir, ".lock"), JSON.stringify({ pid: process.pid + 12345, startedAt: "2026-12-07T00:00:00.000Z" }), "utf-8");
		const origKill = process.kill;
		t.mock.method(process, "kill", ((pid: number, signal?: number | NodeJS.Signals) => {
			if (pid === process.pid + 12345 && signal === 0) return true;
			return origKill.call(process, pid, signal as never);
		}) as typeof process.kill);
		assert.throws(
			() => acquireDataDirectoryLock(lockDir, { force: true }),
			(err: unknown) => err instanceof DataDirectoryLockError && err.ownerPid === process.pid + 12345,
		);
		t.mock.restoreAll();

		// Dead PID lock is automatically replaced.
		fs.writeFileSync(path.join(lockDir, ".lock"), JSON.stringify({ pid: 999_999_999, startedAt: "2026-12-07T00:00:00.000Z" }), "utf-8");
		const recoveredLock = acquireDataDirectoryLock(lockDir, { force: true });
		assert.ok(recoveredLock);
		assert.equal(JSON.parse(fs.readFileSync(recoveredLock.lockFile, "utf-8")).pid, process.pid);
		recoveredLock.release();
	});

	it("CorruptStoreError keeps expected metadata", () => {
		const err = new CorruptStoreError("sources", "sources.json", "broken");
		assert.equal(err.code, "CORRUPT_STORE");
		assert.equal(err.store, "sources");
	});
});
