"use strict";

// Shared by the browser bundle and Electron main. Pure data only: no DOM,
// filesystem or plugin APIs. Both sides enforce the same versioned wire contract.
//
// Newer builds add to it without a new version. Reading leaves out fields, tab
// kinds and page kinds this build doesn't know, so the app never handles them.
// `mergeViews` puts them back when it saves.
const RIGHT_PANEL_LAYOUT_KEY = "lh:right-panel-layout";
// Limits on what is stored. Only `mergeViews` applies them. The app sends the
// pages changed since its last save, each with all its tabs. So a missing tab was
// closed, a page without tabs was closed, and a missing page is left alone.
// A page the learner only looked at is sent as its key, which never changes it.
// Only a page they opened something on may replace a layout this build can't read.
const MAX_VIEWS = 256, MAX_INTENTS = 64, MAX_BYTES = 512 * 1024, MAX_SENT_BYTES = 8 * MAX_BYTES;
// What the desktop app sends its page can be longer than what is stored: by up to
// 18 bytes for each of a page's 64 tabs, and about 400 where another tab is active.
const MAX_READ_BYTES = 2 * MAX_BYTES;
const PREFIX = '{"version":1,"views":[', PAGE_WINDOWS_PREFIX = '{"version":2,"views":[', SUFFIX = ']}';
const panelIdentityKey = id => JSON.stringify(id);
const isPluginId = value => typeof value === "string" && value.length <= 255 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isRegistrationId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const isNativeId = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,256}$/.test(value);
const isWidth = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const bytes = raw => raw.length > MAX_SENT_BYTES ? raw.length : new TextEncoder().encode(raw).length;

const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);

function parseViewKey(value) {
	if (!Array.isArray(value)) return;
	if (value[0] === "home" && value.length === 1) return Object.freeze(["home"]);
	if (value[0] === "draft" && value.length === 2 && (value[1] === "teaching" || value[1] === "practice" || value[1] === "free")) return Object.freeze(["draft", value[1]]);
	if (value[0] === "session" && value.length === 2 && isNativeId(value[1])) return Object.freeze(["session", value[1]]);
	if (value[0] === "plugin-view" && value.length === 3 && isPluginId(value[1]) && isRegistrationId(value[2])) return Object.freeze(["plugin-view", value[1], value[2]]);
}

const KNOWN_KINDS = ["plugin", "plugin-window", "native-side-question", "native-plan", "native-demo", "native-structure"];
const isNewerKind = id => !KNOWN_KINDS.includes(id[0]);
function parseIdentity(value) {
	if (!Array.isArray(value)) return;
	const [kind, plugin, id] = value;
	if ((kind === "plugin" || kind === "plugin-window") && value.length === 3 && isPluginId(plugin) && isRegistrationId(id)) return Object.freeze([kind, plugin, id]);
	if ((kind === "native-side-question" || kind === "native-plan" || kind === "native-structure") && value.length === 1) return Object.freeze([kind]);
	if (kind === "native-demo" && value.length === 2 && isNativeId(plugin)) return Object.freeze([kind, plugin]);
	if (isNewerKind(value) && isRegistrationId(kind) && value.length <= 4 && value.every(isNativeId)) return Object.freeze([...value]);
}

function parseFrame(value) {
	if (!isObject(value)) return;
	const { x, y, width, height } = value;
	if (![x, y, width, height].every(n => Number.isFinite(n) && Math.abs(n) <= 1_000_000) || width <= 0 || height <= 0) return;
	return Object.freeze({ x, y, width, height });
}

const isPanelId = value => Number.isSafeInteger(value) && value >= 0;
/** The panels side by side, left to right. Tabs name theirs, or are in panel 0,
 * whose width is the layout's own. */
function parsePanels(value) {
	if (!Array.isArray(value)) return;
	const panels = value.map(panel => isObject(panel) && isPanelId(panel.id) && (panel.width === undefined || isWidth(panel.width))
		? Object.freeze({ id: panel.id, ...(panel.width !== undefined && { width: panel.width }) }) : undefined);
	if (panels.every(Boolean) && new Set(panels.map(panel => panel.id)).size === panels.length) return Object.freeze(panels);
}

/** An older build that floats a tab keeps the panel it was in, which then means
 * nothing. Only a `stored` window may have one. */
