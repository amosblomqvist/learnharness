/** Platform window chrome + packaging policy, without launching Electron. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
		app: { setName() {}, setAppLogsPath() {}, getPath: () => "/fixture/LearnHarness", setPath() {}, requestSingleInstanceLock: () => false, quit() {} },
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
				setName() {}, setAppLogsPath() {}, getPath: () => "/fixture/LearnHarness", setPath() {},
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
					app: { setName() {}, setAppLogsPath() {}, getPath: () => "/fixture/shell", setPath() {}, requestSingleInstanceLock: () => false,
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
		assert.throws(() => openFolder({ ...trusted, senderFrame: { url: origin } }), /Untrusted/);
		await openFolder(trusted, "/fixture/ignored-renderer-path");
		isDirectory = false;
		await assert.rejects(openFolder(trusted), /Could not open/);
		assert.deepEqual(opened, ["/fixture/server-data/plugins"]);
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
		assert.deepEqual(windowOptions("darwin").webPreferences.additionalArguments ?? [], []);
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
			"chatgpt", "checkForUpdates", "chooseAttachmentFolder", "expandWindow", "getPathForFile", "getUpdateState", "getZoom", "installUpdate", "onOpenSettings", "onUpdateStatus", "onZoom", "openPluginsFolder", "platform", "setAppearance", "subscriptions", "uiPreferences",
		]);
		const appearance = { mode: "light", background: "#eeeeee" };
		(bridge.setAppearance as (a: unknown) => void)(appearance);
		const preferences = bridge.uiPreferences as { read(key: string): string; write(key: string, value: string): void };
		assert.equal(preferences.read("lh:right-panel-layout"), "cached layout");
		preferences.write("lh:right-panel-layout", "layout");
		assert.deepEqual(sent, [["lh:appearance", appearance], ["lh:ui-preferences:read", "lh:right-panel-layout"], ["lh:ui-preferences:write", "lh:right-panel-layout", "layout"]]);
		assert.deepEqual(Object.keys(bridge.subscriptions as object).sort(), [
			"cancel",
			"consent",
			"disconnect",
			"login",
			"onChange",
			"open",
			"removeAccount",
			"respond",
			"retry",
			"select",
			"status",
			"switchAccount",
		]);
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

	it("explains the macOS microphone and local network prompts", () => {
		assert.match(config.mac.extendInfo.NSMicrophoneUsageDescription, /microphone/);
		assert.match(config.mac.extendInfo.NSLocalNetworkUsageDescription, /SSH servers, Docker, and model servers/);
	});

	it("ships Mac arm64, Windows NSIS x64, and both Linux x64 channels", () => {
		assert.deepEqual(config.mac.target, [
			{ target: "dmg", arch: ["arm64"] }, { target: "zip", arch: ["arm64"] },
		]);
		assert.deepEqual(config.win.target, [{ target: "nsis", arch: ["x64"] }]);
		assert.equal(config.win.signExecutable, false);
		assert.equal(config.win.verifyUpdateCodeSignature, false);
		assert.deepEqual(config.linux.target, [
			{ target: "AppImage", arch: ["x64"] }, { target: "deb", arch: ["x64"] },
		]);
		assert.equal(config.linux.syncDesktopName, true);
		assert.equal(config.publish[0].releaseType, "draft");
	});

	it("deb has public maintainer metadata and a matching desktop identity", () => {
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		assert.equal(pkg.author.name, "Amos Blomqvist");
		assert.equal(pkg.author.email, "255718537+amosblomqvist@users.noreply.github.com");
		assert.equal(pkg.homepage, "https://github.com/MrJoelao/learnharness");
		assert.equal(pkg.desktopName, "learnharness-forked.desktop");
		// package name drives the .deb package, Linux binary and ~/.cache/<name>-updater:
		// it must differ from the original app's "learnharness" to install side by side.
		assert.equal(pkg.name, "learnharness-forked");
	});
});

describe("workflow action versions", () => {
	type Step = { uses?: string; with?: Record<string, unknown> };
	type Workflow = { jobs: Record<string, { steps: Step[] }> };
	const yaml = require("js-yaml") as { load(source: string): Workflow };

	for (const filename of ["ci.yml", "release.yml"]) {
		it(`${filename} uses supported Action runtimes without changing the app's Node 26`, () => {
			const workflow = yaml.load(readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), "utf8"));
			const expected = ["actions/checkout", "actions/setup-node"];
			if (filename === "release.yml") {
				expected.push("actions/github-script", "actions/upload-artifact", "maxim-lobanov/setup-xcode");
			}
			const observed = new Set<string>();
			for (const job of Object.values(workflow.jobs)) {
				for (const step of job.steps) {
					if (!step.uses) continue;
					const action = step.uses.split("@")[0]!;
					assert.ok(expected.includes(action), `unexpected Action reference: ${step.uses}`);
					observed.add(action);
					if (action === "actions/setup-node") {
						assert.equal(step.with?.["node-version"], "26");
						if (filename === "release.yml") {
							assert.equal(step.with?.cache, undefined, "release jobs must not restore a poisonable cache");
							assert.equal(step.with?.["package-manager-cache"], false);
						} else {
							assert.equal(step.with?.cache, "npm");
						}
					}
					if (action === "actions/upload-artifact") {
						assert.equal(step.with?.archive ?? true, true, "multi-file installers remain zipped artifacts");
					}
				}
			}
			assert.deepEqual([...observed].sort(), expected.sort());
		});
	}

	it("never persists checkout credentials and authenticates network git through env", () => {
		type Job = { steps?: { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> }[] };
		for (const filename of ["ci.yml", "release.yml", "prepare-release.yml"]) {
			const doc = yaml.load(readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), "utf8")) as { jobs: Record<string, Job> };
			for (const [jobName, job] of Object.entries(doc.jobs)) {
				for (const step of job.steps ?? []) {
					const label = `${filename} ${jobName}: ${step.name ?? step.uses}`;
					if (step.uses?.startsWith("actions/checkout@")) assert.equal(step.with?.["persist-credentials"], false, label);
					const run = step.run ?? "";
					const bare = run.split("\n").filter(line => /(?<![\w_])git (fetch|ls-remote|pull|clone)\b/.test(line) || /(?<![\w_])git push (?!"\$@")/.test(line));
					assert.deepEqual(bare, [], `${label}: bare network git`);
					if (/\bauthed_git (fetch|ls-remote|push)\b/.test(run)) {
						assert.equal(step.env?.GIT_AUTH_TOKEN, "${{ github.token }}", label);
						assert.match(run, /GIT_CONFIG_VALUE_1="AUTHORIZATION: basic \$auth"/, label);
						assert.match(run, /::add-mask::\$auth/, label);
					}
				}
			}
		}
	});

	it("pins every external Action in every workflow to a full commit SHA", () => {
		for (const filename of ["ci.yml", "release.yml", "prepare-release.yml", "notify-website.yml"]) {
			const source = readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), "utf8");
			const refs = [...source.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map(match => match[1]!);
			for (const ref of refs) {
				if (ref.startsWith("./") || ref.startsWith("$/")) continue;
				assert.match(ref, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${filename}: ${ref}`);
			}
		}
	});
});

describe("desktop release workflow", () => {
	type Step = {
		name?: string; id?: string; if?: string; run?: string; uses?: string; env?: Record<string, string>;
		with?: { script?: string; "xcode-version"?: string; ref?: string };
	};
	type Workflow = {
		concurrency: { group: string; "cancel-in-progress": boolean };
		jobs: Record<string, {
			needs?: string | string[]; steps: Step[]; "runs-on"?: string; if?: string;
			permissions?: Record<string, string>; outputs?: Record<string, string>;
			strategy?: { matrix: { include: { os: string; platform: string; builder_args?: string }[] } };
		}>;
	};
	const yaml = require("js-yaml") as { load(source: string): Workflow };
	const workflow = yaml.load(readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8"));
	const draft = workflow.jobs.draft;
	const packaging = workflow.jobs.package;
	assert.ok(draft && packaging);
	const prepare = draft.steps[0];
	assert.ok(prepare?.with);
	const script = prepare.with.script;
	assert.ok(script);
	type Release = { id: number; tag_name: string; draft: boolean };

	/**
	 * Execute the REAL action script with an in-memory GitHub API. The tag comes
	 * from the gate's outputs via env; context.ref is a branch, as in a called run.
	 */
	async function prepareDraft(releases: Release[], previousTag = "") {
		const created: Record<string, unknown>[] = [];
		const generated: Record<string, unknown>[] = [];
		const listReleases = () => {};
		await runInNewContext(`(async () => { ${script} })()`, {
			process: { env: { TAG: "v0.3.0", PREVIOUS_TAG: previousTag, SHA: "abc123" } },
			context: { repo: { owner: "test-owner", repo: "test-repo" }, ref: "refs/heads/dev" },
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
					generateReleaseNotes: async (options: Record<string, unknown>) => {
						generated.push(JSON.parse(JSON.stringify(options)));
						return { data: { name: "0.3.0", body: "generated notes" } };
					},
					createRelease: async (options: Record<string, unknown>) => {
						created.push(JSON.parse(JSON.stringify(options)));
						return { data: { id: 123 } };
					},
				} },
			},
		});
		return { created, generated };
	}

	it("prepares once after gates, never on rehearsals, before parallel packaging", () => {
		assert.equal(draft.needs, "gate");
		assert.equal(prepare.if, "needs.gate.outputs.release == 'true'");
		assert.deepEqual(prepare.env, {
			TAG: "${{ needs.gate.outputs.tag }}",
			PREVIOUS_TAG: "${{ needs.gate.outputs.previous_tag }}",
			SHA: "${{ needs.gate.outputs.sha }}",
		});
		assert.deepEqual(packaging.needs, ["gate", "draft"]);
		// A called run (tag input) shares the group of a tag push for the same tag.
		assert.equal(workflow.concurrency.group,
			"release-${{ inputs.tag && format('refs/tags/{0}', inputs.tag) || github.ref }}");
		assert.equal(workflow.concurrency["cancel-in-progress"], false);
		for (const filename of ["ci.yml", "release.yml"]) {
			const config = yaml.load(readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), "utf8"));
			const job = config.jobs[filename === "ci.yml" ? "standalone" : "package"];
			assert.ok(job);
			const steps = job.steps;
			const native = steps.find(step => step.run?.includes("pdf-native-render.test.ts"));
			assert.ok(native);
			assert.ok(native.run?.startsWith("npx electron --import tsx --test "));
			assert.equal(native.env?.ELECTRON_RUN_AS_NODE, "1");
			assert.ok(steps.some(step => step.run === "node scripts/smoke-server.mjs --electron"));
		}
	});

	it("pairs Icon Composer packaging with macOS 26 and Xcode selection, retaining macOS 15 CI", () => {
		const mac = packaging.strategy?.matrix.include.find(entry => entry.platform === "mac-arm64");
		assert.equal(mac?.os, "macos-26", "actool's .icon compiler needs macOS 26 host frameworks, not just newer Xcode");
		assert.equal(mac?.builder_args, "--mac --arm64");
		assert.equal(packaging["runs-on"], "${{ matrix.os }}");
		const xcodeIndex = packaging.steps.findIndex(step => step.uses?.startsWith("maxim-lobanov/setup-xcode@"));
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

	it("creates exactly one unpublished draft when none matches", async () => {
		assert.deepEqual(await prepareDraft([{ id: 9, tag_name: "v0.2.0", draft: false }]), { generated: [], created: [{
			owner: "test-owner", repo: "test-repo", tag_name: "v0.3.0", name: "0.3.0", draft: true,
			generate_release_notes: true,
		}] });
	});

	it("starts generated notes at the previous tag when one is known", async () => {
		// previous_tag_name belongs to generateReleaseNotes; createRelease gets the generated body.
		assert.deepEqual(await prepareDraft([{ id: 9, tag_name: "v0.2.0", draft: false }], "v0.2.0"), { generated: [{
			owner: "test-owner", repo: "test-repo", tag_name: "v0.3.0", target_commitish: "abc123", previous_tag_name: "v0.2.0",
		}], created: [{
			owner: "test-owner", repo: "test-repo", tag_name: "v0.3.0", name: "0.3.0", draft: true, body: "generated notes",
		}] });
	});

	it("reuses an existing draft without creating another", async () => {
		const none = { created: [], generated: [] };
		assert.deepEqual(await prepareDraft([{ id: 10, tag_name: "v0.3.0", draft: true }], "v0.2.0"), none);
		// Match the publisher's support for legacy unprefixed tags too.
		assert.deepEqual(await prepareDraft([{ id: 10, tag_name: "0.3.0", draft: true }]), none);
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

	it("never modifies an existing draft's body", () => {
		assert.doesNotMatch(script, /updateRelease/);
		assert.ok(script.indexOf("return;") < script.indexOf("generateReleaseNotes"), "the existing-draft return precedes any notes call");
		assert.equal(prepare.env?.SHA, "${{ needs.gate.outputs.sha }}");
	});

	const gate = workflow.jobs.gate;
	assert.ok(gate);
	const gateStep = (name: string) => {
		const step = gate.steps.find(candidate => candidate.name === name);
		assert.ok(step?.run, `gate step ${name}`);
		return step;
	};
	const mode = gate.steps.find(step => step.id === "mode");
	assert.ok(mode?.run);

	it("decides release mode, tag and sha once in the gate job", () => {
		assert.deepEqual(gate.permissions, { contents: "read", actions: "read" });
		assert.deepEqual(gate.outputs, {
			release: "${{ steps.mode.outputs.release }}",
			tag: "${{ steps.mode.outputs.tag }}",
			sha: "${{ steps.mode.outputs.sha }}",
			previous_tag: "${{ steps.mode.outputs.previous_tag }}",
		});
		// After the gate, no job may infer the mode from the event: in a called run it is the caller's.
		for (const [name, job] of Object.entries(workflow.jobs)) {
			if (name === "gate") continue;
			assert.doesNotMatch(JSON.stringify(job), /github\.event_name|GITHUB_REF_NAME|github\.sha|context\.ref/, name);
		}
		const checkout = packaging.steps.find(step => step.uses?.startsWith("actions/checkout"));
		assert.equal(checkout?.with?.ref, "${{ needs.gate.outputs.sha }}");
	});

	it("resolves tag push, workflow_call and rehearsal modes", () => {
		if (process.platform === "win32") return;
		const resolve = (env: Record<string, string>) => {
			const dir = mkdtempSync(join(tmpdir(), "lh-release-mode-"));
			const output = join(dir, "output");
			writeFileSync(output, "");
			const result = spawnSync("bash", ["-eo", "pipefail", "-c", mode.run ?? ""], {
				encoding: "utf8",
				env: {
					NODE_ENV: "test", PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_REF_NAME: "v0.3.0", GITHUB_SHA: "abc123",
					EVENT_NAME: "", CALL_TAG: "", CALL_SHA: "", CALL_PREVIOUS_TAG: "", ...env,
				},
			});
			assert.equal(result.status, 0, result.stderr);
			return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map(line => line.split("=", 2)));
		};
		assert.deepEqual(resolve({ EVENT_NAME: "push" }), {
			mode: "push", release: "true", tag: "v0.3.0", sha: "abc123", previous_tag: "",
		});
		// A called run inherits the caller's workflow_dispatch event; the inputs win.
		assert.deepEqual(resolve({
			EVENT_NAME: "workflow_dispatch", CALL_TAG: "v0.4.0", CALL_SHA: "def456", CALL_PREVIOUS_TAG: "v0.3.0",
		}), { mode: "call", release: "true", tag: "v0.4.0", sha: "def456", previous_tag: "v0.3.0" });
		assert.deepEqual(resolve({ EVENT_NAME: "workflow_dispatch" }), {
			mode: "rehearsal", release: "false", tag: "", sha: "abc123", previous_tag: "",
		});
	});

	it("gates real releases on tag, main ancestry, and green CI for tag pushes", () => {
		const tag = gateStep("Tag must match package.json");
		assert.equal(tag.if, "steps.mode.outputs.release == 'true'");
		assert.equal(tag.env?.TAG, "${{ steps.mode.outputs.tag }}");
		assert.match(tag.run ?? "", /process\.env\.TAG !== `v\$\{version\}`/);

		const ancestor = gateStep("Tagged commit must be on main");
		assert.equal(ancestor.if, "steps.mode.outputs.release == 'true'");
		assert.match(ancestor.run ?? "", /git fetch .*refs\/heads\/main:refs\/remotes\/origin\/main/);
		assert.match(ancestor.run ?? "", /git merge-base --is-ancestor "\$SHA" origin\/main/);

		// workflow_call callers run CI in the same run first; rehearsals check nothing.
		const ci = gateStep("CI must have passed on the tagged commit");
		assert.equal(ci.if, "steps.mode.outputs.mode == 'push'");
		assert.match(ci.run ?? "", /actions\/workflows\/ci\.yml\/runs\?head_sha=\$SHA/);
		assert.match(ci.run ?? "", /\.event == "push" and \.head_branch == "main" and \.status == "completed" and \.conclusion == "success"/);
		// Re-pushing an existing tag is a no-op; the way out is re-running this run.
		assert.match(ci.run ?? "", /re-run this Desktop release run \(Re-run all jobs\)/);
		assert.doesNotMatch(ci.run ?? "", /push the tag again/);
	});

	it("publishes only real releases and rehearses otherwise", () => {
		const builds = packaging.steps.filter(step => step.run?.includes("electron-builder"));
		assert.deepEqual(builds.map(step => [step.if, /--publish always/.test(step.run ?? "")]), [
			["needs.gate.outputs.release == 'true' && runner.os == 'macOS'", true],
			["needs.gate.outputs.release == 'true' && runner.os != 'macOS'", true],
			["needs.gate.outputs.release != 'true' && runner.os == 'macOS'", false],
			["needs.gate.outputs.release != 'true' && runner.os != 'macOS'", false],
		]);
	});

	it("re-checks the remote tag before any upload, on every attempt", () => {
		const check = packaging.steps.find(step => step.name === "Tag must still point at the built commit");
		assert.ok(check?.run);
		assert.equal(check.if, "needs.gate.outputs.release == 'true'");
		const index = packaging.steps.indexOf(check);
		const firstPublish = packaging.steps.findIndex(step => /--publish always/.test(step.run ?? ""));
		assert.ok(index >= 0 && index < firstPublish, "checked before the first upload");
		assert.match(check.run, /\bauthed_git ls-remote --tags origin "refs\/tags\/\$TAG" "refs\/tags\/\$TAG\^\{\}"/);
		if (process.platform === "win32") return;
		const sha = "a".repeat(40);
		const run = (refs: string) => {
			const dir = mkdtempSync(join(tmpdir(), "lh-tag-check-"));
			writeFileSync(join(dir, "git"), `#!/usr/bin/env bash\ncase "$1" in ls-remote) printf '%b' "${refs}" ;; esac\n`);
			chmodSync(join(dir, "git"), 0o755);
			const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", check.run ?? ""], {
				encoding: "utf8", env: { NODE_ENV: "test", PATH: `${dir}:${process.env.PATH}`, GIT_AUTH_TOKEN: "tok", TAG: "v0.3.0", SHA: sha },
			});
			return result;
		};
		const annotated = (target: string) => `${"c".repeat(40)}\\trefs/tags/v0.3.0\\n${target}\\trefs/tags/v0.3.0^{}\\n`;
		assert.equal(run(annotated(sha)).status, 0);
		assert.equal(run(`${sha}\\trefs/tags/v0.3.0\\n`).status, 0, "lightweight tag");
		const moved = run(annotated("d".repeat(40)));
		assert.equal(moved.status, 1);
		assert.ok(moved.stdout.includes("::error::Tag v0.3.0 now points at " + "d".repeat(40)));
		const gone = run("");
		assert.equal(gone.status, 1);
		assert.ok(gone.stdout.includes("::error::Tag v0.3.0 no longer exists on origin"));
	});

	it("retries the packaged demo smoke exactly once, with a warning", () => {
		if (process.platform === "win32") return;
		const smoke = packaging.steps.find(step => step.name?.startsWith("Exercise packaged demo runtime"));
		assert.ok(smoke?.run);
		assert.equal(smoke.if, undefined, "retry applies on every OS");
		const attempt = (failures: number) => {
			const dir = mkdtempSync(join(tmpdir(), "lh-demo-retry-"));
			const counter = join(dir, "count");
			writeFileSync(counter, "0");
			// A fake `node` standing in for smoke-demo-runtime.mjs, failing the first N calls.
			writeFileSync(join(dir, "node"), `#!/usr/bin/env bash
n=$(( $(cat "${counter}") + 1 )); echo "$n" > "${counter}"; [ "$n" -gt ${failures} ]
`);
			chmodSync(join(dir, "node"), 0o755);
			const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", smoke.run ?? ""], {
				encoding: "utf8", env: { NODE_ENV: "test", PATH: `${dir}:${process.env.PATH}`, RUNNER_OS: "macOS" },
			});
			return { status: result.status, calls: Number(readFileSync(counter, "utf8")), stdout: result.stdout };
		};
		const warning = "::warning::demo runtime smoke failed on first attempt; retrying once";
		const pass = attempt(0);
		assert.deepEqual([pass.status, pass.calls], [0, 1]);
		assert.ok(!pass.stdout.includes(warning));
		const flake = attempt(1);
		assert.deepEqual([flake.status, flake.calls], [0, 2]);
		assert.ok(flake.stdout.includes(warning));
		const broken = attempt(2);
		assert.notEqual(broken.status, 0);
		assert.equal(broken.calls, 2);
	});
});

