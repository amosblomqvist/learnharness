"use strict";

// Which entry types each session's Structure navigator shows. Shared by the
// browser bundle and Electron main, so both enforce one saved format:
// {"version":1,"sessions":[[sessionId,{filterName:boolean}],…]}, least
// recently changed first. Names aren't an allowlist: a build that knows more
// filters can add them without older builds rejecting or dropping them.
const STRUCTURE_FILTERS_KEY = "lh:session-structure-filters";
const MAX_SESSIONS = 1024;
const MAX_NAMES = 32;
const MAX_BYTES = 256 * 1024;

const isSessionId = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,256}$/.test(value);
const isName = value => /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(value);
function isChoices(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const names = Object.keys(value);
	return names.length <= MAX_NAMES && names.every(name => isName(name) && typeof value[name] === "boolean");
}
// The format is ASCII (ids, names and booleans), so length is its byte count.
const serialize = entries => JSON.stringify({ version: 1, sessions: entries });

/** A Map of session id to choices, or undefined for anything unreadable. */
function readStructureFilters(raw) {
	if (raw === null) return new Map();
	if (typeof raw !== "string" || raw.length > MAX_BYTES) return;
	let value;
	try { value = JSON.parse(raw); }
	catch { return; }
	if (value?.version !== 1 || Object.keys(value).some(key => key !== "version" && key !== "sessions") ||
		!Array.isArray(value.sessions) || value.sessions.length > MAX_SESSIONS) return;
	const sessions = new Map();
	for (const entry of value.sessions) {
		if (!Array.isArray(entry) || entry.length !== 2 || !isSessionId(entry[0]) || !isChoices(entry[1]) || sessions.has(entry[0])) return;
		sessions.set(entry[0], entry[1]);
	}
	return sessions;
}

/** Drops the least recently changed sessions once over either bound. */
function writeStructureFilters(sessions) {
	const entries = [...sessions].filter(([id, choices]) => isSessionId(id) && isChoices(choices)).slice(-MAX_SESSIONS);
	let raw = serialize(entries);
	while (raw.length > MAX_BYTES) {
		entries.shift();
		raw = serialize(entries);
	}
	return raw;
}

module.exports = { STRUCTURE_FILTERS_KEY, MAX_SESSIONS, MAX_BYTES, readStructureFilters, writeStructureFilters };
