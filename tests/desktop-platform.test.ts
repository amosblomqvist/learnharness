/** Platform window chrome + packaging policy, without launching Electron. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const mainSource = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

/** Decline the single-instance lock so normal boot never spawns a server.
 * Then call the REAL createWindow with a stub Electron API and inspect its
 * constructor options. No rewritten copy of the production logic. */
function windowOptions(platform: string, env: Record<string, string> = {}, reported?: { mode: string; background?: string }) {
	class FakeWindow {
		constructor(readonly options: unknown) {}
		webContents = { on() {}, setWindowOpenHandler() {} };
		loadURL() {}
		once() {}
	}
	const electron = {
		app: { setName() {}, getPath: () => "/fixture/LearnHarness", setPath() {}, requestSingleInstanceLock: () => false, quit() {} },
		BrowserWindow: FakeWindow,
		nativeTheme: { shouldUseDarkColors: true, themeSource: "system", on() {} },
		session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
	};
	const context = {
		require: (id: string) => id === "electron" ? electron : mainRequire(id),
		process: { platform, argv: [], env, on() {} },
		__dirname: dirname(mainFile),
	};
	runInNewContext(mainSource, context, { filename: mainFile });
	// What the renderer reports over lh:appearance (the active theme).
	if (reported) runInNewContext(`appearance = normalizeAppearance(${JSON.stringify(reported)})`, context);
	const win = runInNewContext('createWindow("http://127.0.0.1:9000")', context) as FakeWindow;
	// The options originate in a VM realm; normalize prototypes for assertions.
	return JSON.parse(JSON.stringify(win.options));
}

describe("desktop development startup", () => {
	it("does not open the window until the development server responds", async () => {
		const devUrl = "http://localhost:3000";
		const loaded: string[] = [];
		let respond: (() => void) | undefined;
		class FakeWindow {
			static getAllWindows() { return []; }
			webContents = { on() {}, setWindowOpenHandler() {} };
			loadURL(url: string) { loaded.push(url); }
			once() {}
		}
		const electron = {
			app: {
				setName() {}, getPath: () => "/fixture/LearnHarness", setPath() {},
				requestSingleInstanceLock: () => false, quit() {}, on() {}, once() {}, removeListener() {}, whenReady: async () => {},
			},
			BrowserWindow: FakeWindow,
			nativeTheme: { themeSource: "system" },
			Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
			ipcMain: { handle() {}, on() {} },
			session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
		};
		const context = {
			require: (id: string) => {
				if (id === "electron") return electron;
				if (id === "node:fs") return { mkdirSync() {}, appendFileSync() {} };
				if (id === "./dev-server-readiness.cjs") return { waitForDevServer: (url: string, options: { signal: AbortSignal }) => {
					assert.equal(url, devUrl);
					assert.equal(options.signal.aborted, false);
					return new Promise<void>(resolve => { respond = resolve; });
				} };
				return mainRequire(id);
			},
			process: { platform: "linux", argv: [], env: { LH_DEV_URL: devUrl }, on() {} },
			AbortController, URL,
			__dirname: dirname(mainFile),
		};
		runInNewContext(mainSource, context, { filename: mainFile });
		const boot = runInNewContext("main()", context) as Promise<void>;
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.deepEqual(loaded, [], "a slow server must not leave a failed navigation in the window");
		assert.ok(respond, "startup probes the configured development server");
		respond();
		await boot;
		assert.deepEqual(loaded, [devUrl], "the window navigates once the server responds");
	});
});

