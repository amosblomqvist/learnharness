import assert from "node:assert/strict";
import { spawn, type SpawnOptions } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test, type TestContext } from "node:test";
import type { ResolvedAntigravityRuntime } from "../src/agent/antigravity/installation.ts";
import {
	ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE,
	AntigravityUpdateInProgressError,
	acquireAntigravityProcessLease,
	antigravityLeaseHeartbeatMs,
	antigravityLeaseStaleMs,
	isAntigravityInstallInProgress,
	isAntigravityMaintenanceInProgress,
	isAntigravityUpdateInProgress,
	tryAcquireAntigravityMaintenanceLease,
	tryAcquireAntigravityProfileLease,
} from "../src/agent/antigravity/process-gate.ts";
import { officialAntigravityCliPath } from "../src/agent/antigravity/release.ts";
import { createAntigravityUpdateManager } from "../src/agent/antigravity/updates.ts";

const DAY = 24 * 60 * 60 * 1_000;
const INITIAL_TIME = Date.parse("2026-12-01T10:00:00.000Z");

function fixture(t: TestContext) {
	const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-updates-"));
	t.after(() => fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 5 }));
	const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: path.join(homeDir, "local") };
	delete env[ANTIGRAVITY_DISABLE_NATIVE_AUTO_UPDATE];
	const executablePath = officialAntigravityCliPath(process.platform, homeDir, env);
	assert.ok(executablePath);
	fs.mkdirSync(path.dirname(executablePath), { recursive: true });
	fs.writeFileSync(executablePath, "fake native CLI");
	const runtime: ResolvedAntigravityRuntime = {
		kind: "cli", source: "cli", executablePath, args: ["acp"], version: "1.5.20",
	};
	const coordinationDir = path.join(homeDir, "coordination");
	const deps = { homeDir, env, coordinationDir, currentRuntime: () => runtime, enabled: () => true };
	return { ...deps, runtime, executablePath };
}

function fakeSpawn(scripts: Record<string, string>, inspect?: (file: string, args: readonly string[], options: SpawnOptions) => void): typeof spawn {
	return ((file: string, args: readonly string[], options: SpawnOptions) => {
		inspect?.(file, args, options);
		return spawn(process.execPath, ["-e", scripts[args[0] ?? ""] ?? "process.exit(1)"], options);
	}) as typeof spawn;
}

test("runs the official updater daily, verifies the version, and persists the attempt across restarts", async (t) => {
	const deps = fixture(t);
	let now = INITIAL_TIME;
	let callbacks = 0;
	const commands: string[][] = [];
	deps.env.GEMINI_API_KEY = "fake-ambient-key";
	deps.env.GEMINI_HOME = "fake-ACP-profile";
	const spawnProcess = fakeSpawn({ update: "process.exit(0)", "--version": "console.log('agy 1.5.20')" }, (file, args, options) => {
		assert.equal(file, deps.executablePath);
		assert.equal(options.env?.GEMINI_API_KEY, undefined);
		assert.equal(options.env?.GEMINI_HOME, undefined);
		if (args[0] === "update") assert.equal(options.stdio, "ignore");
		commands.push([...args]);
	});
	const create = () => createAntigravityUpdateManager({
		...deps, spawnProcess, now: () => now,
		onSuccess: () => {
			// Model discovery can start as soon as the fresh version was confirmed.
			acquireAntigravityProcessLease(deps.executablePath, deps.coordinationDir).release();
			callbacks++;
		},
	});
	const first = create();
	assert.deepEqual(first.startUpdate({ automatic: true }), { started: true });
	assert.equal(first.getStatus().busy, true);
	assert.equal(first.getStatus().lastAttemptAt, new Date(now).toISOString());
	assert.deepEqual(create().startUpdate({ automatic: false }), { started: false, reason: "busy" });
	await first.waitForIdle();
	assert.equal(callbacks, 1);
	assert.deepEqual(commands, [["update"], ["--version"]]);
	assert.deepEqual(first.getStatus(), {
		busy: false, eligible: true, lastAttemptAt: new Date(now).toISOString(), lastSuccessAt: new Date(now).toISOString(), error: null,
	});
	const second = create();
	now += DAY - 1;
	assert.deepEqual(second.startUpdate({ automatic: true }), { started: false, reason: "not-due" });
	now++;
	assert.deepEqual(second.startUpdate({ automatic: true }), { started: true });
	await second.waitForIdle();
	assert.equal(second.getStatus().lastSuccessAt, new Date(now).toISOString());
});

