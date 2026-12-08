/** Actual shell functions with fake Electron/updater/filesystem. No app,
 * profile, network, timer or updater download/install operation is run. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { after, describe, it } from "node:test";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

function fixture({ packaged = true, updaterMissing = false, platform = "linux", home = "/fixture/home" } = {}) {
	let settings: string | Error = JSON.stringify({ version: 1, general: { autoUpdate: true } });
	const settingsReads: string[] = [];
	const order: string[] = [];
	const intervals: { callback: () => void; delay: number }[] = [];
	const handles = new Map<string, (event: unknown) => unknown>();
	const listeners = new Map<string, (event: unknown) => void>();
	const windows: FakeWindow[] = [];
	let enumerationFails = false;
	let quits = 0;
	let dialogChoice = 0;
	const dialogs: unknown[] = [];
	let userData = "/fixture/custom-user-data";
	let menu: { label?: string; submenu?: { label?: string; role?: string; click?: () => void }[] }[] = [];
	class FakeUpdater extends EventEmitter {
		checks = 0;
		autoDownload = false;
		autoInstallOnAppQuit = false;
		result: object | null = { updateInfo: { version: "0.3.7" } };
		failure: Error | null = null;
		checkForUpdates() {
			this.checks++;
			this.emit("checking-for-update");
			if (this.failure) return Promise.reject(this.failure);
			if (this.result) this.emit("update-not-available", { version: "0.3.7" });
			return Promise.resolve(this.result);
		}
		quitAndInstall() { order.push("install"); }
	}
	const timers: { callback: () => void; delay: number }[] = [];
	const updater = new FakeUpdater();
	class FakeWebContents extends EventEmitter {
		mainFrame = { url: "http://127.0.0.1:9000/" };
		messages: { channel: string; value: unknown }[] = [];
		loading = false;
		fails = false;
		send(channel: string, value: unknown) {
			if (this.fails) throw new Error("window destroyed");
			this.messages.push({ channel, value: JSON.parse(JSON.stringify(value)) });
		}
		isLoadingMainFrame() { return this.loading; }
		setWindowOpenHandler() {}
		getZoomFactor() { return 1; }
	}
	class FakeWindow extends EventEmitter {
		webContents = new FakeWebContents();
		minimized = false;
		focused = false;
		constructor() { super(); windows.push(this); }
		loadURL() { this.webContents.loading = true; }
		isMinimized() { return this.minimized; }
		restore() { this.minimized = false; }
		focus() { this.focused = true; }
		show() {}
		static getAllWindows() {
			if (enumerationFails) throw new Error("window enumeration failed");
			return windows;
		}
		static fromWebContents(contents: FakeWebContents) { return windows.find(win => win.webContents === contents); }
	}
	const app = Object.assign(new EventEmitter(), {
		isPackaged: packaged,
		name: "LearnHarness",
		setName() {},
		setAppLogsPath() {},
		getPath: (name: string) => name === "appData" ? "/fixture/app-data" : name === "home" ? home : userData,
		setPath: (_: string, value: string) => { userData = value; },
		requestSingleInstanceLock: () => false,
		quit() { quits++; },
		whenReady: async () => {},
	});
	const electron = {
		app, BrowserWindow: FakeWindow,
		dialog: { showMessageBoxSync: (_: unknown, options: unknown) => { dialogs.push(options); return dialogChoice; } },
		Menu: { buildFromTemplate: (value: typeof menu) => value, setApplicationMenu: (value: typeof menu) => { menu = value; } },
		ipcMain: { on: (channel: string, fn: (event: unknown) => void) => listeners.set(channel, fn), handle: (channel: string, fn: (event: unknown) => unknown) => handles.set(channel, fn) },
		nativeTheme: { shouldUseDarkColors: true, themeSource: "system", on() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
	};
	const context = createContext({
		require: (id: string) => {
			if (id === "electron") return electron;
			// The actual dev readiness helper is tested separately; keep this
			// updater shell fixture entirely offline and already ready.
			if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
			if (id === "electron-updater") {
				if (updaterMissing) throw new Error("missing updater");
				return { autoUpdater: updater };
			}
			if (id === "node:fs") return {
				readFileSync: (file: string) => {
					settingsReads.push(file);
					if (settings instanceof Error) throw settings;
					return settings;
				}, mkdirSync() {}, appendFileSync() {},
			};
			return mainRequire(id);
		},
		process: { argv: [], env: { LH_DEV_URL: "http://127.0.0.1:9000" }, platform, on() {} },
		__dirname: path.dirname(mainFile), URL, AbortController,
		setInterval: (callback: () => void, delay: number) => intervals.push({ callback, delay }),
		setTimeout: (callback: () => void, delay: number) => timers.push({ callback, delay }),
		clearTimeout() {},
		setImmediate: (callback: () => void) => callback(),
		fixtureChild: { kill: (signal: string) => order.push(signal) },
	});
	runInContext(mainSource, context, { filename: mainFile });
	const run = (code: string) => runInContext(code, context);
	return {
		run, updater, windows, dialogs,
		menu: () => menu,
		quits: () => quits,
		setDialogChoice: (value: number) => { dialogChoice = value; },
		/** What Electron emits once every window has agreed to close. */
		willQuit: () => {
			let prevented = false;
			(context as { quitEvent?: unknown }).quitEvent = { preventDefault: () => { prevented = true; } };
			run("onWillQuit(quitEvent)");
			return prevented;
		},
		/** A server child that is still running until `exit` is called. */
		runningServer: () => {
			const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null, kill: (signal: string) => { order.push(signal); } });
			(context as { liveChild?: unknown }).liveChild = child;
			run("serverProcess = liveChild");
			return { exit: () => { child.exitCode = 0; child.emit("exit", 0, null); } };
		}, timers, intervals, handles, listeners, settingsReads, order, app,
		setSettings: (value: unknown) => { settings = JSON.stringify(value); },
		setSettingsFailure: (value: string | Error) => { settings = value; },
		setEnumerationFailure: (value: boolean) => { enumerationFails = value; },
		window: () => new FakeWindow(),
		state: () => JSON.parse(JSON.stringify(run("updateState"))),
		check: async (manual = false) => { run(`checkForUpdates({ manual: ${manual} })`); await Promise.resolve(); await Promise.resolve(); },
		menuCheck: () => menu[0]!.submenu!.find(item => item.label === "Check for Updates…")!.click!(),
	};
}

