/** The real main-process logger and server boot, run against fake Electron:
 * log lines are batched into one append instead of one sync write each, the
 * server child gets a compile cache dir, and readiness polling keeps its
 * 30 s budget with finer steps. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);
const userData = "/tmp/learnharness-server-boot/LearnHarness-forked";

function boot({ existingCompileCache, modules = {}, events = [], singleInstance = false }: {
	existingCompileCache?: string; modules?: Record<string, unknown>; events?: string[]; singleInstance?: boolean;
} = {}) {
	const appended: string[] = [];
	const timers: { fn: () => void; ms: number }[] = [];
	const spawns: { env: Record<string, string> }[] = [];
	const requests: string[] = [];
	const proc = Object.assign(new EventEmitter(), {
		argv: [], platform: "darwin", resourcesPath: "/res", execPath: "/node", stdout: { write() {} },
		env: existingCompileCache === undefined ? {} : { NODE_COMPILE_CACHE: existingCompileCache },
	});
	const app = Object.assign(new EventEmitter(), {
		isPackaged: true, name: "LearnHarness", setName() {}, setAppLogsPath() {},
		getPath: () => userData, setPath() {}, requestSingleInstanceLock: () => singleInstance, quit() {}, whenReady: async () => {},
	});
	const electron = {
		app, BrowserWindow: class {}, Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
		ipcMain: { on() {}, handle() {} }, nativeTheme: {}, dialog: {}, shell: {},
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeSendHeaders() {} } } },
	};
	const fs = { ...mainRequire("node:fs"), mkdirSync() {}, appendFileSync: (_: string, text: string) => appended.push(text) };
	const child = () => Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(), stderr: new EventEmitter(), connected: false, exitCode: null, signalCode: null, kill() {},
	});
	const http = {
		get: (url: string) => {
			requests.push(url);
			const req = new EventEmitter();
			Promise.resolve().then(() => req.emit("error", new Error("ECONNREFUSED")));
			return req;
		},
	};
	const context = createContext({
		require: (id: string) => {
			if (id in modules) return modules[id];
			if (id === "electron") return electron;
			if (id === "node:fs") return fs;
			if (id === "node:http") return http;
			if (id === "node:child_process") return { spawn: (_cmd: string, _args: string[], options: { env: Record<string, string> }) => { spawns.push(options); events.push("spawn"); return child(); } };
			return mainRequire(id);
		},
		process: proc, __dirname: path.dirname(mainFile), URL,
		setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return 0; },
		setInterval() { return 0; }, clearTimeout() {}, console: { log() {} },
	});
	runInContext(mainSource, context, { filename: mainFile });
	return { appended, timers, spawns, requests, proc, context };
}

describe("electron main logger", () => {
	it("batches lines into one append on a timer instead of one write per line", () => {
		const f = boot();
		runInContext("log('one'); log('two'); log('three')", f.context);
		assert.equal(f.appended.length, 0, "no synchronous append per line");
		assert.equal(f.timers.length, 1, "one flush timer for the batch");
		f.timers.forEach((t) => t.fn());
		assert.equal(f.appended.length, 1, "one append for the whole batch");
		assert.match(f.appended[0]!, /^\[\d{4}-\d\d-\d\dT[^\]]+Z\] one\n\[[^\]]+\] two\n\[[^\]]+\] three\n$/);
	});

	it("flushes pending lines synchronously on process exit", () => {
		const f = boot();
		runInContext("log('last words')", f.context);
		f.proc.emit("exit", 0);
		assert.equal(f.appended.length, 1);
		assert.match(f.appended[0]!, /\] last words\n$/);
		f.timers.forEach((t) => t.fn());
		assert.equal(f.appended.length, 1, "nothing left to write after the exit flush");
	});
});

describe("electron server boot", () => {
	it("probes readiness on /healthz, not the home page", async () => {
		const modules = {
			"./subscriptions.cjs": {
				loadSubscriptionSDK: () => undefined,
				createSubscriptions: () => ({ ready: Promise.resolve(), close() {} }),
			},
			"./shell-path.cjs": { applyShellPath: async () => {} },
		};
		const f = boot({ modules, singleInstance: true });
		for (let i = 0; i < 1000 && f.requests.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 1));
		assert.ok(f.requests.length > 0, "startup polls the server");
		assert.equal(new URL(f.requests[0]!).pathname, "/healthz");
	});

	it("starts the server with a compile cache under userData", () => {
		const f = boot();
		runInContext("startServer(4321)", f.context);
		assert.equal(f.spawns[0]!.env.NODE_COMPILE_CACHE, path.join(userData, "node-compile-cache"));
	});

	it("keeps a NODE_COMPILE_CACHE the environment already defines", () => {
		const f = boot({ existingCompileCache: "/custom/cache" });
		runInContext("startServer(4321)", f.context);
		assert.equal(f.spawns[0]!.env.NODE_COMPILE_CACHE, "/custom/cache");
	});

	it("polls readiness every 25 ms within the same 30 s budget", async () => {
		const f = boot();
		let rejected: unknown;
		const polling = runInContext("waitUntilUp('http://127.0.0.1:1')", f.context) as Promise<unknown>;
		polling.catch((err) => { rejected = err; });
		let waited = 0;
		const intervals = new Set<number>();
		for (;;) {
			await new Promise((resolve) => setImmediate(resolve));
			if (rejected) break;
			const next = f.timers.splice(0);
			if (next.length === 0) break;
			for (const t of next) { waited += t.ms; intervals.add(t.ms); t.fn(); }
		}
		assert.match(String((rejected as { message?: string })?.message), /never answered/, "gives up once the budget is spent");
		assert.deepEqual([...intervals], [25]);
		assert.equal(waited, 30_000);
	});
});

describe("electron startup ordering", () => {
	it("applies the shell PATH while subscriptions load, and spawns the server only after it", async () => {
		const events: string[] = [];
		let releaseSdk!: () => void;
		let releaseShell!: () => void;
		const sdkLoaded = new Promise<void>((resolve) => { releaseSdk = resolve; });
		const shellApplied = new Promise<void>((resolve) => { releaseShell = resolve; });
		const modules = {
			"./subscriptions.cjs": {
				loadSubscriptionSDK: () => undefined,
				createSubscriptions: () => {
					events.push("subscriptions");
					return { ready: sdkLoaded.then(() => { events.push("sdk loaded"); }), close() {} };
				},
			},
			"./shell-path.cjs": {
				applyShellPath: async () => {
					events.push("shell start");
					await shellApplied;
					events.push("shell applied");
				},
			},
		};
		boot({ modules, events, singleInstance: true });
		const waitFor = async (condition: () => boolean) => {
			for (let i = 0; i < 1000 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 1));
		};
		await waitFor(() => events.includes("shell start"));
		assert.ok(events.includes("shell start"), `shell PATH starts while the SDK is still loading: ${events}`);
		releaseSdk();
		await waitFor(() => events.includes("sdk loaded"));
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.deepEqual(events, ["subscriptions", "shell start", "sdk loaded"], "no spawn before the shell PATH is applied");
		releaseShell();
		await waitFor(() => events.includes("spawn"));
		assert.deepEqual(events, ["subscriptions", "shell start", "sdk loaded", "shell applied", "spawn"]);
	});
});
