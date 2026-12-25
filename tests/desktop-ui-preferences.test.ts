import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { rightPanelLayouts } from "../components/right-panel-layout";
import { keepShortcutsAcrossLaunches, shortcutsUnsaved } from "../components/saved-shortcuts";
import { DEFAULT_STRUCTURE_FILTERS, rememberStructureFilters, structureFiltersFor } from "../components/session-structure-filters";
import type { DesktopUIPreferences } from "../components/ui-preferences";
import { RIGHT_PANEL_LAYOUT_KEY as key } from "../electron/right-panel-layout-codec.cjs";
import { STRUCTURE_FILTERS_KEY as filtersKey } from "../electron/structure-filters-codec.cjs";
import { SHORTCUTS_KEY as shortcutsKey } from "../electron/shortcuts-codec.cjs";
import { actionForBinding, loadOverrides, saveOverrides, type KeymapOverrides } from "../src/core/keyboard";

const require = createRequire(import.meta.url);
const { desktopUIPreferences, registerUIPreferences } = require("../electron/ui-preferences.cjs");
const fileName = "ui-preferences.json";
const filtersFileName = "ui-preferences-structure-filters.json";
const shortcutsFileName = "ui-preferences-shortcuts.json";
const view = ["session", "chat-one"] as const;
const native = { id: ["native-side-question"] as const, nativeThread: { threadId: "thread-a", segmentId: "step-a" } };
const saved = { entries: [native], active: native.id, recent: [native.id], visible: true, width: 441 };
const raw = JSON.stringify({ version: 1, views: [{ key: view, layout: saved }] });

function scratch(t: TestContext) {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), "lh-ui-preferences-"));
	t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
	return { profile, file: path.join(profile, fileName) };
}
function start(profile: string, origin: string) {
	type Handler = (event: unknown, ...args: unknown[]) => unknown;
	const handlers = new Map<string, Handler>();
	const window = { trusted: true }, mainFrame = { url: `${origin}/chat/chat-one` };
	const event = { sender: { window, mainFrame }, senderFrame: mainFrame };
	const register = (channel: string, handler: Handler) => handlers.set(channel, handler);
	registerUIPreferences({ profile, origin, trustedAppWindows: new Set([window]),
		ipcMain: { on: register, handle: register },
		BrowserWindow: { fromWebContents: (contents: typeof event.sender) => contents.window } });
	const read = (sender: object, key: unknown) => {
		const request: { returnValue?: { ok: true; value: string | null } | { ok: false; error: string } } = { ...sender };
		handlers.get("lh:ui-preferences:read")!(request, key);
		assert.ok(request.returnValue, "synchronous IPC always replies before returning");
		if (!request.returnValue.ok) throw Error(request.returnValue.error);
		return request.returnValue.value;
	};
	const write = handlers.get("lh:ui-preferences:write")!;
	const reads: string[] = [], writes: string[] = [];
	const bridge: DesktopUIPreferences = {
		read: name => { reads.push(name); return read(event, name); },
		write: async (name, value) => { writes.push(name); write(event, name, value); },
	};
	const document = { defaultView: { location: { origin }, lh: { uiPreferences: bridge }, localStorage: {
		getItem(name: string) { assert.notEqual(name, key, "don't read layout from a temporary renderer origin"); return null; },
		setItem() { assert.fail("don't write desktop preferences to browser storage"); },
	} } } as unknown as Document;
	return { read, write, event, document, reads, writes };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("trusted host preferences restore from the same profile at a different origin; a fresh profile is empty", async t => {
	const { profile, file } = scratch(t);
	const first = start(profile, "http://127.0.0.1:41421");
	assert.equal(first.read(first.event, key), null);
	assert.equal(fs.existsSync(file), false, "a read never creates the profile file");
	const writer = rightPanelLayouts(first.document);
	assert.equal(writer.ready, true);
	writer.update(view, () => saved);
	await tick();
	assert.deepEqual(first.writes, [key]);
	assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 1, values: { [key]: JSON.parse(raw) } });
	if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);

	const second = start(profile, "http://127.0.0.1:41422");
	const reader = rightPanelLayouts(second.document);
	await tick();
	assert.deepEqual(reader.get(view), saved);
	assert.strictEqual(rightPanelLayouts(second.document), reader);
	assert.deepEqual(second.reads, [key]);
	assert.deepEqual(second.writes, []);
	assert.throws(() => second.read(first.event, key), /Untrusted/);
	const fresh = start(scratch(t).profile, "http://127.0.0.1:41422");
	assert.equal(fresh.read(fresh.event, key), null);
});