test("rejects custom pins, package-manager paths, and an unavailable or unverified default CLI", (t) => {
	const deps = fixture(t);
	for (const runtime of [
		{ ...deps.runtime, source: "custom" as const },
		{ ...deps.runtime, source: "env" as const },
		{ ...deps.runtime, executablePath: path.join(deps.homeDir, "packages", "agy") },
		null,
	]) {
		const updates = createAntigravityUpdateManager({ ...deps, currentRuntime: () => runtime, readVersionSync: () => null });
		assert.equal(updates.getStatus().eligible, false);
		assert.deepEqual(updates.startUpdate({ automatic: false }), { started: false, reason: "ineligible" });
	}
	const pinnedMissing = createAntigravityUpdateManager({ ...deps, currentRuntime: () => null, hasOverride: () => true });
	assert.deepEqual(pinnedMissing.startUpdate({ automatic: true }), { started: false, reason: "ineligible" });
});

test("rejects an official-looking CLI path redirected to a package directory", (t) => {
	const deps = fixture(t);
	const installDir = path.dirname(deps.executablePath);
	const target = path.join(deps.homeDir, "package-bin");
	fs.renameSync(installDir, target);
	try {
		fs.symlinkSync(target, installDir, process.platform === "win32" ? "junction" : "dir");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
		t.skip("This environment does not permit directory links.");
		return;
	}
	const updates = createAntigravityUpdateManager(deps);
	assert.deepEqual(updates.startUpdate({ automatic: true }), { started: false, reason: "ineligible" });
});

test("honors the automatic opt-out and permits manual repair of an outdated native CLI", async (t) => {
	const deps = fixture(t);
	const updates = createAntigravityUpdateManager({
		...deps,
		currentRuntime: () => null,
		readVersionSync: () => "1.4.5",
		autoUpdate: () => false,
		spawnProcess: fakeSpawn({ update: "process.exit(0)", "--version": "console.log('1.5.20')" }),
	});
	assert.equal(updates.getStatus().eligible, true);
	assert.deepEqual(updates.startUpdate({ automatic: true }), { started: false, reason: "disabled" });
	assert.deepEqual(updates.startUpdate({ automatic: false }), { started: true });
	await updates.waitForIdle();
	assert.ok(updates.getStatus().lastSuccessAt);
	const nativeOptOut = createAntigravityUpdateManager({ ...deps, env: { ...deps.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } });
	assert.deepEqual(nativeOptOut.startUpdate({ automatic: true }), { started: false, reason: "disabled" });
});

test("persists timeout and failed readback without reporting success", async (t) => {
	const deps = fixture(t);
	let childClosed: Promise<unknown[]> | undefined;
	const spawnHung = (() => {
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1_000)"], { stdio: "ignore" });
		childClosed = once(child, "close", { signal: AbortSignal.timeout(5_000) });
		return child;
	}) as typeof spawn;
	const hung = createAntigravityUpdateManager({
		...deps, timeoutMs: 200, spawnProcess: spawnHung,
	});
	assert.deepEqual(hung.startUpdate({ automatic: true }), { started: true });
	await hung.waitForIdle();
	assert.match(hung.getStatus().error ?? "", /timed out/);
	assert.equal(hung.getStatus().lastSuccessAt, null);
	const badVersion = createAntigravityUpdateManager({
		...deps, spawnProcess: fakeSpawn({ update: "process.exit(0)", "--version": "console.log('invalid')" }),
	});
	assert.deepEqual(badVersion.startUpdate({ automatic: true }), { started: false, reason: "not-due" });
	await childClosed;
	assert.equal(isAntigravityMaintenanceInProgress(deps.executablePath, deps.coordinationDir), false);
	assert.deepEqual(badVersion.startUpdate({ automatic: false }), { started: true });
	await badVersion.waitForIdle();
	assert.match(badVersion.getStatus().error ?? "", /did not report a supported version/);
	assert.equal(badVersion.getStatus().lastSuccessAt, null);
});

