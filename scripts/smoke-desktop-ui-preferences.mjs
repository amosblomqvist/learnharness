#!/usr/bin/env node
// Real Electron shell/preload and renderer preferences, with a tiny loopback
// page instead of the Next server/learning data. Each phase is a fresh app
// process; it quits normally right after the action, without awaiting a write.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
// Compile only the pure renderer modules with the declared TypeScript
// tool. The fixed, in-page module list serves no arbitrary disk paths.
const files = {
	"./submit-preference": "components/submit-preference.ts",
	"./ui-preferences": "components/ui-preferences.ts",
	"../electron/ui-preference-values.cjs": "electron/ui-preference-values.cjs",
	"./right-panel-layout": "components/right-panel-layout.ts",
	"./right-panel-state": "components/right-panel-state.ts",
	"../electron/right-panel-layout-codec.cjs": "electron/right-panel-layout-codec.cjs",
	"./session-structure-filters": "components/session-structure-filters.ts",
	"../electron/structure-filters-codec.cjs": "electron/structure-filters-codec.cjs",
	"@/src/core": "src/core/keyboard.ts",
	"./saved-shortcuts": "components/saved-shortcuts.ts",
	"../electron/shortcuts-codec.cjs": "electron/shortcuts-codec.cjs",
};
const moduleSources = await Promise.all(Object.entries(files).map(async ([id, fileName]) => {
	const raw = await readFile(path.join(root, fileName), "utf8");
	const code = fileName.endsWith(".ts") ? ts.transpileModule(raw, {
		fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
	}).outputText : raw;
	return `${JSON.stringify(id)}: (module, exports, require) => {\n${code}\n}`;
}));
const probe = `(() => {
		const modules = { ${moduleSources.join(",\n")} };
		const instances = new Map();
		function require(id) {
			if (id.startsWith('./') && id.endsWith('.cjs')) id = '../electron/' + id.slice(2);
			if (instances.has(id)) return instances.get(id).exports;
			if (!Object.hasOwn(modules, id)) throw Error('Unexpected proof module: ' + id);
			const module = { exports: {} }; instances.set(id, module);
			modules[id](module, module.exports, require);
			return module.exports;
		}
		const { getSubmitPreference, setSubmitPreference } = require('./submit-preference');
		const { rightPanelLayouts } = require('./right-panel-layout');
		const { rightPanelState } = require('./right-panel-state');
		const { rememberStructureFilters, structureFiltersFor } = require('./session-structure-filters');
		const { loadOverrides, saveOverrides } = require('@/src/core');
		const { keepShortcutsAcrossLaunches } = require('./saved-shortcuts');
		const key = ['session', 'scratch-session'], otherKey = ['draft', 'practice'];
		const native = { id: ['native-side-question'], nativeThread: { threadId: 'side-a', segmentId: 'earlier' } };
		window.probeLayout = phase => {
			// A stale enabled override must not undo an explicit desktop reset.
			if (phase === 'close') localStorage.setItem('lh:keymap', JSON.stringify({ 'question-submit': 'shift+enter' }));
			const swap = getSubmitPreference();
			if (phase === 'open') setSubmitPreference(true);
			if (phase === 'hide') setSubmitPreference(false);
			// Poison this origin's browser preference. Desktop must ignore it,
			// and never replace it with host preferences.
			const browserKey = 'lh:right-panel-layout';
			const poison = '{"version":1,"views":[{"key":["session","scratch-session"],"layout":{"entries":[],"active":null,"recent":[],"visible":false,"width":123}}]}';
			localStorage.setItem(browserKey, poison);
			keepShortcutsAcrossLaunches(window);
			const shortcutsBefore = loadOverrides();
			if (phase === 'open') saveOverrides({ 'toggle-why': 'mod+alt+u', 'plugin:scratch-plugin:draw': 'j' });
			else if (phase === 'close') saveOverrides({});
			const region = document.querySelector('aside');
			const panel = rightPanelState(region, {
				getSnapshot: () => [], getFocusRevision: () => 0, getTopLayer: () => null,
				getTopLayerFor: () => null, isElementEligible: () => false,
			});
			// No explicit read/readiness wait before the first panel action.
			panel.bindPageLifetime(new AbortController().signal, key);
			const store = rightPanelLayouts(document);
			const attach = (intent, explicit) => {
				const root = document.createElement('div'); region.append(root);
				const id = intent.id.at(-1);
				panel.attachRemembered({ id, title: id, root, opener: null, close: () => panel.forgetIntent(intent.id) }, intent, explicit);
			};
			const before = panel.getLayout();
			const filtersBefore = structureFiltersFor(document, 'scratch-session');
			if (phase === 'open') rememberStructureFilters(document, 'scratch-session', { ...filtersBefore, demos: true });
			for (const intent of before.entries) attach(intent, false);
			if (phase === 'open') {
				attach(native, true);
				panel.setWidths(new Map([[0, 360]]), false); panel.setWidths(new Map([[0, 400]]), false); panel.setWidths(new Map([[0, 441]]));
			} else if (phase === 'hide') panel.hide();
			else if (phase === 'close') panel.getSnapshot().entries.find(entry => entry.id === 'native-side-question')?.close();
			return { origin: location.origin, swap, before, after: panel.getLayout(), other: store.get(otherKey),
				shortcutsBefore, filtersBefore, otherFilters: structureFiltersFor(document, 'other-session'),
				liveActive: panel.getSnapshot().active, browserUnchanged: localStorage.getItem(browserKey) === poison };
		};
})();`;
const scratch = await mkdtemp(path.join(os.tmpdir(), "lh-ui-preferences-smoke-"));
const home = path.join(scratch, "home"), profile = path.join(scratch, "profile"), temp = path.join(scratch, "tmp");
const servers = [];
// Set to "port,port" to use specific loopback ports.
const ports = process.env.LH_UI_PREFERENCES_SMOKE_PORTS?.split(",").map(Number) ?? [];
async function serve() {
	const server = createServer((request, response) => {
		if (request.url === "/probe.js") response.writeHead(200, { "Content-Type": "text/javascript" }).end(probe);
		else response.writeHead(200, { "Content-Type": "text/html" }).end('<!doctype html><meta charset="utf-8"><aside></aside><script src="/probe.js"></script>');
	});
	servers.push(server);
	await new Promise((resolve, reject) => server.listen(ports[servers.length - 1] ?? 0, "127.0.0.1", resolve).once("error", reject));
	return `http://127.0.0.1:${server.address().port}`;
}
async function run(origin, phase, launcher) {
	const pass = ["PATH", "SystemRoot", "SYSTEMROOT", "WINDIR", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY"];
	const env = Object.fromEntries(pass.filter(key => process.env[key]).map(key => [key, process.env[key]]));
	const child = spawn(require("electron"), [launcher], {
		cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
		env: { ...env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
			TMPDIR: temp, TMP: temp, TEMP: temp, LH_DATA_DIR: path.join(scratch, "data"), LH_AUTH_FILE: path.join(scratch, "auth.json"),
			LH_DEV_URL: origin, LH_PROBE_PHASE: phase },
	});
	let output = "";
	for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-18000); });
	const timeout = setTimeout(() => child.kill("SIGKILL"), 30000);
	try {
		const [code] = await once(child, "close");
		assert.equal(code, 0, `Electron ${phase} quit failed:\n${output}`);
		const line = output.match(/^PREFERENCES_PROBE (.+)$/m);
		assert.ok(line, output);
		const proof = JSON.parse(line[1]);
		assert.equal(proof.origin, origin);
		assert.equal(proof.browserUnchanged, true);
		return proof;
	} finally { clearTimeout(timeout); }
}
try {
	await Promise.all([home, profile, `${profile}-dev`, temp, path.join(scratch, "data"), path.join(scratch, "session"), path.join(scratch, "crashes")].map(dir => mkdir(dir)));
	await writeFile(path.join(scratch, "auth.json"), "{}");
	const launcher = path.join(scratch, "launcher.cjs");
	await writeFile(launcher, `const { app, session } = require('electron');
		app.setPath('home', ${JSON.stringify(home)});
		app.setPath('userData', ${JSON.stringify(profile)});
		app.setPath('sessionData', ${JSON.stringify(path.join(scratch, "session"))});
		app.setPath('crashDumps', ${JSON.stringify(path.join(scratch, "crashes"))});
		app.commandLine.appendSwitch('disable-background-networking');
		app.commandLine.appendSwitch('disable-sync');
		app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
			callback({ cancel: new URL(details.url).origin !== process.env.LH_DEV_URL });
		}));
		app.once('browser-window-created', (_event, win) => {
			win.webContents.once('did-finish-load', async () => {
				try {
					if (app.getPath('userData') !== ${JSON.stringify(`${profile}-dev`)}) throw Error('not a scratch Electron profile');
					const proof = await win.webContents.executeJavaScript('window.probeLayout(' + JSON.stringify(process.env.LH_PROBE_PHASE) + ')');
					// No extra tick, fs wait, renderer ack wait or shutdown hook.
					console.log('PREFERENCES_PROBE ' + JSON.stringify(proof));
					app.quit();
				} catch (error) { console.error(error); app.exit(1); }
			});
		});
		require(${JSON.stringify(path.join(root, "electron", "main.cjs"))});`);
	const first = await serve(), second = await serve();
	assert.notEqual(first, second);
	const profileFile = path.join(`${profile}-dev`, "ui-preferences.json");
	const layoutKey = "lh:right-panel-layout";
	const tab = (id, width) => ({ entries: [{ id }], active: id, recent: [id], visible: false, width });
	const reading = tab(["plugin", "scratch-plugin", "reading"], 418);
	const untouched = tab(["plugin", "scratch-plugin", "notes"], 347);
	// What a newer build would have added, at every level of the file.
	const newer = { note: "from a newer build" }, newerPage = { key: ["inbox"], layout: { newer } };
	const newerTab = { ...reading.entries[0], newer };
	// And a tab of a kind this build doesn't know, in a panel of its own.
	const newerKind = { id: ["native-newer", "thing"], panel: 1, newer }, split = width => ({ width, panels: [{ id: 0 }, { id: 1, width }] });
	await writeFile(profileFile, JSON.stringify({ version: 1, newer, values: { "lh:newer-preference": newer, [layoutKey]: { version: 1, newer, views: [
		newerPage, { key: ["session", "scratch-session"], newer, layout: { ...reading, ...split(418), entries: [newerTab, newerKind], recent: [newerKind.id, ...reading.recent], newer } }, { key: ["draft", "practice"], layout: untouched },
	] } } }));
	const native = { id: ["native-side-question"], nativeThread: { threadId: "side-a", segmentId: "earlier" } };
	// The page is told only which panel that tab is in. It shows that panel's space
	// as part of the one beside it, so together they are as wide as was chosen.
	const seen = width => ({ ...split(width), newerPanels: [1] });
	const expectedOpen = { entries: [...reading.entries, native], active: native.id, recent: [...reading.recent, native.id], visible: true, ...seen(441 / 2) };
	const open = await run(first, "open", launcher);
	assert.equal(open.liveActive, "native-side-question", "cold explicit open must be synchronous");
	const hide = await run(second, "hide", launcher);
	assert.deepEqual(hide.before, expectedOpen, "cold open was committed before normal quit");
	assert.deepEqual(open.before, { ...reading, ...seen(418) });
	assert.deepEqual(open.after, expectedOpen);
	assert.deepEqual(hide.after, { ...expectedOpen, visible: false });
	const close = await run(first, "close", launcher);
	assert.deepEqual(close.before, hide.after);
	assert.deepEqual(close.after, { ...reading, ...seen(441 / 2) });
	const last = await run(second, "read", launcher);
	assert.deepEqual(last.before, close.after);
	assert.deepEqual([open.swap, hide.swap, close.swap, last.swap], [false, true, false, false], "Enter preference must survive quit across origins");
	for (const proof of [open, hide, close, last]) assert.deepEqual(proof.other, untouched, "an untouched view must survive every restart and write");
	assert.equal(open.filtersBefore.demos, false);
	for (const proof of [hide, close, last]) assert.deepEqual(proof.filtersBefore, { ...open.filtersBefore, demos: true }, "a filter choice survives restarts and origins");
	for (const proof of [open, hide, close, last]) assert.deepEqual(proof.otherFilters, open.filtersBefore, "another session keeps the defaults");
	const chosen = { "toggle-why": "mod+alt+u", "plugin:scratch-plugin:draw": "j" };
	assert.deepEqual(open.shortcutsBefore, {});
	for (const proof of [hide, close]) assert.deepEqual(proof.shortcutsBefore, chosen, "changed shortcuts survive restarts and origins");
	assert.deepEqual(last.shortcutsBefore, {}, "a reset survives too, though this origin had held the shortcuts");
	const file = JSON.parse(await readFile(profileFile, "utf8")), { views } = file.values[layoutKey];
	const session = views.find(view => view.key[0] === "session");
	assert.deepEqual(session, { key: session.key, layout: { ...reading, ...split(441 / 2), entries: [newerTab, newerKind], recent: [newerKind.id, ...reading.recent], newer }, newer });
	assert.deepEqual(views.find(view => view.key[0] === "inbox"), newerPage);
	for (const kept of [file.newer, file.values["lh:newer-preference"], file.values[layoutKey].newer]) assert.deepEqual(kept, newer);
	assert.deepEqual(views.find(view => view.key[0] === "draft").layout, untouched);
	console.log("Real Electron: Enter swap, cold synchronous open, hide and close survived immediate normal quit across origins; unrelated view unchanged; Structure filters survived per session; changed shortcuts and their reset survived; everything a newer build had added was kept, and its tab's panel kept its place and width.");
} finally {
	await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
	await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
}