function parseIntent(value, key, stored, floating = false) {
	if (!isObject(value)) return;
	const id = parseIdentity(value.id);
	if (!id) return;
	const kind = id[0];
	if (isNewerKind(id)) return { id };
	if (floating && kind !== "plugin-window" && kind !== "native-side-question") return;
	if ((kind === "native-side-question" || kind === "native-plan" || kind === "native-demo" || kind === "native-structure") && key[0] !== "session") return;
	const frame = value.frame === undefined ? undefined : parseFrame(value.frame);
	if (value.frame !== undefined && (!frame || (kind !== "plugin-window" && !(floating && kind === "native-side-question")))) return;
	if (value.panel !== undefined && (floating ? !stored : !isPanelId(value.panel))) return;
	const panel = value.panel && !floating ? { panel: value.panel } : undefined;
	if (kind !== "native-side-question") return value.nativeThread === undefined ? Object.freeze({ id, ...(frame && { frame }), ...panel }) : undefined;
	const thread = value.nativeThread;
	if (!isObject(thread) || !isNativeId(thread.threadId) || !isNativeId(thread.segmentId)) return;
	return Object.freeze({ id, nativeThread: Object.freeze({ threadId: thread.threadId, segmentId: thread.segmentId }), ...(frame && { frame }), ...panel });
}