test("main primes once before renderer startup; renderer reads never touch the file", t => {
	const { profile, file } = scratch(t);
	fs.writeFileSync(file, JSON.stringify({ version: 1, values: { [key]: JSON.parse(raw) } }));
	const host = start(profile, "http://127.0.0.1:41421");
	fs.unlinkSync(file);
	assert.equal(host.read(host.event, key), raw);
	assert.equal(rightPanelLayouts(host.document).ready, true);
	assert.deepEqual(rightPanelLayouts(host.document).get(view), saved);
	assert.equal(fs.existsSync(file), false);
});

test("IPC checks trusted window, frame, exact origin, key allowlist and shared payload codec before writing", t => {
	const { profile, file } = scratch(t);
	const { read, write, event } = start(profile, "http://127.0.0.1:41421");
	const untrusted = [
		{ ...event, senderFrame: { ...event.senderFrame } },
		{ ...event, sender: { ...event.sender, window: { trusted: true } } },
		...(["http://127.0.0.1:41422", "http://localhost:41421", "https://127.0.0.1:41421"].map(url => {
			const mainFrame = { url };
			return { senderFrame: mainFrame, sender: { ...event.sender, mainFrame } };
		})),
	];
	for (const sender of untrusted) {
		assert.throws(() => read(sender, key), /Untrusted/);
		assert.throws(() => write(sender, key, raw), /Untrusted/);
	}
	for (const name of ["lh:side-thread-mode", "__proto__", "../auth.json", null, { key }]) {
		assert.throws(() => read(event, name), /Unknown UI preference/);
		assert.throws(() => write(event, name, raw), /Unknown UI preference/);
	}
	for (const value of [null, JSON.parse(raw), "x".repeat(512 * 1024 + 1), '{"version":3,"views":[]}', raw.replace('"visible":true', '"visible":true,"draft":"private text"'), raw.replace('"active":["native-side-question"]', '"active":null')]) {
		assert.throws(() => write(event, key, value), /Invalid UI preference value/);
	}
	assert.equal(fs.existsSync(file), false);
	write(event, key, raw);
	assert.equal(read(event, key), raw);
});

test("shared IPC validates and restores v2 geometry and native demo tabs alongside legacy identities", t => {
	const { profile, file } = scratch(t);
	const { read, write, event } = start(profile, "http://127.0.0.1:41421");
	const panel = { id: ["plugin", "fixture", "shared"] as const };
	const frame = { x: 8, y: 32, width: 432, height: 330 };
	const floating = { id: ["plugin-window", "fixture", "shared"] as const, frame };
	const demo = { id: ["native-demo", "steer_fixture"] as const };
	const mixed = { entries: [panel, demo], active: demo.id, recent: [panel.id, demo.id], visible: true, floating: [floating] };
	const body = JSON.stringify({ version: 2, views: [{ key: view, layout: mixed }] });
	write(event, key, body);
	assert.equal(read(event, key), body);
	const before = fs.readFileSync(file, "utf8");
	for (const invalid of [body.replace('"width":432', '"width":-1'), body.replace('"version":2', '"version":1'), body.replaceAll('"steer_fixture"', '"steer/fixture"'),
		JSON.stringify({ version: 2, views: [{ key: view, layout: { ...mixed, entries: [floating], active: floating.id, recent: [floating.id] } }] })]) {
		assert.throws(() => write(event, key, invalid), /Invalid UI preference value/);
		assert.equal(fs.readFileSync(file, "utf8"), before, "rejected writes cannot alter the on-disk value");
	}
	const second = start(profile, "http://127.0.0.1:41422");
	assert.deepEqual(rightPanelLayouts(second.document).get(view), mixed);
	assert.deepEqual(second.writes, []);
});

