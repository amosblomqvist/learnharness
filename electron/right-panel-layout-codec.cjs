"use strict";

// Shared by the browser bundle and Electron main. Pure data only: no DOM,
// filesystem or plugin APIs. Both sides enforce the same v1 wire contract.
const RIGHT_PANEL_LAYOUT_KEY = "lh:right-panel-layout";
const MAX_VIEWS = 256, MAX_INTENTS = 64, MAX_BYTES = 512 * 1024;
const PREFIX = '{"version":1,"views":[', SUFFIX = ']}';
const panelIdentityKey = id => JSON.stringify(id);
const isPluginId = value => typeof value === "string" && value.length <= 255 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isRegistrationId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const isNativeId = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,256}$/.test(value);
const isWidth = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const bytes = raw => raw.length > MAX_BYTES ? raw.length : new TextEncoder().encode(raw).length;

function record(value, fields) {
	return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every(key => fields.includes(key));
}

function parseViewKey(value) {
	if (!Array.isArray(value)) return;
	if (value[0] === "home" && value.length === 1) return Object.freeze(["home"]);
	if (value[0] === "draft" && value.length === 2 && (value[1] === "teaching" || value[1] === "practice")) return Object.freeze(["draft", value[1]]);
	if (value[0] === "session" && value.length === 2 && isNativeId(value[1])) return Object.freeze(["session", value[1]]);
	if (value[0] === "plugin-view" && value.length === 3 && isPluginId(value[1]) && isRegistrationId(value[2])) return Object.freeze(["plugin-view", value[1], value[2]]);
}

function parseIdentity(value) {
	if (!Array.isArray(value)) return;
	if (value[0] === "plugin" && value.length === 3 && isPluginId(value[1]) && isRegistrationId(value[2])) return Object.freeze(["plugin", value[1], value[2]]);
	if (value[0] === "native-side-question" && value.length === 1) return Object.freeze(["native-side-question"]);
}

function parseIntent(value) {
	if (!record(value, ["id", "nativeThread"])) return;
	const id = parseIdentity(value.id);
	if (!id) return;
	if (id[0] === "plugin") return value.nativeThread === undefined ? Object.freeze({ id }) : undefined;
	const thread = value.nativeThread;
	if (!record(thread, ["threadId", "segmentId"]) || !isNativeId(thread.threadId) || !isNativeId(thread.segmentId)) return;
	return Object.freeze({ id, nativeThread: Object.freeze({ threadId: thread.threadId, segmentId: thread.segmentId }) });
}

function parseLayout(value, key, limit) {
	if (!record(value, ["entries", "active", "recent", "visible", "width"]) || !Array.isArray(value.entries) || !Array.isArray(value.recent) ||
		value.entries.length > limit || value.recent.length !== value.entries.length || typeof value.visible !== "boolean" || (value.width !== undefined && !isWidth(value.width))) return;
	const entries = [], ids = new Map();
	for (const raw of value.entries) {
		const intent = parseIntent(raw);
		if (!intent || (intent.id[0] === "native-side-question" && key[0] !== "session")) return;
		const idKey = panelIdentityKey(intent.id);
		if (ids.has(idKey)) return;
		ids.set(idKey, intent.id);
		entries.push(intent);
	}
	const recent = [];
	for (const raw of value.recent) {
		const id = parseIdentity(raw);
		if (!id) return;
		const key = panelIdentityKey(id);
		const entryId = ids.get(key);
		if (!entryId) return;
		recent.push(entryId);
		ids.delete(key);
	}
	const active = recent.at(-1) ?? null;
	const candidate = value.active === null ? null : parseIdentity(value.active);
	if (candidate === undefined || JSON.stringify(candidate) !== JSON.stringify(active) || (!entries.length && value.visible)) return;
	return Object.freeze({ entries: Object.freeze(entries), active, recent: Object.freeze(recent), visible: value.visible, ...(value.width !== undefined ? { width: value.width } : {}) });
}

function savedView(key, layout) {
	const raw = JSON.stringify({ key, layout });
	return { key, layout, raw, size: bytes(raw) };
}
function emptyLayout(layout) { return !layout.entries.length && layout.width === undefined; }
function totalBytes(views) {
	let size = PREFIX.length + SUFFIX.length + Math.max(0, views.size - 1);
	for (const view of views.values()) size += view.size;
	return size;
}
function writeViews(views) { return PREFIX + Array.from(views.values(), view => view.raw).join(",") + SUFFIX; }

/** A malformed or unknown-version preference is rejected in its entirety. */
function readViews(raw) {
	const views = new Map();
	if (raw === null) return views;
	if (typeof raw !== "string" || bytes(raw) > MAX_BYTES) return;
	try {
		const data = JSON.parse(raw);
		if (!record(data, ["version", "views"]) || data.version !== 1 || !Array.isArray(data.views) || data.views.length > MAX_VIEWS) return;
		const seen = new Set();
		for (const view of data.views) {
			if (!record(view, ["key", "layout"])) return;
			const key = parseViewKey(view.key);
			const layout = key && parseLayout(view.layout, key, MAX_INTENTS);
			if (!key || !layout) return;
			const id = JSON.stringify(key);
			if (seen.has(id)) return;
			seen.add(id);
			if (!emptyLayout(layout)) views.set(id, savedView(key, layout));
		}
		if (totalBytes(views) <= MAX_BYTES) return views;
	} catch { /* Invalid JSON is optional layout memory, not a startup error. */ }
}
module.exports = { RIGHT_PANEL_LAYOUT_KEY, MAX_BYTES, MAX_VIEWS, MAX_INTENTS, PREFIX, SUFFIX, panelIdentityKey,
	isWidth, parseViewKey, parseLayout, emptyLayout, savedView, totalBytes, readViews, writeViews };