describe("prepare release workflow", () => {
	type Step = { name?: string; id?: string; if?: string; run?: string; uses?: string; env?: Record<string, string>; with?: Record<string, unknown> };
	type Job = {
		needs?: string | string[]; if?: string; uses?: string; secrets?: Record<string, string>;
		with?: Record<string, string>; permissions?: Record<string, string>; steps?: Step[]; outputs?: Record<string, string>;
	};
	type Workflow = {
		on: { workflow_dispatch: { inputs: Record<string, { type: string; options?: string[]; default?: string }> } };
		permissions: Record<string, string>;
		concurrency: { group: string; "cancel-in-progress": boolean };
		jobs: Record<string, Job>;
	};
	const yaml = require("js-yaml") as { load(source: string): unknown };
	const workflow = yaml.load(readFileSync(new URL("../.github/workflows/prepare-release.yml", import.meta.url), "utf8")) as Workflow;
	const run = (job: string) => (workflow.jobs[job]?.steps ?? []).map(step => step.run ?? "").join("\n");
	const step = (job: string, name: string) => {
		const found = (workflow.jobs[job]?.steps ?? []).find(candidate => candidate.name === name);
		assert.ok(found?.run, `${job}: ${name}`);
		return found;
	};
	const source = readFileSync(new URL("../.github/workflows/prepare-release.yml", import.meta.url), "utf8");
	/** Run a step's script with fake binaries first on PATH; each logs its argv to <name>.log. */
	const runWithFakes = (script: string, fakes: Record<string, string>, env: Record<string, string>) => {
		const dir = mkdtempSync(join(tmpdir(), "lh-prepare-release-"));
		for (const [name, body] of Object.entries(fakes)) {
			writeFileSync(join(dir, `${name}.log`), "");
			writeFileSync(join(dir, name), `#!/usr/bin/env bash\necho "$*" >> "${join(dir, `${name}.log`)}"\n${body}\n`);
			chmodSync(join(dir, name), 0o755);
		}
		const output = join(dir, "output");
		writeFileSync(output, "");
		const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: "o/r", ...env },
		});
		const log = (name: string) => readFileSync(join(dir, `${name}.log`), "utf8").trim().split("\n").filter(Boolean);
		return { status: result.status, stdout: result.stdout, log, output: readFileSync(output, "utf8"), dir };
	};

	it("is a serialized manual run with read-only default permissions", () => {
		assert.deepEqual(workflow.on.workflow_dispatch.inputs.bump?.options, ["patch", "minor", "major"]);
		assert.equal(workflow.on.workflow_dispatch.inputs.ref?.default, "dev");
		assert.deepEqual(workflow.permissions, { contents: "read" });
		assert.deepEqual(workflow.concurrency, { group: "prepare-release", "cancel-in-progress": false });
	});

	it("runs prepare -> ci -> promote -> {sync-dev, package} -> cleanup", () => {
		assert.deepEqual(Object.keys(workflow.jobs), ["prepare", "ci", "promote", "sync-dev", "package", "cleanup"]);
		assert.equal(workflow.jobs.prepare?.needs, undefined);
		assert.equal(workflow.jobs.ci?.needs, "prepare");
		assert.deepEqual(workflow.jobs.promote?.needs, ["prepare", "ci"]);
		assert.deepEqual(workflow.jobs["sync-dev"]?.needs, ["prepare", "promote"]);
		// Packaging never waits for the dev sync.
		assert.deepEqual(workflow.jobs.package?.needs, ["prepare", "promote"]);
		assert.deepEqual(workflow.jobs.cleanup?.needs, ["prepare", "package"]);
	});

	it("builds the release commit on release/vX.Y.Z without touching main", () => {
		const prepare = run("prepare");
		assert.match(prepare, /git merge --no-ff --no-commit "origin\/\$REF"/);
		assert.match(prepare, /node scripts\/release\/next-version\.mjs/);
		assert.match(prepare, /npm version "\$VERSION" --no-git-tag-version --ignore-scripts/);
		assert.match(prepare, /release_push --force origin "HEAD:refs\/heads\/release\/\$TAG"/);
		assert.doesNotMatch(prepare, /refs\/heads\/main|refs\/tags\//);
		assert.deepEqual(workflow.jobs.prepare?.permissions, { contents: "write" });
	});

	it("runs CI on the release commit against the merged ref, not the old main", () => {
		const ci = workflow.jobs.ci;
		assert.equal(ci?.uses, "$/.github/workflows/ci.yml");
		assert.deepEqual(ci?.with, { ref: "${{ needs.prepare.outputs.sha }}", base: "${{ needs.prepare.outputs.ref_sha }}" });
		assert.equal(workflow.jobs.prepare?.outputs?.ref_sha, "${{ steps.merge.outputs.ref_sha }}");
		assert.equal(workflow.jobs.prepare?.outputs?.base, "${{ steps.base.outputs.sha }}", "promote still checks that main did not move");
		assert.deepEqual(ci?.permissions, { contents: "read" });
	});

	it("promotes main by fast-forward only, then tags", () => {
		const promote = run("promote");
		assert.match(promote, /main moved during release/);
		assert.match(promote, /release_push origin "\$SHA:refs\/heads\/main"/);
		assert.match(promote, /Tag \$TAG already exists on origin and points at \$tagged, not \$SHA/);
		assert.match(promote, /git tag -a "\$TAG" -m "Release \$TAG" "\$SHA"/);
		for (const line of promote.split("\n").filter(entry => /git push|release_push /.test(entry))) {
			assert.doesNotMatch(line, /--force|\s-f\b|\+/, line);
		}
	});

	it("syncs dev by fast-forward, merge, or pull request", () => {
		const sync = run("sync-dev");
		assert.match(sync, /release_push origin "\$SHA:refs\/heads\/dev"/);
		assert.match(sync, /release_push origin HEAD:refs\/heads\/dev/);
		assert.match(sync, /release_push origin "\$SHA:refs\/heads\/\$branch"/);
		for (const line of sync.split("\n").filter(entry => /git push|release_push /.test(entry))) {
			assert.doesNotMatch(line, /--force|\s-f\b|\+/, line);
		}
		assert.match(sync, /gh pr create .*--base dev --head "\$BRANCH"/);
		// main is never a pull request head: resolving conflicts on the web would write dev into main.
		assert.doesNotMatch(sync, /--head main/);
		// An already open pull request from the sync branch is reused, not duplicated.
		const list = sync.indexOf("gh pr list --repo \"$GITHUB_REPOSITORY\" --base dev --head \"$BRANCH\" --state open");
		assert.ok(list >= 0 && list < sync.indexOf("gh pr create"));
		assert.match(sync, /::warning::.*already open: \$existing"\n\s*exit 0/);
		assert.deepEqual(workflow.jobs["sync-dev"]?.permissions, { contents: "write", "pull-requests": "write" });
	});

	it("on a dev conflict, pushes a sync branch and opens or reuses its pull request", () => {
		if (process.platform === "win32") return;
		// dev is not an ancestor and the merge conflicts: dev is not pushed, a sync branch is.
		const dev = step("sync-dev", "Fast-forward or merge dev");
		const merged = runWithFakes(dev.run ?? "", {
			git: 'case "$1" in merge-base) exit 1 ;; merge) [ "$2" = "--abort" ] ;; *) exit 0 ;; esac',
		}, { GIT_AUTH_TOKEN: "gh-tok", RELEASE_TOKEN: "tok", SHA: "abc", TAG: "v0.3.0" });
		assert.equal(merged.status, 0);
		assert.equal(merged.output, "conflict=true\nbranch=sync/v0.3.0-main-into-dev\n");
		assert.deepEqual(merged.log("git").filter(line => line.startsWith("push")), [
			"push origin abc:refs/heads/sync/v0.3.0-main-into-dev",
		]);

		const pr = step("sync-dev", "Open a sync pull request into dev");
		assert.equal(pr.if, "steps.dev.outputs.conflict == 'true'");
		assert.equal(pr.env?.BRANCH, "${{ steps.dev.outputs.branch }}");
		const open = (openUrl: string) => runWithFakes(pr.run ?? "", {
			gh: `if [ "$1 $2" = "pr list" ]; then printf '%s' "${openUrl}"; fi`,
		}, { TAG: "v0.3.0", BRANCH: "sync/v0.3.0-main-into-dev" });
		const fresh = open("");
		assert.equal(fresh.status, 0);
		assert.deepEqual(fresh.log("gh").map(line => line.split(" --title")[0]), [
			"pr list --repo o/r --base dev --head sync/v0.3.0-main-into-dev --state open --json url --jq .[0].url // \"\"",
			"pr create --repo o/r --base dev --head sync/v0.3.0-main-into-dev",
		]);
		const reused = open("https://github.com/o/r/pull/7");
		assert.deepEqual([reused.status, reused.log("gh").length], [0, 1]);
		assert.ok(reused.stdout.includes("::warning::Merging main into dev conflicts; a sync/v0.3.0-main-into-dev -> dev pull request is already open: https://github.com/o/r/pull/7"));
	});

	it("never overwrites commits on an existing sync branch", () => {
		if (process.platform === "win32") return;
		const dev = step("sync-dev", "Fast-forward or merge dev");
		const sha = "a".repeat(40);
		const branch = "sync/v0.3.0-main-into-dev";
		// dev conflicts; the sync branch exists at FAKE_BRANCH, and FAKE_ANCESTOR says whether it is behind $SHA.
		const attempt = (remote: string, ancestor: boolean) => runWithFakes(dev.run ?? "", {
			git: `case "$1" in
  merge-base) if [ "$3" = "origin/${branch}" ]; then ${ancestor ? "exit 0" : "exit 1"}; else exit 1; fi ;;
  merge) [ "$2" = "--abort" ] ;;
  ls-remote) printf '%s\\trefs/heads/${branch}\\n' "${remote}" ;;
esac`,
		}, { GIT_AUTH_TOKEN: "gh-tok", RELEASE_TOKEN: "tok", SHA: sha, TAG: "v0.3.0" });
		const pushes = (result: ReturnType<typeof attempt>) => result.log("git").filter(line => line.startsWith("push"));
		const fetches = (result: ReturnType<typeof attempt>) => result.log("git").filter(line => line.includes(`refs/heads/${branch}:`));

		// Rerun at the same commit: pushed again (a no-op), nothing fetched.
		const same = attempt(sha, false);
		assert.deepEqual([same.status, pushes(same), fetches(same)], [0, [`push origin ${sha}:refs/heads/${branch}`], []]);
		// Behind the release commit: fetched, checked, moved forward.
		const behind = attempt("b".repeat(40), true);
		assert.deepEqual([behind.status, pushes(behind), fetches(behind).length], [0, [`push origin ${sha}:refs/heads/${branch}`], 1]);
		// Extra commits (for example a conflict resolution): fail without pushing.
		const ahead = attempt("c".repeat(40), false);
		assert.equal(ahead.status, 1);
		assert.deepEqual(pushes(ahead), []);
		assert.ok(ahead.stdout.includes(`::error::${branch} has commits that are not in the v0.3.0 release commit. Merge or resolve them, or delete the branch, then re-run this job.`));
		assert.equal(ahead.output, "");
	});

	it("passes main's pre-merge version to the planner", () => {
		const base = step("prepare", "Record main before the release");
		assert.match(base.run ?? "", /git show origin\/main:package\.json/);
		const merge = (workflow.jobs.prepare?.steps ?? []).findIndex(candidate => candidate.run?.includes("git merge --no-ff --no-commit"));
		assert.ok((workflow.jobs.prepare?.steps ?? []).indexOf(base) < merge, "read before the merge");
		const next = step("prepare", "Compute the next version");
		assert.equal(next.env?.MAIN_VERSION, "${{ steps.base.outputs.version }}");
		assert.match(next.run ?? "", /--main-version "\$MAIN_VERSION"/);
	});

	it("skips the version bump but still commits when retrying an abandoned release", () => {
		if (process.platform === "win32") return;
		const commit = step("prepare", "Commit the merge and the version bump");
		const run = (packageVersion: string) => {
			const work = mkdtempSync(join(tmpdir(), "lh-release-commit-"));
			writeFileSync(join(work, "package.json"), JSON.stringify({ version: packageVersion }));
			const dir = mkdtempSync(join(tmpdir(), "lh-release-fakes-"));
			for (const name of ["git", "npm"]) {
				writeFileSync(join(dir, `${name}.log`), "");
				writeFileSync(join(dir, name), `#!/usr/bin/env bash\necho "$*" >> "${join(dir, `${name}.log`)}"\ncase "$1" in rev-parse) echo abc ;; esac\n`);
				chmodSync(join(dir, name), 0o755);
			}
			const output = join(dir, "output");
			writeFileSync(output, "");
			const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", commit.run ?? ""], {
				cwd: work, encoding: "utf8",
				env: { NODE_ENV: "test", PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output, REF: "dev", VERSION: "0.8.2", TAG: "v0.8.2" },
			});
			const log = (name: string) => readFileSync(join(dir, `${name}.log`), "utf8").trim().split("\n").filter(Boolean);
			return { status: result.status, git: log("git"), npm: log("npm"), output: readFileSync(output, "utf8") };
		};
		const bump = run("0.8.1");
		assert.equal(bump.status, 0);
		assert.deepEqual(bump.npm, ["version 0.8.2 --no-git-tag-version --ignore-scripts"]);
		assert.deepEqual(bump.git, [
			"commit --no-edit -m Merge dev into main for v0.8.2",
			"add package.json package-lock.json",
			"commit -m release: v0.8.2",
			"rev-parse HEAD",
		]);
		const retry = run("0.8.2");
		assert.equal(retry.status, 0);
		assert.deepEqual(retry.npm, []);
		assert.deepEqual(retry.git, [
			"commit --no-edit -m Merge dev into main for v0.8.2",
			"commit --allow-empty -m release: v0.8.2",
			"rev-parse HEAD",
		]);
		assert.equal(retry.output, "sha=abc\n");
	});

	it("skips the tag push on a rerun when the tag already points at the release commit", () => {
		if (process.platform === "win32") return;
		const main = step("promote", "Push main");
		const tagStep = step("promote", "Push the tag");
		assert.equal(tagStep.env?.TAG_PRESENT, "${{ steps.main.outputs.tag_present }}");
		const sha = "a".repeat(40);
		const promote = (originMain: string, tags: string) => runWithFakes(main.run ?? "", {
			git: `case "$1" in
  rev-parse) if [ "$2" = origin/main ]; then echo "${originMain}"; else echo "${sha}"; fi ;;
  ls-remote) printf '%b' "${tags}" ;;
esac`,
		}, { GIT_AUTH_TOKEN: "gh-tok", RELEASE_TOKEN: "tok", SHA: sha, BASE: "b".repeat(40), TAG: "v0.3.0" });
		const pushes = (result: ReturnType<typeof promote>) => result.log("git").filter(line => line.startsWith("push"));
		const annotated = (target: string) => `${"c".repeat(40)}\trefs/tags/v0.3.0\n${target}\trefs/tags/v0.3.0^{}\n`;

		// First run: no tag, main at the recorded base -> fast-forward main.
		const fresh = promote("b".repeat(40), "");
		assert.deepEqual([fresh.status, fresh.output, pushes(fresh)], [0, "", [`push origin ${sha}:refs/heads/main`]]);
		// The tag lookup asks for the peeled line by name.
		assert.ok(fresh.log("git").includes("ls-remote --tags origin refs/tags/v0.3.0 refs/tags/v0.3.0^{}"));

		// Rerun: main and the annotated tag already at the release commit -> nothing pushed.
		const rerun = promote(sha, annotated(sha));
		assert.deepEqual([rerun.status, rerun.output, pushes(rerun)], [0, "tag_present=true\n", []]);

		// Tag elsewhere -> fail before touching main.
		const elsewhere = promote("b".repeat(40), annotated("d".repeat(40)));
		assert.equal(elsewhere.status, 1);
		assert.ok(elsewhere.stdout.includes(`::error::Tag v0.3.0 already exists on origin and points at ${"d".repeat(40)}, not ${sha}.`));
		assert.deepEqual(pushes(elsewhere), []);

		const tag = (present: string) => runWithFakes(tagStep.run ?? "", { git: "" }, { GIT_AUTH_TOKEN: "gh-tok", SHA: sha, TAG: "v0.3.0", TAG_PRESENT: present });
		assert.deepEqual(tag("true").log("git"), []);
		assert.deepEqual(tag("").log("git"), [`tag -a v0.3.0 -m Release v0.3.0 ${sha}`, "push origin refs/tags/v0.3.0"]);
	});

	it("fails fast without RELEASE_TOKEN, naming the secret and its permissions", () => {
		const guard = workflow.jobs.prepare?.steps?.[0];
		assert.equal(guard?.name, "Require RELEASE_TOKEN");
		assert.deepEqual(guard?.env, { RELEASE_TOKEN: "${{ secrets.RELEASE_TOKEN }}" });
		if (process.platform === "win32") return;
		const missing = runWithFakes(guard?.run ?? "", {}, { RELEASE_TOKEN: "", GITHUB_REPOSITORY: "MrJoelao/learnharness" });
		assert.equal(missing.status, 1);
		assert.equal(missing.stdout.trim(),
			"::error::Missing repository secret RELEASE_TOKEN. Create a fine-grained personal access token with access to only MrJoelao/learnharness and the repository permissions Contents: Read and write and Workflows: Read and write, then add it under Settings > Secrets and variables > Actions as RELEASE_TOKEN.");
		assert.equal(runWithFakes(guard?.run ?? "", {}, { RELEASE_TOKEN: "tok" }).status, 0);
	});

	it("uses RELEASE_TOKEN only for the release, main and dev branch pushes", () => {
		const withToken: string[] = [];
		for (const [jobName, job] of Object.entries(workflow.jobs)) {
			for (const candidate of job.steps ?? []) {
				const label = `${jobName}: ${candidate.name ?? candidate.uses}`;
				// Checkouts keep their default GITHUB_TOKEN credentials.
				if (candidate.uses?.startsWith("actions/checkout")) assert.equal(candidate.with?.token, undefined, label);
				if (candidate.env?.RELEASE_TOKEN === undefined) {
					assert.doesNotMatch(candidate.run ?? "", /release_push|RELEASE_TOKEN/, label);
					continue;
				}
				assert.equal(candidate.env.RELEASE_TOKEN, "${{ secrets.RELEASE_TOKEN }}", label);
				withToken.push(label);
				// GitHub API and pull request calls stay on GITHUB_TOKEN.
				assert.equal(candidate.env.GH_TOKEN, undefined, label);
				assert.doesNotMatch(candidate.run ?? "", /^\s*gh\s/m, label);
				// Every push in these steps goes through the helper; the only bare `git push` is inside it.
				const pushes = (candidate.run ?? "").split("\n").filter(line => /\bgit push\b/.test(line));
				assert.ok(pushes.every(line => line.trim() === 'git push "$@"'), label);
			}
		}
		assert.deepEqual(withToken, [
			"prepare: Require RELEASE_TOKEN",
			"prepare: Push release/${{ steps.next.outputs.tag }}",
			"promote: Push main",
			"sync-dev: Fast-forward or merge dev",
		]);
		assert.equal(source.match(/secrets\.RELEASE_TOKEN/g)?.length, 4);
	});

	it("pushes the tag with GITHUB_TOKEN, after main", () => {
		const steps = workflow.jobs.promote?.steps ?? [];
		const names = steps.map(candidate => candidate.name);
		const tag = step("promote", "Push the tag");
		assert.ok(names.indexOf("Push main") < names.indexOf("Push the tag"));
		assert.equal(tag.env?.RELEASE_TOKEN, undefined);
		assert.equal(tag.env?.GIT_AUTH_TOKEN, "${{ github.token }}");
		assert.match(tag.run ?? "", /^\s*authed_git push origin "refs\/tags\/\$TAG"$/m);
		assert.doesNotMatch(step("promote", "Push main").run ?? "", /(?:git push|release_push)[^\n]*refs\/tags/);
	});

	it("sends RELEASE_TOKEN as a one-off header through env, never in argv or .git/config", () => {
		if (process.platform === "win32") return;
		const push = step("prepare", "Push release/${{ steps.next.outputs.tag }}");
		const result = runWithFakes(push.run ?? "", {
			git: 'env | grep "^GIT_CONFIG_" | sort > "$(dirname "$0")/git.env"',
		}, { RELEASE_TOKEN: "secret-token", TAG: "v0.3.0" });
		assert.equal(result.status, 0);
		assert.deepEqual(result.log("git"), ['push --force origin HEAD:refs/heads/release/v0.3.0']);
		const auth = Buffer.from("x-access-token:secret-token").toString("base64");
		assert.deepEqual(readFileSync(join(result.dir, "git.env"), "utf8").trim().split("\n"), [
			"GIT_CONFIG_COUNT=2",
			"GIT_CONFIG_KEY_0=http.https://github.com/.extraheader",
			"GIT_CONFIG_KEY_1=http.https://github.com/.extraheader",
			// The empty value resets the checkout's GITHUB_TOKEN header for this command.
			"GIT_CONFIG_VALUE_0=",
			`GIT_CONFIG_VALUE_1=AUTHORIZATION: basic ${auth}`,
		]);
		assert.ok(result.stdout.includes(`::add-mask::${auth}`));
		assert.ok(!result.stdout.includes("secret-token"));
		assert.doesNotMatch(push.run ?? "", /git config|git remote/);
	});

	it("packages through the release workflow with the tag, sha and previous tag", () => {
		const pkg = workflow.jobs.package;
		assert.equal(pkg?.uses, "$/.github/workflows/release.yml");
		assert.deepEqual(pkg?.with, {
			tag: "${{ needs.prepare.outputs.tag }}",
			sha: "${{ needs.prepare.outputs.sha }}",
			previous_tag: "${{ needs.prepare.outputs.previous_tag }}",
		});
		assert.deepEqual(pkg?.secrets, {
			MAC_CSC_LINK: "${{ secrets.MAC_CSC_LINK }}",
			MAC_CSC_KEY_PASSWORD: "${{ secrets.MAC_CSC_KEY_PASSWORD }}",
			APPLE_ID: "${{ secrets.APPLE_ID }}",
			APPLE_APP_SPECIFIC_PASSWORD: "${{ secrets.APPLE_APP_SPECIFIC_PASSWORD }}",
			APPLE_TEAM_ID: "${{ secrets.APPLE_TEAM_ID }}",
		});
		// The called gate job asks for actions: read; a caller must grant at least that.
		assert.deepEqual(pkg?.permissions, { contents: "write", actions: "read" });
	});

	it("deletes the release branch only after packaging succeeds", () => {
		assert.equal(workflow.jobs.cleanup?.if, "success()");
		assert.match(run("cleanup"), /gh api -X DELETE "repos\/\$GITHUB_REPOSITORY\/git\/refs\/heads\/release\/\$TAG"/);
	});
});

