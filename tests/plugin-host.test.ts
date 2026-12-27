import assert from "node:assert/strict";
import fs from "node:fs";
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

function fixture(t: TestContext, authPath?: (root: string) => string) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-host-"));
	const directory = path.join(root, "plugins");
	fs.mkdirSync(directory);
	fs.writeFileSync(path.join(root, "plugins-state.json"), JSON.stringify({ version: 1, enabled: {}, communityEnabled: true }));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const listeners = new Set<(event: ServerEvent) => void>();
	const history: string[] = [];
	const notifications: unknown[] = [];
	let servicesCreated = 0;
	const deps: PluginHostDependencies = {
		directory, appVersion: "0.3.7", authFile: authPath?.(root),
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
	return { root, directory, host, deps, plugin, history, notifications, listeners, servicesCreated: () => servicesCreated };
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

test("storage excludes configured host credential paths and subscription files but not ordinary siblings", async t => {
	const f = fixture(t, root => path.join(root, "plugins/example/data/local/private-key-map.json"));
	f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	const dir = path.join(ctx.dataDirectory, "local");
	const uuid = "0b5c1e8a-3f2d-4c6b-9a1e-7d4f2b8c6e10";
	const protectedNames = ["private-key-map.json", "chatgpt-credentials.json", "github-copilot-credentials.json", "xai-credentials.json", `chatgpt-credentials.json.${uuid}.tmp`];
	// Refuse creating an ordinary file where a protected credential directory must be.
	await assert.rejects(ctx.storage.withWriteScope(s => s.replaceText("local", "must not block credentials")), /reserved/);
	fs.mkdirSync(dir);
	for (const name of protectedNames) {
		const file = path.join(dir, name);
		await assert.rejects(ctx.storage.withWriteScope(s => s.replaceText(`local/${name}`, "must not create")), /reserved/);
		assert.equal(fs.existsSync(file), false);
		fs.writeFileSync(file, "synthetic stand-in\n");
		await assert.rejects(ctx.storage.withWriteScope(s => s.readText(`local/${name}`)), /reserved/);
		assert.equal(fs.readFileSync(file, "utf8"), "synthetic stand-in\n");
	}
	await ctx.storage.withWriteScope(s => s.replaceText("local/note.json", "ordinary sibling"));
	assert.equal(fs.readFileSync(path.join(dir, "note.json"), "utf8"), "ordinary sibling");
});

test("storage excludes canonical host credential paths through a configured directory alias", async t => {
	const f = fixture(t, root => path.join(root, "alias/byok.json"));
	f.plugin();
	const dir = path.join(f.directory, "example/data/local");
	fs.mkdirSync(dir, { recursive: true });
	fs.symlinkSync(dir, path.join(f.root, "alias"), "junction");
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	for (const name of ["byok.json", "xai-credentials.json", "xai-credentials.json.0b5c1e8a-3f2d-4c6b-9a1e-7d4f2b8c6e10.tmp"]) {
		const file = path.join(dir, name);
		await assert.rejects(ctx.storage.withWriteScope(s => s.appendJsonl(`local/${name}`, [1])), /reserved/);
		assert.equal(fs.existsSync(file), false);
		fs.writeFileSync(file, "synthetic stand-in\n");
		await assert.rejects(ctx.storage.withWriteScope(s => s.readText(`local/${name}`)), /reserved/);
	}
});

test("storage excludes a configured credential symlink's future target in the reserved temp namespace", async t => {
	if (process.platform === "win32") return t.skip("file symlinks need privileges; the directory-alias fixture uses a junction");
	const f = fixture(t, root => path.join(root, "outside-auth.json"));
	f.plugin();
	const dir = path.join(f.directory, "example/data");
	const name = "note.tmp-0b5c1e8a-3f2d-4c6b-9a1e-7d4f2b8c6e10";
	fs.mkdirSync(dir);
	fs.symlinkSync(path.join(dir, name), path.join(f.root, "outside-auth.json"));
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	// Even a target that looks like a stale writer temp is host-owned here.
	await assert.rejects(ctx.storage.withWriteScope(s => s.replaceText("note", "cannot create")), /reserved/);
	assert.equal(fs.existsSync(path.join(dir, name)), false);
	fs.writeFileSync(path.join(dir, name), "synthetic stand-in\n");
	await assert.rejects(ctx.storage.withWriteScope(s => s.replaceText("note", "cannot replace")), /reserved/);
	assert.equal(fs.readFileSync(path.join(dir, name), "utf8"), "synthetic stand-in\n");
});

test("a missing configured credential through a POSIX symlink and parent component stays reserved", async t => {
	if (process.platform === "win32") return t.skip("POSIX resolves symlinks before evaluating the parent component");
	const f = fixture(t, root => path.join(root, "stand-in-auth.json"));
	f.plugin();
	const data = path.join(f.directory, "example/data");
	fs.mkdirSync(path.join(data, "child"), { recursive: true });
	fs.symlinkSync(path.join(data, "child"), path.join(f.root, "branch"));
	fs.symlinkSync("branch/../missing-private-map.json", path.join(f.root, "stand-in-auth.json"));
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	await assert.rejects(ctx.storage.withWriteScope(s => s.readText("missing-private-map.json")), /reserved/);
	assert.equal(fs.existsSync(path.join(data, "missing-private-map.json")), false);
	await ctx.storage.withWriteScope(s => s.replaceText("ordinary.txt", "plugin-owned"));
	assert.equal(fs.readFileSync(path.join(data, "ordinary.txt"), "utf8"), "plugin-owned");
});

test("a continuation after a plain storage callback can acquire a fresh scope and call extractNow", async t => {
	const f = fixture(t);
	f.deps.extractRecordNow = async (pluginId, chatId) => {
		assert.equal(pluginId, "example");
		assert.equal(chatId, "scratch-chat");
		return { status: "nothing" };
	};
	f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	const release = Promise.withResolvers<void>();
	let continuation: Promise<unknown> | undefined;
	await ctx.storage.withWriteScope(s => {
		continuation = release.promise.then(async () => {
			assert.throws(() => s.readText("note"), /scope has closed/);
			const extract = await ctx.records.extractNow("scratch-chat");
			await ctx.storage.withWriteScope(fresh => fresh.replaceText("note", "normal"));
			return extract;
		});
	});
	release.resolve();
	assert.deepEqual(await continuation, { status: "nothing" });
	assert.equal(fs.readFileSync(path.join(ctx.dataDirectory, "note"), "utf8"), "normal");
});

test("old queued scopes cannot cross real disable and re-enable onto a successor context", async t => {
	const f = fixture(t);
	f.plugin();
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const old = await f.host.call("example", "context") as PluginBackendContext;
	await old.storage.withWriteScope(s => s.appendJsonl("order.jsonl", ["first"]));
	const entered: number[] = [];
	const pending = Promise.allSettled(Array.from({ length: 32 }, (_, i) => old.storage.withWriteScope(s => {
		entered.push(i);
		s.appendJsonl("order.jsonl", [i]);
	})));
	await f.host.setEnabled("example", false);
	assert.equal(old.signal.aborted, true);
	await f.host.setEnabled("example", true);
	const current = await f.host.call("example", "context") as PluginBackendContext;
	assert.notEqual(current, old);
	await current.storage.withWriteScope(s => s.appendJsonl("order.jsonl", ["successor"]));
	const settled = await pending;
	assert.ok(entered.length < settled.length, "at least one queued call was invalidated before admission");
	assert.deepEqual(entered, Array.from({ length: entered.length }, (_, i) => i));
	assert.equal(settled.filter(x => x.status === "fulfilled").length, entered.length);
	assert.deepEqual(await current.storage.withWriteScope(s => s.readJsonl("order.jsonl")), ["first", ...entered, "successor"]);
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
		assert.deepEqual(context, { chatId: "synthetic", agent: "teacher", sessionKindId: "teach" as const }); factoryCalls++;
		return { ...definition, execute: async () => ({ content: [{ type: "text", text: "fixture" }], details: null }) };
	} });
	await f.host.initialize(); await f.host.setEnabled("example", true);
	const ctx = await f.host.call("example", "context") as PluginBackendContext;
	const definition = { name: "fixture_background", label: "Fixture", description: "Offline fixture", parameters: { type: "object" }, workerId: "worker",
		prepare: () => ({ input: null, prompt: "Synthetic", model: { provider: "faux", id: "offline" }, maxTurns: 1 }), format: () => ({ text: "Synthetic result" }) };
	assert.equal(ctx.createBackgroundTool({ chatId: "synthetic", agent: "teacher", sessionKindId: "teach" as const }, definition).name, "fixture_background");
	await f.host.setEnabled("example", false);
	assert.throws(() => ctx.createBackgroundTool({ chatId: "synthetic", agent: "teacher", sessionKindId: "teach" as const }, definition), /no longer active/);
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
	assert.equal(ctx.dataDirectory, path.join(root, "data"));
	assert.equal(servicePaths?.directory, code);
	assert.equal(servicePaths?.dataDirectory, ctx.dataDirectory);
	assert.equal(fs.readFileSync(path.join(ctx.dataDirectory, "records.json"), "utf8"), '{"progress":42}');
	const revision = f.host.list()[0]!.revision;
	fs.writeFileSync(path.join(root, "src", "private.js"), "edited source");
	fs.writeFileSync(path.join(root, "package.json"), '{"scripts":{"build":"changed"}}');
	fs.writeFileSync(path.join(root, "data", "records.json"), '{"progress":43}');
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
	assert.equal(fs.existsSync(path.join(root, "data")), true);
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