describe("desktop hardware acceleration opt-out", () => {
	function startupCalls(env: Record<string, string>) {
		const calls: string[] = [];
		const app = {
			setName() {}, on() {}, requestSingleInstanceLock: () => true,
			disableHardwareAcceleration() { calls.push("disableHardwareAcceleration"); },
			whenReady() {
				calls.push("whenReady");
				// Stop the normal boot at this barrier, before starting its server.
				return new Promise<void>(() => {});
			},
		};
		runInNewContext(mainSource, {
			require: (id: string) => id === "electron" ? { app } : mainRequire(id),
			process: { platform: "linux", argv: [], env, on() {} },
			__dirname: dirname(mainFile),
		}, { filename: mainFile });
		return calls;
	}

	it("LH_DISABLE_GPU=1 requests hardware acceleration off before waiting for app readiness", () => {
		assert.deepEqual(startupCalls({ LH_DISABLE_GPU: "1" }), ["disableHardwareAcceleration", "whenReady"]);
	});

	it("does not request hardware acceleration off when the variable is unset or not exactly 1", () => {
		assert.deepEqual(startupCalls({}), ["whenReady"]);
		assert.deepEqual(startupCalls({ LH_DISABLE_GPU: "0" }), ["whenReady"]);
		assert.deepEqual(startupCalls({ LH_DISABLE_GPU: "true" }), ["whenReady"]);
	});
});

