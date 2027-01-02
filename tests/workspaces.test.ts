/**
 * Server workspaces (Phase 2): the registry/orchestrator in
 * src/server/workspaces.ts + the /api/workspaces routes.
 *
 * LH_DATA_DIR / LH_AUTH_FILE are pointed at a fresh tmp dir BEFORE the
 * first import (the config seam is module-load bound), mirroring
 * server-keys.test.ts. The "default" workspace fixtures below simulate a
 * pre-workspaces install at that base root — zero migration means they
 * are simply there, and initWorkspaces() must adopt them as "default".
 *
 * One narrative flow (the tests share one registry): zero-migration →
 * create modes → switch isolation → shared/isolated auth → busy-guard →
 * archive/restore/delete → corrupt-registry self-healing.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { TestContext } from "node:test";

// This process's env is a test subject: strip inherited provider keys so
// the boot real-env snapshot is deterministic (the server-keys pattern).
for (const varName of [
	"OPENAI_API_KEY", "DEEPGRAM_API_KEY", "TAVILY_API_KEY", "BRAVE_API_KEY",
	"EXA_API_KEY", "FIRECRAWL_API_KEY", "OLLAMA_API_KEY", "OPENROUTER_API_KEY",
]) delete process.env[varName];

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lh-workspaces-"));
const BASE_AUTH = path.join(TMP, "auth.json");
process.env.LH_DATA_DIR = TMP;
process.env.LH_AUTH_FILE = BASE_AUTH;
// A REAL launch-env var: set before keys.ts first loads, so boot snapshots
// it as env-owned. Workspace reloads must never touch it.
process.env.TAVILY_API_KEY = "tvly-real-env-value-01234";

// ─── pre-workspaces "default" install fixtures ──────────────────────────────
fs.writeFileSync(BASE_AUTH, JSON.stringify({ OPENAI_API_KEY: "sk-shared-file-0123456789" }));
fs.mkdirSync(path.join(TMP, "chats"), { recursive: true });
fs.writeFileSync(path.join(TMP, "chats", "chat-default.json"), "{}");
fs.mkdirSync(path.join(TMP, "graph"), { recursive: true });
fs.writeFileSync(path.join(TMP, "graph", "nodes.jsonl"), '{"id":"a"}\n{"id":"b"}\n');
fs.writeFileSync(path.join(TMP, "settings.json"), JSON.stringify({
	agent: { fileAccess: { restricted: false, folders: ["/home/someone/secret-notes"] } },
	customProvider: { baseUrl: "http://localhost:9/v1", credentialBindingId: "binding-1", authMode: "apiKey", models: [] },
}));
fs.mkdirSync(path.join(TMP, "themes"), { recursive: true });
fs.writeFileSync(path.join(TMP, "themes", "custom.json"), "{}");
fs.mkdirSync(path.join(TMP, "prompts"), { recursive: true });
fs.writeFileSync(path.join(TMP, "prompts", "system-prompt.md"), "default prompt override");
fs.writeFileSync(path.join(TMP, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: false, catalog: {} }));
fs.mkdirSync(path.join(TMP, "core-plugin-data", "some-core"), { recursive: true });
fs.writeFileSync(path.join(TMP, "core-plugin-data", "some-core", "state.txt"), "core-data");
fs.mkdirSync(path.join(TMP, "plugins", "example", "dist"), { recursive: true });
fs.writeFileSync(path.join(TMP, "plugins", "example", "dist", "manifest.json"), JSON.stringify({
	apiVersion: 1, id: "example", name: "Example", version: "1.0.0", minAppVersion: "0.3.0", backend: "backend.cjs",
}));
fs.writeFileSync(path.join(TMP, "plugins", "example", "dist", "backend.cjs"), "exports.activate = () => {};");
fs.mkdirSync(path.join(TMP, "plugins", "example", "data"), { recursive: true });
fs.writeFileSync(path.join(TMP, "plugins", "example", "data", "note.txt"), "plugin-data-default");

// Imports AFTER the env/fixtures: config captures LH_DATA_DIR/LH_AUTH_FILE.
const config = await import("../config.ts");
const ws = await import("../src/server/workspaces.ts");
const { authStore } = await import("../src/store/auth.ts");
const { reloadAuthEnv } = await import("../src/server/keys.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { registerJobAbort, unregisterJobAbort } = await import("../src/agent/subagents/aborts.ts");
const { subscribe } = await import("../src/core/events.ts");
const wsRoute = await import("../app/api/workspaces/route.ts");
const switchRoute = await import("../app/api/workspaces/switch/route.ts");
const wsIdRoute = await import("../app/api/workspaces/[id]/route.ts");
const restoreRoute = await import("../app/api/workspaces/[id]/restore/route.ts");

const registryPath = path.join(TMP, "workspaces.json");
const wsDir = (id: string) => (id === "default" ? TMP : path.join(TMP, "workspaces", id));
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
const postJson = (url: string, body: unknown) => new Request(url, {
	method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
const params = (id: string) => ({ params: Promise.resolve({ id }) });

after(() => {
	try { endTurn("busy-chat"); } catch { /* already settled */ }
	try { unregisterJobAbort("busy-job"); } catch { /* already cleared */ }
	fs.rmSync(TMP, { recursive: true, force: true });
});