describe("automatic-update preference gate", () => {
	it("explicit OFF skips automatic checks, but manual checks still run without reading the preference", async () => {
		const f = fixture();
		f.setSettings({ general: { autoUpdate: false } });
		f.run("setupAutoUpdater()");
		await f.check();
		assert.equal(f.updater.checks, 0);
		assert.deepEqual(f.settingsReads, ["/fixture/app-data/LearnHarness-forked-dev/data/settings.json"]);
		await f.check(true);
		assert.equal(f.updater.checks, 1);
		assert.equal(f.settingsReads.length, 1);
		assert.equal(f.updater.autoDownload, true);
		assert.equal(f.updater.autoInstallOnAppQuit, true);
	});

	for (const [label, setting] of [
		["ON", { general: { autoUpdate: true } }], ["absent field", { general: {} }],
		["absent section", { version: 1 }], ["null", null], ["non-boolean", { general: { autoUpdate: "false" } }],
	] as const) {
		it(`${label} keeps automatic checks enabled`, async () => {
			const f = fixture(); f.setSettings(setting); f.run("setupAutoUpdater()"); await f.check();
			assert.equal(f.updater.checks, 1);
		});
	}
	for (const [label, failure] of [["missing", new Error("ENOENT")], ["unreadable", new Error("EACCES")], ["corrupt", "{nope"]] as const) {
		it(`${label} settings keep automatic checks enabled`, async () => {
			const f = fixture(); f.setSettingsFailure(failure); f.run("setupAutoUpdater()"); await f.check();
			assert.equal(f.updater.checks, 1);
		});
	}

	it("re-reads the setting on each check, without triggering a check merely when saved", async () => {
		const f = fixture(); f.run("setupAutoUpdater()");
		f.setSettings({ general: { autoUpdate: false } }); await f.check();
		f.setSettings({ general: { autoUpdate: true } });
		assert.equal(f.updater.checks, 0);
		await f.check();
		f.setSettings({ general: { autoUpdate: false } }); await f.check();
		assert.equal(f.updater.checks, 1);
		assert.equal(f.settingsReads.length, 3);
	});

	for (const label of ["unpackaged", "missing updater"] as const) {
		it(`${label} stays unavailable, not a saved OFF preference`, async () => {
			const f = fixture({ packaged: label !== "unpackaged", updaterMissing: label === "missing updater" });
			f.run("setupAutoUpdater()"); await f.check(true); await f.check();
			assert.equal(f.updater.checks, 0);
			assert.equal(f.settingsReads.length, 0);
			assert.equal(f.state().status, "disabled");
		});
	}
});