test("S3: snapshot caches verified directories per pass while preserving revision accuracy and symlink security", async t => {
	const f = fixture(t);
	const dir = f.plugin("nested-assets", { backend: undefined, main: "main.js" });
	fs.writeFileSync(path.join(dir, "main.js"), "export const v = 1;");
	const deepDir = path.join(dir, "assets", "sub1", "sub2");
	fs.mkdirSync(deepDir, { recursive: true });
	for (let i = 0; i < 10; i++) {
		fs.writeFileSync(path.join(deepDir, `file-${i}.txt`), `payload-${i}`);
	}

	let realpathCalls = 0;
	const origRealpath = fs.realpathSync;
	t.mock.method(fs, "realpathSync", ((p: fs.PathLike, options?: unknown) => {
		realpathCalls++;
		return (origRealpath as (arg: fs.PathLike, opts?: unknown) => string | Buffer)(p, options);
	}) as typeof fs.realpathSync);

	await f.host.initialize();
	const pkgInfo = f.host.list().find((p) => p.id === "nested-assets");
	assert.ok(pkgInfo);
	assert.equal(pkgInfo.status, "disabled");
	assert.match(pkgInfo.revision, /^[0-9a-f]{64}$/, "disabled package still computes accurate SHA-256 revision");
	// Without per-pass directory caching: 13 root realpaths + 10*4 nested segment realpaths >= 50.
	// With caching: 1 root + 3 dirs (assets, sub1, sub2) + 13 leaf checks = 17.
	assert.ok(realpathCalls > 0, "fs.realpathSync spy must observe snapshot syscalls");
	assert.ok(realpathCalls < 25, `expected cached directory validation (<25 realpathSync calls), saw ${realpathCalls}`);
	t.mock.restoreAll();

	// Mutating an asset is detected on refresh (Restart required) and produces a new revision on a fresh host.
	const prevRev = pkgInfo.revision;
	fs.writeFileSync(path.join(deepDir, "file-0.txt"), "payload-0-edited");
	await f.host.refresh();
	const updated = f.host.list().find((p) => p.id === "nested-assets")!;
	assert.equal(updated.revision, prevRev, "running host pins the booted revision");
	assert.match(updated.error!, /Restart required/, "refresh detects edited asset even while disabled");

	const freshHost = createPluginHost(f.deps);
	t.after(() => freshHost.dispose());
	await freshHost.initialize();
	const freshInfo = freshHost.list().find((p) => p.id === "nested-assets")!;
	assert.notEqual(freshInfo.revision, prevRev, "fresh host computes updated SHA-256 revision for disabled package");

	// Symlinked file inside a cached subdirectory is still rejected during snapshot
	// (simulated via lstatSync so this invariant is also verified on Windows without symlink privileges).
	const targetLeaf = path.join(deepDir, "file-9.txt");
	const origLstat = fs.lstatSync;
	t.mock.method(fs, "lstatSync", ((p: fs.PathLike, options?: unknown) => {
		const realStat = (origLstat as (arg: fs.PathLike, opts?: unknown) => fs.Stats)(p, options);
		if (String(p) === targetLeaf) {
			return Object.assign(Object.create(Object.getPrototypeOf(realStat)), realStat, {
				isSymbolicLink: () => true,
			});
		}
		return realStat;
	}) as typeof fs.lstatSync);
	const symlinkHost = createPluginHost(f.deps);
	t.after(() => symlinkHost.dispose());
	await symlinkHost.initialize();
	t.mock.restoreAll();
	const errored = symlinkHost.list().find((p) => p.id === "nested-assets")!;
	assert.equal(errored.status, "error");
	assert.match(errored.error!, /Symlinks/);
});
