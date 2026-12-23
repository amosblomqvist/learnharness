import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { rightPanelLayouts } from "../components/right-panel-layout";
import type { DesktopUIPreferences } from "../components/ui-preferences";
import { RIGHT_PANEL_LAYOUT_KEY as key } from "../electron/right-panel-layout-codec.cjs";

const require = createRequire(import.meta.url);
const { desktopUIPreferences, registerUIPreferences } = require("../electron/ui-preferences.cjs");
const fileName = "ui-preferences.json";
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
	for (const name of ["lh:keymap", "__proto__", "../auth.json", null, { key }]) {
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

test("the Enter swap accepts only booleans and survives port changes independently of older layout profiles", t => {
	const { profile, file } = scratch(t);
	const swap = "lh:shift-enter-submits";
	const keyboardFile = path.join(profile, "keyboard-preferences.json");
	const first = start(profile, "http://127.0.0.1:41421");
	first.write(first.event, key, raw);
	const layout = fs.readFileSync(file, "utf8");
	assert.equal(first.read(first.event, swap), null);
	for (const value of [true, null, "1", '"true"', " true ", raw]) {
		assert.throws(() => first.write(first.event, swap, value), /Invalid UI preference value/);
	}
	assert.equal(fs.existsSync(keyboardFile), false);
	first.write(first.event, swap, "true");
	assert.deepEqual(JSON.parse(fs.readFileSync(keyboardFile, "utf8")), { version: 1, values: { [swap]: true } });
	assert.equal(fs.readFileSync(file, "utf8"), layout);
	const second = start(profile, "http://127.0.0.1:41422");
	assert.equal(second.read(second.event, swap), "true");
	assert.equal(second.read(second.event, key), raw);
	assert.throws(() => second.write(first.event, swap, "false"), /Untrusted/);
	second.write(second.event, swap, "false");
	assert.equal(desktopUIPreferences(profile).read(swap), "false");
	assert.equal(desktopUIPreferences(scratch(t).profile).read(swap), null);

	fs.writeFileSync(keyboardFile, layout);
	const broken = desktopUIPreferences(profile);
	assert.throws(() => broken.write(swap, "true"), /profile unavailable/);
	assert.equal(broken.read(key), raw);
	assert.equal(fs.readFileSync(keyboardFile, "utf8"), layout);
});