test("future, malformed and oversized profiles stay untouched while renderer changes work in memory", async t => {
	for (const fixture of ['{"version":2,"values":{}}', '{"unfinished"', " ".repeat(1024 * 1024 + 1),
		JSON.stringify({ version: 1, values: { [key]: { version: 3, views: [] } } }),
		JSON.stringify({ version: 1, values: { "lh:unknown": {} } })]) {
		const { profile, file } = scratch(t);
		fs.writeFileSync(file, fixture);
		const host = start(profile, "http://127.0.0.1:41421");
		const store = rightPanelLayouts(host.document);
		assert.equal(store.ready, true);
		store.update(view, () => saved);
		await tick();
		store.update(view, layout => ({ ...layout, visible: false }));
		await tick();
		assert.equal(store.ready, true);
		assert.deepEqual(store.get(view), { ...saved, visible: false });
		assert.deepEqual(host.writes, []);
		assert.throws(() => host.write(host.event, key, raw), /profile unavailable/);
		assert.equal(fs.readFileSync(file, "utf8"), fixture);
		assert.deepEqual(fs.readdirSync(profile), [fileName]);
	}
});

test("a failed profile read stays blocked for the process; a new process may read it", t => {
	const { profile, file } = scratch(t);
	fs.writeFileSync(file, JSON.stringify({ version: 1, values: { [key]: JSON.parse(raw) } }));
	const openFlags: number[] = [];
	const store = desktopUIPreferences(profile, { io: { ...fs, openSync(_file: string, flags: number) {
		openFlags.push(flags);
		throw Object.assign(new Error("profile permission denied"), { code: "EACCES" });
	} } });
	assert.throws(() => store.read(key), /profile unavailable/);
	assert.throws(() => store.write(key, raw.replace('"visible":true', '"visible":false')), /profile unavailable/);
	assert.equal(openFlags.length, 1);
	for (const flag of [fs.constants.O_NOFOLLOW, fs.constants.O_NONBLOCK]) if (flag) assert.equal(openFlags[0]! & flag, flag);
	assert.equal(desktopUIPreferences(profile).read(key), raw);
});