describe("workspaces: zero-migration default + init", () => {
	it("adopts the pre-workspaces layout as 'default' with its counts", () => {
		const registry = ws.initWorkspaces();
		assert.equal(registry.activeId, "default");
		assert.deepEqual(registry.workspaces.map((w) => w.id), ["default"]);
		// The repaired registry was persisted (first boot).
		assert.equal(readJson(registryPath)["activeId"], "default");

		const list = ws.listWorkspaces();
		assert.equal(list.activeId, "default");
		assert.equal(list.epoch, 0);
		assert.equal(list.workspaces.length, 1);
		assert.equal(list.workspaces[0]!.id, "default");
		assert.equal(list.workspaces[0]!.active, true);
		assert.equal(list.workspaces[0]!.sessionCount, 1);
		assert.equal(list.workspaces[0]!.nodeCount, 2);
		assert.deepEqual(list.archived, []);

		assert.equal(config.getActiveDataDir(), TMP);
		assert.equal(config.getActiveAuthFile(), BASE_AUTH);
		assert.equal(config.getWorkspaceEpoch(), 0);
		assert.equal(config.getActivePluginStateFile(), path.join(TMP, "plugins-state.json"));
		// Boot fill-gap reflected the shared auth file; the real env var is intact.
		assert.equal(process.env.OPENAI_API_KEY, "sk-shared-file-0123456789");
		assert.equal(process.env.TAVILY_API_KEY, "tvly-real-env-value-01234");

		// initWorkspaces is idempotent — no epoch bump on re-call.
		ws.initWorkspaces();
		assert.equal(config.getWorkspaceEpoch(), 0);
	});
});

