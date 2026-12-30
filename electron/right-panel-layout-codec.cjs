"use strict";

// Shared by the browser bundle and Electron main. Pure data only: no DOM,
// filesystem or plugin APIs. Both sides enforce the same versioned wire contract.
//
// Newer builds add to it without a new version. Fields, tab kinds and page kinds
// this build doesn't know are ignored and saved back as they were. A new tab kind
// is like a tab of an absent plugin: it keeps its place and shows nothing.
const RIGHT_PANEL_LAYOUT_KEY = "lh:right-panel-layout";
const MAX_VIEWS = 256, MAX_INTENTS = 64, MAX_BYTES = 512 * 1024;
const PREFIX = '{"version":1,"views":[', PAGE_WINDOWS_PREFIX = '{"version":2,"views":[', SUFFIX = ']}';
const panelIdentityKey = id => JSON.stringify(id);
const isPluginId = value => typeof value === "string" && value.length <= 255 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isRegistrationId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const isNativeId = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,256}$/.test(value);
const isWidth = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const bytes = raw => raw.length > MAX_BYTES ? raw.length : new TextEncoder().encode(raw).length;

const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);

function parseViewKey(value) {
	if (!Array.isArray(value)) return;
	if (value[0] === "home" && value.length === 1) return Object.freeze(["home"]);
	if (value[0] === "draft" && value.length === 2 && (value[1] === "teaching" || value[1] === "practice" || value[1] === "free")) return Object.freeze(["draft", value[1]]);
	if (value[0] === "session" && value.length === 2 && isNativeId(value[1])) return Object.freeze(["session", value[1]]);
	if (value[0] === "plugin-view" && value.length === 3 && isPluginId(value[1]) && isRegistrationId(value[2])) return Object.freeze(["plugin-view", value[1], value[2]]);
}

const KNOWN_KINDS = ["plugin", "plugin-window", "native-side-question", "native-plan", "native-demo", "native-structure"];
function parseIdentity(value) {
	if (!Array.isArray(value)) return;
	const [kind, plugin, id] = value;
	if ((kind === "plugin" || kind === "plugin-window") && value.length === 3 && isPluginId(plugin) && isRegistrationId(id)) return Object.freeze([kind, plugin, id]);
	if ((kind === "native-side-question" || kind === "native-plan" || kind === "native-structure") && value.length === 1) return Object.freeze([kind]);
	if (kind === "native-demo" && value.length === 2 && isNativeId(plugin)) return Object.freeze([kind, plugin]);
	if (!KNOWN_KINDS.includes(kind) && isRegistrationId(kind) && value.length <= 4 && value.every(isNativeId)) return Object.freeze([...value]);
}

function parseFrame(value) {
	if (!isObject(value)) return;
	const { x, y, width, height } = value;
	if (![x, y, width, height].every(n => Number.isFinite(n) && Math.abs(n) <= 1_000_000) || width <= 0 || height <= 0) return;
	return Object.freeze({ ...value });
}

function parseIntent(value, key, floating = false) {
	if (!isObject(value)) return;
	const id = parseIdentity(value.id);
	if (!id) return;
	const kind = id[0];
	if (!KNOWN_KINDS.includes(kind)) return Object.freeze({ ...value, id });
	if (floating && kind !== "plugin-window" && kind !== "native-side-question") return;
	if ((kind === "native-side-question" || kind === "native-plan" || kind === "native-demo" || kind === "native-structure") && key[0] !== "session") return;
	const frame = value.frame === undefined ? undefined : parseFrame(value.frame);
	if (value.frame !== undefined && (!frame || (kind !== "plugin-window" && !(floating && kind === "native-side-question")))) return;
	const thread = value.nativeThread;
	if (kind !== "native-side-question") {
		if (thread !== undefined) return;
	} else if (!isObject(thread) || !isNativeId(thread.threadId) || !isNativeId(thread.segmentId)) return;
	const { id: _id, nativeThread: _thread, frame: _frame, ...newer } = value;
	return Object.freeze({ id, ...(thread && { nativeThread: Object.freeze({ ...thread }) }), ...(frame && { frame }), ...newer });
}