describe("status observation never controls the updater", () => {
	it("reports events, but a staged update stays visible without suppressing future checks", async () => {
		const f = fixture(); const win = f.window(); f.run("setupAutoUpdater()");
		f.updater.emit("checking-for-update"); assert.equal(f.state().status, "checking");
		f.updater.emit("update-available", { version: "0.3.8" });
		assert.equal(f.state().status, "downloading"); assert.equal(f.state().version, "0.3.8");
		f.updater.emit("update-downloaded", { version: "0.3.8" });
		const ready = f.state();
		await f.check();
		f.updater.emit("error", new Error("failure with sensitive diagnostic details"));
		assert.equal(f.updater.checks, 1);
		assert.deepEqual(f.state(), ready);
		f.updater.emit("update-downloaded", { version: "0.3.9" });
		assert.equal(f.state().version, "0.3.9");
		assert.ok(f.state().revision > ready.revision);
		assert.equal(win.webContents.messages.at(-1)!.channel, "lh:update-status");
	});

	it("check failures settle to a generic error and later checks still run", async () => {
		const f = fixture(); f.run("setupAutoUpdater()");
		f.updater.failure = new Error("private endpoint/diagnostic detail"); await f.check();
		assert.equal(f.state().status, "error");
		assert.ok(!JSON.stringify(f.state()).includes("private"));
		f.updater.failure = null; await f.check();
		assert.equal(f.updater.checks, 2); assert.equal(f.state().status, "up-to-date");
	});

	it("a declined check makes no up-to-date claim", async () => {
		const f = fixture(); f.updater.result = null; f.run("setupAutoUpdater()"); await f.check(true);
		assert.equal(f.state().status, "idle");
	});

	it("window enumeration/send failures do not break checks or the next window's notification", async () => {
		const f = fixture(); const bad = f.window(); bad.webContents.fails = true; const good = f.window();
		f.run("setupAutoUpdater()"); await f.check();
		assert.equal(good.webContents.messages.at(-1)!.channel, "lh:update-status");
		f.setEnumerationFailure(true); await f.check();
		f.setEnumerationFailure(false); await f.check();
		assert.equal(f.updater.checks, 3);
	});

	it("OFF does not cancel in-flight events or alter staging/install-on-quit; Restart stops the server before installing", async () => {
		const f = fixture(); f.run("setupAutoUpdater()");
		f.updater.emit("update-available", { version: "0.3.8" });
		f.setSettings({ general: { autoUpdate: false } });
		f.updater.emit("update-downloaded", { version: "0.3.8" }); await f.check();
		assert.equal(f.state().status, "downloaded"); assert.equal(f.updater.checks, 0);
		assert.equal(f.updater.autoDownload, true); assert.equal(f.updater.autoInstallOnAppQuit, true);
		const quits = f.quits();
		f.run("serverProcess = fixtureChild; installUpdateNow()");
		assert.equal(f.quits(), quits + 1);
		assert.deepEqual(f.order, [], "pages may still refuse to close, so the server stays up");
		f.willQuit();
		assert.deepEqual(f.order, ["SIGTERM", "install"]);
	});
});

