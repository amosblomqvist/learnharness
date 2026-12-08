/** Dev shell readiness and the REAL main-process boot path, without a display. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8"), mainRequire = createRequire(mainFile);
function boot() {
	let ready!: () => void, fail!: (error: Error) => void;
	const readiness = new Promise<void>((resolve, reject) => { ready = resolve; fail = reject; });
	const windows: string[] = [], exits: number[] = [], logs: string[] = [], probes: { url: string; signal: AbortSignal }[] = [];
	let userData = "/tmp/learnharness-desktop-dev/app-data/LearnHarness-forked";
	const app = Object.assign(new EventEmitter(), {
		setName() {}, setAppLogsPath() {},
		getPath: (name: string) => name === "appData" ? "/tmp/learnharness-desktop-dev/app-data" : userData,
		setPath: (_name: string, value: string) => { userData = value; }, requestSingleInstanceLock: () => false,
		quit() {}, whenReady: async () => {}, exit: (code: number) => exits.push(code), isPackaged: false,
	});
	class FakeWindow extends EventEmitter {
		webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send() {}, getZoomFactor: () => 1 });
		loadURL(url: string) { windows.push(url); }
	}
	const electron = {
		app, BrowserWindow: FakeWindow, nativeTheme: { themeSource: "system" }, ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
		Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
	};
	const context = {
		require: (id: string) => id === "electron" ? electron : id === "node:fs" ? { mkdirSync() {}, appendFileSync() {} }
			: id === "./appearance-chrome.cjs" ? { ...mainRequire(id), readAppearance: () => ({ mode: "dark", background: "#141414" }) }
			: id === "./dev-server-readiness.cjs" ? { waitForDevServer: (url: string, { signal }: { signal: AbortSignal }) => {
				probes.push({ url, signal }); signal.addEventListener("abort", () => fail(signal.reason), { once: true }); return readiness;
			} } : mainRequire(id),
		process: Object.assign(new EventEmitter(), { platform: "darwin", argv: [], env: { LH_DEV_URL: "http://localhost:3000" } }),
		__dirname: dirname(mainFile), AbortController, URL,
		console: { log: (line: string) => logs.push(line) },
	};
	runInNewContext(mainSource, context, { filename: mainFile });
	const done = runInNewContext("main()", context) as Promise<void>;
	return { app, windows, exits, logs, probes, ready, fail, done, get userData() { return userData; } };
}

describe("real Electron main dev startup wiring", () => {
	it("does not create/load the window until readiness, and detaches its temporary quit listener", async () => {
		const f = boot(); await delay(0);
		assert.equal(f.userData, "/tmp/learnharness-desktop-dev/app-data/LearnHarness-forked-dev");
		assert.equal(f.probes.length, 1); assert.equal(f.probes[0]!.url, "http://localhost:3000"); assert.deepEqual(f.windows, []);
		f.ready(); await f.done;
		assert.deepEqual(f.windows, ["http://localhost:3000"]); assert.deepEqual(f.exits, []);
		assert.equal(f.app.listenerCount("before-quit"), 0, "server cleanup waits for will-quit, so nothing should remain");
	});
	it("logs and exits unsuccessfully on readiness failure instead of creating an empty window", async () => {
		const f = boot(); await delay(0); assert.equal(f.probes.length, 1);
		f.fail(new Error("Development server http://localhost:3000 did not respond within 30000ms")); await f.done;
		assert.deepEqual(f.windows, []); assert.deepEqual(f.exits, [1]);
		assert.ok(f.logs.some(line => /dev server startup failed:.*did not respond within 30000ms/.test(line)));
		assert.equal(f.app.listenerCount("before-quit"), 0);
	});
	it("user quit aborts startup without a new window or failure exit", async () => {
		const f = boot(); await delay(0); assert.equal(f.probes.length, 1);
		f.app.emit("before-quit"); await f.done;
		assert.equal(f.probes[0]!.signal.aborted, true); assert.deepEqual(f.windows, []); assert.deepEqual(f.exits, []);
		assert.equal(f.app.listenerCount("before-quit"), 0);
	});
	it("does not open a window if quit races the successful response", async () => {
		const f = boot(); await delay(0); assert.equal(f.probes.length, 1);
		f.ready(); f.app.emit("before-quit"); await f.done;
		assert.deepEqual(f.windows, []); assert.deepEqual(f.exits, []);
	});
});