test("atomic commit flushes before rename, dedupes the same value and never unlinks unowned temps", t => {
	const { profile, file } = scratch(t);
	const existing = path.join(profile, ".learnharness-collision.tmp");
	fs.writeFileSync(existing, "unrelated");
	const collision = desktopUIPreferences(profile, { uuid: () => "collision" });
	assert.throws(() => collision.write(key, raw), { code: "EEXIST" });
	assert.equal(fs.readFileSync(existing, "utf8"), "unrelated");
	assert.equal(fs.existsSync(file), false);
	const calls: string[] = [];
	let failRename = false;
	const io = { ...fs,
		fsyncSync(fd: number) { calls.push("flush"); fs.fsyncSync(fd); },
		renameSync(from: string, to: string) {
			calls.push("rename");
			if (failRename) throw Error("can't replace profile");
			fs.renameSync(from, to);
		},
	};
	const store = desktopUIPreferences(profile, { io, uuid: () => "owned" });
	store.write(key, raw);
	assert.deepEqual(calls, ["flush", "rename"]);
	store.write(key, raw);
	assert.deepEqual(calls, ["flush", "rename"]);
	failRename = true;
	assert.throws(() => store.write(key, raw.replace('"visible":true', '"visible":false')), /can't replace/);
	assert.equal(store.read(key), raw);
	assert.equal(desktopUIPreferences(profile).read(key), raw);
	assert.deepEqual(fs.readdirSync(profile).sort(), [".learnharness-collision.tmp", fileName]);
});

test("Structure filters survive a restart at another origin, in a file the panel layout doesn't share", async t => {
	const { profile, file } = scratch(t);
	const chosen = { ...DEFAULT_STRUCTURE_FILTERS, demos: true };
	const first = start(profile, "http://127.0.0.1:41421");
	rightPanelLayouts(first.document).update(view, () => saved);
	rememberStructureFilters(first.document, "chat-one", chosen);
	await tick();
	const layoutFile = fs.readFileSync(file, "utf8");
	assert.deepEqual(JSON.parse(layoutFile), { version: 1, values: { [key]: JSON.parse(raw) } }, "older builds reject a key they don't know here");
	assert.deepEqual(fs.readdirSync(profile).sort(), [filtersFileName, fileName]);

	const second = start(profile, "http://127.0.0.1:41422");
	assert.deepEqual(structureFiltersFor(second.document, "chat-one"), chosen);
	assert.deepEqual(structureFiltersFor(second.document, "chat-two"), DEFAULT_STRUCTURE_FILTERS);
	assert.deepEqual(rightPanelLayouts(second.document).get(view), saved);
	assert.deepEqual(second.writes, []);
});

test("a damaged preference file doesn't cost the other one", async t => {
	const chosen = { ...DEFAULT_STRUCTURE_FILTERS, demos: true };
	for (const value of ['{"unfinished"', JSON.stringify({ version: 1, values: { [filtersKey]: { version: 9 } } }), JSON.stringify({ version: 1, values: { [key]: JSON.parse(raw) } })]) {
		const { profile } = scratch(t);
		const damaged = path.join(profile, filtersFileName);
		fs.writeFileSync(damaged, value);
		const host = start(profile, "http://127.0.0.1:41421");
		rightPanelLayouts(host.document).update(view, () => saved);
		rememberStructureFilters(host.document, "chat-one", chosen);
		await tick();
		assert.deepEqual(structureFiltersFor(host.document, "chat-one"), chosen, "still applies for this visit");
		assert.equal(fs.readFileSync(damaged, "utf8"), value);
		const next = start(profile, "http://127.0.0.1:41422");
		assert.deepEqual(rightPanelLayouts(next.document).get(view), saved);
	}
	const { profile, file } = scratch(t);
	fs.writeFileSync(file, '{"unfinished"');
	const host = start(profile, "http://127.0.0.1:41421");
	rememberStructureFilters(host.document, "chat-one", chosen);
	await tick();
	assert.deepEqual(structureFiltersFor(start(profile, "http://127.0.0.1:41422").document, "chat-one"), chosen);
	assert.equal(fs.readFileSync(file, "utf8"), '{"unfinished"');
});

/** One launch of the desktop renderer: its localStorage is empty unless this
 * origin has been used before. Installs the window core/keyboard.ts reads. */
function launch(t: TestContext, profile: string, origin: string, stored?: KeymapOverrides) {
	const host = start(profile, origin);
	const storage = new Map<string, string>(stored ? [[shortcutsKey, JSON.stringify(stored)]] : []);
	const win = Object.assign(new EventTarget(), {
		Event,
		lh: (host.document.defaultView as unknown as { lh: unknown }).lh,
		localStorage: {
			getItem: (name: string) => storage.get(name) ?? null,
			setItem: (name: string, value: string) => { storage.set(name, value); },
			removeItem: (name: string) => { storage.delete(name); },
		},
		document: {} as { defaultView: unknown },
	});
	win.document.defaultView = win;
	const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
	Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: win });
	t.after(() => {
		if (previous) Object.defineProperty(globalThis, "window", previous);
		else Reflect.deleteProperty(globalThis, "window");
	});
	keepShortcutsAcrossLaunches(win as unknown as Window & typeof globalThis);
	return host;
}
const shortcutsIn = (profile: string) => JSON.parse(fs.readFileSync(path.join(profile, shortcutsFileName), "utf8")).values[shortcutsKey];
const changed: KeymapOverrides = { "toggle-why": "mod+alt+u", "toggle-sidebar": "", "plugin:absent:draw": "j" };