describe("quitting with unsaved changes", () => {
	const unload = (f: ReturnType<typeof fixture>) => {
		let allowed = false;
		f.windows[0]!.webContents.emit("will-prevent-unload", { preventDefault: () => { allowed = true; } });
		return allowed;
	};

	it("keeps the server through before-quit and stops it only at will-quit, waiting for its exit", async () => {
		const f = fixture(); await f.run("main()");
		const server = f.runningServer();
		f.app.emit("before-quit");
		assert.deepEqual(f.order, []);
		assert.equal(f.app.listenerCount("will-quit"), 1);
		assert.equal(f.willQuit(), true, "the app waits for the child");
		assert.deepEqual(f.order, ["SIGTERM"]);
		assert.equal(f.willQuit(), true, "a second quit still waits");
		const quits = f.quits();
		server.exit();
		assert.ok(f.quits() > quits);
		assert.equal(f.willQuit(), false);
	});

	it("opens no window while waiting for the server to stop", async () => {
		const f = fixture({ platform: "darwin" }); await f.run("main()"); const server = f.runningServer();
		f.windows.splice(0);
		f.willQuit();
		f.app.emit("activate");
		f.menuCheck();
		assert.equal(f.windows.length, 0);
		server.exit();
	});

	it("quits and installs after about 5 s if the server never reports its exit, once", async () => {
		const f = fixture(); await f.run("main()"); const server = f.runningServer();
		f.run("installUpdateNow()");
		f.willQuit();
		const fallback = f.timers.filter(timer => timer.delay === 5000);
		assert.equal(fallback.length, 1);
		const quits = f.quits();
		fallback[0]!.callback();
		assert.deepEqual(f.order, ["SIGTERM", "install"]);
		assert.equal(f.quits(), quits + 1);
		assert.equal(f.willQuit(), false, "the quit that follows is not held again");
		server.exit();
		assert.deepEqual(f.order, ["SIGTERM", "install"]);
		assert.equal(f.quits(), quits + 1);
	});

	it("asks before discarding changes: Leave unloads, Stay does not", async () => {
		const f = fixture(); await f.run("main()");
		f.setDialogChoice(0); assert.equal(unload(f), true);
		f.setDialogChoice(1); assert.equal(unload(f), false);
		assert.equal(f.dialogs.length, 2);
	});

	it("Stay cancels a pending restart-to-update and leaves the server running", async () => {
		const f = fixture(); await f.run("main()"); f.runningServer();
		f.run("installUpdateNow()");
		f.setDialogChoice(1); unload(f);
		assert.deepEqual(f.order, []);
		f.willQuit(); // a later, ordinary quit
		assert.deepEqual(f.order, ["SIGTERM"]);
	});

	it("installs only after the running server has exited", async () => {
		const f = fixture(); await f.run("main()"); const server = f.runningServer();
		f.run("installUpdateNow()");
		f.willQuit();
		assert.deepEqual(f.order, ["SIGTERM"]);
		server.exit();
		assert.deepEqual(f.order, ["SIGTERM", "install"]);
	});
});

describe("window shortcuts", () => {
	for (const platform of ["darwin", "linux"]) {
		it(`${platform}: zoom keys, close item and zoom menu without a window`, async () => {
			const f = fixture({ platform }); await f.run("main()");
			const contents = f.windows[0]!.webContents;
			let zoomed = 0;
			Object.assign(contents, { setZoomFactor: () => { zoomed++; } });
			const press = (modifiers: { meta?: boolean; control?: boolean }) => {
				const before = zoomed;
				contents.emit("before-input-event", { preventDefault() {} }, { type: "keyDown", key: "0", meta: false, control: false, ...modifiers });
				return zoomed > before;
			};
			assert.equal(press({ meta: true }), true);
			assert.equal(press({ control: true }), platform !== "darwin");

			const closeItems = f.menu().flatMap(item => item.submenu ?? []).filter(item => item.role === "close");
			assert.equal(closeItems.length, platform === "darwin" ? 1 : 0);

			f.windows.length = 0;
			const view = f.menu().find(item => item.label === "View")!.submenu!;
			for (const label of ["Actual Size", "Zoom In", "Zoom Out"]) {
				assert.doesNotThrow(() => view.find(item => item.label === label)!.click!(), label);
			}
		});
	}
});

describe("unsigned macOS builds", () => {
	it("check for a newer version but never download or install it", async () => {
		const f = fixture({ platform: "darwin" }); f.run("setupAutoUpdater()");
		assert.equal(f.updater.autoDownload, false);
		assert.equal(f.updater.autoInstallOnAppQuit, false);
		f.updater.emit("update-available", { version: "0.3.8" });
		assert.equal(f.state().status, "available"); assert.equal(f.state().version, "0.3.8");
		const available = f.state();
		await f.check();
		assert.equal(f.updater.checks, 1);
		assert.deepEqual(f.state(), available, "a later check must not hide the notice");
		f.run("serverProcess = fixtureChild; installUpdateNow()");
		assert.deepEqual(f.order, []);
	});
});