describe("workspaces: create modes", () => {
	it("fresh (via the POST route) starts empty", async () => {
		const res = await wsRoute.POST(postJson("http://localhost/api/workspaces", { name: "Alpha", mode: "fresh" }));
		assert.equal(res.status, 201);
		assert.equal(res.headers.get("Cache-Control"), "no-store");
		const body = await res.json() as { workspace: { id: string; sessionCount: number } };
		assert.equal(body.workspace.id, "alpha");
		assert.equal(body.workspace.sessionCount, 0);
		assert.equal(fs.existsSync(path.join(wsDir("alpha"), "settings.json")), false);
		assert.equal(fs.existsSync(path.join(wsDir("alpha"), "chats")), false);
	});

	it("copy-settings strips fileAccess folders + credential binding, copies themes", () => {
		const beta = ws.createWorkspace({ name: "Beta", mode: "copy-settings", sourceId: "default" });
		assert.equal(beta.id, "beta");
		const settings = readJson(path.join(wsDir("beta"), "settings.json")) as {
			agent: { fileAccess: { restricted: boolean; folders: string[] } };
			customProvider: Record<string, unknown>;
		};
		assert.deepEqual(settings.agent.fileAccess.folders, [], "folder grants never travel");
		assert.equal(settings.agent.fileAccess.restricted, false, "the on/off choice survives");
		assert.equal(settings.customProvider["credentialBindingId"], undefined);
		assert.equal(settings.customProvider["authMode"], undefined);
		assert.equal(settings.customProvider["baseUrl"], "http://localhost:9/v1", "non-secret endpoint config kept");
		assert.equal(fs.existsSync(path.join(wsDir("beta"), "themes", "custom.json")), true);
		assert.equal(beta.sessionCount, 0, "chats are not copied in copy-settings mode");
	});

	it("clone copies chats/graph/prompts/plugins state+data — never auth.json", () => {
		const gamma = ws.createWorkspace({ name: "Gamma", mode: "clone", sourceId: "default" });
		assert.equal(gamma.id, "gamma");
		assert.equal(gamma.sessionCount, 1);
		assert.equal(gamma.nodeCount, 2);
		assert.equal(fs.readFileSync(path.join(wsDir("gamma"), "chats", "chat-default.json"), "utf-8"), "{}");
		assert.equal(fs.readFileSync(path.join(wsDir("gamma"), "prompts", "system-prompt.md"), "utf-8"), "default prompt override");
		assert.deepEqual(readJson(path.join(wsDir("gamma"), "plugins-state.json")), readJson(path.join(TMP, "plugins-state.json")));
		assert.equal(fs.readFileSync(path.join(wsDir("gamma"), "core-plugin-data", "some-core", "state.txt"), "utf-8"), "core-data");
		assert.equal(
			fs.readFileSync(path.join(wsDir("gamma"), "plugin-data", "example", "data", "note.txt"), "utf-8"),
			"plugin-data-default",
			"default's plugins/<id>/data lands in the clone's plugin-data/<id>/data",
		);
		assert.equal(fs.existsSync(path.join(wsDir("gamma"), "auth.json")), false, "auth.json is NEVER cloned");
		const settings = readJson(path.join(wsDir("gamma"), "settings.json")) as { agent: { fileAccess: { folders: string[] } } };
		assert.deepEqual(settings.agent.fileAccess.folders, []);
	});

	it("rejects duplicate names case-insensitively and invalid modes", () => {
		assert.throws(
			() => ws.createWorkspace({ name: "alpha", mode: "fresh" }),
			(e: unknown) => e instanceof ws.WorkspaceError && e.status === 409,
		);
		assert.throws(
			() => ws.createWorkspace({ name: "Delta", mode: "bogus" as never }),
			(e: unknown) => e instanceof ws.WorkspaceError && e.status === 400,
		);
		assert.throws(
			() => ws.createWorkspace({ name: "bad/name", mode: "fresh" }),
			(e: unknown) => e instanceof ws.WorkspaceError && e.status === 400,
		);
	});
});

