"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { trustedSender } = require("./chatgpt-ipc.cjs");
const { replaceWithOwnedTemp } = require("./owned-temp-file.cjs");
const { RIGHT_PANEL_LAYOUT_KEY, readViews, writeViews } = require("./right-panel-layout-codec.cjs");
const { STRUCTURE_FILTERS_KEY, readStructureFilters, writeStructureFilters } = require("./structure-filters-codec.cjs");
const { SHORTCUTS_KEY, readShortcuts, writeShortcuts } = require("./shortcuts-codec.cjs");

const MAX_FILE_BYTES = 1024 * 1024;
// One file per key. A build rejects a whole file holding a key it doesn't know
// or a value it can't read, so a newer key or one damaged value mustn't share
// the panel layout's file.
function preference(file, read, write) {
	return { file, codec(raw) {
		const value = typeof raw === "string" && read(raw);
		if (!value) throw new Error("Invalid UI preference value.");
		return write(value);
	} };
}
const preferences = new Map([
	[RIGHT_PANEL_LAYOUT_KEY, preference("ui-preferences.json", readViews, writeViews)],
	[STRUCTURE_FILTERS_KEY, preference("ui-preferences-structure-filters.json", readStructureFilters, writeStructureFilters)],
	[SHORTCUTS_KEY, preference("ui-preferences-shortcuts.json", readShortcuts, writeShortcuts)],
]);
function preferenceFor(key) {
	const found = preferences.get(key);
	if (!found) throw new Error("Unknown UI preference key.");
	return found;
}

function readProfile(file, key, io) {
	let stat;
	try { stat = io.lstatSync(file); }
	catch (error) { if (error?.code === "ENOENT") return new Map(); throw error; }
	if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error("Invalid UI preference profile.");
	const fd = io.openSync(file, io.constants.O_RDONLY | (io.constants.O_NOFOLLOW ?? 0) | (io.constants.O_NONBLOCK ?? 0));
	try {
		const opened = io.fstatSync(fd);
		if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) throw new Error("UI preference profile changed during read.");
		const buffer = Buffer.alloc(stat.size + 1);
		let size = 0;
		while (size < buffer.length) {
			const n = io.readSync(fd, buffer, size, buffer.length - size, null);
			if (!n) break;
			size += n;
		}
		if (size !== stat.size) throw new Error("UI preference profile changed during read.");
		const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
		if (value?.version !== 1 || Object.keys(value).some(key => key !== "version" && key !== "values") ||
			!value.values || typeof value.values !== "object" || Array.isArray(value.values)) throw new Error("Invalid UI preference profile.");
		return new Map(Object.entries(value.values).map(([name, data]) => {
			if (name !== key) throw new Error("Unknown UI preference key.");
			return [name, preferenceFor(name).codec(JSON.stringify(data))];
		}));
	} finally { io.closeSync(fd); }
}

function preferenceFile(profile, key, { io, uuid }) {
	const file = path.join(profile, preferenceFor(key).file);
	// Missing is an empty store. A corrupt, future or unreadable file blocks
	// all writes to it for this process, even if the learner changes a choice.
	let values;
	function load() {
		if (values === undefined) {
			try { values = readProfile(file, key, io); }
			catch { values = null; }
		}
		if (!values) throw new Error("UI preference profile unavailable.");
		return values;
	}
	return {
		load,
		read: () => load().get(key) ?? null,
		write(raw) {
			const next = preferenceFor(key).codec(raw);
			if (load().get(key) === next) return;
			// With two trusted windows, the last accepted complete value wins.
			// There is no cross-window merge here.
			const body = JSON.stringify({ version: 1, values: { [key]: JSON.parse(next) } }) + "\n";
			if (Buffer.byteLength(body) > MAX_FILE_BYTES) throw new Error("UI preference profile too large.");
			io.mkdirSync(profile, { recursive: true, mode: 0o700 });
			replaceWithOwnedTemp(file, fd => {
				io.writeFileSync(fd, body, "utf8");
				io.fsyncSync(fd);
			}, undefined, { io, uuid });
			values = new Map([[key, next]]);
		},
	};
}

function desktopUIPreferences(profile, { io = fs, uuid } = {}) {
	const files = new Map([...preferences.keys()].map(key => [key, preferenceFile(profile, key, { io, uuid })]));
	function fileFor(key) {
		preferenceFor(key);
		return files.get(key);
	}
	return {
		prime() { for (const file of files.values()) try { file.load(); } catch { /* Memory-only renderer. */ } },
		read: key => fileFor(key).read(),
		write: (key, raw) => fileFor(key).write(raw),
	};
}

function registerUIPreferences({ ipcMain, BrowserWindow, trustedAppWindows, origin, profile }) {
	const store = desktopUIPreferences(profile);
	// Prime the profile before the first window can run any renderer JS. The
	// synchronous reads below then serve memory only; even a document's first
	// explicit open must be able to commit without awaiting hydration.
	store.prime();
	const requireTrusted = event => {
		if (!trustedAppWindows.has(BrowserWindow.fromWebContents(event.sender)) || !trustedSender(event, origin, BrowserWindow)) {
			throw new Error("Untrusted desktop request.");
		}
	};
	ipcMain.on("lh:ui-preferences:read", (event, key) => {
		try {
			requireTrusted(event);
			event.returnValue = { ok: true, value: store.read(key) };
		} catch (error) {
			event.returnValue = { ok: false, error: error.message };
		}
	});
	ipcMain.handle("lh:ui-preferences:write", (event, key, raw) => {
		requireTrusted(event);
		// Committed changes only. Finish the bounded atomic write before ack
		// instead of queuing asynchronous disk work for an app quit hook.
		store.write(key, raw);
	});
}

module.exports = { desktopUIPreferences, registerUIPreferences };
