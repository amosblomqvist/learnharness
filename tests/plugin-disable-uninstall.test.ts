import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PluginFrontendManager } from "../components/plugin-manager.ts";
import type { PluginInfo } from "../src/core/index.ts";

function info(enabled: boolean, revision: string): PluginInfo {
	return { id: "fixture", origin: "community", enabled, status: enabled ? "active" : "disabled", revision, repository: "owner/fixture",
		manifest: { apiVersion: 1, id: "fixture", name: "Fixture", version: "1.0.0", minAppVersion: "0.3.7" } };
}

async function setup(initiallyEnabled: boolean, failDisable = false, opts: { uninstallableAfterReloads?: number; communityEnabled?: boolean; removable?: boolean; failDelete?: boolean; gateDelete?: Promise<void>; onReload?: (state: { enabled: boolean; communityEnabled: boolean }, reloads: number) => void; sleep?: (ms: number) => Promise<void> } = {}) {
	let reloadsSinceDisable = 0;
	const state = { enabled: initiallyEnabled, communityEnabled: opts.communityEnabled ?? true };
	const slept: number[] = [];
	const requests: Array<{ method: string; url: string; body?: unknown }> = [];
	const manager = new PluginFrontendManager({
		fetch: async (url, init) => {
			const method = init?.method ?? "GET";
			requests.push({ method, url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
			if (method === "PUT") {
				if (failDisable) return Response.json({ error: "cannot disable" }, { status: 500 });
				state.enabled = false; reloadsSinceDisable = 0;
				return Response.json({ ok: true });
			}
			if (method === "DELETE") {
				await opts.gateDelete;
				if (opts.failDelete) return Response.json({ error: "cannot delete" }, { status: 500 });
				return Response.json({ ok: true });
			}
			if (!state.enabled) reloadsSinceDisable++;
			opts.onReload?.(state, reloadsSinceDisable);
			const { enabled } = state;
			const ready = !enabled && reloadsSinceDisable > (opts.uninstallableAfterReloads ?? 0);
			return Response.json({ plugins: [info(enabled, enabled ? "one" : "two")], directory: "/p", communityEnabled: state.communityEnabled, catalogUninstallableIds: ready ? ["fixture"] : [], catalogRemovableIds: opts.removable === false ? [] : ["fixture"] });
		},
		importModule: async () => ({ activate() {} }),
		pathname: () => "/", navigate() {},
		sleep: async ms => { slept.push(ms); await opts.sleep?.(ms); },
	});
	await manager.reload();
	return { manager, requests, slept, mutating: () => requests.filter(r => r.method !== "GET") };
}

describe("disableAndUninstall", () => {
	it("disables an enabled plugin, then uninstalls with the fresh revision", async () => {
		const { manager, mutating } = await setup(true);
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating().map(r => [r.method, r.url]), [["PUT", "/api/plugins/fixture"], ["DELETE", "/api/plugin-catalog/fixture"]]);
		assert.deepEqual(mutating()[0]!.body, { enabled: false });
		assert.deepEqual(mutating()[1]!.body, { repository: "owner/fixture", revision: "two" });
		assert.equal(manager.getSnapshot().catalogOperation?.phase, "success");
	});

	it("reports the server error when the DELETE fails after disabling", async () => {
		const { manager, mutating } = await setup(true, false, { failDelete: true });
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating().map(r => r.method), ["PUT", "DELETE"]);
		assert.deepEqual(manager.getSnapshot().catalogOperation, { id: "fixture", phase: "error", message: "Could not uninstall Fixture: cannot delete" });
	});

	it("does not uninstall when disabling fails", async () => {
		const { manager, mutating } = await setup(true, true);
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating().map(r => r.method), ["PUT"]);
		assert.equal(manager.getSnapshot().catalogOperation, undefined);
	});

	it("skips the PUT for an already disabled plugin", async () => {
		const { manager, mutating } = await setup(false);
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating().map(r => r.method), ["DELETE"]);
		assert.equal(manager.getSnapshot().catalogOperation?.phase, "success");
	});

	it("waits for a retiring plugin to become uninstallable, then uninstalls", async () => {
		const { manager, mutating, slept } = await setup(true, false, { uninstallableAfterReloads: 3 });
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.ok(slept.length > 0);
		assert.deepEqual(mutating().map(r => r.method), ["PUT", "DELETE"]);
		assert.equal(manager.getSnapshot().catalogOperation?.phase, "success");
	});

	it("reports an error and sends no DELETE when the plugin never becomes uninstallable", async () => {
		const { manager, mutating, slept } = await setup(true, false, { uninstallableAfterReloads: Infinity });
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating().map(r => r.method), ["PUT"]);
		assert.ok(slept.reduce((a, b) => a + b, 0) >= 10_000);
		assert.deepEqual(manager.getSnapshot().catalogOperation, { id: "fixture", phase: "error", message: "Could not uninstall Fixture: it is still stopping. Try again in a moment." });
	});

	it("publishes an error and sends no requests when community plugins are off", async () => {
		const { manager, requests } = await setup(false, false, { communityEnabled: false });
		const before = requests.length;
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.equal(requests.length, before);
		assert.deepEqual(manager.getSnapshot().catalogOperation, { id: "fixture", phase: "error", message: "Could not uninstall Fixture: community plugins are off." });
	});

	it("refuses a build the server can never uninstall, without disabling it", async () => {
		const { manager, mutating } = await setup(true, false, { removable: false });
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating(), []);
		assert.deepEqual(manager.getSnapshot().catalogOperation, { id: "fixture", phase: "error", message: "Could not uninstall Fixture: this build cannot be uninstalled." });
	});

	it("publishes a pending message at the start and runs a concurrent second call once", async () => {
		let release!: () => void;
		const gateDelete = new Promise<void>(resolve => { release = resolve; });
		const { manager, mutating } = await setup(true, false, { gateDelete });
		const info = manager.getSnapshot().plugins[0]!.info;
		const first = manager.disableAndUninstall(info);
		const second = manager.disableAndUninstall(info);
		assert.deepEqual(manager.getSnapshot().catalogOperation, { id: "fixture", phase: "pending", message: "Uninstalling Fixture…" });
		await second;
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.equal(manager.getSnapshot().catalogOperation?.phase, "pending");
		release();
		await first;
		assert.deepEqual(mutating().map(r => r.method), ["PUT", "DELETE"]);
		assert.equal(manager.getSnapshot().catalogOperation?.phase, "success");
	});

	it("does not overwrite another plugin's pending operation", async () => {
		const { manager, mutating } = await setup(true);
		const other = { id: "other", phase: "pending" as const, message: "Installing Other…" };
		(manager as unknown as { publish(patch: unknown): void }).publish({ catalogOperation: other });
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating(), []);
		assert.deepEqual(manager.getSnapshot().catalogOperation, other);
		assert.equal(manager.getSnapshot().error, "Could not uninstall Fixture: another plugin operation is in progress.");
	});

	it("reports a second call's failure without overwriting the first call's pending operation", async () => {
		let release!: () => void;
		const gateDelete = new Promise<void>(resolve => { release = resolve; });
		const { manager, mutating } = await setup(true, false, { gateDelete });
		const first = manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		const pending = manager.getSnapshot().catalogOperation;
		assert.deepEqual(pending, { id: "fixture", phase: "pending", message: "Uninstalling Fixture…" });
		await manager.disableAndUninstall({ ...info(false, "x"), id: "other", manifest: { ...info(false, "x").manifest!, id: "other", name: "Other" } });
		assert.deepEqual(manager.getSnapshot().catalogOperation, pending);
		assert.equal(manager.getSnapshot().error, "Could not uninstall Other: this build cannot be uninstalled.");
		release();
		await first;
		assert.deepEqual(mutating().map(r => r.method), ["PUT", "DELETE"]);
		assert.equal(manager.getSnapshot().catalogOperation?.phase, "success");
	});

	it("abandons quietly when the plugin is enabled again while waiting", async () => {
		const { manager, mutating } = await setup(true, false, {
			uninstallableAfterReloads: Infinity,
			onReload: (state, reloads) => { if (reloads === 2) state.enabled = true; },
		});
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating().map(r => r.method), ["PUT"]);
		assert.equal(manager.getSnapshot().catalogOperation, undefined);
		assert.doesNotMatch(manager.getSnapshot().error ?? "", /uninstall/);
	});

	it("fails when community plugins are turned off while waiting", async () => {
		const { manager, mutating } = await setup(true, false, {
			uninstallableAfterReloads: Infinity,
			onReload: (state, reloads) => { if (reloads === 2) state.communityEnabled = false; },
		});
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating().map(r => r.method), ["PUT"]);
		assert.deepEqual(manager.getSnapshot().catalogOperation, { id: "fixture", phase: "error", message: "Could not uninstall Fixture: community plugins are off." });
	});

	it("does not leave the pending operation stuck when the flow rejects", async () => {
		const { manager, mutating } = await setup(true, false, {
			uninstallableAfterReloads: Infinity,
			sleep: async () => { throw new Error("sleep exploded"); },
		});
		await manager.disableAndUninstall(manager.getSnapshot().plugins[0]!.info);
		assert.deepEqual(mutating().map(r => r.method), ["PUT"]);
		assert.deepEqual(manager.getSnapshot().catalogOperation, { id: "fixture", phase: "error", message: "Could not uninstall Fixture: sleep exploded." });
	});
});