describe("workspaces: switch isolation + epoch/event", () => {
	it("isolates chats, graph, settings, themes, plugin state + data; packages stay shared", async () => {
		const events: { type: string; workspaceId?: string; workspaceName?: string; epoch?: number }[] = [];
		const unsubscribe = subscribe((event) => { if (event.type === "workspace-changed") events.push(event); });
		try {
			const epochBefore = config.getWorkspaceEpoch();
			await ws.switchWorkspace("alpha");
			assert.equal(config.getWorkspaceEpoch(), epochBefore + 1, "epoch increments on switch");
			assert.deepEqual(events.at(-1), {
				type: "workspace-changed", workspaceId: "alpha", workspaceName: "Alpha", epoch: epochBefore + 1,
			});
			assert.equal(config.getActiveDataDir(), wsDir("alpha"));
			assert.equal(config.PATHS.chats, path.join(wsDir("alpha"), "chats"));
			assert.equal(config.getSettingsFile(), path.join(wsDir("alpha"), "settings.json"));

			// Simulate alpha-local writes under every isolated tree.
			fs.mkdirSync(path.join(wsDir("alpha"), "chats"), { recursive: true });
			fs.writeFileSync(path.join(wsDir("alpha"), "chats", "chat-alpha.json"), "{}");
			fs.mkdirSync(path.join(wsDir("alpha"), "graph"), { recursive: true });
			fs.writeFileSync(path.join(wsDir("alpha"), "graph", "nodes.jsonl"), '{"id":"only"}\n');
			fs.writeFileSync(path.join(wsDir("alpha"), "settings.json"), JSON.stringify({ marker: "alpha-settings" }));
			fs.writeFileSync(path.join(wsDir("alpha"), "plugins-state.json"), JSON.stringify({ version: 1, enabled: { example: true }, communityEnabled: false }));
			fs.mkdirSync(path.join(wsDir("alpha"), "plugin-data", "example", "data"), { recursive: true });
			fs.writeFileSync(path.join(wsDir("alpha"), "plugin-data", "example", "data", "note.txt"), "alpha-plugin-data");
			fs.mkdirSync(path.join(wsDir("alpha"), "themes"), { recursive: true });
			fs.writeFileSync(path.join(wsDir("alpha"), "themes", "alpha.json"), "{}");

			await ws.switchWorkspace("default");
			const list = ws.listWorkspaces();
			const alpha = list.workspaces.find((w) => w.id === "alpha")!;
			const dflt = list.workspaces.find((w) => w.id === "default")!;
			assert.equal(alpha.sessionCount, 1);
			assert.equal(alpha.nodeCount, 1);
			assert.equal(dflt.sessionCount, 1);
			assert.equal(dflt.nodeCount, 2);
			assert.equal((readJson(path.join(TMP, "settings.json")) as { marker?: string }).marker, undefined, "default settings untouched by alpha");
			assert.deepEqual((readJson(path.join(TMP, "plugins-state.json")) as { enabled: object }).enabled, {});
			// Installed plugin PACKAGES are shared — present from every workspace.
			assert.equal(fs.existsSync(path.join(TMP, "plugins", "example", "dist", "backend.cjs")), true);
			assert.equal(config.getSharedPluginsDir(), path.join(TMP, "plugins"));

			await ws.switchWorkspace("alpha");
			assert.equal((readJson(config.getSettingsFile()) as { marker?: string }).marker, "alpha-settings");
			assert.equal((readJson(config.getActivePluginStateFile()) as { enabled: Record<string, boolean> }).enabled["example"], true);
			assert.equal(fs.readFileSync(path.join(config.getActiveCommunityPluginDataRoot(), "example", "data", "note.txt"), "utf-8"), "alpha-plugin-data");
			assert.equal(config.getActiveCommunityPluginDataRoot(), path.join(wsDir("alpha"), "plugin-data"));

			await ws.switchWorkspace("default");
			assert.equal(config.getActiveCommunityPluginDataRoot(), path.join(TMP, "plugins"), "default keeps plugins/<id>/data");
			assert.equal(events.filter((e) => e.type === "workspace-changed").length, 4);
		} finally {
			unsubscribe();
		}
	});

	it("switching to the active workspace is a no-op; unknown id is a 404", async () => {
		const epoch = config.getWorkspaceEpoch();
		const list = await ws.switchWorkspace("default");
		assert.equal(list.activeId, "default");
		assert.equal(config.getWorkspaceEpoch(), epoch, "no epoch bump for a no-op switch");
		await assert.rejects(ws.switchWorkspace("nope"), (e: unknown) => e instanceof ws.WorkspaceError && e.status === 404);
	});
});

