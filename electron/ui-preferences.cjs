"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createTrustedIpc } = require("./ipc-trust.cjs");
const { replaceWithOwnedTemp } = require("./owned-temp-file.cjs");
const { RIGHT_PANEL_LAYOUT_KEY, readViews, writeViews } = require("./right-panel-layout-codec.cjs");

const MAX_FILE_BYTES = 1024 * 1024;
const codecs = new Map([
	[RIGHT_PANEL_LAYOUT_KEY, raw => {
		const views = typeof raw === "string" && readViews(raw);
		if (!views) throw new Error("Invalid UI preference value.");
		return writeViews(views);
	}],
]);
function codecFor(key) {
	const codec = codecs.get(key);
	if (!codec) throw new Error("Unknown UI preference key.");
	return codec;
}

function readProfile(file, io) {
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
		return new Map(Object.entries(value.values).map(([key, data]) => [key, codecFor(key)(JSON.stringify(data))]));
	} finally { io.closeSync(fd); }
}

function desktopUIPreferences(profile, { io = fs, uuid } = {}) {
	const file = path.join(profile, "ui-preferences.json");
	// Missing is an empty store. A corrupt, future or unreadable file blocks
	// all writes for this process, even if the learner changes their layout.
	let values;
	function load() {
		if (values === undefined) {
			try { values = readProfile(file, io); }
			catch { values = null; }
		}
		if (!values) throw new Error("UI preference profile unavailable.");
		return values;
	}
	return {
		prime() { try { load(); } catch { /* Memory-only renderer. */ } },
		read(key) {
			codecFor(key);
			return load().get(key) ?? null;
		},
		write(key, raw) {
			const next = codecFor(key)(raw);
			const current = load();
			if (current.get(key) === next) return;
			// With two trusted windows, the last accepted complete value wins
			// for this key. Other keys survive; there is no cross-window merge.
			const updated = new Map(current).set(key, next);
			const body = JSON.stringify({ version: 1, values: Object.fromEntries([...updated].map(([key, value]) => [key, JSON.parse(value)])) }) + "\n";
			if (Buffer.byteLength(body) > MAX_FILE_BYTES) throw new Error("UI preference profile too large.");
			io.mkdirSync(profile, { recursive: true, mode: 0o700 });
			replaceWithOwnedTemp(file, fd => {
				io.writeFileSync(fd, body, "utf8");
				io.fsyncSync(fd);
			}, undefined, { io, uuid });
			values = updated;
		},
	};
}

function registerUIPreferences({ ipcMain, BrowserWindow, trustedAppWindows, origin, profile, log = () => {} }) {
	const store = desktopUIPreferences(profile);
	// Prime the profile before the first window can run any renderer JS. The
	// one synchronous read per document below serves memory only; even its
	// first explicit open must be able to commit without awaiting hydration.
	store.prime();
	// Same sender check as every other channel (docs/electron-security.md).
	const trustedIpc = createTrustedIpc({ ipcMain, BrowserWindow, trustedAppWindows, origin, log });
	trustedIpc.on("lh:ui-preferences:read", (event, key) => {
		try {
			event.returnValue = { ok: true, value: store.read(key) };
		} catch (error) {
			event.returnValue = { ok: false, error: error.message };
		}
	}, { onUntrusted: (event) => { event.returnValue = { ok: false, error: "Untrusted desktop request." }; } });
	trustedIpc.handle("lh:ui-preferences:write", (_event, key, raw) => {
		// Committed changes only. Finish the bounded atomic write before ack
		// instead of queuing asynchronous disk work for an app quit hook.
		store.write(key, raw);
	});
}

module.exports = { desktopUIPreferences, registerUIPreferences };