describe("startup, timer, trusted IPC and menu wiring", () => {
	it("starts and retains the 24h timer without any Settings subscription, checking current preference each time", async () => {
		const f = fixture(); f.setSettings({ general: { autoUpdate: false } });
		await f.run("main()");
		assert.equal(f.updater.checks, 0);
		assert.equal(f.intervals.length, 1); assert.equal(f.intervals[0]!.delay, 24 * 60 * 60 * 1000);
		f.setSettings({ general: { autoUpdate: true } }); f.intervals[0]!.callback(); await Promise.resolve();
		assert.equal(f.updater.checks, 1);
		f.windows.length = 0; f.intervals[0]!.callback(); await Promise.resolve();
		assert.equal(f.updater.checks, 2, "checks also work with every window closed");
	});

	it("ON/default boot checks immediately and status never disables the scheduled check", async () => {
		const f = fixture(); f.setSettings({ version: 1 }); await f.run("main()");
		assert.equal(f.updater.checks, 1);
		f.run('reportUpdateStatus("downloading", "0.3.8")'); f.intervals[0]!.callback(); await Promise.resolve();
		assert.equal(f.updater.checks, 2);
	});

	it("snapshot/manual IPC accepts only an owned main frame and snapshot reads never check", async () => {
		const f = fixture(); f.setSettings({ general: { autoUpdate: false } }); await f.run("main()");
		const sender = f.windows[0]!.webContents;
		const event = { sender, senderFrame: sender.mainFrame };
		const get = f.handles.get("lh:update:get")!; const check = f.handles.get("lh:update:check")!;
		assert.equal((get(event) as { status: string }).status, "idle"); assert.equal(f.updater.checks, 0);
		check(event); assert.equal(f.updater.checks, 1);
		for (const bad of [
			{ sender: {}, senderFrame: sender.mainFrame },
			{ sender, senderFrame: { url: sender.mainFrame.url } },
		]) {
			assert.throws(() => get(bad), /Untrusted/); assert.throws(() => check(bad), /Untrusted/);
		}
		sender.mainFrame.url = "https://untrusted.invalid/";
		assert.throws(() => check(event), /Untrusted/);
		assert.equal(f.updater.checks, 1);
	});

	it("restart-to-install IPC accepts only a live owned main frame at the exact app origin", async () => {
		const f = fixture(); await f.run("main()");
		const win = f.windows[0]!;
		const sender = win.webContents;
		const install = f.listeners.get("lh:update-install")!;
		const foreign = f.window().webContents; // Same URL, but not registered by createWindow.
		f.run("serverProcess = fixtureChild");
		for (const bad of [
			{ sender: {}, senderFrame: sender.mainFrame },
			{ sender, senderFrame: { url: sender.mainFrame.url } },
			{ sender, senderFrame: undefined },
			{ sender: foreign, senderFrame: foreign.mainFrame },
		]) install(bad);
		const ownUrl = sender.mainFrame.url;
		for (const url of ["https://untrusted.invalid/", "http://127.0.0.1:9001/", "not a URL"]) {
			sender.mainFrame.url = url; // Navigation changes the current frame's URL, not its identity.
			install({ sender, senderFrame: sender.mainFrame });
		}
		assert.deepEqual(f.order, [], "untrusted requests neither kill the server nor reach quit-and-install");
		sender.mainFrame.url = ownUrl;
		install({ sender, senderFrame: sender.mainFrame });
		f.willQuit();
		assert.deepEqual(f.order, ["SIGTERM", "install"], "legitimate Restart still stops the server before installation");
		win.emit("closed");
		install({ sender, senderFrame: sender.mainFrame });
		assert.deepEqual(f.order, ["SIGTERM", "install"], "closing the window revokes its membership");
	});

	it("menu restores/focuses a minimized window, opens General, and manually checks while OFF", async () => {
		const f = fixture(); f.setSettings({ general: { autoUpdate: false } }); await f.run("main()");
		const win = f.windows[0]!; win.webContents.loading = false; win.minimized = true;
		f.menuCheck();
		assert.equal(win.minimized, false); assert.equal(win.focused, true);
		assert.ok(win.webContents.messages.some(message => message.channel === "lh:open-settings" && message.value === "general"));
		assert.equal(f.updater.checks, 1);
	});

	it("menu reopens a window and delivers General after load; loading existing windows are covered too", async () => {
		const f = fixture(); f.setSettings({ general: { autoUpdate: false } }); await f.run("main()");
		f.windows.length = 0; f.menuCheck();
		assert.equal(f.windows.length, 1); assert.equal(f.updater.checks, 1);
		const win = f.windows[0]!;
		assert.ok(!win.webContents.messages.some(message => message.channel === "lh:open-settings"));
		win.webContents.emit("did-finish-load");
		assert.ok(win.webContents.messages.some(message => message.channel === "lh:open-settings"));
		f.menuCheck(); win.webContents.emit("did-finish-load");
		assert.equal(win.webContents.messages.filter(message => message.channel === "lh:open-settings").length, 2);
	});

	it("menu navigation failure does not prevent its manual check", async () => {
		const f = fixture(); f.setSettings({ general: { autoUpdate: false } }); await f.run("main()");
		f.windows[0]!.webContents.fails = true; f.windows[0]!.webContents.loading = false;
		f.menuCheck(); assert.equal(f.updater.checks, 1);
	});
});