describe("workspaces: shared vs isolated auth", () => {
	it("isolated auth gets its own auth.json and env reflection cleans up on switch", async () => {
		// Shared (default): a file key reflects into env on reload.
		authStore.setAuthVar("DEEPGRAM_API_KEY", "d".repeat(40));
		reloadAuthEnv();
		assert.equal(process.env.DEEPGRAM_API_KEY, "d".repeat(40));
		assert.equal(process.env.OPENAI_API_KEY, "sk-shared-file-0123456789");

		const vault = ws.createWorkspace({ name: "Vault", mode: "fresh", authMode: "isolated" });
		assert.equal(vault.id, "vault");
		await ws.switchWorkspace("vault");
		assert.equal(config.getActiveAuthFile(), path.join(wsDir("vault"), "auth.json"));
		assert.equal(process.env.DEEPGRAM_API_KEY, undefined, "old workspace fill-gap vars are removed");
		assert.equal(process.env.OPENAI_API_KEY, undefined);
		assert.equal(process.env.TAVILY_API_KEY, "tvly-real-env-value-01234", "real env vars are never touched");

		authStore.setAuthVar("DEEPGRAM_API_KEY", "e".repeat(40));
		reloadAuthEnv();
		assert.equal(process.env.DEEPGRAM_API_KEY, "e".repeat(40));
		assert.equal((readJson(BASE_AUTH) as Record<string, string>)["DEEPGRAM_API_KEY"], "d".repeat(40), "base auth file unchanged");

		// authMode change on the ACTIVE workspace: runtime + env follow immediately.
		ws.updateWorkspace("vault", { authMode: "shared" });
		assert.equal(config.getActiveAuthFile(), BASE_AUTH);
		assert.equal(process.env.DEEPGRAM_API_KEY, "d".repeat(40));
		assert.equal(process.env.OPENAI_API_KEY, "sk-shared-file-0123456789");
		ws.updateWorkspace("vault", { authMode: "isolated" });
		assert.equal(config.getActiveAuthFile(), path.join(wsDir("vault"), "auth.json"));
		assert.equal(process.env.DEEPGRAM_API_KEY, "e".repeat(40));

		await ws.switchWorkspace("default");
		assert.equal(process.env.DEEPGRAM_API_KEY, "d".repeat(40));
		assert.equal(process.env.TAVILY_API_KEY, "tvly-real-env-value-01234");
	});
});

describe("workspaces: busy-guard", () => {
	it("refuses the switch (409 + busyReasons) while a turn/job is active", async () => {
		assert.equal(beginTurn("busy-chat"), true);
		try {
			const res = await switchRoute.POST(postJson("http://localhost/api/workspaces/switch", { id: "alpha" }));
			assert.equal(res.status, 409);
			assert.equal(res.headers.get("Cache-Control"), "no-store");
			const body = await res.json() as { error: string; busyReasons: string[] };
			assert.ok(Array.isArray(body.busyReasons) && body.busyReasons.some((r) => /turn/i.test(r)), `turn reason present: ${JSON.stringify(body)}`);
			assert.equal(config.getActiveWorkspaceId(), "default", "no switch happened");

			await assert.rejects(
				ws.switchWorkspace("alpha"),
				(e: unknown) => e instanceof ws.WorkspaceBusyError && e.busyReasons.some((r) => /turn/i.test(r)),
			);
			// Switching to the ALREADY-active workspace short-circuits the guard.
			const same = await switchRoute.POST(postJson("http://localhost/api/workspaces/switch", { id: "default" }));
			assert.equal(same.status, 200);
		} finally {
			endTurn("busy-chat");
		}

		registerJobAbort("busy-job", new AbortController());
		try {
			const res = await switchRoute.POST(postJson("http://localhost/api/workspaces/switch", { id: "alpha" }));
			assert.equal(res.status, 409);
			const body = await res.json() as { busyReasons: string[] };
			assert.ok(body.busyReasons.some((r) => /job/i.test(r)), `job reason present: ${JSON.stringify(body)}`);
		} finally {
			unregisterJobAbort("busy-job");
		}
		assert.deepEqual(ws.getBusyReasons(), []);
	});
});