test("waits for other worker processes, permits shared use, and excludes new processes during an update", async (t) => {
	const deps = fixture(t);
	const moduleUrl = new URL("../src/agent/antigravity/process-gate.ts", import.meta.url).href;
	const cli = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
		import { acquireAntigravityProcessLease } from ${JSON.stringify(moduleUrl)};
		const lease = acquireAntigravityProcessLease(process.argv[1], process.argv[2]);
		console.log('ready');
		process.stdin.resume();
		process.stdin.once('end', () => lease.release());
	`, deps.executablePath, deps.coordinationDir], { stdio: ["pipe", "pipe", "inherit"] });
	const closed = once(cli, "close");
	try {
		const [line] = await once(cli.stdout, "data", { signal: AbortSignal.timeout(10_000) });
		assert.equal(String(line).trim(), "ready");
		const other = acquireAntigravityProcessLease(deps.executablePath, deps.coordinationDir);
		other.release();
		assert.equal(tryAcquireAntigravityMaintenanceLease(deps.executablePath, deps.coordinationDir), null);
	} finally {
		cli.stdin.end();
		await closed;
	}
	const updateLease = tryAcquireAntigravityMaintenanceLease(deps.executablePath, deps.coordinationDir);
	assert.ok(updateLease);
	try {
		assert.throws(() => acquireAntigravityProcessLease(deps.executablePath, deps.coordinationDir), AntigravityUpdateInProgressError);
		assert.equal(tryAcquireAntigravityMaintenanceLease(deps.executablePath, deps.coordinationDir), null);
	} finally {
		updateLease.release();
	}
});

test("independent hosts lock the same real native profile through different MCP profile paths", { timeout: 12_000 }, async (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-shared-native-profile-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
	const shared = path.join(root, "shared");
	const nativeDir = path.join(shared, "antigravity-acp");
	const mcpAlias = path.join(root, "different-mcp-profile");
	fs.mkdirSync(nativeDir, { recursive: true });
	fs.mkdirSync(mcpAlias);
	try {
		fs.symlinkSync(nativeDir, path.join(mcpAlias, "antigravity-acp"), process.platform === "win32" ? "junction" : "dir");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EPERM") { t.skip("Directory links unavailable."); return; }
		throw error;
	}
	const moduleUrl = new URL("../src/agent/antigravity/process-gate.ts", import.meta.url).href;
	const host = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
		import { spawn } from 'node:child_process';
		import { acquireAntigravityProfileLease } from ${JSON.stringify(moduleUrl)};
		const lease = acquireAntigravityProfileLease(process.argv[1]);
		const fakeNative = spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe", "ignore", "inherit"] });
		lease.track(fakeNative, false);
		console.log('ready');
		process.stdin.resume();
		process.stdin.once('end', () => { fakeNative.stdin.end(); lease.release(); });
	`, mcpAlias], { stdio: ["pipe", "pipe", "inherit"] });
	const closed = once(host, "close");
	const previousStaleMs = antigravityLeaseStaleMs.current;
	try {
		const [line] = await once(host.stdout, "data", { signal: AbortSignal.timeout(8_000) });
		assert.equal(String(line).trim(), "ready");
		assert.equal(tryAcquireAntigravityProfileLease(shared), null, "a different GEMINI_HOME symlink does not isolate native state");
		antigravityLeaseStaleMs.current = 1;
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(tryAcquireAntigravityProfileLease(shared), null, "a stale host heartbeat does not supersede a live native child");
		const independent = tryAcquireAntigravityProfileLease(path.join(root, "separate-profile"));
		assert.ok(independent, "genuinely separate profiles do not block one another");
		independent.release();
	} finally {
		antigravityLeaseStaleMs.current = previousStaleMs;
		host.stdin.end();
		await closed;
	}
	const next = tryAcquireAntigravityProfileLease(shared);
	assert.ok(next, "the next host can start after the previous native child exits");
	next.release();
});

