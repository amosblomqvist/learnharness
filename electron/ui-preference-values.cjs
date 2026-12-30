"use strict";

// One saved interface preference, in the desktop file or the browser's
// localStorage. Builds of different versions share it: each uses the fields it
// knows and keeps the rest. Only a new `version` stops older builds from using
// a value, which they then also leave as it is.
const { RIGHT_PANEL_LAYOUT_KEY, readViews, writeViews, mergeViews } = require("./right-panel-layout-codec.cjs");
const { STRUCTURE_FILTERS_KEY, readStructureFilters, writeStructureFilters } = require("./structure-filters-codec.cjs");
const { SHORTCUTS_KEY, readShortcuts, writeShortcuts } = require("./shortcuts-codec.cjs");

const mergeFields = (saved, next) => ({ ...saved, ...next });
const codecs = new Map([
	[RIGHT_PANEL_LAYOUT_KEY, [readViews, writeViews, mergeViews]],
	[STRUCTURE_FILTERS_KEY, [readStructureFilters, writeStructureFilters, mergeFields]],
	[SHORTCUTS_KEY, [readShortcuts, writeShortcuts, mergeFields]],
]);

/** The part of a saved value this build knows, or undefined if unreadable. */
function readPreference(key, raw) {
	const codec = codecs.get(key);
	if (!codec) throw new Error("Unknown UI preference key.");
	const [read, write] = codec;
	const value = typeof raw === "string" ? read(raw) : undefined;
	return value && write(value);
}

/** What to store when the app saves `raw` over `saved` (null if there is none).
 * The app only ever saves what this build knows. */
function updatePreference(key, saved, raw) {
	if (raw === null || readPreference(key, raw) !== raw) throw new Error("Invalid UI preference value.");
	if (saved === null) return raw;
	if (readPreference(key, saved) === undefined) throw new Error("Saved UI preference value unavailable.");
	const merge = codecs.get(key)[2];
	const merged = JSON.stringify(merge(JSON.parse(saved), JSON.parse(raw)));
	if (readPreference(key, merged) === undefined) throw new Error("UI preference value too large.");
	return merged;
}

module.exports = { readPreference, updatePreference };
