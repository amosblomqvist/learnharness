"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { trustedSender } = require("./chatgpt-ipc.cjs");
const { replaceWithOwnedTemp } = require("./owned-temp-file.cjs");
const { SHIFT_ENTER_KEY, readPreference, updatePreference } = require("./ui-preference-values.cjs");

const MAX_FILE_BYTES = 4 * 1024 * 1024;
// Every preference is a key in this one file. Keys and fields a newer build
// added are saved back unchanged, and a value this build can't read doesn't
// affect the other keys. (0.9.0-0.9.3 are stricter: they ignore the whole file
// once it holds a key or field they don't know.)
const FILE = "ui-preferences.json";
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
	function load() {
		if (data === undefined) {
			try {
				data = readProfile(file, io) ?? { version: 1, values: {} };
				// Earlier builds of the Enter-swap proposal used a separate profile.
				// Read its boolean once; the next preference write uses the shared file.
				if (!Object.hasOwn(data.values, SHIFT_ENTER_KEY)) {
					try {
						const value = readProfile(path.join(profile, "keyboard-preferences.json"), io)?.values[SHIFT_ENTER_KEY];
						if (typeof value === "boolean") data.values[SHIFT_ENTER_KEY] = value;
					} catch { /* Leave a damaged, separate file alone. */ }
				}
			}
			catch { data = null; }
		}
		if (!data) throw new Error("UI preference profile unavailable.");
	}
	/** The saved JSON of one preference, or null if there is none. */
	function saved(key) {
		load();
		return Object.hasOwn(data.values, key) ? JSON.stringify(data.values[key]) : null;
	}
	return {
		prime() { try { load(); } catch { /* Memory-only renderer. */ } },
		read(key) {
			const raw = saved(key), value = readPreference(key, raw);
			if (raw !== null && value === undefined) throw new Error("Saved UI preference value unavailable.");
			return value ?? null;
		},
		write(key, raw) {
			const previous = saved(key), next = updatePreference(key, previous, raw);
			if (next === previous) return;
			// With two trusted windows, the last one to save a panel page, or a
			// whole other preference, wins.
			const changed = { ...data, values: { ...data.values, [key]: JSON.parse(next) } };
			const body = JSON.stringify(changed) + "\n";
			if (Buffer.byteLength(body) > MAX_FILE_BYTES) throw new Error("UI preference profile too large.");
			io.mkdirSync(profile, { recursive: true, mode: 0o700 });
			replaceWithOwnedTemp(file, fd => {
				io.writeFileSync(fd, body, "utf8");
				io.fsyncSync(fd);
			}, undefined, { io, uuid });
			data = changed;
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