/** `stored` is what storage holds, rather than what the app has or sends. */
function parseLayout(value, key, stored = false) {
	if (!isObject(value) || !Array.isArray(value.entries) || !Array.isArray(value.recent) ||
		(value.floating !== undefined && !Array.isArray(value.floating)) || value.entries.length + (value.floating?.length ?? 0) > (stored ? MAX_INTENTS : Infinity) ||
		value.recent.length !== value.entries.length || typeof value.visible !== "boolean" || (value.width !== undefined && !isWidth(value.width))) return;
	const entries = [], ids = new Map();
	for (const raw of value.entries) {
		const intent = parseIntent(raw, key, stored);
		if (!intent) return;
		const idKey = panelIdentityKey(intent.id);
		if (ids.has(idKey)) return;
		ids.set(idKey, intent.id);
		entries.push(intent);
	}
	const floating = [], used = new Set(ids.keys());
	for (const raw of value.floating ?? []) {
		const intent = parseIntent(raw, key, stored, true);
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
	if (JSON.stringify(value.active) !== JSON.stringify(recent.at(-1) ?? null) || (!entries.length && value.visible)) return;
	const panels = value.panels === undefined ? undefined : parsePanels(value.panels);
	if (value.panels !== undefined && !panels) return;
	const known = intent => !isNewerKind(intent.id);
	const newer = stored ? [...new Set(value.entries.filter(entry => !known(entry)).map(entry => entry.panel ?? 0).filter(isPanelId))] : value.newerPanels ?? [];
	const tabs = entries.filter(known), windows = floating.filter(known), lastUsed = recent.filter(id => !isNewerKind(id));
	return Object.freeze({ entries: Object.freeze(tabs), active: lastUsed.at(-1) ?? null, recent: Object.freeze(lastUsed), visible: value.visible && tabs.length > 0,
		...(value.width !== undefined ? { width: value.width } : {}), ...(windows.length ? { floating: Object.freeze(windows) } : {}), ...(panels && { panels }), ...(newer.length && { newerPanels: Object.freeze(newer) }) });
}

const toStore = ({ newerPanels: _, ...layout }) => layout;
function savedView(key, layout) {
	return { key, layout, raw: JSON.stringify({ key, layout: toStore(layout) }) };
}
function usedView(key) { return { key, raw: JSON.stringify({ key }) }; }
function openedView(key, layout) { return { key, layout, raw: JSON.stringify({ key, layout: toStore(layout), opened: true }) }; }
function emptyLayout(layout) { return !layout.entries.length && !layout.floating?.length && !layout.newerPanels?.length && layout.width === undefined; }
function needsV2(layout) {
	return !!layout.floating?.length || layout.entries.some(({ id }) => id[0] === "plugin-window" || id[0] === "native-plan" || id[0] === "native-demo" || id[0] === "native-structure");
}
function writeViews(views) {
	const saved = [...views.values()];
	return (saved.some(view => view.layout && needsV2(view.layout)) ? PAGE_WINDOWS_PREFIX : PREFIX) + saved.map(view => view.raw).join(",") + SUFFIX;
}

/** What the desktop app sends its page. The page can't see tabs of newer kinds
 * there, so each panel that holds any has a stand-in, which `readDesktopViews`
 * reads like the tab itself. It can't be sent back to be saved. */
function writeReadViews(views) {
	return writeViews(new Map([...views].map(([id, view]) => {
		const { newerPanels, ...layout } = view.layout;
		if (!newerPanels) return [id, view];
		const tabs = newerPanels.map((panel, index) => ({ id: ["newer", String(index)], ...(panel && { panel }) }));
		const recent = [...tabs.map(tab => tab.id), ...layout.recent];
		return [id, savedView(view.key, { ...layout, entries: [...layout.entries, ...tabs], recent, active: recent.at(-1) })];
	})));
}

/** A value that isn't this format, or has a newer version, is rejected in its
 * entirety. A page this build can't read just isn't there. */
const readViews = raw => read(raw, MAX_BYTES);
const readDesktopViews = raw => read(raw, MAX_READ_BYTES);
const readSentViews = raw => read(raw, MAX_SENT_BYTES, true);
function read(raw, limit, sent = false) {
	const views = new Map();
	if (raw === null) return views;
	if (typeof raw !== "string" || bytes(raw) > limit) return;
	try {
		const data = JSON.parse(raw);
		if (!isObject(data) || (data.version !== 1 && data.version !== 2) || !Array.isArray(data.views) || (!sent && data.views.length > MAX_VIEWS)) return;
		const seen = new Set();
		for (const view of data.views) {
			if (!isObject(view) || !Array.isArray(view.key)) return;
			const id = JSON.stringify(view.key);
			if (seen.has(id)) return;
			seen.add(id);
			const key = parseViewKey(view.key);
			const layout = key && parseLayout(view.layout, key, !sent);
			if (layout && (sent || !emptyLayout(layout))) views.set(id, sent && view.opened === true ? openedView(key, layout) : savedView(key, layout));
			else if (sent && key && view.layout === undefined) views.set(id, usedView(key));
		}
		return views;
	} catch { /* Invalid JSON is optional layout memory, not a startup error. */ }
}

const EMPTY_LAYOUT = { entries: [], active: null, recent: [], visible: false };
/** The fields of a saved object that this build doesn't know. */
const newerFields = (saved, known) => Object.fromEntries(Object.entries(saved).filter(([field]) => !known.includes(field)));
function mergeIntent(saved, next) {
	if (!saved) return next;
	const frame = saved.frame && next.frame, thread = next.nativeThread && saved.nativeThread?.threadId === next.nativeThread.threadId;
	return { ...next, ...(frame && { frame: { ...next.frame, ...newerFields(saved.frame, ["x", "y", "width", "height"]) } }),
		...(thread && { nativeThread: { ...next.nativeThread, ...newerFields(saved.nativeThread, ["threadId", "segmentId"]) } }),
		...newerFields(saved, ["id", "nativeThread", "frame", "panel"]) };
}
/** Puts back the saved items of newer kinds, each after what it followed. */
function restoreNewerKinds(saved, next, idOf) {
	const merged = [...next], keyOf = item => panelIdentityKey(idOf(item));
	saved.forEach((item, index) => {
		if (!isNewerKind(idOf(item))) return;
		const present = merged.map(keyOf);
		const before = saved.slice(0, index).reverse().map(keyOf).find(key => present.includes(key));
		merged.splice(before === undefined ? 0 : present.indexOf(before) + 1, 0, item);
	});
	return merged;
}
/** The same for the order of use, each before all that was used after it. One that
 * was used last stays so until the learner uses another tab. */
function restoreRecent(saved, next) {
	const merged = [...next], position = id => merged.findIndex(item => panelIdentityKey(item) === panelIdentityKey(id));
	const last = saved.filter(id => !isNewerKind(id) && position(id) >= 0).at(-1);
	const end = last === undefined ? 0 : position(last) + 1;
	for (let index = saved.length - 1; index >= 0; index--) {
		if (!isNewerKind(saved[index])) continue;
		const after = saved.slice(index + 1).map(position).filter(at => at >= 0);
		merged.splice(after.length ? Math.min(...after) : end === next.length ? end : next.length - 1, 0, saved[index]);
	}
	return merged;
}
/** Drops the least recently used tabs and floating windows, apart from the one
 * used last and any that `keep` holds. */
function makeRoom(entries, floating, recent, keep) {
	const drop = [...recent.slice(0, -1), ...floating.map(intent => intent.id)].map(panelIdentityKey).filter(key => !keep.has(key))
		.slice(0, Math.max(0, entries.length + floating.length - MAX_INTENTS));
	const stays = id => !drop.includes(panelIdentityKey(id));
	const kept = { entries: entries.filter(({ id }) => stays(id)), floating: floating.filter(({ id }) => stays(id)), recent: recent.filter(stays) };
	if (kept.entries.length + kept.floating.length > MAX_INTENTS) throw new Error("No room for the panel layout.");
	return kept;
}
function mergeLayout(saved, next) {
	const intents = new Map([...saved.entries, ...saved.floating ?? []].map(intent => [panelIdentityKey(intent.id), intent]));
	const keep = new Set([...intents].filter(([, { id }]) => isNewerKind(id)).map(([key]) => key));
	const merge = list => list.map(intent => {
		const key = panelIdentityKey(intent.id), merged = mergeIntent(intents.get(key), intent);
		if (JSON.stringify(merged) !== JSON.stringify(intent)) keep.add(key);
		return merged;
	});
	const { entries, floating, recent } = makeRoom(restoreNewerKinds(saved.entries, merge(next.entries), intent => intent.id),
		restoreNewerKinds(saved.floating ?? [], merge(next.floating ?? []), intent => intent.id), restoreRecent(saved.recent, next.recent), keep);
	const { floating: _, panels: __, ...rest } = toStore(next);
	const inUse = new Set(entries.map(({ panel = 0 }) => panel)), savedPanels = new Map(saved.panels?.map(panel => [panel.id, panel]));
	const nextPanels = next.panels ?? [], isNext = id => nextPanels.some(panel => panel.id === id);
	const panels = [...nextPanels, ...[...savedPanels.values()].filter(({ id }) => !isNext(id))].filter(({ id }) => inUse.has(id))
		.map(panel => ({ ...panel, ...(savedPanels.has(panel.id) && newerFields(savedPanels.get(panel.id), ["id", "width"])) }));
	// Just panel 0 isn't listed, unless a newer build stored something about it.
	const listed = panels.length > 1 || panels.some(panel => panel.id || Object.keys(newerFields(panel, ["id", "width"])).length);
	return { ...rest, entries, active: recent.at(-1) ?? null, recent,
		// With only newer kinds of tab left, this build had no panel to show or hide.
		visible: !next.entries.length && entries.length ? saved.visible : next.visible,
		...(floating.length && { floating }), ...(listed && { panels }),
		...newerFields(saved, ["entries", "active", "recent", "visible", "width", "floating", "panels"]) };
}
/** What to store when this build saves the pages in `next` over `saved`, both
 * readable. It keeps everything in `saved` that this build can't read. To make
 * room it drops the least recently used tabs and pages this build knows
 * completely. A page there still is no room for stays as it was stored. */
function mergeViews(saved, next) {
	const page = value => {
		const key = parseViewKey(value.key), layout = key && parseLayout(value.layout, key, true);
		return { id: JSON.stringify(value.key), value, readable: !!layout, size: bytes(JSON.stringify(value)) + 1,
			newer: !layout || JSON.stringify({ key, layout: mergeLayout(value.layout, layout), ...newerFields(value, ["key", "layout"]) }) !== JSON.stringify({ key, layout }) };
	};
	const extra = newerFields(saved, ["version", "views"]);
	const room = MAX_BYTES - bytes(JSON.stringify({ version: 1, views: [], ...extra }));
	const before = saved.views.map(page);
	let pages = before;
	for (const { key, layout, opened } of next.views) {
		const id = JSON.stringify(key), old = pages.find(page => page.id === id), changed = pages.filter(page => page !== old);
		if (!layout) {
			if (old) pages = [...changed, old];
			continue;
		}
		if (old && !old.readable && !(opened && (layout.entries.length || layout.floating?.length))) continue;
		try {
			const merged = page({ key, layout: mergeLayout(old?.readable ? old.value.layout : EMPTY_LAYOUT, layout), ...(old && newerFields(old.value, ["key", "layout"])) });
			if (merged.newer || !emptyLayout(merged.value.layout)) changed.push(merged);
			let size = changed.reduce((sum, page) => sum + page.size, 0);
			while (changed.length > MAX_VIEWS || size > room) {
				const index = changed.findIndex(page => !page.newer && page !== merged);
				if (index < 0) throw new Error("No room for the panel layout.");
				size -= changed.splice(index, 1)[0].size;
			}
			pages = changed;
		} catch { /* The other pages can still be saved. */ }
	}
	if (pages === before) return saved;
	const version = pages.some(({ newer }) => newer) ? Math.max(saved.version, next.version) : pages.some(({ value }) => needsV2(value.layout)) ? 2 : 1;
	return { version, views: pages.map(({ value }) => value), ...extra };
}
module.exports = { RIGHT_PANEL_LAYOUT_KEY, MAX_BYTES, panelIdentityKey, isWidth, parseViewKey, parseLayout, emptyLayout, savedView, usedView, openedView,
	readViews, readDesktopViews, readSentViews, writeViews, writeReadViews, mergeViews };
