"use strict";

// The shortcuts the learner changed, app and plugin together. Shared by the
// browser bundle and Electron main: {"version":1,"shortcuts":{actionId:binding}},
// where "" is unbound. Action ids aren't an allowlist: a plugin that is off and
// an action this build doesn't know keep their keys.
const SHORTCUTS_KEY = "lh:keymap";
const MAX_BYTES = 256 * 1024;

const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);

/** The overrides, or undefined for anything unreadable. */
function readShortcuts(raw) {
	if (typeof raw !== "string" || raw.length > MAX_BYTES) return;
	let value;
	try { value = JSON.parse(raw); }
	catch { return; }
	if (value?.version !== 1 || Object.keys(value).some(key => key !== "version" && key !== "shortcuts") ||
		!isObject(value.shortcuts) || Object.values(value.shortcuts).some(binding => typeof binding !== "string")) return;
	return value.shortcuts;
}

/** Entries that aren't a binding are left out. */
function writeShortcuts(overrides) {
	const bindings = Object.entries(overrides).filter(([, binding]) => typeof binding === "string");
	return JSON.stringify({ version: 1, shortcuts: Object.fromEntries(bindings) });
}

module.exports = { SHORTCUTS_KEY, MAX_BYTES, readShortcuts, writeShortcuts };
