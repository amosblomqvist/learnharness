/** Run the real main-process code with fake Electron events and a fake packaged server child. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8"), mainRequire = createRequire(mainFile);

async function bootWithOwnedServer() {
	const kills: string[] = [];
	const child = Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(), stderr: new EventEmitter(), connected: true, send() {},
		kill: (signal: string) => { kills.push(signal); return true; },
	});
	const app = Object.assign(new EventEmitter(), {
		setName() {}, getPath: () => "/fixture/LearnHarness", setPath() {}, getVersion: () => "0.0.0", requestSingleInstanceLock: () => false,
		quit() {}, whenReady: async () => {}, exit() {}, isPackaged: false,
	});
	class FakeWindow extends EventEmitter {
		webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send() {}, getZoomFactor: () => 1 });
		loadURL() {}
	}
	const electron = {
		app, BrowserWindow: FakeWindow, nativeTheme: { themeSource: "system" }, ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
		Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, webRequest: { onBeforeSendHeaders() {} } } },
	};
	const attached = { dispose() {} }, service = { close() {}, pause() {}, resume() {}, ready: Promise.resolve() };
	const context = {
		require: (id: string) => id === "electron" ? electron
			: id === "node:fs" ? { mkdirSync() {}, appendFileSync() {}, existsSync: () => false }
			: id === "node:child_process" ? { spawn: () => child }
			: id === "node:http" ? { get: (_url: string, reply: (res: { statusCode: number; resume(): void }) => void) => { reply({ statusCode: 200, resume() {} }); return new EventEmitter(); } }
			: id === "node:net" ? { createServer: () => Object.assign(new EventEmitter(), {
				listen(_port: number, _host: string, ready: () => void) { ready(); },
				address: () => ({ port: 32100 }),
				close(done: () => void) { done(); },
			}) }
			: id === "./chatgpt.cjs" ? { createChatGPT: () => service, fileStore: () => ({}) }
			: id === "./subscriptions.cjs" ? { createSubscriptions: () => service, loadSubscriptionSDK() {} }
			: id === "./chatgpt-ipc.cjs" ? { ...mainRequire(id), attachChatGPTChild: () => attached }
			: id === "./subscription-ipc.cjs" ? { ...mainRequire(id), attachSubscriptionChild: () => attached }
			: id === "./appearance-chrome.cjs" ? { ...mainRequire(id), readAppearance: () => ({ mode: "dark", background: "#141414" }) }
			: id === "./ui-preferences.cjs" ? { registerUIPreferences() {} }
			: mainRequire(id),
		process: Object.assign(new EventEmitter(), { platform: "darwin", argv: [], env: {}, execPath: "/fixture/node", resourcesPath: "/fixture/Resources" }),
		__dirname: dirname(mainFile), URL, console: { log() {} }, setInterval() {}, setTimeout() {}, // killServer's SIGKILL escalation timer
	};
	runInNewContext(mainSource, context, { filename: mainFile });
	await (runInNewContext("main()", context) as Promise<void>);
	return { app, kills };
}

describe("packaged server lifetime on quit", () => {
	it("keeps the server if a window vetoes Quit and stops it after all windows close", async () => {
		const f = await bootWithOwnedServer();
		// A beforeunload veto means Electron emits before-quit but not will-quit.
		f.app.emit("before-quit");
		assert.deepEqual(f.kills, [], "a quit vetoed by a window must not signal the server");

		// A later Quit closes the windows and reaches will-quit.
		f.app.emit("before-quit");
		f.app.emit("will-quit");
		assert.deepEqual(f.kills, ["SIGTERM"]);
	});
});