describe("workspaces: archive / restore / permanent delete", () => {
	it("archives (registry persisted before the move), restores, and permanently deletes", async (t: TestContext) => {
		const temp = ws.createWorkspace({ name: "TempWS", mode: "fresh" });
		assert.equal(temp.id, "tempws");
		fs.mkdirSync(path.join(wsDir("tempws"), "chats"), { recursive: true });
		fs.writeFileSync(path.join(wsDir("tempws"), "chats", "t.json"), "{}");

		// default cannot be archived (400); PATCH rename works via the route.
		const archiveDefault = await wsIdRoute.DELETE(new Request("http://localhost/api/workspaces/default"), params("default"));
		assert.equal(archiveDefault.status, 400);
		const renamed = await wsIdRoute.PATCH(
			new Request("http://localhost/api/workspaces/alpha", { method: "PATCH", body: JSON.stringify({ name: "Alpha Renamed" }) }),
			params("alpha"),
		);
		assert.equal(renamed.status, 200);
		assert.equal(((await renamed.json()) as { workspace: { name: string } }).workspace.name, "Alpha Renamed");

		// The active workspace cannot be archived (409).
		await ws.switchWorkspace("tempws");
		const archiveActive = await wsIdRoute.DELETE(new Request("http://localhost/api/workspaces/tempws"), params("tempws"));
		assert.equal(archiveActive.status, 409);
		await ws.switchWorkspace("default");

		// Ordering proof: at the moment the folder moves under _archived/,
		// the persisted registry must ALREADY have dropped tempws.
		const originalRename = fs.renameSync;
		fs.renameSync = ((from: string, to: string) => {
			if (String(to).includes("_archived")) {
				const onDisk = readJson(registryPath) as { workspaces: { id: string }[] };
				assert.ok(!onDisk.workspaces.some((w) => w.id === "tempws"), "registry persisted before the folder move");
			}
			return originalRename(from, to);
		}) as typeof fs.renameSync;
		let archiveId: string;
		try {
			const res = await wsIdRoute.DELETE(new Request("http://localhost/api/workspaces/tempws"), params("tempws"));
			assert.equal(res.status, 200);
			const body = await res.json() as { archived: { archiveId: string; id: string } };
			assert.equal(body.archived.id, "tempws");
			archiveId = body.archived.archiveId;
		} finally {
			fs.renameSync = originalRename;
		}
		t.assert.ok(archiveId!);
		assert.equal(fs.existsSync(wsDir("tempws")), false, "folder moved away");
		assert.equal(fs.existsSync(path.join(TMP, "workspaces", "_archived", archiveId!, ".workspace-meta.json")), true);
		assert.equal(ws.listWorkspaces().archived[0]?.archiveId, archiveId);
		assert.ok(!ws.listWorkspaces().workspaces.some((w) => w.id === "tempws"));

		// Restore brings the folder + registration back.
		const restored = await restoreRoute.POST(new Request("http://localhost/api/workspaces/x/restore", { method: "POST" }), params(archiveId!));
		assert.equal(restored.status, 200);
		assert.equal(((await restored.json()) as { workspace: { id: string } }).workspace.id, "tempws");
		assert.equal(fs.existsSync(path.join(wsDir("tempws"), "chats", "t.json")), true);
		assert.equal(ws.listWorkspaces().archived.length, 0);

		// Archive again, then permanent-delete only under _archived/.
		const again = await wsIdRoute.DELETE(new Request("http://localhost/api/workspaces/tempws"), params("tempws"));
		const archiveId2 = ((await again.json()) as { archived: { archiveId: string } }).archived.archiveId;
		const sentinel = path.join(TMP, "sentinel.txt");
		fs.writeFileSync(sentinel, "keep me");
		const traversal = await wsIdRoute.DELETE(
			new Request("http://localhost/api/workspaces/x?permanent=1"),
			params("../sentinel"),
		);
		assert.equal(traversal.status, 400);
		assert.equal(fs.readFileSync(sentinel, "utf-8"), "keep me", "path traversal never deletes");

		const deleted = await wsIdRoute.DELETE(
			new Request(`http://localhost/api/workspaces/${archiveId2}?permanent=1`),
			params(archiveId2),
		);
		assert.equal(deleted.status, 200);
		assert.equal(fs.existsSync(path.join(TMP, "workspaces", "_archived", archiveId2)), false);
		assert.equal(ws.listWorkspaces().archived.length, 0);
		const gone = await wsIdRoute.DELETE(
			new Request(`http://localhost/api/workspaces/${archiveId2}?permanent=1`),
			params(archiveId2),
		);
		assert.equal(gone.status, 404);
	});
});

