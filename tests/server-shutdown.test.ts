/** Server graceful shutdown, desktop lifecycle, and main.cjs before-quit guard. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createContext, runInContext } from "node:vm";
import { initializeDesktopLifecycle } from "../src/server/desktop-lifecycle.ts";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = fs.readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);
const desktopLifecycleFile = fileURLToPath(new URL("../src/server/desktop-lifecycle.ts", import.meta.url));
const instrumentationFile = fileURLToPath(new URL("../instrumentation.ts", import.meta.url));
const VALID_SECRET = "a".repeat(64);

type ShutdownModule = {
	DESKTOP_SHUTDOWN_MESSAGE: string;
	shutdownServer(child: unknown, options?: Record<string, unknown>): Promise<{ graceful: boolean; timedOut: boolean }>;
	killServerSync(child: unknown, options?: Record<string, unknown>): void;
};

const { shutdownServer, killServerSync } = mainRequire("./server-shutdown.cjs") as ShutdownModule;

function makeFakeChild(overrides: Record<string, unknown> = {}) {
	const sent: unknown[] = [];
	const kills: (string | undefined)[] = [];
	let disconnects = 0;
	const child = Object.assign(new EventEmitter(), {
		pid: 42424,
		connected: true,
		exitCode: null as number | null,
		signalCode: null as NodeJS.Signals | null,
		send(message: unknown, callback?: (err: Error | null) => void) {
			sent.push(message);
			callback?.(null);
			return true;
		},
		disconnect() {
			disconnects++;
			child.connected = false;
		},
		kill(signal?: string) {
			kills.push(signal);
			return true;
		},
		...overrides,
	});
	return { child, sent, kills, disconnects: () => disconnects };
}

describe("electron/server-shutdown.cjs", () => {
	it("win32 killServerSync uses taskkill /PID /T /F with shell:false when PID guard passes", () => {
		const { child, kills } = makeFakeChild({ pid: 9876, exitCode: null, signalCode: null });
		const calls: { cmd: string; args: string[]; opts: Record<string, unknown> }[] = [];
		killServerSync(child, {
			platform: "win32",
			spawnSync: (cmd: string, args: string[], opts: Record<string, unknown>) => {
				calls.push({ cmd, args, opts });
				return { status: 0 };
			},
		});
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.cmd, "taskkill");
		assert.deepEqual(calls[0]!.args, ["/PID", "9876", "/T", "/F"]);
		assert.equal(calls[0]!.opts.windowsHide, true);
		assert.equal(calls[0]!.opts.stdio, "ignore");
		assert.equal(calls[0]!.opts.timeout, 1500);
		assert.equal(calls[0]!.opts.shell, false);
		assert.deepEqual(kills, [], "successful taskkill does not need fallback child.kill");
	});

	it("win32 killServerSync refuses invalid PIDs for taskkill and falls back to child.kill(SIGTERM)", () => {
		for (const badPid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, undefined, "1234"]) {
			const { child, kills } = makeFakeChild({ pid: badPid, exitCode: null, signalCode: null });
			let taskkillCalls = 0;
			killServerSync(child, {
				platform: "win32",
				spawnSync: () => { taskkillCalls++; return { status: 0 }; },
			});
			assert.equal(taskkillCalls, 0, `must never invoke taskkill for pid=${String(badPid)}`);
			assert.deepEqual(kills, ["SIGTERM"]);
		}
	});

	it("win32 killServerSync is a no-op when the child already exited", () => {
		for (const exited of [{ exitCode: 0, signalCode: null }, { exitCode: null, signalCode: "SIGTERM" }]) {
			const { child, kills } = makeFakeChild({ pid: 4321, ...exited });
			let taskkillCalls = 0;
			killServerSync(child, {
				platform: "win32",
				spawnSync: () => { taskkillCalls++; return { status: 0 }; },
			});
			assert.equal(taskkillCalls, 0);
			assert.deepEqual(kills, []);
		}
	});

	it("win32 killServerSync falls back to child.kill(SIGTERM) if taskkill errors or exits non-zero", () => {
		for (const result of [{ error: new Error("ENOENT"), status: null }, { status: 1 }]) {
			const { child, kills } = makeFakeChild({ pid: 4321, exitCode: null, signalCode: null });
			killServerSync(child, {
				platform: "win32",
				spawnSync: () => result,
			});
			assert.deepEqual(kills, ["SIGTERM"]);
		}
	});

	it("POSIX killServerSync sends SIGTERM and arms an unref'd SIGKILL escalation timer", () => {
		for (const platform of ["darwin", "linux"]) {
			const { child, kills } = makeFakeChild({ pid: 4321 });
			let taskkillCalls = 0;
			let unrefCalls = 0;
			let scheduledFn: (() => void) | undefined;
			let scheduledDelay: number | undefined;
			killServerSync(child, {
				platform,
				spawnSync: () => { taskkillCalls++; return { status: 0 }; },
				setTimeout: (fn: () => void, ms: number) => {
					scheduledFn = fn;
					scheduledDelay = ms;
					return { unref() { unrefCalls++; } };
				},
			});
			assert.equal(taskkillCalls, 0);
			assert.deepEqual(kills, ["SIGTERM"]);
			assert.equal(scheduledDelay, 3000);
			assert.equal(unrefCalls, 1);
			scheduledFn!();
			assert.deepEqual(kills, ["SIGTERM", "SIGKILL"]);
		}
	});

	it("shutdownServer sends lh-shutdown + disconnect and resolves cleanly on early exit", async () => {
		const { child, sent, kills, disconnects } = makeFakeChild({ pid: 5555 });
		let taskkillCalls = 0;
		const promise = shutdownServer(child, {
			platform: "win32",
			graceMs: 1500,
			spawnSync: () => { taskkillCalls++; return { status: 0 }; },
		});
		assert.deepEqual(sent, ["lh-shutdown"]);
		assert.equal(disconnects(), 1);
		assert.deepEqual(kills, [], "win32 grace window must not terminate the process before exit hooks run");
		child.exitCode = 0;
		child.emit("exit", 0, null);
		const result = await promise;
		assert.deepEqual(result, { graceful: true, timedOut: false });
		assert.equal(taskkillCalls, 0);
		assert.equal(child.listenerCount("exit"), 0);
	});

	it("shutdownServer escalates to taskkill on win32 when child hangs past grace timeout", async () => {
		const { child, sent, disconnects } = makeFakeChild({ pid: 7777 });
		const taskkillArgs: string[][] = [];
		const result = await shutdownServer(child, {
			platform: "win32",
			graceMs: 25,
			spawnSync: (_cmd: string, args: string[]) => {
				taskkillArgs.push(args);
				return { status: 0 };
			},
		});
		assert.deepEqual(sent, ["lh-shutdown"]);
		assert.equal(disconnects(), 1);
		assert.deepEqual(taskkillArgs, [["/PID", "7777", "/T", "/F"]]);
		assert.deepEqual(result, { graceful: false, timedOut: true });
	});

	it("POSIX shutdownServer uses IPC only during the grace window when connected, falling back to SIGTERM only when IPC is unavailable", async () => {
		for (const platform of ["darwin", "linux"]) {
			const connected = makeFakeChild({ pid: 6161, connected: true });
			const promise = shutdownServer(connected.child, { platform, graceMs: 1500 });
			assert.deepEqual(connected.sent, ["lh-shutdown"]);
			assert.equal(connected.disconnects(), 1);
			assert.deepEqual(connected.kills, [], `${platform} connected child must not receive immediate SIGTERM during IPC grace window`);
			connected.child.exitCode = 0;
			connected.child.emit("exit", 0, null);
			assert.deepEqual(await promise, { graceful: true, timedOut: false });

			const disconnected = makeFakeChild({ pid: 6162, connected: false });
			const fallbackPromise = shutdownServer(disconnected.child, { platform, graceMs: 1500 });
			assert.deepEqual(disconnected.sent, []);
			assert.deepEqual(disconnected.kills, ["SIGTERM"], `${platform} child without connected IPC must fall back to SIGTERM`);
			disconnected.child.exitCode = 0;
			disconnected.child.emit("exit", 0, null);
			assert.deepEqual(await fallbackPromise, { graceful: true, timedOut: false });
		}
	});

	it("POSIX shutdownServer escalates directly to SIGKILL after grace timeout without an unref'd SIGTERM timer", async () => {
		for (const platform of ["darwin", "linux"]) {
			const { child, sent, kills, disconnects } = makeFakeChild({ pid: 7171, connected: true });
			const scheduledDelays: number[] = [];
			const result = await shutdownServer(child, {
				platform,
				graceMs: 25,
				setTimeout: (fn: () => void, ms: number) => {
					scheduledDelays.push(ms);
					return setTimeout(fn, ms);
				},
			});
			assert.deepEqual(sent, ["lh-shutdown"]);
			assert.equal(disconnects(), 1);
			assert.deepEqual(kills, ["SIGKILL"], `${platform} timeout escalation must send direct SIGKILL`);
			assert.deepEqual(scheduledDelays, [25], `${platform} timeout escalation must not schedule a deferred SIGKILL timer`);
			assert.deepEqual(result, { graceful: false, timedOut: true });
		}
	});
});

describe("src/server/desktop-lifecycle.ts", () => {
	function fakeProc(overrides: Record<string, unknown> = {}) {
		const exits: (number | undefined)[] = [];
		const proc = Object.assign(new EventEmitter(), {
			env: { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: VALID_SECRET } as Record<string, string | undefined>,
			connected: true,
			send: () => true,
			exit(code?: number) { exits.push(code); },
			...overrides,
		});
		return { proc, exits };
	}

	it("refuses to activate unless all four desktop transport conditions hold", () => {
		const cases: [string, Record<string, unknown>, boolean][] = [
			["missing LH_DESKTOP_SERVER", { env: { LH_DESKTOP_API_SECRET: VALID_SECRET } }, false],
			["short LH_DESKTOP_API_SECRET", { env: { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: "short" } }, false],
			["web subscriptions active", {}, true],
			["no process.send IPC function", { send: undefined }, false],
		];
		for (const [label, overrides, webActive] of cases) {
			const { proc, exits } = fakeProc(overrides);
			const active = initializeDesktopLifecycle({
				proc,
				webSubscriptionsActive: () => webActive,
				registry: {},
			});
			assert.equal(active, false, label);
			assert.deepEqual(exits, [], label);
			assert.equal(proc.listenerCount("message"), 0, label);
			assert.equal(proc.listenerCount("disconnect"), 0, label);
		}
	});

	it("exits 0 immediately on cold-boot disconnect race (!process.connected)", () => {
		const { proc, exits } = fakeProc({ connected: false });
		const active = initializeDesktopLifecycle({
			proc,
			webSubscriptionsActive: () => false,
			registry: {},
		});
		assert.equal(active, true);
		assert.deepEqual(exits, [0]);
		assert.equal(proc.listenerCount("message"), 0);
		assert.equal(proc.listenerCount("disconnect"), 0);
	});

	it("binds idempotently via globalThis Symbol, ignores unrelated messages, and exits 0 once on lh-shutdown or disconnect", () => {
		const registry: Record<symbol, unknown> = {};
		const { proc, exits } = fakeProc({ connected: true });
		assert.equal(initializeDesktopLifecycle({ proc, webSubscriptionsActive: () => false, registry }), true);
		assert.equal(initializeDesktopLifecycle({ proc, webSubscriptionsActive: () => false, registry }), true);
		assert.equal(registry[Symbol.for("lh.desktopLifecycle")], true);
		assert.equal(proc.listenerCount("message"), 1);
		assert.equal(proc.listenerCount("disconnect"), 1);

		proc.emit("message", { channel: "lh:chatgpt", op: "status" });
		proc.emit("message", "unrelated");
		assert.deepEqual(exits, []);

		proc.emit("message", "lh-shutdown");
		proc.emit("disconnect");
		assert.deepEqual(exits, [0]);

		// Separate instance verifying disconnect alone triggers exit(0).
		const second = fakeProc({ connected: true });
		assert.equal(initializeDesktopLifecycle({ proc: second.proc, webSubscriptionsActive: () => false, registry: {} }), true);
		second.proc.emit("disconnect");
		assert.deepEqual(second.exits, [0]);
	});
});

describe("electron/main.cjs before-quit 2-state guard and boot failure cleanup", () => {
	function mainFixture({
		platform = "win32",
		singleInstanceLock = false,
		devUrl = "http://127.0.0.1:9000",
		failWaitUntilUp = false,
	}: {
		platform?: string;
		singleInstanceLock?: boolean;
		devUrl?: string | null;
		failWaitUntilUp?: boolean;
	} = {}) {
		let quits = 0;
		const exits: number[] = [];
		const shutdownCalls: unknown[] = [];
		const syncKills: unknown[] = [];
		const spawnedChildren: ReturnType<typeof makeFakeChild>[] = [];
		let releaseShutdown!: () => void;
		const shutdownGate = new Promise<void>((resolve) => { releaseShutdown = resolve; });
		const app = Object.assign(new EventEmitter(), {
			isPackaged: true,
			name: "LearnHarness",
			setName() {},
			getPath: () => "/fixture/user-data",
			setPath() {},
			requestSingleInstanceLock: () => singleInstanceLock,
			quit() { quits++; },
			exit(code: number) { exits.push(code); },
			whenReady: async () => {},
		});
		class FakeWindow extends EventEmitter {
			webContents = Object.assign(new EventEmitter(), {
				setWindowOpenHandler() {}, send() {}, getZoomFactor: () => 1,
			});
			loadURL() {}
			show() {}
			isDestroyed() { return false; }
			static getAllWindows() { return []; }
		}
		const electron = {
			app,
			BrowserWindow: FakeWindow,
			Menu: { buildFromTemplate: (v: unknown) => v, setApplicationMenu() {} },
			ipcMain: { on() {}, handle() {} },
			nativeTheme: { themeSource: "system" },
			session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeSendHeaders() {} } } },
			shell: { openExternal: async () => {} },
		};
		const env: Record<string, string> = {};
		if (devUrl) env.LH_DEV_URL = devUrl;
		const proc = Object.assign(new EventEmitter(), {
			argv: [],
			env,
			platform,
			execPath: "/fixture/LearnHarness",
			resourcesPath: "/fixture/resources",
		});
		const context = createContext({
			require: (id: string) => {
				if (id === "electron") return electron;
				if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
				if (id === "./appearance-chrome.cjs") return { ...mainRequire(id), readAppearance: () => ({ mode: "dark", background: "#141414" }) };
				if (id === "./server-shutdown.cjs") {
					return {
						shutdownServer: (child: unknown) => {
							shutdownCalls.push(child);
							return shutdownGate.then(() => ({ graceful: true, timedOut: false }));
						},
						killServerSync: (child: unknown) => {
							syncKills.push(child);
						},
					};
				}
				if (id === "./subscriptions.cjs") {
					return {
						createSubscriptions: () => ({ ready: Promise.resolve(), pause() {}, resume() {}, close() {} }),
						loadSubscriptionSDK: () => ({}),
					};
				}
				if (id === "./chatgpt.cjs") {
					return {
						createChatGPT: () => ({ pause() {}, resume() {}, close() {} }),
						fileStore: () => ({}),
					};
				}
				if (id === "node:child_process") {
					return {
						spawn: () => {
							const created = makeFakeChild({ stdout: new EventEmitter(), stderr: new EventEmitter() });
							spawnedChildren.push(created);
							return created.child;
						},
					};
				}
				if (id === "node:http" && failWaitUntilUp) {
					return {
						get: () => {
							const req = new EventEmitter();
							queueMicrotask(() => req.emit("error", new Error("ECONNREFUSED")));
							return req;
						},
					};
				}
				if (id === "node:net") {
					return {
						createServer: () => Object.assign(new EventEmitter(), {
							listen(_port: number, _host: string, cb: () => void) { cb(); },
							address: () => ({ port: 54321 }),
							close(cb: () => void) { cb(); },
						}),
					};
				}
				if (id === "node:fs") {
					return { existsSync: () => false, mkdirSync() {}, appendFileSync() {}, readFileSync: () => "{}" };
				}
				return mainRequire(id);
			},
			process: proc,
			__dirname: path.dirname(mainFile),
			URL,
			AbortController,
			console: { log() {}, error() {} },
			setInterval() {},
			setTimeout: failWaitUntilUp ? (fn: () => void) => { queueMicrotask(fn); } : setTimeout,
		});
		runInContext(mainSource, context, { filename: mainFile });
		const run = (code: string) => runInContext(code, context);
		return { app, proc, run, shutdownCalls, syncKills, spawnedChildren, quits: () => quits, exits, releaseShutdown };
	}

	it("does not preventDefault on before-quit when serverProcess is null", async () => {
		const f = mainFixture();
		await f.run("main()");
		let prevented = 0;
		f.app.emit("before-quit", { preventDefault() { prevented++; } });
		assert.equal(prevented, 0);
		assert.equal(f.shutdownCalls.length, 0);
	});

	it("prevents repeated before-quit events while awaiting one shutdownPromise, then allows final quit", async () => {
		const f = mainFixture();
		await f.run("main()");
		const { child } = makeFakeChild({ pid: 9090 });
		(f.run("globalThis") as Record<string, unknown>).__testChild = child;
		f.run("serverProcess = __testChild");

		let prevented = 0;
		const quitsBefore = f.quits();
		const emitBeforeQuit = () => f.app.emit("before-quit", { preventDefault() { prevented++; } });

		emitBeforeQuit();
		assert.equal(prevented, 1, "first before-quit must defer quit while graceful shutdown runs");
		assert.equal(f.shutdownCalls.length, 1);
		assert.equal(f.quits(), quitsBefore);

		emitBeforeQuit();
		assert.equal(prevented, 2, "second before-quit during in-flight shutdown must still preventDefault");
		assert.equal(f.shutdownCalls.length, 1, "must reuse the single in-flight shutdownPromise");
		assert.equal(f.quits(), quitsBefore);

		f.releaseShutdown();
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(f.quits(), quitsBefore + 1, "must call app.quit() once shutdown finishes");

		emitBeforeQuit();
		assert.equal(prevented, 2, "before-quit after shutdownComplete must not preventDefault");
	});

	it("installUpdateNow kills server synchronously and never stalls subsequent before-quit", async () => {
		const f = mainFixture();
		await f.run("main()");
		const { child } = makeFakeChild({ pid: 9091 });
		let installed = 0;
		(f.run("globalThis") as Record<string, unknown>).__testChild = child;
		(f.run("globalThis") as Record<string, unknown>).__testUpdater = { quitAndInstall() { installed++; } };
		f.run("serverProcess = __testChild; autoUpdater = __testUpdater; installUpdateNow()");
		assert.equal(f.syncKills.length, 1);
		assert.equal(installed, 1);
		let prevented = 0;
		f.app.emit("before-quit", { preventDefault() { prevented++; } });
		assert.equal(prevented, 0, "autoUpdater.quitAndInstall() before-quit must not be blocked");
	});

	it("main().catch cleans up the spawned server synchronously and exits(1) on startup failure", async () => {
		const f = mainFixture({ singleInstanceLock: true, devUrl: null, failWaitUntilUp: true });
		const deadline = Date.now() + 2000;
		while (f.exits.length === 0 && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.equal(f.spawnedChildren.length, 1);
		assert.equal(f.syncKills.length, 1, "startup failure must synchronously kill the spawned server");
		assert.deepEqual(f.exits, [1]);
	});
});

describe("real child-process graceful shutdown & escalation E2E", () => {
	const tsxImport = pathToFileURL(mainRequire.resolve("tsx")).href;

	it("instrumentation.ts register() exits 0 on lh-shutdown and runs process exit cleanup hooks", { timeout: 10_000 }, async () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-graceful-exit-canary-"));
		const childScript = `
			import fs from "node:fs";
			import { registerHooks } from "node:module";
			// Stub unrelated heavy catalog/plugin modules so instrumentation.ts
			// executes its real desktop-lifecycle wiring quickly and offline.
			registerHooks({
				load(url, context, nextLoad) {
					if (url.endsWith("/src/server/remote-model-catalog.ts")) {
						return { format: "module", shortCircuit: true, source: "export function initializeModelCatalog() {}" };
					}
					if (url.endsWith("/src/server/plugins.ts")) {
						return { format: "module", shortCircuit: true, source: "export async function initializePlugins() {}" };
					}
					return nextLoad(url, context);
				},
			});
			const { register } = await import(${JSON.stringify(pathToFileURL(instrumentationFile).href)});
			process.on("exit", () => {
				try { fs.rmSync(${JSON.stringify(tempDir)}, { recursive: true, force: true }); } catch {}
			});
			await register();
			// Keep event loop alive like a listening HTTP server.
			setInterval(() => {}, 60_000);
			console.log("CHILD_READY");
		`;
		const child = spawn(process.execPath, ["--import", tsxImport, "--input-type=module", "-e", childScript], {
			env: {
				...process.env,
				NODE_OPTIONS: "--max-old-space-size=512",
				NEXT_RUNTIME: "nodejs",
				LH_DESKTOP_SERVER: "1",
				LH_DESKTOP_API_SECRET: VALID_SECRET,
			},
			stdio: ["ignore", "pipe", "pipe", "ipc"],
		});
		let stderr = "";
		child.stderr!.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
		try {
			await new Promise<void>((resolve, reject) => {
				let stdout = "";
				const timer = setTimeout(() => reject(new Error(`child never became ready: ${stderr}`)), 8000);
				child.stdout!.on("data", (chunk) => {
					stdout += chunk.toString("utf8");
					if (stdout.includes("CHILD_READY")) { clearTimeout(timer); resolve(); }
				});
				child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`child exited early (${code}): ${stderr}`)); });
			});
			assert.equal(fs.existsSync(tempDir), true);
			const result = await shutdownServer(child, { graceMs: 3000 });
			assert.deepEqual(result, { graceful: true, timedOut: false });
			assert.equal(child.exitCode, 0, stderr);
			assert.equal(fs.existsSync(tempDir), false, "child process exit hook must have cleaned up its temp directory");
		} finally {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
			fs.rmSync(tempDir, { recursive: true, force: true });
		}
	});

	it("real child exits 0 immediately when parent disconnects IPC before initializeDesktopLifecycle()", { timeout: 10_000 }, async () => {
		const childScript = `
			import { initializeDesktopLifecycle } from ${JSON.stringify(pathToFileURL(desktopLifecycleFile).href)};
			process.once("disconnect", () => {
				const active = initializeDesktopLifecycle();
				if (!active) process.exit(42);
			});
			setInterval(() => {}, 60_000);
			console.log("WAIT_DISCONNECT");
		`;
		const child = spawn(process.execPath, ["--import", tsxImport, "--input-type=module", "-e", childScript], {
			env: {
				...process.env,
				NODE_OPTIONS: "--max-old-space-size=512",
				LH_DESKTOP_SERVER: "1",
				LH_DESKTOP_API_SECRET: VALID_SECRET,
			},
			stdio: ["ignore", "pipe", "pipe", "ipc"],
		});
		let stderr = "";
		child.stderr!.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
		try {
			await new Promise<void>((resolve, reject) => {
				let stdout = "";
				const timer = setTimeout(() => reject(new Error(`child did not start: ${stderr}`)), 8000);
				child.stdout!.on("data", (chunk) => {
					stdout += chunk.toString("utf8");
					if (stdout.includes("WAIT_DISCONNECT")) { clearTimeout(timer); resolve(); }
				});
				child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`child exited early (${code}): ${stderr}`)); });
			});
			const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
				child.once("exit", (code, signal) => resolve({ code, signal }));
			});
			child.disconnect();
			const status = await exited;
			assert.deepEqual(status, { code: 0, signal: null }, stderr);
		} finally {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}
	});

	it("real hung child ignoring shutdown is terminated after grace timeout", { timeout: 10_000 }, async () => {
		const childScript = `
			process.on("message", () => {});
			process.on("disconnect", () => {});
			process.on("SIGTERM", () => {});
			setInterval(() => {}, 60_000);
			console.log("HUNG_READY");
		`;
		const child = spawn(process.execPath, ["-e", childScript], {
			stdio: ["ignore", "pipe", "pipe", "ipc"],
		});
		try {
			await new Promise<void>((resolve, reject) => {
				let stdout = "";
				const timer = setTimeout(() => reject(new Error("hung child never started")), 5000);
				child.stdout!.on("data", (chunk) => {
					stdout += chunk.toString("utf8");
					if (stdout.includes("HUNG_READY")) { clearTimeout(timer); resolve(); }
				});
				child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`hung child exited early: ${code}`)); });
			});
			const exited = new Promise<void>((resolve) => { child.once("exit", () => resolve()); });
			const result = await shutdownServer(child, { graceMs: 150 });
			assert.deepEqual(result, { graceful: false, timedOut: true });
			await Promise.race([
				exited,
				new Promise((_, reject) => setTimeout(() => reject(new Error("hung child survived escalation")), 4000)),
			]);
			assert.ok(child.exitCode !== null || child.signalCode !== null);
		} finally {
			if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		}
	});
});