test("changed shortcuts survive restarts at another origin, including ones for absent plugins and unknown actions", async t => {
	const { profile } = scratch(t);
	const unknown = { ...changed, "action-from-a-newer-build": "mod+alt+n" } as KeymapOverrides;
	launch(t, profile, "http://127.0.0.1:41421");
	assert.deepEqual(loadOverrides(), {});
	await tick();
	assert.deepEqual(fs.readdirSync(profile), [], "nothing is saved until the learner changes a shortcut");
	saveOverrides(unknown);
	await tick();
	assert.deepEqual(shortcutsIn(profile), { version: 1, shortcuts: unknown }, "only what was changed");
	assert.equal(shortcutsUnsaved(window), false);
	assert.deepEqual(fs.readdirSync(profile), [shortcutsFileName], "a file of its own, which older builds don't read");

	launch(t, profile, "http://127.0.0.1:41422");
	assert.equal(actionForBinding("mod+alt+u"), "toggle-why", "in effect without waiting for anything");
	assert.equal(actionForBinding("mod+b"), undefined);
	assert.equal(actionForBinding("mod+n"), "new-session", "unchanged actions follow the current defaults");
	assert.deepEqual(loadOverrides(), unknown);
	saveOverrides({ ...loadOverrides(), find: "mod+alt+f" });
	await tick();
	assert.deepEqual(shortcutsIn(profile).shortcuts, { ...unknown, find: "mod+alt+f" });

	saveOverrides({}); // Reset all.
	await tick();
	assert.deepEqual(shortcutsIn(profile), { version: 1, shortcuts: {} });
	launch(t, profile, "http://127.0.0.1:41421", unknown);
	assert.deepEqual(loadOverrides(), {}, "a reset isn't undone by what an origin still holds");
});

test("shortcuts left in localStorage are carried over once", async t => {
	const { profile } = scratch(t);
	launch(t, profile, "http://localhost:3000", { ...changed, find: 3 } as unknown as KeymapOverrides);
	await tick();
	assert.deepEqual(shortcutsIn(profile).shortcuts, changed);
	launch(t, profile, "http://localhost:3000", { "toggle-why": "mod+alt+z" });
	await tick();
	assert.deepEqual(loadOverrides(), changed, "after that the file decides");
	assert.deepEqual(shortcutsIn(profile).shortcuts, changed);
});

test("a damaged shortcuts file means default shortcuts and is left as it is", async t => {
	for (const damaged of ['{"unfinished"',
		JSON.stringify({ version: 1, values: { [shortcutsKey]: { version: 2, shortcuts: {} } } }),
		JSON.stringify({ version: 1, values: { [shortcutsKey]: { version: 1, shortcuts: { find: 3 } } } })]) {
		const { profile } = scratch(t);
		const damagedFile = path.join(profile, shortcutsFileName);
		fs.writeFileSync(damagedFile, damaged);
		const host = launch(t, profile, "http://localhost:3000", changed);
		assert.deepEqual(loadOverrides(), {});
		assert.equal(actionForBinding("mod+y"), "toggle-why");
		assert.equal(shortcutsUnsaved(window), true);
		saveOverrides(changed);
		rightPanelLayouts(host.document).update(view, () => saved);
		await tick();
		assert.equal(actionForBinding("mod+alt+u"), "toggle-why", "a rebind still works for the visit");
		assert.equal(fs.readFileSync(damagedFile, "utf8"), damaged);
		assert.ok(!host.writes.includes(shortcutsKey));
		assert.deepEqual(rightPanelLayouts(start(profile, "http://127.0.0.1:41422").document).get(view), saved);
	}
});