test("corrupt updates.json self-heals instead of bricking automatic and manual updates", async (t) => {
	const deps = fixture(t);
	const stateFile = path.join(deps.coordinationDir, "updates.json");
	fs.mkdirSync(deps.coordinationDir, { recursive: true });
	for (const corrupt of ["", "{broken", "null", "[]"]) {
		fs.writeFileSync(stateFile, corrupt);
		const mgr = createAntigravityUpdateManager({
			...deps,
			spawnProcess: fakeSpawn({ update: "process.exit(0)", "--version": "console.log('agy 1.5.20')" }),
		});
		const status = mgr.getStatus();
		assert.equal(status.eligible, true, `corrupt payload ${JSON.stringify(corrupt)} must stay eligible`);
		assert.equal(status.error, null);
		assert.deepEqual(mgr.startUpdate({ automatic: false }), { started: true });
		await mgr.waitForIdle();
		assert.ok(mgr.getStatus().lastSuccessAt);
	}
});

test("process leases share identity across parent links, separate install vs update, ignore stray directories, and reap stale reused PIDs while keeping heartbeats alive", async (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-lease-hardening-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
	const realBase = path.join(root, "real-base");
	const linkedBase = path.join(root, "linked-base");
	const coord = path.join(root, "coord");
	fs.mkdirSync(realBase, { recursive: true });
	try {
		fs.symlinkSync(realBase, linkedBase, process.platform === "win32" ? "junction" : "dir");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EPERM") {
			t.skip("Directory links unavailable.");
			return;
		}
		throw error;
	}

	// H3a: Install lease created before realBase/agy/bin exists matches path after creation.
	const linkedBin = officialAntigravityCliPath(process.platform, linkedBase, { LOCALAPPDATA: linkedBase })!;
	const installLease = tryAcquireAntigravityMaintenanceLease(linkedBin, coord, "install");
	assert.ok(installLease);
	try {
		fs.mkdirSync(path.dirname(linkedBin), { recursive: true });
		fs.writeFileSync(linkedBin, "bin");
		assert.equal(isAntigravityInstallInProgress(linkedBin, coord), true);
		assert.equal(isAntigravityMaintenanceInProgress(linkedBin, coord), true);
		assert.equal(isAntigravityUpdateInProgress(linkedBin, coord), false);
		assert.throws(() => acquireAntigravityProcessLease(linkedBin, coord), AntigravityUpdateInProgressError);
	} finally {
		installLease.release();
	}

	// M2: Install lease keeps updates.getStatus().busy === false while blocking startUpdate.
	const updatesDeps = {
		homeDir: linkedBase,
		env: { ...process.env, LOCALAPPDATA: linkedBase },
		coordinationDir: coord,
		currentRuntime: () => ({ kind: "cli" as const, source: "cli" as const, executablePath: linkedBin, args: ["acp"], version: "1.5.20" }),
		enabled: () => true,
	};
	const holdInstall = tryAcquireAntigravityMaintenanceLease(linkedBin, coord, "install");
	assert.ok(holdInstall);
	try {
		// Create a stray lease-shaped directory inside the same lease dir to verify EISDIR guard (H3c).
		const sub = fs.readdirSync(coord).find((name) => fs.statSync(path.join(coord, name)).isDirectory())!;
		fs.mkdirSync(path.join(coord, sub, `update-${process.pid}-deadbeef`), { recursive: true });
		const mgr = createAntigravityUpdateManager({ ...updatesDeps });
		assert.equal(mgr.getStatus().busy, false);
		assert.deepEqual(mgr.startUpdate({ automatic: false }), { started: false, reason: "busy" });
	} finally {
		holdInstall.release();
	}

	// H3b: Stale lease with alive PID is reaped after TTL, whereas active heartbeat keeps lease alive.
	const prevHb = antigravityLeaseHeartbeatMs.current;
	const prevStale = antigravityLeaseStaleMs.current;
	antigravityLeaseHeartbeatMs.current = 40;
	antigravityLeaseStaleMs.current = 120;
	t.after(() => {
		antigravityLeaseHeartbeatMs.current = prevHb;
		antigravityLeaseStaleMs.current = prevStale;
	});
	const subDir = fs.readdirSync(coord).find((name) => fs.statSync(path.join(coord, name)).isDirectory())!;
	const staleFile = path.join(coord, subDir, `update-${process.pid}-11111111`);
	fs.writeFileSync(staleFile, JSON.stringify({
		schema: 1,
		kind: "update",
		ownerPid: process.pid,
		createdAt: Date.now() - 10_000,
		updatedAt: Date.now() - 10_000,
	}));
	const freshLease = acquireAntigravityProcessLease(linkedBin, coord);
	assert.equal(fs.existsSync(staleFile), false, "expired lease with live reused PID must be reaped");
	freshLease.release();

	const hbLease = tryAcquireAntigravityMaintenanceLease(linkedBin, coord, "update");
	assert.ok(hbLease);
	try {
		await new Promise((r) => setTimeout(r, 180));
		assert.equal(isAntigravityUpdateInProgress(linkedBin, coord), true, "heartbeat must keep live lease active past stale TTL");
	} finally {
		hbLease.release();
	}
});

