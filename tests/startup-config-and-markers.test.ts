import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import nextConfig from "../next.config.ts";
import { MAX_IMPORT_BODY_BYTES } from "../lib/notes-import-limits.ts";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = fs.readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-startup-markers-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

function runPackagedMain(opts: {
	whenReady?: () => Promise<void>;
	freePortListen?: (cb: () => void) => void;
	subscriptionsReady?: Promise<void>;
	httpGet?: (url: string, cb: (res: { statusCode: number; resume: () => void }) => void) => EventEmitter & { destroy: () => void };
} = {}) {
	const logs: string[] = [];
	const loadedUrls: string[] = [];
	const exitCodes: number[] = [];
	const windows: Array<{ webContents: EventEmitter }> = [];
	let spawnCalls = 0;
	let killCalls = 0;
	const app = Object.assign(new EventEmitter(), {
		setName() {},
		getPath: () => "/fixture/LearnHarness",
		setPath() {},
		requestSingleInstanceLock: () => false,
		quit() {},
		exit(code = 0) { exitCodes.push(code); },
		whenReady: opts.whenReady ?? (async () => {}),
		isPackaged: false,
	});
	class FakeWindow extends EventEmitter {
		static getAllWindows() { return []; }
		webContents = Object.assign(new EventEmitter(), {
			id: 1,
			mainFrame: { url: "" },
			setWindowOpenHandler() {},
			send() {},
			getZoomFactor: () => 1,
			isDestroyed: () => false,
		});
		constructor() {
			super();
			windows.push(this);
		}
		isDestroyed() { return false; }
		loadURL(url: string) { loadedUrls.push(url); }
		setBackgroundColor() {}
		setTitleBarOverlay() {}
	}
	const electron = {
		app,
		BrowserWindow: FakeWindow,
		nativeTheme: { themeSource: "system", shouldUseDarkColors: true, on() {} },
		ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
		Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
		session: {
			defaultSession: {
				setPermissionRequestHandler() {},
				setPermissionCheckHandler() {},
				webRequest: { onBeforeSendHeaders() {} },
			},
		},
		shell: { openExternal() {} },
		dialog: {},
	};
	const child = Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(),
		stderr: new EventEmitter(),
		connected: true,
		kill() { killCalls++; },
	});
	const context = {
		require: (id: string) => {
			if (id === "electron") return electron;
			if (id === "node:fs") return { existsSync: () => false, mkdirSync() {}, appendFileSync() {} };
			if (id === "node:net") {
				return {
					createServer() {
						const srv = Object.assign(new EventEmitter(), {
							listen(_port: number, _host: string, cb: () => void) {
								if (opts.freePortListen) opts.freePortListen(cb);
								else queueMicrotask(cb);
							},
							address: () => ({ port: 43999 }),
							close(cb?: () => void) { queueMicrotask(() => cb?.()); },
						});
						return srv;
					},
				};
			}
			if (id === "node:child_process") {
				return {
					spawn() {
						spawnCalls++;
						return child;
					},
				};
			}
			if (id === "node:http") {
				return {
					get(url: string, cb: (res: { statusCode: number; resume: () => void }) => void) {
						if (opts.httpGet) return opts.httpGet(url, cb);
						const req = Object.assign(new EventEmitter(), { destroy() {} });
						queueMicrotask(() => cb({ statusCode: 200, resume() {} }));
						return req;
					},
				};
			}
			if (id === "./appearance-chrome.cjs") {
				return { ...mainRequire(id), readAppearance: () => ({ mode: "dark", background: "#141414" }) };
			}
			if (id === "./chatgpt.cjs") {
				return { createChatGPT: () => ({ pause() {}, resume() {}, close() {} }), fileStore: () => ({}) };
			}
			if (id === "./chatgpt-ipc.cjs") {
				return { ...mainRequire(id), attachChatGPTChild: () => ({ dispose() {} }) };
			}
			if (id === "./subscriptions.cjs") {
				return {
					createSubscriptions: () => ({
						ready: opts.subscriptionsReady ?? Promise.resolve(),
						pause() {},
						resume() {},
						close() {},
					}),
					loadSubscriptionSDK: () => null,
				};
			}
			if (id === "./subscription-ipc.cjs") {
				return { ...mainRequire(id), attachSubscriptionChild: () => ({ dispose() {} }) };
			}
			return mainRequire(id);
		},
		process: Object.assign(new EventEmitter(), {
			platform: "linux",
			argv: [],
			execPath: "/fixture/electron",
			resourcesPath: "/fixture/resources",
			env: {},
		}),
		__dirname: path.dirname(mainFile),
		AbortController,
		URL,
		console: { log: (line: string) => logs.push(line) },
		setTimeout,
		clearTimeout,
		setInterval: () => 0,
	};

	runInNewContext(mainSource, context, { filename: mainFile });
	const done = runInNewContext("main()", context) as Promise<void>;
	return {
		app,
		done,
		logs,
		loadedUrls,
		exitCodes,
		windows,
		get spawnCalls() { return spawnCalls; },
		get killCalls() { return killCalls; },
	};
}

describe("S1: Next.js config disables eager route preloading", () => {
	it("sets experimental.preloadEntriesOnStart to false while preserving proxyClientMaxBodySize", () => {
		assert.equal(nextConfig.experimental?.preloadEntriesOnStart, false);
		assert.equal(nextConfig.experimental?.proxyClientMaxBodySize, MAX_IMPORT_BODY_BYTES);
	});
});