describe("CI as a reusable workflow", () => {
	type Workflow = {
		on: { workflow_call: { inputs: Record<string, { required: boolean }> } };
		concurrency: { group: string; "cancel-in-progress": string };
		jobs: Record<string, { steps: { id?: string; run?: string; uses?: string; with?: Record<string, unknown> }[] }>;
	};
	const yaml = require("js-yaml") as { load(source: string): unknown };
	const ci = yaml.load(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")) as Workflow;

	const resolveBase = (env: Record<string, string>) => {
		const script = ci.jobs.quality?.steps.find(step => step.id === "base")?.run ?? "";
		const dir = mkdtempSync(join(tmpdir(), "lh-ci-base-"));
		const log = join(dir, "git.log");
		writeFileSync(join(dir, "git"), `#!/usr/bin/env bash\necho "$*" >> "${log}"\n[ "$1" = cat-file ] && exit 1\nexit 0\n`);
		chmodSync(join(dir, "git"), 0o755);
		const output = join(dir, "output");
		writeFileSync(output, "");
		const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output, GIT_AUTH_TOKEN: "tok", CALL_REF: "", CALL_BASE: "", BASE_REF: "", BEFORE: "", ...env },
		});
		const git = (() => { try { return readFileSync(log, "utf8").trim().split("\n").filter(Boolean); } catch { return []; } })();
		return { status: result.status, output: readFileSync(output, "utf8"), git };
	};

	it("compares a push to main with dev, other pushes with the previous commit, pull requests with their base", () => {
		if (process.platform === "win32") return;
		const main = resolveBase({ EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", BEFORE: "b".repeat(40) });
		assert.deepEqual([main.status, main.output], [0, "ref=origin/dev\n"]);
		assert.deepEqual(main.git, ["fetch --no-tags origin +refs/heads/dev:refs/remotes/origin/dev"]);

		const dev = resolveBase({ EVENT_NAME: "push", GITHUB_REF: "refs/heads/dev", BEFORE: "0".repeat(40) });
		assert.deepEqual([dev.status, dev.output], [0, "ref=HEAD^\n"]);

		const pr = resolveBase({ EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge", BASE_REF: "dev" });
		assert.equal(pr.output, "ref=origin/dev\n");
		assert.deepEqual(pr.git, ["fetch --no-tags origin +dev:refs/remotes/origin/dev"]);

		const called = resolveBase({ EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", CALL_REF: "sha", CALL_BASE: "abc" });
		assert.equal(called.output, "ref=abc\n");
		assert.deepEqual(called.git, []);
	});

	it("checks out the called ref in every job and never shares a cancelling group", () => {
		assert.equal(ci.on.workflow_call.inputs.ref?.required, true);
		assert.equal(ci.on.workflow_call.inputs.base?.required, false);
		assert.equal(ci.concurrency.group,
			"${{ inputs.ref && format('ci-call-{0}', inputs.ref) || format('ci-{0}', github.ref) }}");
		assert.equal(ci.concurrency["cancel-in-progress"], "${{ !inputs.ref }}");
		for (const [name, job] of Object.entries(ci.jobs)) {
			const checkout = job.steps.find(step => step.uses?.startsWith("actions/checkout"));
			assert.equal(checkout?.with?.ref, "${{ inputs.ref }}", name);
		}
	});
});
