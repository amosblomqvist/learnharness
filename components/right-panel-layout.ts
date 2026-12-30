// Renderer-owned layout preference, not a registry of live panel mounts and
// not plugin/learner data. Only identities, ordering and geometry belong here.
import {
	emptyLayout, INTENT_FIELDS, isWidth, MAX_BYTES, MAX_INTENTS, MAX_VIEWS, panelIdentityKey, parseLayout,
	parseViewKey, PREFIX, readViews, RIGHT_PANEL_LAYOUT_KEY, savedView, SUFFIX, totalBytes, writeViews,
} from "../electron/right-panel-layout-codec.cjs";
import type { PanelIdentity, PanelIntent, PanelLayout, PanelViewKey, SavedView, Views } from "../electron/right-panel-layout-codec.cjs";
import { uiPreference } from "./ui-preferences";
import type { UIPreference } from "./ui-preferences";

export { panelIdentityKey };
export type { PanelIdentity, PanelIntent, PanelLayout, PanelViewKey } from "../electron/right-panel-layout-codec.cjs";
export interface PanelLayoutStore {
	get(key: PanelViewKey): PanelLayout;
	/** A pure operation on the latest intent, replayable after startup reads. */
	update(key: PanelViewKey, mutate: (layout: PanelLayout) => PanelLayout): void;
	forgetPlugin(pluginId: string, panelId?: string): void;
	/** A pure predicate, also replayed across layouts loaded at startup. */
	prunePlugins(keep: (pluginId: string, panelId: string) => boolean): void;
	prunePageWindows(keep: (pluginId: string, windowId: string) => boolean): void;
	subscribe(listener: () => void): () => void;
	readonly ready: boolean;
	readonly legacyWidth: number | undefined;
}

const LEGACY_WIDTH_KEY = "lh:right-panel-width";
const EMPTY: PanelLayout = Object.freeze({ entries: Object.freeze([]), active: null, recent: Object.freeze([]), visible: false });

function filterLayout(layout: PanelLayout, keep: (id: PanelIdentity) => boolean): PanelLayout {
	const entries = layout.entries.filter(entry => keep(entry.id));
	const floating = layout.floating?.filter(entry => keep(entry.id));
	if (entries.length === layout.entries.length && floating?.length === layout.floating?.length) return layout;
	const recent = Object.freeze(layout.recent.filter(keep));
	const { floating: previousFloating, ...previous } = layout;
	return Object.freeze({ ...previous, entries: Object.freeze(entries), recent, active: recent.at(-1) ?? null, visible: entries.length > 0 && layout.visible,
		...(floating?.length && previousFloating ? { floating: Object.freeze(floating) } : {}) });
}
/** Tabs are saved again from what this build knows about them. Carry over the
 * fields a newer build added to the same tab. */
function keepNewerFields(old: PanelLayout | undefined, layout: PanelLayout): PanelLayout {
	const newer = new Map([...old?.entries ?? [], ...old?.floating ?? []].flatMap(intent => {
		const fields = Object.entries(intent).filter(([field]) => !INTENT_FIELDS.includes(field));
		return fields.length ? [[panelIdentityKey(intent.id), Object.fromEntries(fields)] as const] : [];
	}));
	if (!newer.size) return layout;
	const keep = (intent: PanelIntent): PanelIntent => ({ ...newer.get(panelIdentityKey(intent.id)), ...intent });
	return { ...layout, entries: layout.entries.map(keep), ...(layout.floating && { floating: layout.floating.map(keep) }) };
}
const intentCount = (layout: PanelLayout) => layout.entries.length + (layout.floating?.length ?? 0);
function keepRecent(layout: PanelLayout, count: number): PanelLayout {
	// Keep the newest floating opening and selected panel ahead of older
	// openings. Within either placement, discard least recent first.
	const floating = layout.floating?.map(entry => entry.id) ?? [];
	const ranked = [...layout.recent.slice(0, -1), ...floating, ...layout.recent.slice(-1)];
	const keep = new Set(ranked.slice(ranked.length - count).map(panelIdentityKey));
	return filterLayout(layout, id => keep.has(panelIdentityKey(id)));
}