describe("desktop appearance boot and IPC", () => {
	it("constructs light native chrome before renderer reporting and accepts appearance only from its exact main-frame origin", async () => {
		const origin = "http://127.0.0.1:9000";
		const handlers = new Map<string, (event: unknown, value: unknown) => void>();
		const invokes = new Map<string, (event: unknown, value?: unknown) => Promise<void>>();
		const opened: string[] = [];
		let isDirectory = true;
		const windows: FakeWindow[] = [];
		class FakeWindow {
			static getAllWindows() { return windows; }
			static fromWebContents(sender: unknown) { return windows.find(win => win.webContents === sender); }
			webContents = { on() {}, setWindowOpenHandler() {}, mainFrame: { url: origin } };
			background: string | undefined;
			overlay: unknown;
			constructor(readonly options: { backgroundColor: string; titleBarOverlay: unknown }) { windows.push(this); }
			loadURL() {} once() {} isDestroyed() { return false; }
			setBackgroundColor(color: string) { this.background = color; }
			setTitleBarOverlay(colors: unknown) { this.overlay = colors; }
		}
		const nativeTheme = { themeSource: "system" };
		const chrome = mainRequire("./appearance-chrome.cjs");
		let bootDirectory: string | undefined;
		const context = {
			require: (id: string) => {
				if (id === "electron") return {
					app: { setName() {}, getPath: () => "/fixture/shell", setPath() {}, requestSingleInstanceLock: () => false,
						quit() {}, on() {}, once() {}, removeListener() {}, whenReady: async () => {} },
					BrowserWindow: FakeWindow, nativeTheme,
					Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
					shell: { openPath: async (target: string) => { opened.push(target); return ""; } },
					ipcMain: { handle: (name: string, fn: (event: unknown, value?: unknown) => Promise<void>) => invokes.set(name, fn), on: (name: string, fn: (event: unknown, value: unknown) => void) => handlers.set(name, fn) },
					session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
				};
				if (id === "node:fs") return { mkdirSync() {}, appendFileSync() {}, promises: { lstat: async () => ({ isDirectory: () => isDirectory }) } };
				if (id === "./appearance-chrome.cjs") return { ...chrome, readAppearance: (directory: string) => {
					bootDirectory = directory; return { mode: "light", background: "#faf9f5" };
				} };
				if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
				return mainRequire(id);
			},
			process: { platform: "win32", argv: [], env: { LH_DEV_URL: origin, LH_DATA_DIR: "/fixture/server-data" }, on() {} },
			AbortController, URL, __dirname: dirname(mainFile),
		};
		runInNewContext(mainSource, context, { filename: mainFile });
		await runInNewContext("main()", context);
		assert.equal(bootDirectory, "/fixture/server-data");
		assert.equal(nativeTheme.themeSource, "light");
		const win = windows[0]!;
		assert.equal(win.options.backgroundColor, "#faf9f5");
		assert.deepEqual(JSON.parse(JSON.stringify(win.options.titleBarOverlay)), { color: "#faf9f5", symbolColor: "#1a1a1a" });
		const report = handlers.get("lh:appearance")!;
		const next = { mode: "dark", background: "#101010" };
		report({ sender: win.webContents, senderFrame: { url: origin } }, next);
		assert.equal(win.background, undefined, "subframes cannot repaint the window");
		win.webContents.mainFrame.url = "https://untrusted.example";
		report({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, next);
		assert.equal(win.background, undefined, "a navigated trusted window is not enough");
		win.webContents.mainFrame.url = origin;
		report({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, next);
		assert.equal(win.background, "#101010");
		assert.equal(nativeTheme.themeSource, "system");
		assert.deepEqual(win.overlay, { color: "#101010", symbolColor: "#e5e5e5" });
		const openFolder = invokes.get("lh:plugins:open-folder")!;
		const trusted = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
		await assert.rejects(openFolder({ ...trusted, senderFrame: { url: origin } }), /Untrusted/);
		await openFolder(trusted, "/fixture/ignored-renderer-path");
		isDirectory = false;
		await assert.rejects(openFolder(trusted), /Could not open/);
		assert.deepEqual(opened, ["/fixture/server-data/plugins"]);
	});

	it("boots in the registry's active workspace and re-syncs chrome by id only, keeping shared plugins at the base", async () => {
		const origin = "http://127.0.0.1:9000";
		const base = mkdtempSync(join(tmpdir(), "lh-workspace-sync-"));
		try {
			mkdirSync(join(base, "workspaces", "work-a"), { recursive: true });
			mkdirSync(join(base, "plugins"), { recursive: true });
			writeFileSync(join(base, "settings.json"), JSON.stringify({ version: 1, appearance: { theme: "ivory" } }));
			writeFileSync(join(base, "workspaces", "work-a", "settings.json"), JSON.stringify({ version: 1, appearance: { theme: "rose-pine" } }));
			writeFileSync(join(base, "workspaces.json"), JSON.stringify({
				version: 1, activeId: "work-a",
				workspaces: [
					{ id: "default", name: "Default", createdAt: "2027-01-01T00:00:00.000Z", authMode: "shared" },
					{ id: "work-a", name: "Work A", createdAt: "2027-01-01T00:00:00.000Z", authMode: "shared" },
				],
			}));
			const invokes = new Map<string, (event: unknown, value?: unknown) => Promise<unknown>>();
			const opened: string[] = [];
			const windows: FakeWindow[] = [];
			class FakeWindow {
				static getAllWindows() { return windows; }
				static fromWebContents(sender: unknown) { return windows.find(win => win.webContents === sender); }
				webContents = { on() {}, setWindowOpenHandler() {}, mainFrame: { url: origin } };
				background: string | undefined;
				overlay: unknown;
				constructor(readonly options: { backgroundColor: string; titleBarOverlay: unknown }) { windows.push(this); }
				loadURL() {} once() {} isDestroyed() { return false; }
				setBackgroundColor(color: string) { this.background = color; }
				setTitleBarOverlay(colors: unknown) { this.overlay = colors; }
			}
			const nativeTheme = { themeSource: "system" };
			const context = {
				require: (id: string) => {
					if (id === "electron") return {
						app: { setName() {}, getPath: () => "/fixture/shell", setPath() {}, requestSingleInstanceLock: () => false,
							quit() {}, on() {}, once() {}, removeListener() {}, whenReady: async () => {} },
						BrowserWindow: FakeWindow, nativeTheme,
						Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
						shell: { openPath: async (target: string) => { opened.push(target); return ""; } },
						ipcMain: { handle: (name: string, fn: (event: unknown, value?: unknown) => Promise<unknown>) => invokes.set(name, fn), on() {} },
						session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
					};
					if (id === "node:fs") return { mkdirSync() {}, appendFileSync() {}, promises: { lstat: async () => ({ isDirectory: () => true }) } };
					if (id === "./dev-server-readiness.cjs") return { waitForDevServer: async () => {} };
					return mainRequire(id);
				},
				process: { platform: "win32", argv: [], env: { LH_DEV_URL: origin, LH_DATA_DIR: base }, on() {} },
				AbortController, URL, __dirname: dirname(mainFile),
			};
			runInNewContext(mainSource, context, { filename: mainFile });
			await runInNewContext("main()", context);
			const win = windows[0]!;
			// Boot chrome comes from the ACTIVE workspace (rose-pine), not the base (ivory).
			assert.equal(win.options.backgroundColor, "#191724");
			assert.deepEqual(JSON.parse(JSON.stringify(win.options.titleBarOverlay)), { color: "#191724", symbolColor: "#e5e5e5" });
			assert.equal(nativeTheme.themeSource, "system");

			const sync = invokes.get("lh:workspace:sync")!;
			const trusted = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
			// A smuggled path field is ignored: only the id resolves, to the base here.
			assert.deepEqual(JSON.parse(JSON.stringify(await sync(trusted, { workspaceId: "default", path: "/fixture/evil" }))), { ok: true, workspaceId: "default" });
			assert.equal(win.background, "#faf9f5");
			assert.deepEqual(win.overlay, { color: "#faf9f5", symbolColor: "#1a1a1a" });
			assert.equal(nativeTheme.themeSource, "light");
			assert.deepEqual(JSON.parse(JSON.stringify(await sync(trusted, { workspaceId: "work-a" }))), { ok: true, workspaceId: "work-a" });
			assert.equal(win.background, "#191724");
			assert.equal(nativeTheme.themeSource, "system");

			for (const payload of [{ workspaceId: "../evil" }, { workspaceId: "_archived" }, { workspaceId: "a/b" }, { workspaceId: "a\\b" }, { workspaceId: "" }, { workspaceId: 7 }, {}, null, "work-a"]) {
				await assert.rejects(async () => { await sync(trusted, payload); }, /Invalid workspace id/, JSON.stringify(payload));
			}
			assert.equal(win.background, "#191724", "a rejected sync never repoints the active workspace");
			await assert.rejects(async () => { await sync({ ...trusted, senderFrame: { url: origin } }, { workspaceId: "default" }); }, /Untrusted/);
			assert.equal(win.background, "#191724", "a subframe cannot sync the workspace");

			// Shared plugin packages stay at the BASE plugins dir while work-a is active.
			await invokes.get("lh:plugins:open-folder")!(trusted);
			assert.deepEqual(opened, [join(base, "plugins")]);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});

describe("desktop window chrome", () => {
	it("macOS keeps the proven traffic lights and does not enable WCO", () => {
		const options = windowOptions("darwin");
		assert.equal(options.titleBarStyle, "hiddenInset");
		assert.deepEqual(options.trafficLightPosition, { x: 16, y: 22.5 });
		assert.equal(options.titleBarOverlay, undefined);
		assert.equal(options.autoHideMenuBar, undefined);
	});

	for (const platform of ["win32", "linux"]) {
		it(`${platform} uses native-height right-side controls with an Alt-accessible menu`, () => {
			const options = windowOptions(platform);
			assert.equal(options.titleBarStyle, "hidden");
			assert.deepEqual(options.titleBarOverlay, { color: "#141414", symbolColor: "#e5e5e5" });
			assert.equal(Object.hasOwn(options.titleBarOverlay, "height"), false, "omit height so the OS selects its native default");
			assert.equal(options.trafficLightPosition, undefined);
			assert.equal(options.autoHideMenuBar, true);
			assert.equal(options.webPreferences.contextIsolation, true);
			assert.equal(options.webPreferences.sandbox, true);
			assert.equal(options.webPreferences.nodeIntegration, false);
		});
	}

	it("the native chrome paints the active theme: Default dark until the renderer reports, then its mode and background", () => {
		const dark = windowOptions("win32");
		assert.equal(dark.backgroundColor, "#141414");
		const light = windowOptions("win32", {}, { mode: "light", background: "#faf4ed" });
		assert.deepEqual(light.titleBarOverlay, { color: "#faf4ed", symbolColor: "#1a1a1a" });
		assert.equal(light.backgroundColor, "#faf4ed");
		assert.equal(windowOptions("darwin", {}, { mode: "light" }).backgroundColor, "#f5f5f3");
	});

	it("only the external dev shell receives the web subscription transport marker", () => {
		assert.equal(windowOptions("darwin").webPreferences.additionalArguments, undefined);
		assert.deepEqual(windowOptions("darwin", { LH_DEV_URL: "http://localhost:3000" }).webPreferences.additionalArguments, ["--lh-web-subscriptions"]);
	});

	it("dev preload routes opaque sign-in actions through its narrow external-browser channel", async () => {
		let bridge!: { subscriptionTransport: string; openSubscriptionBrowser(action: string): Promise<void> };
		const invoked: unknown[][] = [];
		runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
			process: { platform: "darwin", argv: ["--lh-web-subscriptions"] },
			require: () => ({ contextBridge: { exposeInMainWorld: (_: string, value: typeof bridge) => { bridge = value; } }, ipcRenderer: { on() {}, invoke: async (...args: unknown[]) => { invoked.push(args); } } }),
		});
		assert.equal(bridge.subscriptionTransport, "web");
		const action = "/api/subscriptions/browser?id=00000000-0000-4000-8000-000000000001";
		await bridge.openSubscriptionBrowser(action);
		assert.deepEqual(invoked, [["lh:subscriptions:web-browser", action]]);
	});

	it("preload exposes OS identity without exposing Node/Electron to the renderer", () => {
		let bridge: Record<string, unknown> = {};
		const sent: unknown[][] = [];
		const context = {
			process: { platform: "win32" },
			require: () => ({
				contextBridge: {
					exposeInMainWorld(name: string, api: Record<string, unknown>) {
						assert.equal(name, "lh");
						bridge = api;
					},
				},
				ipcRenderer: {
					on() {}, send: (...args: unknown[]) => sent.push(args), invoke: (...args: unknown[]) => sent.push(args),
					sendSync: (...args: unknown[]) => { sent.push(args); return { ok: true, value: "cached layout" }; },
				},
			}),
		};
		runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), context);
		assert.equal(bridge.platform, "win32");
		assert.deepEqual(Object.keys(bridge).sort(), [
			"chatgpt", "checkForUpdates", "chooseAttachmentFolder", "dismissStartupMessage", "expandWindow", "getPathForFile", "getUpdateState", "getZoom", "installUpdate", "onOpenSettings", "onUpdateStatus", "onZoom", "openPluginsFolder", "platform", "setAppearance", "subscriptions", "takeStartupMessage", "uiPreferences", "workspace",
		]);
		const appearance = { mode: "light", background: "#eeeeee" };
		(bridge.setAppearance as (a: unknown) => void)(appearance);
		const preferences = bridge.uiPreferences as { read(key: string): string; write(key: string, value: string): void };
		assert.equal(preferences.read("lh:right-panel-layout"), "cached layout");
		preferences.write("lh:right-panel-layout", "layout");
		assert.deepEqual(sent, [["lh:appearance", appearance], ["lh:ui-preferences:read", "lh:right-panel-layout"], ["lh:ui-preferences:write", "lh:right-panel-layout", "layout"]]);
		assert.deepEqual(Object.keys(bridge.subscriptions as object).sort(), ["cancel", "consent", "disconnect", "login", "onChange", "open", "respond", "retry", "status"]);
	});
});

describe("update preload bridge", () => {
	it("buffers the menu request, unsubscribes safely, and uses the matching snapshot/check channels", async () => {
		let bridge!: {
			onOpenSettings: (cb: (section: string) => void) => () => void;
			getUpdateState: () => Promise<unknown>;
			checkForUpdates: () => Promise<void>;
		};
		const handlers = new Map<string, (event: unknown, value: string) => void>();
		const invoked: string[] = [];
		runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
			process: { platform: "darwin" },
			require: () => ({
				contextBridge: { exposeInMainWorld: (_: string, value: typeof bridge) => { bridge = value; } },
				ipcRenderer: {
					on: (channel: string, listener: (event: unknown, value: string) => void) => handlers.set(channel, listener),
					invoke: async (channel: string) => { invoked.push(channel); },
				},
			}),
		});
		const send = () => handlers.get("lh:open-settings")!({}, "general");
		const seen: string[] = [];
		send(); const off = bridge.onOpenSettings(section => seen.push(section));
		assert.deepEqual(seen, ["general"], "pre-subscription request is delivered once");
		send(); assert.deepEqual(seen, ["general", "general"]);
		off(); send(); assert.equal(seen.length, 2);
		const next: string[] = []; const offNext = bridge.onOpenSettings(section => next.push(section));
		assert.deepEqual(next, ["general"]);
		off(); send(); assert.equal(next.length, 2, "old cleanup cannot remove a newer subscriber");
		offNext();
		await bridge.getUpdateState(); await bridge.checkForUpdates();
		assert.deepEqual(invoked, ["lh:update:get", "lh:update:check"]);
	});
});