describe("workspaces: corrupt/missing registry self-healing", () => {
	it("recovers workspace directories from a corrupt or missing workspaces.json", () => {
		const heal = ws.createWorkspace({ name: "HealMe", mode: "fresh" });
		assert.equal(heal.id, "healme");
		fs.mkdirSync(path.join(wsDir("healme"), "chats"), { recursive: true });
		fs.writeFileSync(path.join(wsDir("healme"), "chats", "h.json"), "{}");

		fs.writeFileSync(registryPath, "{not json");
		ws.initWorkspaces();
		const afterCorrupt = ws.listWorkspaces();
		assert.ok(afterCorrupt.workspaces.some((w) => w.id === "healme"), "healme recovered from disk scan");
		assert.ok(afterCorrupt.workspaces.some((w) => w.id === "default"), "default guaranteed");
		assert.equal(afterCorrupt.activeId, "default");
		assert.equal(afterCorrupt.workspaces.find((w) => w.id === "healme")!.sessionCount, 1);
		assert.equal((readJson(registryPath) as { activeId: string }).activeId, "default", "repaired registry persisted");

		fs.rmSync(registryPath);
		const afterMissing = ws.listWorkspaces();
		assert.ok(afterMissing.workspaces.some((w) => w.id === "healme"), "missing registry heals the same way");
		assert.equal(fs.existsSync(registryPath), true, "registry rewritten");
		assert.equal(config.getActiveWorkspaceId(), "default");
	});

	it("rejects invalid/traversal ids in workspaces.json and heals from disk", () => {
		const prev = fs.readFileSync(registryPath, "utf-8");
		try {
			fs.writeFileSync(
				registryPath,
				JSON.stringify({
					version: 1,
					activeId: "../evil",
					workspaces: [
						{ id: "default", name: "Default", createdAt: new Date().toISOString(), authMode: "shared" },
						{ id: "../evil", name: "Evil", createdAt: new Date().toISOString(), authMode: "shared" },
						{ id: "_archived", name: "Archived", createdAt: new Date().toISOString(), authMode: "shared" },
					],
				}),
			);
			const healed = ws.listWorkspaces();
			assert.equal(healed.activeId, "default");
			assert.equal(healed.workspaces.some((w) => w.id === "../evil"), false);
			assert.equal(healed.workspaces.some((w) => w.id === "_archived"), false);
		} finally {
			fs.writeFileSync(registryPath, prev);
		}
	});
});