export function createPanelLayoutStore(preference: UIPreference, legacyWidth?: number): PanelLayoutStore {
	let views: Views = new Map();
	let ready = false, writable = true;
	const startup: (() => boolean)[] = [];
	const listeners = new Set<() => void>();
	const notify = () => { for (const listener of listeners) listener(); };
	function persist() {
		if (!ready || !writable) return;
		// A failed commit does not undo the live layout. A later distinct
		// change can try the latest complete value again, without any timer.
		try { void preference.write(writeViews(views))?.catch(() => {}); }
		catch { /* Storage is optional; the next commit can retry. */ }
	}
	function touch(id: string, view: SavedView) {
		views.delete(id);
		views.set(id, view);
	}
	function boundViews() {
		let size = totalBytes(views);
		while (views.size > MAX_VIEWS || size > MAX_BYTES) {
			const oldest = views.entries().next().value!;
			views.delete(oldest[0]);
			size -= oldest[1].size + (views.size ? 1 : 0);
		}
	}
	function change(key: PanelViewKey, mutate: (layout: PanelLayout) => PanelLayout): boolean {
		const id = JSON.stringify(key);
		const old = views.get(id);
		let layout = parseLayout(keepNewerFields(old?.layout, mutate(old?.layout ?? EMPTY)), key, Infinity);
		if (!layout) return false;
		if (intentCount(layout) > MAX_INTENTS) layout = keepRecent(layout, MAX_INTENTS);
		if (old?.unread && emptyLayout(layout)) return false;
		let next = savedView(key, layout, old);
		while (next.size + PREFIX.length + SUFFIX.length > MAX_BYTES && intentCount(layout)) {
			layout = keepRecent(layout, intentCount(layout) - 1);
			next = savedView(key, layout, old);
		}
		if (emptyLayout(layout) || next.size + PREFIX.length + SUFFIX.length > MAX_BYTES) return views.delete(id);
		if (old?.raw === next.raw) { touch(id, old); return false; }
		touch(id, next);
		boundViews();
		return true;
	}
	function prune(kind: "plugin" | "plugin-window", keep: (pluginId: string, id: string) => boolean): boolean {
		let changed = false;
		for (const [key, view] of views) {
			const layout = filterLayout(view.layout, id => id[0] !== kind || keep(id[1], id[2]));
			if (layout === view.layout) continue;
			if (emptyLayout(layout)) views.delete(key);
			else views.set(key, savedView(view.key, layout, view));
			changed = true;
		}
		return changed;
	}
	function apply(operation: () => boolean) {
		const changed = operation();
		// Even a provisional no-op may affect persisted entries not loaded yet.
		if (!ready) startup.push(operation);
		if (changed) { persist(); notify(); }
	}
	function loaded(raw?: string | null) {
		const saved = raw === undefined ? undefined : readViews(raw);
		let changed = false;
		if (saved) {
			views = saved;
			for (const operation of startup) changed = operation() || changed;
		} else writable = false;
		startup.length = 0;
		ready = true;
		if (changed) persist();
		notify();
	}
	try {
		const result = preference.read();
		if (result === null || typeof result === "string") loaded(result);
		else void result.then(loaded, () => loaded());
	} catch { loaded(); }

	return {
		get(key) {
			const id = JSON.stringify(key), view = views.get(id);
			if (!view) return EMPTY;
			touch(id, view); // Only recency in memory changes on ordinary reads.
			return view.layout;
		},
		update(key, mutate) {
			const parsed = parseViewKey(key);
			if (parsed) apply(() => change(parsed, mutate));
		},
		forgetPlugin(pluginId, panelId) { apply(() => prune("plugin", (owner, id) => owner !== pluginId || (panelId !== undefined && id !== panelId))); },
		prunePlugins(keep) { apply(() => prune("plugin", keep)); },
		prunePageWindows(keep) { apply(() => prune("plugin-window", keep)); },
		subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		get ready() { return ready; },
		legacyWidth: isWidth(legacyWidth) ? legacyWidth : undefined,
	};
}

const documents = new WeakMap<Document, PanelLayoutStore>();
export function rightPanelLayouts(document: Document): PanelLayoutStore {
	let store = documents.get(document);
	if (!store) {
		let legacyWidth: number | undefined;
		try {
			const width = Number(document.defaultView?.localStorage.getItem(LEGACY_WIDTH_KEY));
			if (isWidth(width)) legacyWidth = width;
		} catch { /* Optional preference. */ }
		store = createPanelLayoutStore(uiPreference(document, RIGHT_PANEL_LAYOUT_KEY), legacyWidth);
		documents.set(document, store);
	}
	return store;
}