describe("desktop packaging policy", () => {
	const yaml = require("js-yaml") as { load(source: string): Record<string, any> };
	const config = yaml.load(readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8"));

	it("configuration is accepted by the INSTALLED electron-builder schema", async () => {
		const { validateConfiguration } = require("app-builder-lib/out/util/config/config.js");
		await validateConfiguration(config, { isEnabled: false });
	});

	// we do not compare arch: a config arch would override each job's --x64/--arm64 flag.
	it("ships Mac arm64, Windows NSIS x64, and both Linux channels for the job's arch", () => {
		assert.deepEqual(config.mac.target, [
			{ target: "dmg", arch: ["arm64"] }, { target: "zip", arch: ["arm64"] },
		]);
		assert.deepEqual(config.win.target, [{ target: "nsis", arch: ["x64"] }]);
		assert.equal(config.win.signExecutable, false);
		assert.equal(config.win.verifyUpdateCodeSignature, false);
		assert.deepEqual(config.linux.target, [{ target: "AppImage" }, { target: "deb" }]);
		assert.equal(config.linux.syncDesktopName, true);
		assert.equal(config.publish[0].releaseType, "draft");
	});

	it("deb has public maintainer metadata and a matching desktop identity", () => {
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		assert.equal(pkg.author.name, "Amos Blomqvist");
		assert.equal(pkg.author.email, "255718537+amosblomqvist@users.noreply.github.com");
		assert.equal(pkg.homepage, "https://github.com/amosblomqvist/learnharness");
		assert.equal(pkg.desktopName, "learnharness.desktop");
	});
});

describe("workflow action versions", () => {
	type Step = { uses?: string; with?: Record<string, unknown> };
	type GitHubWorkflow = { jobs: Record<string, { steps: Step[] }> };
	const yaml = require("js-yaml") as { load(source: string): GitHubWorkflow };

	for (const filename of ["ci.yml", "release.yml"]) {
		it(`${filename} uses supported Action runtimes without changing the app's Node 26`, () => {
			const workflow = yaml.load(readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), "utf8"));
			const expected = ["actions/checkout@v7", "actions/setup-node@v7"];
			if (filename === "release.yml") {
				expected.push("actions/github-script@v9", "actions/upload-artifact@v7", "maxim-lobanov/setup-xcode@v1");
			}
			const observed = new Set<string>();
			for (const job of Object.values(workflow.jobs)) {
				for (const step of job.steps) {
					if (!step.uses) continue;
					assert.ok(expected.includes(step.uses), `unexpected Action reference: ${step.uses}`);
					observed.add(step.uses);
					if (step.uses === "actions/setup-node@v7") {
						assert.equal(step.with?.["node-version"], "26");
						assert.equal(step.with?.cache, "npm");
					}
					if (step.uses === "actions/upload-artifact@v7") {
						assert.equal(step.with?.archive ?? true, true, "multi-file installers remain zipped artifacts");
					}
				}
			}
			assert.deepEqual([...observed].sort(), expected.sort());
		});
	}
});

