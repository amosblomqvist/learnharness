"use strict";

// Shared by the browser bundle and Electron main. Pure data only: no DOM,
// filesystem or plugin APIs. Both sides enforce the same versioned wire contract.
const RIGHT_PANEL_LAYOUT_KEY = "lh:right-panel-layout";
const MAX_VIEWS = 256, MAX_INTENTS = 64, MAX_BYTES = 512 * 1024;
const PREFIX = '{"version":1,"views":[', PAGE_WINDOWS_PREFIX = '{"version":2,"views":[', SUFFIX = ']}';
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
	if (value[0] === "draft" && value.length === 2 && (value[1] === "teaching" || value[1] === "practice" || value[1] === "free")) return Object.freeze(["draft", value[1]]);
	if (value[0] === "session" && value.length === 2 && isNativeId(value[1])) return Object.freeze(["session", value[1]]);
	if (value[0] === "plugin-view" && value.length === 3 && isPluginId(value[1]) && isRegistrationId(value[2])) return Object.freeze(["plugin-view", value[1], value[2]]);
}

function parseIdentity(value, version) {
	if (!Array.isArray(value)) return;
	const [kind, plugin, id] = value;
	if ((kind === "plugin" || (version === 2 && kind === "plugin-window")) && value.length === 3 && isPluginId(plugin) && isRegistrationId(id)) return Object.freeze([kind, plugin, id]);
	if ((kind === "native-side-question" || (version === 2 && (kind === "native-plan" || kind === "native-structure"))) && value.length === 1) return Object.freeze([kind]);
	if (version === 2 && kind === "native-demo" && value.length === 2 && isNativeId(plugin)) return Object.freeze([kind, plugin]);
}

function parseFrame(value) {
	if (!record(value, ["x", "y", "width", "height"])) return;
	const { x, y, width, height } = value;
	if (![x, y, width, height].every(n => Number.isFinite(n) && Math.abs(n) <= 1_000_000) || width <= 0 || height <= 0) return;
	return Object.freeze({ x, y, width, height });
}

function parseIntent(value, key, version, floating = false) {
	if (!record(value, version === 1 ? ["id", "nativeThread"] : ["id", "nativeThread", "frame"])) return;
	const id = parseIdentity(value.id, version);
	if (!id) return;
	const kind = id[0];
	if (floating && kind !== "plugin-window" && kind !== "native-side-question") return;
	if ((kind === "native-side-question" || kind === "native-plan" || kind === "native-demo" || kind === "native-structure") && key[0] !== "session") return;
	const frame = value.frame === undefined ? undefined : parseFrame(value.frame);
	if (value.frame !== undefined && (!frame || (kind !== "plugin-window" && !(floating && kind === "native-side-question")))) return;
	if (kind !== "native-side-question") return value.nativeThread === undefined ? Object.freeze({ id, ...(frame && { frame }) }) : undefined;
	const thread = value.nativeThread;
	if (!record(thread, ["threadId", "segmentId"]) || !isNativeId(thread.threadId) || !isNativeId(thread.segmentId)) return;
	return Object.freeze({ id, nativeThread: Object.freeze({ threadId: thread.threadId, segmentId: thread.segmentId }), ...(frame && { frame }) });
}

function parseLayout(value, key, limit, version = 2) {
	const fields = ["entries", "active", "recent", "visible", "width"];
	if (version === 2) fields.push("floating");
	if (!record(value, fields) || !Array.isArray(value.entries) || !Array.isArray(value.recent) ||
		(value.floating !== undefined && !Array.isArray(value.floating)) || value.entries.length + (value.floating?.length ?? 0) > limit ||
		value.recent.length !== value.entries.length || typeof value.visible !== "boolean" || (value.width !== undefined && !isWidth(value.width))) return;
	const entries = [], ids = new Map();
	for (const raw of value.entries) {
		const intent = parseIntent(raw, key, version);
		if (!intent) return;
		const idKey = panelIdentityKey(intent.id);
		if (ids.has(idKey)) return;
		ids.set(idKey, intent.id);
		entries.push(intent);
	}
	const floating = [], used = new Set(ids.keys());
	for (const raw of value.floating ?? []) {
		const intent = parseIntent(raw, key, version, true);
		if (!intent) return;
		const idKey = panelIdentityKey(intent.id);
		if (used.has(idKey)) return;
		used.add(idKey);
		floating.push(intent);
	}
	const recent = [];
	for (const raw of value.recent) {
		const id = parseIdentity(raw, version);
		if (!id) return;
		const key = panelIdentityKey(id);
		const entryId = ids.get(key);
		if (!entryId) return;
		recent.push(entryId);
		ids.delete(key);
	}
	const active = recent.at(-1) ?? null;
	const candidate = value.active === null ? null : parseIdentity(value.active, version);
	if (candidate === undefined || JSON.stringify(candidate) !== JSON.stringify(active) || (!entries.length && value.visible)) return;
	return Object.freeze({ entries: Object.freeze(entries), active, recent: Object.freeze(recent), visible: value.visible, ...(value.width !== undefined ? { width: value.width } : {}),
		...(floating.length ? { floating: Object.freeze(floating) } : {}) });
}

function savedView(key, layout) {
	const raw = JSON.stringify({ key, layout });
	return { key, layout, raw, size: bytes(raw) };
}
function emptyLayout(layout) { return !layout.entries.length && !layout.floating?.length && layout.width === undefined; }
function needsV2(layout) {
	return !!layout.floating?.length || layout.entries.some(({ id }) => id[0] === "plugin-window" || id[0] === "native-plan" || id[0] === "native-demo" || id[0] === "native-structure");
}
function totalBytes(views) {
	let size = PREFIX.length + SUFFIX.length + Math.max(0, views.size - 1);
	for (const view of views.values()) size += view.size;
	return size;
}
function writeViews(views) {
	const saved = [...views.values()];
	return (saved.some(view => needsV2(view.layout)) ? PAGE_WINDOWS_PREFIX : PREFIX) + saved.map(view => view.raw).join(",") + SUFFIX;
}

/** A malformed or unknown-version preference is rejected in its entirety. */
function readViews(raw) {
	const views = new Map();
	if (raw === null) return views;
	if (typeof raw !== "string" || bytes(raw) > MAX_BYTES) return;
	try {
		const data = JSON.parse(raw);
		if (!record(data, ["version", "views"]) || (data.version !== 1 && data.version !== 2) || !Array.isArray(data.views) || data.views.length > MAX_VIEWS) return;
		const seen = new Set();
		for (const view of data.views) {
			if (!record(view, ["key", "layout"])) return;
			const key = parseViewKey(view.key);
			const layout = key && parseLayout(view.layout, key, MAX_INTENTS, data.version);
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
