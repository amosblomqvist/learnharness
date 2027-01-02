"use strict";

// One saved interface preference, in the desktop file or the browser's
// localStorage. Builds of different versions share it: each uses the fields it
// knows and keeps the rest. Only a new `version` stops older builds from using
// a value, which they then also leave as it is.
const { RIGHT_PANEL_LAYOUT_KEY, readViews, readSentViews, writeViews, writeReadViews, mergeViews } = require("./right-panel-layout-codec.cjs");
const { STRUCTURE_FILTERS_KEY, readStructureFilters, writeStructureFilters } = require("./structure-filters-codec.cjs");
const { SHORTCUTS_KEY, readShortcuts, writeShortcuts } = require("./shortcuts-codec.cjs");

const mergeFields = (saved, next) => ({ ...saved, ...next });
const SHIFT_ENTER_KEY = "lh:shift-enter-submits";
const codecs = new Map([
	[SHIFT_ENTER_KEY, { read: raw => raw === "true" || raw === "false" ? raw : undefined, write: raw => raw, merge: (_saved, next) => next }],
	[RIGHT_PANEL_LAYOUT_KEY, { read: readViews, readSent: readSentViews, write: writeViews, writeRead: writeReadViews, merge: mergeViews, none: { version: 1, views: [] } }],
	[STRUCTURE_FILTERS_KEY, { read: readStructureFilters, write: writeStructureFilters, merge: mergeFields }],
	[SHORTCUTS_KEY, { read: readShortcuts, write: writeShortcuts, merge: mergeFields }],
]);

function codecFor(key) {
	const codec = codecs.get(key);
	if (!codec) throw new Error("Unknown UI preference key.");
	return codec;
}
const known = (raw, read, write) => {
	const value = typeof raw === "string" ? read(raw) : undefined;
	return value && write(value);
};
/** The part of a saved value this build knows, or undefined if unreadable. */
function readPreference(key, raw) {
	const { read, write, writeRead = write } = codecFor(key);
	return known(raw, read, writeRead);
}

/** What to store when the app saves `raw` over `saved` (null if there is none).
 * The app only ever saves what this build knows, and may save part of it. */
function updatePreference(key, saved, raw) {
	const { read, readSent = read, write, merge, none = {} } = codecFor(key);
	if (typeof raw !== "string" || known(raw, readSent, write) !== raw) throw new Error("Invalid UI preference value.");
	if (saved !== null && readPreference(key, saved) === undefined) throw new Error("Saved UI preference value unavailable.");
	const merged = JSON.stringify(merge(saved === null ? none : JSON.parse(saved), JSON.parse(raw)));
	if (readPreference(key, merged) === undefined) throw new Error("UI preference value too large.");
	return merged;
}

module.exports = { SHIFT_ENTER_KEY, readPreference, updatePreference };