describe("desktop release workflow", () => {
	type Step = {
		if?: string; run?: string; uses?: string; env?: Record<string, string>;
		with?: { script?: string; "xcode-version"?: string };
	};
	type PlatformBuild = {
		os: string;
		platform: string;
		builder_args?: string;
		linux_unpacked?: string;
	};
	type GitHubJob = {
		"runs-on"?: string;
		needs?: string | string[];
		steps: Step[];
		strategy?: { matrix: { include: PlatformBuild[] } };
	};
	type GitHubWorkflow = {
		concurrency: { group: string; "cancel-in-progress": boolean };
		jobs: Record<string, GitHubJob>;
	};
	const yaml = require("js-yaml") as { load(source: string): GitHubWorkflow };
	const workflow = yaml.load(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"));
	const draft = workflow.jobs.draft;
	const packaging = workflow.jobs.package;
	assert.ok(draft && packaging);
	const prepare = draft.steps[0];
	assert.ok(prepare?.with);
	const script = prepare.with.script;
	assert.ok(script);
	type Release = { id: number; tag_name: string; draft: boolean };

	/** Execute the REAL action script with an in-memory GitHub API. */
	async function prepareDraft(releases: Release[]) {
		const created: Record<string, unknown>[] = [];
		const listReleases = () => {};
		await runInNewContext(`(async () => { ${script} })()`, {
			context: { repo: { owner: "test-owner", repo: "test-repo" }, ref: "refs/tags/v0.3.0" },
			core: { info() {} },
			github: {
				paginate: async (method: unknown, options: unknown) => {
					assert.equal(method, listReleases);
					assert.deepEqual(JSON.parse(JSON.stringify(options)), {
						owner: "test-owner", repo: "test-repo", per_page: 100,
					});
					return releases;
				},
				rest: { repos: {
					listReleases,
					createRelease: async (options: Record<string, unknown>) => {
						created.push(JSON.parse(JSON.stringify(options)));
						return { data: { id: 123 } };
					},
				} },
			},
		});
		return created;
	}

	it("prepares once after gates, never on rehearsals, before parallel packaging", () => {
		assert.equal(draft.needs, "quality");
		assert.equal(prepare.if, "github.event_name == 'push'");
		assert.deepEqual(packaging.needs, ["quality", "draft"]);
		assert.equal(workflow.concurrency.group, "release-${{ github.ref }}");
		assert.equal(workflow.concurrency["cancel-in-progress"], false);
		for (const filename of ["ci.yml", "release.yml"]) {
			const config = yaml.load(readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), "utf8"));
			const job = config.jobs[filename === "ci.yml" ? "standalone" : "package"];
			assert.ok(job);
			const steps = job.steps;
			const native = steps.find(step => step.run?.includes("pdf-native-render.test.ts"));
			assert.ok(native);
			assert.ok(native.run?.startsWith("npx electron --import tsx --test "));
			assert.equal(native.if, undefined, "every matrix job must run native renderer tests");
			assert.equal(native.env?.ELECTRON_RUN_AS_NODE, "1");
			assert.ok(steps.some(step => step.run === "node scripts/smoke-server.mjs --electron"));
		}
	});

	it("pairs Icon Composer packaging with macOS 26 and Xcode selection, retaining macOS 15 CI", () => {
		const mac = packaging.strategy?.matrix.include.find(entry => entry.platform === "mac-arm64");
		assert.equal(mac?.os, "macos-26", "actool's .icon compiler needs macOS 26 host frameworks, not just newer Xcode");
		assert.equal(mac?.builder_args, "--mac --arm64");
		assert.equal(packaging["runs-on"], "${{ matrix.os }}");
		const xcodeIndex = packaging.steps.findIndex(step => step.uses === "maxim-lobanov/setup-xcode@v1");
		assert.ok(xcodeIndex >= 0);
		const xcode = packaging.steps[xcodeIndex];
		assert.equal(xcode?.if, "runner.os == 'macOS'");
		assert.equal(xcode?.with?.["xcode-version"], "latest-stable");
		const buildIndex = packaging.steps.findIndex(step => step.run?.includes("electron-builder"));
		assert.ok(buildIndex > xcodeIndex, "select Xcode before packaging compiles the icon");

		const ci = yaml.load(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
		const ciMac = ci.jobs.standalone?.strategy?.matrix.include.find(entry => entry.platform === "mac-arm64");
		assert.equal(ciMac?.os, "macos-15", "ordinary CI keeps older macOS build/boot coverage");
	});

	const linuxJobs = [
		{
			platform: "linux-x64",
			os: "ubuntu-24.04",
			builderArgs: "--linux --x64",
			unpacked: "dist/linux-unpacked",
		},
		{
			platform: "linux-arm64",
			os: "ubuntu-24.04-arm",
			builderArgs: "--linux --arm64",
			unpacked: "dist/linux-arm64-unpacked",
		},
	];

	for (const expected of linuxJobs) {
		it(`packages ${expected.platform} natively on ${expected.os}`, () => {
			const job = packaging.strategy?.matrix.include
				.find(entry => entry.platform === expected.platform);

			assert.equal(job?.os, expected.os, "Next traces native binaries for the build host's arch");
			assert.equal(job?.builder_args, expected.builderArgs);
			assert.equal(job?.linux_unpacked, expected.unpacked);
		});
	}

	it("builds and boots linux-arm64 natively in ordinary CI", () => {
		const ciUrl = new URL("../.github/workflows/ci.yml", import.meta.url);
		const ci = yaml.load(readFileSync(ciUrl, "utf8"));

		const standalone = ci.jobs.standalone;
		assert.ok(standalone);
		const ciArm = standalone.strategy?.matrix.include.find(entry => entry.platform === "linux-arm64");
		assert.equal(ciArm?.os, "ubuntu-24.04-arm", "Next traces native binaries for the build host's arch");

		const labels = standalone.steps.find(step => step.run === "node scripts/smoke-plan-labels.mjs");
		assert.ok(labels);
		assert.equal(labels.if, "matrix.platform != 'linux-arm64'", "only ARM skips the Chrome-only smoke");

		const requiredOnArm = [
			"npm run build",
			"node scripts/smoke-provider-runtime.mjs",
			"node scripts/build-server.mjs",
			"node scripts/smoke-server.mjs --electron",
		];
		const steps = standalone.steps;
		for (const command of requiredOnArm) {
			const step = steps.find(candidate => candidate.run === command);
			assert.ok(step, command);
			assert.equal(step.if, undefined, `${command} must also run on ARM`);
		}
	});

	it("creates exactly one unpublished draft when none matches", async () => {
		assert.deepEqual(await prepareDraft([{ id: 9, tag_name: "v0.2.0", draft: false }]), [{
			owner: "test-owner", repo: "test-repo", tag_name: "v0.3.0", name: "0.3.0", draft: true,
		}]);
	});

	it("reuses an existing draft without creating another", async () => {
		assert.deepEqual(await prepareDraft([{ id: 10, tag_name: "v0.3.0", draft: true }]), []);
		// Match the publisher's support for legacy unprefixed tags too.
		assert.deepEqual(await prepareDraft([{ id: 10, tag_name: "0.3.0", draft: true }]), []);
	});

	it("refuses to modify an already-published release", async () => {
		await assert.rejects(prepareDraft([{ id: 10, tag_name: "v0.3.0", draft: false }]), /already published/);
	});

	it("refuses an ambiguous set of drafts instead of splitting assets", async () => {
		await assert.rejects(prepareDraft([
			{ id: 10, tag_name: "v0.3.0", draft: true },
			{ id: 11, tag_name: "v0.3.0", draft: true },
		]), /Multiple releases match/);
	});
});