function parseLayout(value, key, limit) {
	if (!isObject(value) || !Array.isArray(value.entries) || !Array.isArray(value.recent) ||
		(value.floating !== undefined && !Array.isArray(value.floating)) || value.entries.length + (value.floating?.length ?? 0) > limit ||
		value.recent.length !== value.entries.length || typeof value.visible !== "boolean" || (value.width !== undefined && !isWidth(value.width))) return;
	const entries = [], ids = new Map();
	for (const raw of value.entries) {
		const intent = parseIntent(raw, key);
		if (!intent) return;
		const idKey = panelIdentityKey(intent.id);
		if (ids.has(idKey)) return;
		ids.set(idKey, intent.id);
		entries.push(intent);
	}
	const floating = [], used = new Set(ids.keys());
	for (const raw of value.floating ?? []) {
		const intent = parseIntent(raw, key, true);
		if (!intent) return;
		const idKey = panelIdentityKey(intent.id);
		if (used.has(idKey)) return;
		used.add(idKey);
		floating.push(intent);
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
	const { entries: _entries, active: _active, recent: _recent, visible, width, floating: _floating, ...newer } = value;
	return Object.freeze({ entries: Object.freeze(entries), active, recent: Object.freeze(recent), visible, ...(width !== undefined ? { width } : {}),
		...(floating.length ? { floating: Object.freeze(floating) } : {}), ...newer });
}

const EMPTY_LAYOUT = Object.freeze({ entries: Object.freeze([]), active: null, recent: Object.freeze([]), visible: false });
const LAYOUT_FIELDS = ["entries", "active", "recent", "visible"], INTENT_FIELDS = ["id", "nativeThread", "frame"];
/** `previous` is this page's last saved view, whose other fields are kept. */
function savedView(key, layout, previous) {
	const other = previous?.other;
	const raw = JSON.stringify({ ...other, key, layout });
	return { key, layout, raw, size: bytes(raw), ...(other && { other }) };
}
function readView({ key: _key, layout: _layout, ...other }, key, layout) {
	return savedView(key, layout, Object.keys(other).length ? { other } : undefined);
}
/** A page this build can't show, such as a newer kind. It has no tabs here and
 * is saved back as it was, unless the learner opens something on it. */
function unreadView(saved) {
	const raw = JSON.stringify(saved);
	return { key: saved.key, layout: EMPTY_LAYOUT, raw, size: bytes(raw), unread: true };
}
function emptyLayout(layout) {
	return !layout.entries.length && Object.keys(layout).every(field => LAYOUT_FIELDS.includes(field) || layout[field] === undefined || (field === "floating" && !layout.floating.length));
}
/** 0.9.0–0.9.2 read version 1, which only has these two kinds of tab. */
function needsV2(view) {
	return view.unread || !!view.layout.floating?.length || view.layout.entries.some(({ id }) => id[0] !== "plugin" && id[0] !== "native-side-question");
}
function totalBytes(views) {
	let size = PREFIX.length + SUFFIX.length + Math.max(0, views.size - 1);
	for (const view of views.values()) size += view.size;
	return size;
}
function writeViews(views) {
	const saved = [...views.values()];
	return (saved.some(needsV2) ? PAGE_WINDOWS_PREFIX : PREFIX) + saved.map(view => view.raw).join(",") + SUFFIX;
}

/** Only a value that isn't this format at all, or has a newer version, is
 * rejected in its entirety. */
function readViews(raw) {
	const views = new Map();
	if (raw === null) return views;
	if (typeof raw !== "string" || bytes(raw) > MAX_BYTES) return;
	try {
		const data = JSON.parse(raw);
		if (!isObject(data) || (data.version !== 1 && data.version !== 2) || !Array.isArray(data.views) || data.views.length > MAX_VIEWS) return;
		const seen = new Set();
		for (const view of data.views) {
			if (!isObject(view) || !Array.isArray(view.key)) return;
			const key = parseViewKey(view.key);
			const layout = key && parseLayout(view.layout, key, MAX_INTENTS);
			const id = JSON.stringify(view.key);
			if (seen.has(id)) return;
			seen.add(id);
			if (!layout) views.set(id, unreadView(view));
			else if (!emptyLayout(layout)) views.set(id, readView(view, key, layout));
		}
		if (totalBytes(views) <= MAX_BYTES) return views;
	} catch { /* Invalid JSON is optional layout memory, not a startup error. */ }
}
module.exports = { RIGHT_PANEL_LAYOUT_KEY, MAX_BYTES, MAX_VIEWS, MAX_INTENTS, PREFIX, SUFFIX, INTENT_FIELDS, panelIdentityKey,
	isWidth, parseViewKey, parseLayout, emptyLayout, savedView, totalBytes, readViews, writeViews };
