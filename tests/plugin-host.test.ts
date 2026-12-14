import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { createPluginHost, isPluginHostError, PluginHostError } from "../src/server/plugin-host.ts";
import type { PluginHostDependencies } from "../src/server/plugin-host.ts";
import type { PluginBackendContext, PluginLearningData, PluginInference } from "../src/core/plugins.ts";
import type { PluginAgentService } from "../src/core/plugin-agents.ts";
import type { PluginWorkerService } from "../src/core/plugin-workers.ts";
import type { ServerEvent } from "../src/core/events.ts";
import { createPluginWorkerService } from "../src/agent/plugin-workers.ts";
import { createPluginTaskRecordStore } from "../src/store/plugin-task-records.ts";
import { createWorkspaceStore } from "../src/store/workspaces.ts";
import { createWorkspaceService } from "../src/server/workspaces.ts";
import { createPluginWorkspaceStateStore } from "../src/store/plugin-workspace-state.ts";

function fixture(t: TestContext) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-host-"));
	const directory = path.join(root, "plugins");
	fs.mkdirSync(directory);
	fs.writeFileSync(path.join(root, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const listeners = new Set<(event: ServerEvent) => void>();
	const history: string[] = [];
	const notifications: unknown[] = [];
	const workspaces = createWorkspaceService({ store: createWorkspaceStore(path.join(root, "workspaces")) });
	let servicesCreated = 0;
	const deps: PluginHostDependencies = {
		directory, appVersion: "0.3.7", workspaces, workspaceStateStore: createPluginWorkspaceStateStore(),
		createServices() {
			servicesCreated++;
			return { learning: { directory: root, history } as unknown as PluginLearningData, inference: {} as PluginInference,
				agents: { dispose: async () => { history.push("agents"); } } as PluginAgentService,
				workers: { dispose: async () => { history.push("workers"); } } as PluginWorkerService,
				createBackgroundTool() { throw new Error("Unexpected background tool in host fixture"); } };
		},
		subscribeEvents(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		onNotification: n => notifications.push(n),
	};
	const host = createPluginHost(deps);
	t.after(() => host.dispose());
	function plugin(id = "example", extra: Record<string, unknown> = {}, backend = "exports.activate = ctx => { ctx.handle('context', () => ctx); };") {
		const dir = path.join(directory, id, "dist"); fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.3.0", backend: "backend.cjs", ...extra }));
		fs.writeFileSync(path.join(dir, "backend.cjs"), backend);
		return dir;
	}
	return { root, directory, host, deps, workspaces, plugin, history, notifications, listeners, servicesCreated: () => servicesCreated };
}
const status = (expected: number) => (e: unknown) => isPluginHostError(e) && e.status === expected;

test("host error brand is process-stable, shape-checked and rejects arbitrary numeric status", () => {
	assert.equal(isPluginHostError(new PluginHostError(404, "missing")), true);
	class OtherModuleHostError extends Error {
		constructor(public status: number, message: string) {
			super(message); Object.defineProperty(this, Symbol.for("learnharness.plugin-host-error"), { value: true });
		}
	}
	assert.equal(isPluginHostError(new OtherModuleHostError(409, "unavailable")), true);
	for (const value of [new Error("ordinary"), { status: 400, message: "unbranded" }, new PluginHostError(200, "success"), new PluginHostError(499, "not allowed"), { [Symbol.for("learnharness.plugin-host-error")]: true, status: 404, message: 42 }]) assert.equal(isPluginHostError(value), false);
});

test("factory has no IO; disabled discovery never evaluates backend; broken packages remain visible", async t => {
	const f = fixture(t);
	const absent = path.join(f.root, "absent");
	const unused = createPluginHost({ ...f.deps, directory: absent });
	assert.equal(fs.existsSync(absent), false); await unused.dispose();
	f.plugin("example", {}, "throw new Error('evaluated disabled code')");
	f.plugin("future", { apiVersion: 2 });
	const broken = f.plugin("broken"); fs.writeFileSync(path.join(broken, "manifest.json"), "{broken");
	f.plugin("newer", { minAppVersion: "1.0.0" });
	await Promise.all([f.host.initialize(), f.host.initialize()]);
	assert.equal(f.servicesCreated(), 0);
	assert.equal(f.host.list().find(p => p.id === "example")?.status, "disabled");
	assert.equal(f.host.list().filter(p => p.status === "error").length, 3);
	await f.host.setEnabled("example", true);
	assert.match(f.host.list().find(p => p.id === "example")!.error!, /evaluated disabled code/);
	assert.equal(f.history.at(-1), "agents");
});

test("backend modes are validated, projected only while active, and initialize independent workspace state", async t => {
	const f = fixture(t);
	f.plugin("modes", {}, `exports.activate = ctx => {
	  ctx.registerMode({ id: "memory-lab", name: "Memory Lab", description: "Practice recall", category: "Practice", tags: ["memory"], initializeWorkspace: ({ workspace, storage }) => storage.set("seed", { id: workspace.id }) });
	  ctx.registerMode({ id: "tree-lab", name: "Tree Lab", description: "Explore trees", category: "Visual", initializeWorkspace() {} });
	};`);
	await f.host.initialize();
	await f.host.setEnabled("modes", true);
	assert.deepEqual(f.host.modes().map(mode => mode.id), ["memory-lab", "tree-lab"]);
	const first = await f.host.createWorkspace({ pluginId: "modes", modeId: "memory-lab" });
	const second = await f.host.createWorkspace({ pluginId: "modes", modeId: "memory-lab" });
	assert.notEqual(first.id, second.id);
	assert.equal(f.host.workspaceAvailability(first), "available");
	assert.deepEqual(f.host.workspaceState(first.id, "seed", "get"), { found: true, value: { id: first.id } });
	assert.deepEqual(f.host.workspaceState(second.id, "seed", "get"), { found: true, value: { id: second.id } });
	await f.host.setEnabled("modes", false);
	assert.equal(f.host.workspaceAvailability(first), "plugin-disabled");
	assert.deepEqual(f.host.modes(), []);
	await assert.rejects(f.host.createWorkspace({ pluginId: "modes", modeId: "memory-lab" }), status(409));
});

test("failed mode initialization rolls back persisted state and host record", async t => {
	const f = fixture(t);
	f.plugin("rollback", {}, `exports.activate = ctx => ctx.registerMode({ id: "broken", name: "Broken", description: "Test", category: "Test", initializeWorkspace: ({ storage }) => { storage.set("partial", true); throw new Error("init exploded"); } });`);
	await f.host.initialize(); await f.host.setEnabled("rollback", true);
	await assert.rejects(f.host.createWorkspace({ pluginId: "rollback", modeId: "broken" }), /init exploded.*rolled back/);
	assert.deepEqual(f.workspaces.list().workspaces, []);
});

test("rollback failures are reported and leave a workspace record for recovery", async t => {
	const f = fixture(t);
	const original = f.deps.workspaceStateStore!;
	f.deps.workspaceStateStore = { ...original, remove() { throw new Error("namespace locked"); } };
	f.plugin("rollback", {}, `exports.activate = ctx => ctx.registerMode({ id: "broken", name: "Broken", description: "Test", category: "Test", initializeWorkspace() { throw new Error("init exploded"); } });`);
	await f.host.initialize(); await f.host.setEnabled("rollback", true);
	let failure: unknown;
	try { await f.host.createWorkspace({ pluginId: "rollback", modeId: "broken" }); } catch (error) { failure = error; }
	assert.match((failure as Error).message, /init exploded.*namespace locked.*remains identifiable/);
	assert.equal(f.workspaces.list().workspaces.length, 1);
});

test("runtime availability distinguishes a removed mode and a missing plugin", async t => {
	const f = fixture(t);
	f.plugin("availability", {}, `let off; exports.activate = ctx => { off = ctx.registerMode({ id: "one", name: "One", description: "Test", category: "Test", initializeWorkspace() {} }); ctx.handle('remove-mode', () => off()); };`);
	await f.host.initialize(); await f.host.setEnabled("availability", true);
	const workspace = await f.host.createWorkspace({ pluginId: "availability", modeId: "one" });
	await f.host.call("availability", "remove-mode", null);
	assert.equal(f.host.workspaceAvailability(workspace), "mode-missing");
	assert.equal(f.host.workspaceAvailability({ ...workspace, pluginId: "gone" }), "plugin-missing");
});

test("P2.2: duplicate registration of the same mode is rejected and propagates to caller", async t => {
	const f = fixture(t);
	f.plugin("dup-mode", {}, `exports.activate = ctx => {
		const def = { id: "same", name: "Same", description: "Desc", category: "Test", initializeWorkspace() {} };
		ctx.registerMode(def);
		ctx.registerMode(def);
	};`);
	await f.host.initialize();
	await f.host.setEnabled("dup-mode", true);
	const plugin = f.host.list().find(p => p.id === "dup-mode")!;
	assert.equal(plugin.status, "error");
	assert.match(plugin.error!, /Duplicate plugin mode: same/);
	assert.deepEqual(f.host.modes(), []);
});

test("P2.3: mode registration with invalid ID is rejected and propagates to caller", async t => {
	const f = fixture(t);
	f.plugin("bad-id-mode", {}, `exports.activate = ctx => {
		ctx.registerMode({ id: "../escape", name: "Bad ID", description: "Desc", category: "Test", initializeWorkspace() {} });
	};`);
	await f.host.initialize();
	await f.host.setEnabled("bad-id-mode", true);
	const plugin = f.host.list().find(p => p.id === "bad-id-mode")!;
	assert.equal(plugin.status, "error");
	assert.match(plugin.error!, /Mode id/);
	assert.deepEqual(f.host.modes(), []);
});

test("P2.4: mode registration with invalid metadata is rejected and propagates to caller", async t => {
	const f = fixture(t);
	f.plugin("bad-meta-mode", {}, `exports.activate = ctx => {
		ctx.registerMode({ id: "bad-meta", name: "", description: "Desc", category: "Test", initializeWorkspace() {} });
	};`);
	await f.host.initialize();
	await f.host.setEnabled("bad-meta-mode", true);
	const plugin = f.host.list().find(p => p.id === "bad-meta-mode")!;
	assert.equal(plugin.status, "error");
	assert.match(plugin.error!, /Mode name/i);
	assert.deepEqual(f.host.modes(), []);
});

test("P2.5: plugin registering multiple valid modes exposes all of them", async t => {
	const f = fixture(t);
	f.plugin("multi-mode", {}, `exports.activate = ctx => {
		ctx.registerMode({ id: "mode-1", name: "Mode 1", description: "Desc 1", category: "A", initializeWorkspace() {} });
		ctx.registerMode({ id: "mode-2", name: "Mode 2", description: "Desc 2", category: "B", initializeWorkspace() {} });
	};`);
	await f.host.initialize();
	await f.host.setEnabled("multi-mode", true);
	assert.equal(f.host.list().find(p => p.id === "multi-mode")!.status, "active");
	assert.deepEqual(f.host.modes().map(m => m.id), ["mode-1", "mode-2"]);
});

test("P2.6: failing mode registration isolates failure without breaking other healthy plugins", async t => {
	const f = fixture(t);
	f.plugin("failing-mode", {}, `exports.activate = ctx => {
		ctx.registerMode({ id: "../invalid", name: "Invalid", description: "Desc", category: "Test", initializeWorkspace() {} });
	};`);
	f.plugin("healthy-plugin", {}, `exports.activate = ctx => {
		ctx.registerMode({ id: "good-mode", name: "Good Mode", description: "Desc", category: "Test", initializeWorkspace() {} });
		ctx.handle("ping", () => "pong");
	};`);
	await f.host.initialize();
	await f.host.setEnabled("failing-mode", true);
	await f.host.setEnabled("healthy-plugin", true);
	assert.equal(f.host.list().find(p => p.id === "failing-mode")!.status, "error");
	assert.equal(f.host.list().find(p => p.id === "healthy-plugin")!.status, "active");
	assert.deepEqual(f.host.modes().map(m => m.id), ["good-mode"]);
	assert.equal(await f.host.call("healthy-plugin", "ping", null), "pong");
});

test("P2.7: legacy v1 plugin that does not call registerMode activates normally", async t => {
	const f = fixture(t);
	f.plugin("legacy-v1", {}, `exports.activate = ctx => {
		ctx.handle("hello", () => "world");
	};`);
	await f.host.initialize();
	await f.host.setEnabled("legacy-v1", true);
	assert.equal(f.host.list().find(p => p.id === "legacy-v1")!.status, "active");
	assert.equal(await f.host.call("legacy-v1", "hello", null), "world");
	assert.deepEqual(f.host.modes(), []);
});

test("workspace deletion coordinates plugin state, metadata, and deletion callback", async t => {
	const f = fixture(t);
	let deletedPlacementId: string | undefined;
	f.deps.onWorkspaceDeleted = id => { deletedPlacementId = id; };
	f.plugin("del-plugin", {}, `exports.activate = ctx => {
		ctx.registerMode({
			id: "del-mode",
			name: "Delete Mode",
			description: "Mode for delete test",
			category: "Test",
			initializeWorkspace: ({ storage }) => {
				storage.set("workspace-key", { ready: true });
			},
		});
	};`);
	await f.host.initialize();
	await f.host.setEnabled("del-plugin", true);

	const ws = await f.host.createWorkspace({ pluginId: "del-plugin", modeId: "del-mode" });
	assert.deepEqual(f.host.workspaceState(ws.id, "workspace-key", "get"), { found: true, value: { ready: true } });
	assert.ok(f.workspaces.read(ws.id));

	// Successful deletion
	await f.host.deleteWorkspace(ws.id);
	assert.equal(f.workspaces.read(ws.id), null);
	assert.throws(() => f.host.workspaceState(ws.id, "workspace-key", "get"), status(404));
	assert.equal(deletedPlacementId, ws.id);

	// Deleting a non-existent workspace throws 404
	await assert.rejects(f.host.deleteWorkspace(ws.id), status(404));

	// Deleting with an invalid ID throws 400
	await assert.rejects(f.host.deleteWorkspace("invalid-id"), status(400));
});

test("deletion phase 1 failure: state removal error leaves workspace metadata and placement intact", async t => {
	const f = fixture(t);
	let placementDeleted = false;
	f.deps.onWorkspaceDeleted = () => { placementDeleted = true; };
	f.plugin("del-phase1", {}, `exports.activate = ctx => {
		ctx.registerMode({
			id: "p1-mode", name: "P1 Mode", description: "Test", category: "Test",
			initializeWorkspace: ({ storage }) => { storage.set("key", "val"); },
		});
	};`);
	await f.host.initialize();
	await f.host.setEnabled("del-phase1", true);

	const ws = await f.host.createWorkspace({ pluginId: "del-phase1", modeId: "p1-mode" });
	const originalRemove = f.deps.workspaceStateStore!.remove;
	f.deps.workspaceStateStore!.remove = () => { throw new Error("State storage EPERM"); };

	let err: unknown;
	try {
		await f.host.deleteWorkspace(ws.id);
	} catch (e) {
		err = e;
	}
	assert.ok(isPluginHostError(err) && err.status === 500);
	assert.match(err.message, /Failed to delete plugin workspace state.*workspace metadata remains intact/i);

	// Verification of actual state: workspace metadata record is still present and indexed
	assert.ok(f.workspaces.read(ws.id), "Workspace record must still exist");
	assert.equal(placementDeleted, false, "Placement callback must not have run");

	f.deps.workspaceStateStore!.remove = originalRemove;
});

test("deletion phase 2 failure: metadata deletion error informs caller that plugin state was deleted", async t => {
	const f = fixture(t);
	let placementDeleted = false;
	f.deps.onWorkspaceDeleted = () => { placementDeleted = true; };
	f.plugin("del-phase2", {}, `exports.activate = ctx => {
		ctx.registerMode({
			id: "p2-mode", name: "P2 Mode", description: "Test", category: "Test",
			initializeWorkspace: ({ storage }) => { storage.set("key", "val"); },
		});
	};`);
	await f.host.initialize();
	await f.host.setEnabled("del-phase2", true);

	const ws = await f.host.createWorkspace({ pluginId: "del-phase2", modeId: "p2-mode" });
	const originalDelete = f.workspaces.delete;
	f.workspaces.delete = () => { throw new Error("Disk locked metadata failure"); };

	let err: unknown;
	try {
		await f.host.deleteWorkspace(ws.id);
	} catch (e) {
		err = e;
	}
	assert.ok(isPluginHostError(err) && err.status === 500);
	assert.match(err.message, /Failed to delete workspace metadata.*plugin state was already deleted; metadata remains/i);

	// Workspace metadata is still present
	assert.ok(f.workspaces.read(ws.id));
	// But plugin state was deleted
	assert.deepEqual(f.host.workspaceState(ws.id, "key", "get"), { found: false });
	assert.equal(placementDeleted, false, "Placement callback must not have run");

	f.workspaces.delete = originalDelete;
});

test("deletion phase 3 failure: placement removal error propagates without hiding failure", async t => {
	const f = fixture(t);
	f.deps.onWorkspaceDeleted = () => { throw new Error("Directory organization ENOSPC"); };
	f.plugin("del-phase3", {}, `exports.activate = ctx => {
		ctx.registerMode({
			id: "p3-mode", name: "P3 Mode", description: "Test", category: "Test",
			initializeWorkspace: ({ storage }) => { storage.set("key", "val"); },
		});
	};`);
	await f.host.initialize();
	await f.host.setEnabled("del-phase3", true);

	const ws = await f.host.createWorkspace({ pluginId: "del-phase3", modeId: "p3-mode" });

	let err: unknown;
	try {
		await f.host.deleteWorkspace(ws.id);
	} catch (e) {
		err = e;
	}
	assert.ok(isPluginHostError(err) && err.status === 500);
	assert.match(err.message, /Failed to remove workspace placement from directory.*workspace metadata and state were deleted/i);

	// Both metadata and state are gone
	assert.equal(f.workspaces.read(ws.id), null, "Workspace metadata was deleted");
	assert.deepEqual(f.workspaces.list().workspaces, []);
	assert.throws(() => f.host.workspaceState(ws.id, "key", "get"), status(404));
});

test("native backend path/require, fresh activations, reverse cleanup, stale callbacks and unregister guards", async t => {
	const f = fixture(t);
	const dir = f.plugin("example", {}, `
		const path = require('node:path');
		const helper = require('./helper.cjs');
		exports.activate = ctx => {
			ctx.handle('context', () => ctx);
			ctx.handle('native', () => [__filename, path.basename(__dirname), helper]);
			ctx.cleanup(() => ctx.learning.history.push('first'));
			ctx.cleanup(() => ctx.learning.history.push('second'));
			ctx.events.on(() => { ctx.events.emit('seen', 'event'); throw Error('isolated'); });
			return () => ctx.learning.history.push('returned');
		};`);
	fs.writeFileSync(path.join(dir, "helper.cjs"), "module.exports = 42");
	await f.host.initialize(); await f.host.setEnabled("example", true);
	assert.deepEqual(await f.host.call("example", "native"), [fs.realpathSync(path.join(dir, "backend.cjs")), "dist", 42]);
	const old = await f.host.call("example", "context") as PluginBackendContext;
	assert.throws(() => old.handle("bad/name", () => 0), /Invalid/);
	const off = old.handle("repeat", () => 1); off();
	old.handle("repeat", () => 2); off();
	assert.equal(await f.host.call("example", "repeat"), 2);
	assert.throws(() => old.handle("repeat", () => 3), /Duplicate/);
	const capturedListener = [...f.listeners][0]!;
	capturedListener({} as ServerEvent);
	assert.equal(f.notifications.length, 1);
	await f.host.setEnabled("example", false);
	assert.equal(old.signal.aborted, true);
	assert.deepEqual(f.history, ["returned", "second", "first", "workers", "agents"]);
	assert.equal(f.listeners.size, 0);
	await assert.rejects(f.host.call("example", "repeat"), status(409));
	old.events.emit("late"); capturedListener({} as ServerEvent);
	assert.equal(f.notifications.length, 1);
	assert.throws(() => old.handle("late", () => 0), /no longer active/);
	let lateCleaned = false; old.cleanup(() => { lateCleaned = true; }); assert.equal(lateCleaned, true);
	await f.host.setEnabled("example", true);
	assert.equal(f.servicesCreated(), 2);
	assert.notEqual(await f.host.call("example", "context"), old);
	old.events.emit("late-again"); assert.equal(f.notifications.length, 1);
});

test("activation failure tears down registered resources and exposes a diagnostic", async t => {
	const f = fixture(t);
	f.plugin("example", {}, `exports.activate = ctx => {
		ctx.cleanup(() => { ctx.learning.history.push('cleanup'); throw Error('cleanup failed'); });
		ctx.events.on(() => {}); ctx.handle('orphan', () => 1); throw Error('activation failed');
	};`);
	await f.host.initialize(); await f.host.setEnabled("example", true);
	assert.equal(f.listeners.size, 0);
	assert.deepEqual(f.history, ["cleanup", "workers", "agents"]);
	assert.match(f.host.list()[0]!.error!, /activation failed.*cleanup failed/);
	assert.equal(f.host.list()[0]!.enabled, true);
	await assert.rejects(f.host.call("example", "orphan"), status(409));
});

test("activation-owned workers are interrupted after abort and never replay on re-enable", async t => {
	const f = fixture(t); f.plugin();
	const original = f.deps.createServices;
	let engineRequests = 0, releases!: () => void;
	const gate = new Promise<void>(resolve => { releases = resolve; });
	f.deps.createServices = info => {
		const services = original(info);
		const workers = createPluginWorkerService({
			store: createPluginTaskRecordStore(path.join(info.dataDirectory, "tasks")), signal: info.signal,
			engineFor: async () => { engineRequests++; await gate; throw new Error("late engine rejection"); },
		});
		const dispose = workers.dispose.bind(workers);
		workers.dispose = async () => { assert.equal(info.signal.aborted, true); f.history.push("workers-after-abort"); await dispose(); };
		return { ...services, workers };
	};
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const old = await f.host.call("example", "context") as PluginBackendContext;
	old.workers.register({ id: "fixture-worker", instructions: "Offline fixture", resultSchema: { type: "null" } });
	const accepted = old.workers.start("fixture-worker", { requestId: "host-disposal", input: null, prompt: "Synthetic task", model: { provider: "faux", id: "offline" }, purpose: "background", maxTurns: 1 });
	const outcome = old.workers.wait(accepted.id);
	await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(engineRequests, 1);
	await f.host.setEnabled("example", false);
	assert.equal(old.signal.aborted, true); assert.equal((await outcome).status, "interrupted");
	assert.ok(f.history.includes("workers-after-abort"));
	assert.throws(() => old.workers.start("fixture-worker", { requestId: "late", input: null, prompt: "Late", model: { provider: "faux", id: "offline" }, purpose: "background", maxTurns: 1 }), /disposed|disabled/);
	releases(); await new Promise<void>(resolve => setImmediate(resolve));
	await f.host.setEnabled("example", true);
	const current = await f.host.call("example", "context") as PluginBackendContext;
	assert.notEqual(current.workers, old.workers);
	assert.equal(current.workers.get(accepted.id).status, "interrupted");
	assert.equal(current.workers.get(accepted.id).error?.code, "interrupted");
	assert.equal(engineRequests, 1, "reactivation reads history without restarting work");
});

test("background-tool factory delegates to the activation service and rejects stale contexts", async t => {
	const f = fixture(t); f.plugin(); const original = f.deps.createServices;
	let factoryCalls = 0;
	f.deps.createServices = info => ({ ...original(info), createBackgroundTool(context, definition) {
		assert.deepEqual(context, { chatId: "synthetic", agent: "teacher" }); factoryCalls++;
		return { ...definition, execute: async () => ({ content: [{ type: "text", text: "fixture" }], details: null }) };
	} });
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	const definition = { name: "fixture_background", label: "Fixture", description: "Offline fixture", parameters: { type: "object" }, workerId: "worker",
		prepare: () => ({ input: null, prompt: "Synthetic", model: { provider: "faux", id: "offline" }, maxTurns: 1 }), format: () => ({ text: "Synthetic result" }) };
	assert.equal(ctx.createBackgroundTool({ chatId: "synthetic", agent: "teacher" }, definition).name, "fixture_background");
	await f.host.setEnabled("example", false);
	assert.throws(() => ctx.createBackgroundTool({ chatId: "synthetic", agent: "teacher" }, definition), /no longer active/);
	assert.equal(factoryCalls, 1);
});

test("frontend-only assets are explicitly allowlisted, immutable by revision, and fail closed on symlinks", async t => {
	const f = fixture(t);
	const dir = f.plugin("example", { backend: undefined, main: "main.js", styles: "style.css" });
	fs.writeFileSync(path.join(dir, "main.js"), "export const version = 1");
	fs.writeFileSync(path.join(dir, "style.css"), "body{}");
	fs.writeFileSync(path.join(dir, ".env"), "SECRET");
	fs.mkdirSync(path.join(dir, "assets"));
	fs.writeFileSync(path.join(dir, "assets", "image.svg"), "<svg/>");
	fs.mkdirSync(path.join(dir, "data")); fs.writeFileSync(path.join(dir, "data", "private.json"), "{}");
	await f.host.initialize();
	assert.throws(() => f.host.asset("example", ["main.js"]), status(409));
	await f.host.setEnabled("example", true);
	assert.equal(f.servicesCreated(), 0);
	assert.equal(f.host.list()[0]!.status, "active");
	assert.match(f.host.asset("example", ["main.js"]).contentType, /javascript/);
	assert.equal(f.host.asset("example", ["assets", "image.svg"]).contentType, "image/svg+xml");
	for (const parts of [["backend.cjs"], [".env"], ["data", "private.json"], ["manifest.json"], ["assets", "..", "main.js"], ["assets/image.svg"], ["%2e%2e"], ["assets", ".env"]]) assert.throws(() => f.host.asset("example", parts));
	const revision = f.host.list()[0]!.revision;
	fs.writeFileSync(path.join(dir, "main.js"), "export const version = 2");
	await f.host.refresh();
	assert.match(f.host.list()[0]!.error!, /Restart required/);
	assert.equal(f.host.list()[0]!.revision, revision);
	assert.equal(Buffer.from(f.host.asset("example", ["main.js"]).bytes).toString(), "export const version = 1");
	fs.unlinkSync(path.join(dir, "assets", "image.svg"));
	fs.symlinkSync(path.join(dir, "data", "private.json"), path.join(dir, "assets", "image.svg"));
	assert.throws(() => f.host.asset("example", ["assets", "image.svg"]), status(404));
	fs.rmSync(path.join(dir, "assets"), { recursive: true });
	fs.symlinkSync(path.join(dir, "data"), path.join(dir, "assets"));
	assert.throws(() => f.host.asset("example", ["assets", "private.json"]), status(404));
	await f.host.setEnabled("example", false); await f.host.setEnabled("example", true);
	assert.equal(f.host.list()[0]!.status, "error");
});

test("state persistence, corrupt/future state refusal, atomic writes, and refresh discovery", async t => {
	const f = fixture(t); f.plugin();
	await Promise.all([f.host.initialize(), f.host.setEnabled("example", true), f.host.setEnabled("example", false), f.host.setEnabled("example", true)]);
	assert.equal(f.servicesCreated(), 2);
	const statePath = path.join(f.root, "plugins-state.json");
	assert.deepEqual(JSON.parse(fs.readFileSync(statePath, "utf8")), { version: 1, enabled: { example: true }, communityEnabled: true, catalog: {} });
	assert.equal(fs.readdirSync(f.root).some(p => p.endsWith(".tmp")), false);
	const restarted = createPluginHost(f.deps); t.after(() => restarted.dispose());
	await restarted.initialize(); assert.equal(restarted.list()[0]!.status, "active");
	f.plugin("new-package"); await f.host.refresh();
	assert.equal(f.host.list().find(p => p.id === "new-package")?.status, "disabled");
	for (const bad of ['{"version":2,"enabled":{}}', "{broken", '{"version":1,"enabled":{"example":"true"}}']) {
		fs.writeFileSync(statePath, bad);
		await assert.rejects(f.host.setEnabled("example", false));
		assert.equal(fs.readFileSync(statePath, "utf8"), bad);
		const broken = createPluginHost(f.deps); await assert.rejects(broken.initialize()); await broken.dispose();
		assert.equal(fs.readFileSync(statePath, "utf8"), bad);
	}
});

test("backend edits are restart-only; stale module is not replaced by refresh or toggles", async t => {
	const f = fixture(t); const dir = f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const revision = f.host.list()[0]!.revision;
	fs.writeFileSync(path.join(dir, "backend.cjs"), "throw Error('new code must not execute')");
	await f.host.refresh();
	assert.equal(f.host.list()[0]!.revision, revision);
	assert.match(f.host.list()[0]!.error!, /Restart required/);
	assert.ok(await f.host.call("example", "context"));
	await f.host.setEnabled("example", false); await f.host.setEnabled("example", true);
	assert.equal(f.host.list()[0]!.status, "error");
	assert.match(f.host.list()[0]!.error!, /Restart required/);
});

test("dispose/disable abort cooperative pending activation and disposed host rejects all work", async t => {
	const f = fixture(t);
	f.plugin("example", {}, `exports.activate = async ctx => { ctx.handle('context', () => ctx); await new Promise(resolve => ctx.signal.addEventListener('abort', resolve, {once:true})); };`);
	await f.host.initialize();
	const enabling = f.host.setEnabled("example", true);
	// A service factory resolves the synchronization point without timing/sleeps.
	let started!: () => void;
	const startedPromise = new Promise<void>(r => { started = r; });
	const original = f.deps.createServices;
	f.deps.createServices = info => { const services = original(info); started(); return services; };
	await startedPromise;
	await Promise.all([enabling, f.host.setEnabled("example", false)]);
	assert.equal(f.host.list()[0]!.status, "disabled");
	let startedAgain!: () => void;
	const again = new Promise<void>(r => { startedAgain = r; });
	f.deps.createServices = info => { const services = original(info); startedAgain(); return services; };
	const nextEnable = f.host.setEnabled("example", true); await again;
	await Promise.all([nextEnable, f.host.dispose(), f.host.dispose()]);
	await assert.rejects(f.host.initialize(), status(503));
	await assert.rejects(f.host.refresh(), status(503));
	await assert.rejects(f.host.call("example", "context"), status(503));
	await assert.rejects(f.host.setEnabled("example", true), status(503));
	assert.throws(() => f.host.list(), status(503));
});

test("fixed dist loads only built code and keeps data and source outside the package", async t => {
	const f = fixture(t), code = f.plugin(), root = path.dirname(code);
	fs.mkdirSync(path.join(root, "src"));
	fs.writeFileSync(path.join(root, "src", "private.js"), "source, not a public asset");
	fs.writeFileSync(path.join(root, "package.json"), '{"scripts":{"build":"example"}}');
	fs.writeFileSync(path.join(root, "manifest.json"), "unbuilt source metadata is not loaded");
	fs.writeFileSync(path.join(root, "backend.cjs"), "throw Error('root code must not run')");
	fs.mkdirSync(path.join(root, "data"));
	fs.writeFileSync(path.join(root, "data", "records.json"), '{"progress":42}');
	fs.mkdirSync(path.join(code, "data"));
	fs.writeFileSync(path.join(code, "data", "records.json"), "wrong location");
	let servicePaths: { directory: string; dataDirectory: string } | undefined;
	const original = f.deps.createServices;
	f.deps.createServices = info => { servicePaths = info; return original(info); };
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	assert.equal(ctx.directory, code);
	assert.equal(ctx.dataDirectory, path.join(path.dirname(f.directory), "plugin-data", "example"));
	assert.equal(fs.existsSync(path.join(root, "data")), false, "legacy writable data is moved out of the removable package directory");
	assert.equal(servicePaths?.directory, code);
	assert.equal(servicePaths?.dataDirectory, ctx.dataDirectory);
	assert.equal(fs.readFileSync(path.join(ctx.dataDirectory, "records.json"), "utf8"), '{"progress":42}');
	const revision = f.host.list()[0]!.revision;
	fs.writeFileSync(path.join(root, "src", "private.js"), "edited source");
	fs.writeFileSync(path.join(root, "package.json"), '{"scripts":{"build":"changed"}}');
	fs.writeFileSync(path.join(ctx.dataDirectory, "records.json"), '{"progress":43}');
	await f.host.refresh();
	assert.equal(f.host.list()[0]!.revision, revision, "only dist contributes to the code revision");
	assert.equal(f.host.list()[0]!.error, undefined);
	for (const segments of [["src", "private.js"], ["package.json"], ["data", "records.json"], ["..", "data", "records.json"]]) {
		assert.throws(() => f.host.asset("example", segments));
	}
	fs.rmSync(code, { recursive: true });
	assert.equal(fs.readFileSync(path.join(ctx.dataDirectory, "records.json"), "utf8"), '{"progress":43}', "cleaning dist preserves user progress");
	assert.equal(fs.readFileSync(path.join(root, "src", "private.js"), "utf8"), "edited source");
});

test("root-only packages are not executed and missing builds explain the fixed dist requirement", async t => {
	const f = fixture(t), code = f.plugin(), root = path.dirname(code);
	for (const name of fs.readdirSync(code)) fs.renameSync(path.join(code, name), path.join(root, name));
	fs.rmdirSync(code);
	await f.host.initialize();
	assert.equal(f.host.list()[0]!.status, "error");
	assert.match(f.host.list()[0]!.error!, /dist\/manifest\.json/);
	await f.host.setEnabled("example", true);
	assert.equal(f.host.list()[0]!.status, "error");
	assert.equal(f.servicesCreated(), 0, "no fallback to root-level code");
	assert.equal(fs.existsSync(path.join(root, "data")), false);
});

test("an unbuilt project is discovered on its first build without a restart or registration", async t => {
	const f = fixture(t), root = path.join(f.directory, "example");
	fs.mkdirSync(path.join(root, "src"), { recursive: true });
	await f.host.initialize();
	assert.match(f.host.list()[0]!.error!, /dist\/manifest\.json/);
	await f.host.refresh();
	assert.doesNotMatch(f.host.list()[0]!.error!, /Restart required/, "no code was ever loaded");
	f.plugin();
	await f.host.refresh();
	assert.equal(f.host.list()[0]!.status, "disabled");
	assert.equal(f.host.list()[0]!.error, undefined);
	await f.host.setEnabled("example", true);
	assert.ok(await f.host.call("example", "context"));
	assert.equal(fs.existsSync(path.join(path.dirname(f.directory), "plugin-data", "example")), true);
	assert.equal(fs.existsSync(path.join(root, "dist", "data")), false);
});

test("symlinked plugin roots and build directories cannot be activated", async t => {
	for (const target of ["root", "dist"]) {
		const f = fixture(t), code = f.plugin(), root = path.dirname(code);
		const from = target === "root" ? root : code, outside = path.join(f.root, "outside");
		fs.renameSync(from, outside); fs.symlinkSync(outside, from);
		await f.host.initialize(); await f.host.setEnabled("example", true);
		assert.equal(f.host.list()[0]!.status, "error", target);
		assert.match(f.host.list()[0]!.error!, /Unsafe/, target);
		assert.equal(f.servicesCreated(), 0, target);
		assert.equal(fs.existsSync(path.join(outside, "data")), false, target);
	}
});

test("asset access rejects a plugin-root symlink introduced after discovery", async t => {
	const f = fixture(t), code = f.plugin("example", { backend: undefined, main: "main.js" }), root = path.dirname(code);
	fs.writeFileSync(path.join(code, "main.js"), "export const safe = true");
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const outside = path.join(f.root, "outside"); fs.renameSync(root, outside); fs.symlinkSync(outside, root);
	assert.throws(() => f.host.asset("example", ["main.js"]), status(404));
});

test("expected transport errors are typed; arbitrary handler failures remain server exceptions", async t => {
	const f = fixture(t); f.plugin(); await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	ctx.handle("fail", () => { throw Error("plugin failure"); });
	await assert.rejects(f.host.call("example", "fail"), e => e instanceof Error && !(e instanceof PluginHostError));
	await assert.rejects(f.host.call("missing", "context"), status(404));
	await assert.rejects(f.host.call("example", "missing"), status(404));
	await assert.rejects(f.host.call("example", "../bad"), status(400));
});

const documentResult = { name: "lesson.txt", markdown: "A local fact.", notices: [] as string[] };
const documentRequest = (signal?: AbortSignal) => {
	const form = new FormData(); form.append("file", new File([documentResult.markdown], documentResult.name));
	return new Request("http://localhost/api/plugins/example/documents/markdown", { method: "POST", body: form, signal });
};
function deferredDocument() {
	let resolve!: (value: typeof documentResult) => void;
	const promise = new Promise<typeof documentResult>(yes => { resolve = yes; });
	return { promise, resolve };
}

test("document conversion requires a live plugin before consuming the upload and does not require a backend", async t => {
	const f = fixture(t);
	const code = f.plugin("example", { backend: undefined, main: "main.js" });
	fs.writeFileSync(path.join(code, "main.js"), "export function activate() {}");
	let calls = 0;
	f.deps.convertDocument = async (request, signal) => {
		calls++; assert.equal(signal.aborted, false);
		const form = await request.formData(); assert.ok(form.get("file") instanceof File);
		return documentResult;
	};
	await f.host.initialize();
	for (const [id, expected] of [["missing", 404], ["example", 409]] as const) {
		const request = documentRequest();
		await assert.rejects(f.host.convertDocument(id, request), status(expected));
		assert.equal(request.bodyUsed, false);
	}
	assert.equal(calls, 0);
	await f.host.setEnabled("example", true);
	assert.deepEqual(await f.host.convertDocument("example", documentRequest()), documentResult);
	assert.equal(calls, 1);
	assert.equal(f.servicesCreated(), 0, "pure conversion never constructs model/graph/backend services");
	assert.equal(fs.existsSync(path.join(path.dirname(code), "data")), false, "conversion does not create plugin storage");
	assert.equal(isPluginHostError(new PluginHostError(413, "Too large")), true);
});

test("document conversion refuses failed activation and an unavailable converter without reading a body", async t => {
	const f = fixture(t); f.plugin("example", {}, "exports.activate = () => { throw Error('broken'); };");
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const request = documentRequest();
	await assert.rejects(f.host.convertDocument("example", request), status(409));
	assert.equal(request.bodyUsed, false);
	f.plugin("frontend", { backend: undefined, main: "main.js" });
	fs.writeFileSync(path.join(f.directory, "frontend", "dist", "main.js"), "export function activate() {}");
	await f.host.refresh(); await f.host.setEnabled("frontend", true);
	const other = documentRequest();
	await assert.rejects(f.host.convertDocument("frontend", other), status(503));
	assert.equal(other.bodyUsed, false);
});

test("document conversion captures activation ownership and rejects stale success after disable/re-enable", async t => {
	const f = fixture(t); f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const pending = deferredDocument();
	let captured!: AbortSignal;
	f.deps.convertDocument = async (_request, signal) => { captured = signal; return pending.promise; };
	const rejected = assert.rejects(f.host.convertDocument("example", documentRequest()), status(409));
	assert.equal(captured.aborted, false);
	await f.host.setEnabled("example", false);
	assert.equal(captured.aborted, true);
	await f.host.setEnabled("example", true);
	pending.resolve(documentResult); await rejected;
	f.deps.convertDocument = async () => documentResult;
	assert.deepEqual(await f.host.convertDocument("example", documentRequest()), documentResult);
});

test("document conversion combines request abort with activation lifetime and rejects late results", async t => {
	const f = fixture(t); f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const caller = new AbortController(), pending = deferredDocument();
	let captured!: AbortSignal;
	f.deps.convertDocument = async (_request, signal) => { captured = signal; return pending.promise; };
	const rejected = assert.rejects(f.host.convertDocument("example", documentRequest(caller.signal)), status(409));
	caller.abort(); assert.equal(captured.aborted, true);
	pending.resolve(documentResult); await rejected;
	assert.equal(f.host.list()[0]!.status, "active");
	let called = false;
	f.deps.convertDocument = async () => { called = true; return documentResult; };
	const request = documentRequest(caller.signal);
	await assert.rejects(f.host.convertDocument("example", request), status(409));
	assert.equal(called, false); assert.equal(request.bodyUsed, false);
});

test("document conversion preserves ordinary conversion errors and host disposal invalidates in-flight work", async t => {
	const f = fixture(t); f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const error = new PluginHostError(413, "Converted Markdown exceeds 2 MiB.");
	f.deps.convertDocument = async () => { throw error; };
	await assert.rejects(f.host.convertDocument("example", documentRequest()), e => e === error);
	const pending = deferredDocument(); let captured!: AbortSignal;
	f.deps.convertDocument = async (_request, signal) => { captured = signal; return pending.promise; };
	const rejected = assert.rejects(f.host.convertDocument("example", documentRequest()), status(503));
	await f.host.dispose(); assert.equal(captured.aborted, true);
	pending.resolve(documentResult); await rejected;
});

test("readme reads markdown file from plugin root or dist", async t => {
	const f = fixture(t);
	const dir = f.plugin("readme-test");
	fs.writeFileSync(path.join(dir, "README.md"), "# Hello from Plugin");
	await f.host.initialize();
	assert.equal(f.host.readme("readme-test"), "# Hello from Plugin");
	assert.throws(() => f.host.readme("non-existent"), status(404));
});

test("omitted web, subagents, and documents services default to safe unavailable stubs", async t => {
	const f = fixture(t);
	f.plugin();
	await f.host.initialize();
	await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	assert.deepEqual(ctx.web.status(), { available: false, engine: null, reason: "Web service is unavailable" });
	await assert.rejects(ctx.web.search("query"), /unavailable/);
	await assert.rejects(ctx.web.fetch("https://example.com"), /unavailable/);
	await assert.rejects(ctx.subagents.readPdf({ path: "notes.pdf", question: "summary" }), /unavailable/);
	await assert.rejects(ctx.subagents.research({ question: "topic" }), /unavailable/);
	await assert.rejects(ctx.documents.extractPdfText("notes.pdf"), /unavailable/);
});

test("pre-opt-in state turns community plugins on only for users already running one", async t => {
	for (const [saved, expected] of [
		[{ version: 1, enabled: { example: true } }, true],
		[{ version: 1, enabled: { example: false } }, false],
		[{ version: 1, enabled: { example: true }, communityEnabled: false }, false],
	] as const) {
		const f = fixture(t); f.plugin();
		// An upgraded user already holds the trust approval from enabling it.
		const previous = createPluginHost(f.deps);
		await previous.setEnabled("example", true); await previous.dispose();
		fs.writeFileSync(path.join(f.root, "plugins-state.json"), JSON.stringify(saved));
		await f.host.initialize();
		assert.equal(f.host.communityEnabled(), expected);
		assert.equal(f.host.list()[0]!.status, expected ? "active" : "disabled");
		const restarted = createPluginHost(f.deps); t.after(() => restarted.dispose());
		await restarted.initialize();
		assert.equal(restarted.communityEnabled(), expected);
	}
});

test("uninstalling a repository build removes its files and marker but keeps saved data", async t => {
	const f = fixture(t); const root = path.dirname(f.plugin());
	fs.writeFileSync(path.join(root, ".store-source.json"), JSON.stringify({ sourceUrl: "https://github.com/example/plugins", installedAt: "2026-01-01T00:00:00Z" }));
	fs.mkdirSync(path.join(root, "data")); fs.writeFileSync(path.join(root, "data", "user.json"), "{}");
	await f.host.initialize();
	const { revision, storeSource } = f.host.list()[0]!;
	assert.equal(storeSource, "https://github.com/example/plugins");
	assert.deepEqual(f.host.catalogUninstallableIds(), ["example"]);
	await f.host.uninstallFromStore("example", revision, new AbortController().signal);
	assert.equal(fs.existsSync(root), false);
	assert.equal(fs.existsSync(path.join(f.root, "plugin-data", "example", "user.json")), true);
	await f.host.refresh();
	assert.deepEqual(f.host.list(), []);
});

test("an enabled catalog build is removable but not uninstallable, and a modified one is neither", async t => {
	const f = fixture(t); const root = path.dirname(f.plugin());
	fs.writeFileSync(path.join(root, ".store-source.json"), JSON.stringify({ sourceUrl: "https://github.com/example/plugins", installedAt: "2026-01-01T00:00:00Z" }));
	await f.host.initialize();
	await f.host.setEnabled("example", true);
	assert.deepEqual(f.host.catalogRemovableIds(), ["example"]);
	assert.deepEqual(f.host.catalogUninstallableIds(), []);
	await f.host.setEnabled("example", false);
	fs.rmSync(path.join(root, "dist"), { recursive: true, force: true });
	assert.deepEqual(f.host.catalogRemovableIds(), []);
	assert.deepEqual(f.host.catalogUninstallableIds(), []);
});