describe("AppImage rename keeps the menu entry launching", () => {
	const oldPath = "/home/u/.local/bin/LearnHarness-0.6.1-x86_64.AppImage";
	const newPath = "/home/u/.local/bin/LearnHarness-0.7.0-x86_64.AppImage";
	const roots: string[] = [];
	after(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

	function scratchRoot() {
		const root = mkdtempSync(path.join(tmpdir(), "lh-xdg-"));
		roots.push(root);
		return root;
	}

	function dataHomeWithEntry(dataHome = scratchRoot()) {
		mkdirSync(path.join(dataHome, "applications"), { recursive: true });
		const entry = path.join(dataHome, "applications", "learnharness.desktop");
		writeFileSync(entry, `[Desktop Entry]\nExec="${oldPath}" %U\nTryExec=${oldPath}\n`);
		return { dataHome, entry };
	}

	function updaterForRename(xdgDataHome: string | undefined, home = scratchRoot(), platform = "linux") {
		const f = fixture({ home, platform });
		f.run(`process.env.APPIMAGE = ${JSON.stringify(oldPath)}; process.env.XDG_DATA_HOME = ${JSON.stringify(xdgDataHome)}`);
		f.run("setupAutoUpdater()");
		return f.updater;
	}

	function emitRename(xdgDataHome: string | undefined, home?: string) {
		updaterForRename(xdgDataHome, home).emit("appimage-filename-updated", newPath);
	}

	it("repoints the user's menu entry under XDG_DATA_HOME when the updater renames the AppImage", () => {
		const { dataHome, entry } = dataHomeWithEntry();
		emitRename(dataHome);
		assert.equal(readFileSync(entry, "utf8"), `[Desktop Entry]\nExec="${newPath}" %U\nTryExec=${newPath}\n`);
	});

	for (const relative of [false, true]) {
		it(`uses the default home applications directory when XDG_DATA_HOME is ${relative ? "relative" : "unset"}`, () => {
			const home = scratchRoot();
			const { entry } = dataHomeWithEntry(path.join(home, ".local", "share"));
			const other = dataHomeWithEntry();
			const before = readFileSync(other.entry, "utf8");
			emitRename(relative ? path.relative(process.cwd(), other.dataHome) : undefined, home);
			assert.equal(readFileSync(entry, "utf8"), `[Desktop Entry]\nExec="${newPath}" %U\nTryExec=${newPath}\n`);
			assert.equal(readFileSync(other.entry, "utf8"), before);
		});
	}

	it("does not repair during startup or on non-Linux platforms", () => {
		const { dataHome, entry } = dataHomeWithEntry();
		const before = readFileSync(entry, "utf8");
		updaterForRename(dataHome);
		assert.equal(readFileSync(entry, "utf8"), before);
		for (const platform of ["darwin", "win32"]) {
			updaterForRename(dataHome, scratchRoot(), platform).emit("appimage-filename-updated", newPath);
			assert.equal(readFileSync(entry, "utf8"), before);
		}
	});

	it("an unreadable applications directory never interrupts the install", () => {
		const dataHome = mkdtempSync(path.join(tmpdir(), "lh-xdg-"));
		roots.push(dataHome);
		writeFileSync(path.join(dataHome, "applications"), "not a directory");
		assert.doesNotThrow(() => emitRename(dataHome));
	});
});