describe("workspaces: security, concurrency, and slug collision hardening", () => {
	it("denies reads of inactive and archived isolated workspaces' credentials in isSensitivePath", async () => {
		const { isSensitivePath } = await import("../src/agent/tools/fs-shared.ts");
		assert.equal(isSensitivePath(path.join(TMP, "workspaces", "other", "auth.json")), true);
		assert.equal(isSensitivePath(path.join(TMP, "workspaces", "other", "chatgpt-credentials.json")), true);
		assert.equal(isSensitivePath(path.join(TMP, "workspaces", "other", "plugin-data", "p1", "data", "credentials.json")), true);
		assert.equal(isSensitivePath(path.join(TMP, "workspaces", "other", "core-plugin-data", "c1", "credentials.json")), true);
		assert.equal(isSensitivePath(path.join(TMP, "workspaces", "_archived", "other-123", "auth.json")), true);
		assert.equal(isSensitivePath(path.join(TMP, "workspaces", "_archived", "other-123", "plugin-data", "p1", "data", "credentials.json")), true);
		// Learning data in another workspace remains readable.
		assert.equal(isSensitivePath(path.join(TMP, "workspaces", "other", "chats", "c1.json")), false);
	});

	it("returns 409 for duplicate workspace names and skips both disk and registered slug collisions", () => {
		const created = ws.createWorkspace({ name: "Collide", mode: "fresh" });
		assert.throws(
			() => ws.createWorkspace({ name: "collide", mode: "fresh" }),
			(e: unknown) => e instanceof ws.WorkspaceError && e.status === 409,
		);
		// Seed orphaned collide-2 on disk and registered collide-3 in registry.
		fs.mkdirSync(wsDir("collide-2"), { recursive: true });
		const reg = readJson(registryPath) as { version: 1; activeId: string; workspaces: { id: string; name: string; createdAt: string; authMode: string }[] };
		reg.workspaces.push({ id: "collide-3", name: "Collide Three", createdAt: new Date().toISOString(), authMode: "shared" });
		fs.writeFileSync(registryPath, JSON.stringify(reg, null, "\t"));

		const fourth = ws.createWorkspace({ name: "Collide!", mode: "fresh" });
		assert.equal(fourth.id, "collide-4", "must skip both disk collide-2 and registered collide-3");

		// Clean up.
		fs.rmSync(wsDir("collide-2"), { recursive: true, force: true });
		const a1 = ws.archiveWorkspace(created.id);
		const a2 = ws.archiveWorkspace("collide-3");
		const a3 = ws.archiveWorkspace(fourth.id);
		for (const a of [a1, a2, a3]) ws.permanentlyDeleteArchivedWorkspace(a.archiveId);
	});

	it("refuses concurrent switchWorkspace calls while a switch is in flight", async () => {
		const target = ws.createWorkspace({ name: "SwitchLock", mode: "fresh" });
		const g = globalThis as typeof globalThis & { __lhWorkspaceSwitchInFlight?: boolean };
		g.__lhWorkspaceSwitchInFlight = true;
		try {
			assert.ok(ws.getBusyReasons().includes("A workspace switch is already in progress"));
			await assert.rejects(
				() => ws.switchWorkspace(target.id),
				(e: unknown) => e instanceof ws.WorkspaceBusyError && e.status === 409,
			);
		} finally {
			delete g.__lhWorkspaceSwitchInFlight;
			const a = ws.archiveWorkspace(target.id);
			ws.permanentlyDeleteArchivedWorkspace(a.archiveId);
		}
	});

	it("refuses archive/restore/permanent-delete when _archived is a symlink", () => {
		const target = ws.createWorkspace({ name: "SymCheck", mode: "fresh" });
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ws-outside-"));
		const archivedPath = path.join(TMP, "workspaces", "_archived");
		const hadArchived = fs.existsSync(archivedPath);
		const backup = `${archivedPath}.bak`;
		if (hadArchived) fs.renameSync(archivedPath, backup);
		fs.symlinkSync(outside, archivedPath);
		try {
			assert.throws(
				() => ws.archiveWorkspace(target.id),
				(e: unknown) => e instanceof ws.WorkspaceError && e.status === 400,
			);
			assert.throws(
				() => ws.restoreWorkspace("fake-archive"),
				(e: unknown) => e instanceof ws.WorkspaceError && e.status === 400,
			);
			assert.throws(
				() => ws.permanentlyDeleteArchivedWorkspace("fake-archive"),
				(e: unknown) => e instanceof ws.WorkspaceError && e.status === 400,
			);
		} finally {
			fs.unlinkSync(archivedPath);
			if (hadArchived) fs.renameSync(backup, archivedPath);
			fs.rmSync(outside, { recursive: true, force: true });
			const a = ws.archiveWorkspace(target.id);
			ws.permanentlyDeleteArchivedWorkspace(a.archiveId);
		}
	});
});