test("AGY_CLI_DISABLE_AUTO_UPDATE=1 blocks automatic updates while manual update strips it and scrubs mixed-case Windows keys", async (t) => {
	const deps = fixture(t);
	const seenEnvs: Array<Record<string, string | undefined>> = [];
	const mgr = createAntigravityUpdateManager({
		...deps,
		env: {
			...deps.env,
			AGY_CLI_DISABLE_AUTO_UPDATE: "1",
			gemini_api_key: "leak-check",
		},
		spawnProcess: fakeSpawn({ update: "process.exit(0)", "--version": "console.log('agy 1.5.20')" }, (_f, args, opts) => {
			if (args[0] === "update" && opts.env) seenEnvs.push({ ...opts.env });
		}),
	});
	assert.deepEqual(mgr.startUpdate({ automatic: true }), { started: false, reason: "disabled" });
	assert.deepEqual(mgr.startUpdate({ automatic: false }), { started: true });
	await mgr.waitForIdle();
	assert.equal(seenEnvs[0]?.AGY_CLI_DISABLE_AUTO_UPDATE, undefined);
	if (process.platform === "win32") {
		assert.equal(seenEnvs[0]?.gemini_api_key, undefined);
	}
});

test("onSuccess reports whether the CLI version changed after an update", async (t) => {
	const deps = fixture(t);
	let now = INITIAL_TIME;
	let reportedVersion = "1.5.20";
	const seen: Array<{ automatic: boolean; changed: boolean; previousVersion: string | null; version: string | null }> = [];
	const mgr = createAntigravityUpdateManager({
		...deps,
		now: () => now,
		spawnProcess: ((file: string, args: readonly string[], options: SpawnOptions) =>
			spawn(
				process.execPath,
				["-e", args[0] === "--version" ? `console.log(${JSON.stringify(`agy ${reportedVersion}`)})` : "process.exit(0)"],
				options,
			)) as typeof spawn,
		onSuccess: (info) => {
			seen.push(info);
		},
	});

	assert.deepEqual(mgr.startUpdate({ automatic: true }), { started: true });
	await mgr.waitForIdle();
	assert.deepEqual(seen, [{ automatic: true, changed: false, previousVersion: "1.5.20", version: "1.5.20" }]);

	now += DAY + 1;
	reportedVersion = "1.5.21";
	assert.deepEqual(mgr.startUpdate({ automatic: true }), { started: true });
	await mgr.waitForIdle();
	assert.deepEqual(seen.at(-1), { automatic: true, changed: true, previousVersion: "1.5.20", version: "1.5.21" });
});
