"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { trustedSender } = require("./chatgpt-ipc.cjs");
const { replaceWithOwnedTemp } = require("./owned-temp-file.cjs");
const { RIGHT_PANEL_LAYOUT_KEY, readViews, writeViews } = require("./right-panel-layout-codec.cjs");
const { STRUCTURE_FILTERS_KEY, readStructureFilters, writeStructureFilters } = require("./structure-filters-codec.cjs");
const { SHORTCUTS_KEY, readShortcuts, writeShortcuts } = require("./shortcuts-codec.cjs");

const MAX_FILE_BYTES = 4 * 1024 * 1024;
// Preferences build up in this one file across versions. A build uses the keys
// and fields it knows and writes the rest back unchanged. A value it can't read
// stays as it is and doesn't affect the other keys. Only a new `version`, of
// the file or of one value, keeps older builds from using it. (0.9.0–0.9.3 are
// stricter: they ignore the whole file once it holds a key they don't know.)
const FILE = "ui-preferences.json";
const codecs = new Map([
	[RIGHT_PANEL_LAYOUT_KEY, [readViews, writeViews]],
	[STRUCTURE_FILTERS_KEY, [readStructureFilters, writeStructureFilters]],
	[SHORTCUTS_KEY, [readShortcuts, writeShortcuts]],
]);
function normalize(key, raw) {
	const codec = codecs.get(key);
	if (!codec) throw new Error("Unknown UI preference key.");
	const [read, write] = codec;
	const value = typeof raw === "string" && read(raw);
	if (!value) throw new Error("Invalid UI preference value.");
	return write(value);
}

const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);

/** The parsed file, or undefined if there is none yet. */
function readProfile(file, io) {
	let stat;
	try { stat = io.lstatSync(file); }
	catch (error) { if (error?.code === "ENOENT") return; throw error; }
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
		const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
		if (data?.version !== 1 || !isObject(data.values)) throw new Error("Invalid UI preference profile.");
		return data;
	} finally { io.closeSync(fd); }
}

function desktopUIPreferences(profile, { io = fs, uuid } = {}) {
	const file = path.join(profile, FILE);
	// Missing is an empty store. A corrupt, future or unreadable file blocks
	// all writes to it for this process, even if the learner changes a choice.
	let data;
	const read = new Map(); // By key: the value this build reads, or null if it can't.
	function load() {
		if (data === undefined) {
			try { data = readProfile(file, io) ?? { version: 1, values: {} }; }
			catch { data = null; }
			if (data) for (const key of codecs.keys()) if (Object.hasOwn(data.values, key)) {
				try { read.set(key, normalize(key, JSON.stringify(data.values[key]))); }
				catch { read.set(key, null); }
			}
		}
		if (!data) throw new Error("UI preference profile unavailable.");
	}
	function current(key) {
		if (!codecs.has(key)) throw new Error("Unknown UI preference key.");
		load();
		const value = read.get(key);
		if (value === null) throw new Error("Saved UI preference value unavailable.");
		return value;
	}
	return {
		prime() { try { load(); } catch { /* Memory-only renderer. */ } },
		read: key => current(key) ?? null,
		write(key, raw) {
			const next = normalize(key, raw);
			if (current(key) === next) return;
			// With two trusted windows, the last accepted complete value wins.
			// There is no cross-window merge here.
			const changed = { ...data, values: { ...data.values, [key]: { ...data.values[key], ...JSON.parse(next) } } };
			const body = JSON.stringify(changed) + "\n";
			if (Buffer.byteLength(body) > MAX_FILE_BYTES) throw new Error("UI preference profile too large.");
			io.mkdirSync(profile, { recursive: true, mode: 0o700 });
			replaceWithOwnedTemp(file, fd => {
				io.writeFileSync(fd, body, "utf8");
				io.fsyncSync(fd);
			}, undefined, { io, uuid });
			data = changed;
			read.set(key, next);
		},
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