describe("S5: lightweight startup timing markers", () => {
	it("instrumentation.register emits relative +Xms markers when NEXT_RUNTIME=nodejs and NODE_ENV!=test, and stays quiet in test", async (t) => {
		const { register } = await import("../instrumentation.ts");
		const origRuntime = process.env.NEXT_RUNTIME;
		const origNodeEnv = process.env.NODE_ENV;
		const logged: string[] = [];
		t.mock.method(console, "log", (...args: unknown[]) => {
			logged.push(args.map(String).join(" "));
		});
		t.after(() => {
			if (origRuntime === undefined) delete process.env.NEXT_RUNTIME;
			else process.env.NEXT_RUNTIME = origRuntime;
			if (origNodeEnv === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
			else (process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv;
		});

		// Under NODE_ENV=test, zero startup markers are emitted.
		process.env.NEXT_RUNTIME = "nodejs";
		(process.env as Record<string, string | undefined>).NODE_ENV = "test";
		await register();
		assert.equal(logged.filter((line) => line.startsWith("[startup]")).length, 0);

		// Under NODE_ENV=production, all 4 instrumentation markers emit with relative +Xms only.
		logged.length = 0;
		(process.env as Record<string, string | undefined>).NODE_ENV = "production";
		await register();
		const startupLines = logged.filter((line) => line.startsWith("[startup]"));
		const expectedLabels = [
			"instrumentation start",
			"model-catalog ready",
			"plugins ready",
			"instrumentation done",
		];
		assert.equal(startupLines.length, expectedLabels.length, `expected 4 startup markers, got: ${JSON.stringify(startupLines)}`);
		for (let i = 0; i < expectedLabels.length; i++) {
			assert.match(
				startupLines[i]!,
				new RegExp(`^\\[startup\\] ${expectedLabels[i]} \\(\\+\\d+ms\\)$`),
				`marker ${i} must use static label + relative +Xms with zero paths or URLs`,
			);
		}
	});

	it("electron/main.cjs emits relative +Xms startup markers for all readiness stages", async () => {
		const boot = runPackagedMain();
		await boot.done;
		assert.equal(boot.windows.length, 1);
		boot.windows[0]!.webContents.emit("did-finish-load");

		const expectedMarkers = [
			/startup: subscriptions ready \(\+\d+ms\)/,
			/startup: server spawned \(\+\d+ms\)/,
			/startup: first HTTP ready \(\+\d+ms\)/,
			/startup: server ready \(\+\d+ms\)/,
			/startup: renderer loaded \(\+\d+ms\)/,
		];
		for (const pattern of expectedMarkers) {
			assert.ok(boot.logs.some((line) => pattern.test(line)), `expected marker matching ${pattern}, got: ${JSON.stringify(boot.logs)}`);
		}
		assert.equal(boot.app.listenerCount("before-quit"), 1);
	});

	it("electron/main.cjs bails before spawning the child server when before-quit arrives during whenReady or port selection", async () => {
		// Case 1: quit arrives while awaiting app.whenReady()
		{
			let resolveReady!: () => void;
			const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
			const boot = runPackagedMain({ whenReady: () => ready });
			boot.app.emit("before-quit");
			resolveReady();
			await boot.done;
			assert.equal(boot.spawnCalls, 0, "must not spawn server after quit during whenReady");
			assert.deepEqual(boot.loadedUrls, []);
			assert.deepEqual(boot.exitCodes, []);
		}

		// Case 2: quit arrives while awaiting freePort()
		{
			let finishListen!: () => void;
			const listenStarted = new Promise<void>((resolve) => {
				finishListen = resolve;
			});
			let triggerListenCb!: () => void;
			const boot = runPackagedMain({
				freePortListen: (cb) => {
					triggerListenCb = cb;
					finishListen();
				},
			});
			await listenStarted;
			boot.app.emit("before-quit");
			triggerListenCb();
			await boot.done;
			assert.equal(boot.spawnCalls, 0, "must not spawn server after quit during port selection");
			assert.deepEqual(boot.loadedUrls, []);
			assert.deepEqual(boot.exitCodes, []);
		}

		// Case 3: quit arrives while awaiting subscriptions.ready
		{
			let resolveSubs!: () => void;
			const subsReady = new Promise<void>((resolve) => { resolveSubs = resolve; });
			const boot = runPackagedMain({ subscriptionsReady: subsReady });
			await new Promise((resolve) => setTimeout(resolve, 10));
			boot.app.emit("before-quit");
			resolveSubs();
			await boot.done;
			assert.equal(boot.spawnCalls, 0, "must not spawn server after quit during subscriptions.ready");
			assert.deepEqual(boot.loadedUrls, []);
			assert.equal(boot.logs.some((line) => line.includes("startup: subscriptions ready")), false);
		}

		// Case 4: quit arrives while waitUntilUp is polling
		{
			let destroyed = false;
			let reqStarted!: () => void;
			const polling = new Promise<void>((resolve) => { reqStarted = resolve; });
			const boot = runPackagedMain({
				httpGet: () => {
					reqStarted();
					return Object.assign(new EventEmitter(), {
						destroy() { destroyed = true; },
					});
				},
			});
			await polling;
			boot.app.emit("before-quit");
			await boot.done;
			assert.equal(destroyed, true, "active readiness HTTP request is destroyed on quit");
			assert.ok(boot.killCalls >= 1, "spawned child server is killed on quit");
			assert.deepEqual(boot.loadedUrls, []);
			assert.equal(boot.logs.some((line) => line.includes("startup: first HTTP ready")), false);
			assert.equal(boot.logs.some((line) => line.includes("startup: server ready")), false);
		}
	});
});
