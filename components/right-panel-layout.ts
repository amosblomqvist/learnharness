// Renderer-owned layout preference, not a registry of live panel mounts and
// not plugin/learner data. Only identities, ordering and geometry belong here.
import {
	emptyLayout, isWidth, MAX_BYTES, panelIdentityKey, parseLayout, parseViewKey, readViews, RIGHT_PANEL_LAYOUT_KEY, savedView, usedView, writeViews,
} from "../electron/right-panel-layout-codec.cjs";
import type { PanelIdentity, PanelLayout, PanelViewKey, SavedView, Views } from "../electron/right-panel-layout-codec.cjs";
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
export function createPanelLayoutStore(preference: UIPreference, legacyWidth?: number): PanelLayoutStore {
	let views: Views = new Map();
	let ready = false, writable = true;
	/** Pages used since they were last stored, the last one used last, and
	 * whether they changed. */
	let unsaved = new Map<string, boolean>();
	let latest: Views;
	const startup: (() => boolean)[] = [];
	const listeners = new Set<() => void>();
	const notify = () => { for (const listener of listeners) listener(); };
	function persist() {
		if (!ready || !writable) return;
		// Failed saves can pile up. Send the latest that would fit in storage.
		const ids: string[] = [];
		let size = 0;
		for (const id of [...unsaved.keys()].reverse()) {
			const { length } = views.get(id)!.raw;
			if (ids.length && size + length > MAX_BYTES) continue;
			ids.unshift(id);
			size += length;
		}
		const sent: Views = latest = new Map(ids.map(id => [id, views.get(id)!]));
		// Until a save succeeds, every save sends these pages again, without any
		// timer. So only the latest one, which may have replaced earlier ones in
		// the same turn, says what was stored.
		const stored = () => {
			if (latest === sent) for (const [id, view] of sent) if (views.get(id) === view) unsaved.delete(id);
		};
		try {
			const written = preference.write(writeViews(new Map(ids.map(id => {
				const view = views.get(id)!;
				return [id, unsaved.get(id) ? view : usedView(view.key)];
			}))));
			if (written) void written.then(stored, () => {});
			else stored();
		} catch { /* A failed save does not undo the live layout. */ }
	}
	function use(id: string, changed: boolean) {
		const waiting = unsaved.get(id) ?? false;
		unsaved.delete(id);
		unsaved.set(id, waiting || changed);
	}
	function change(key: PanelViewKey, mutate: (layout: PanelLayout) => PanelLayout): boolean {
		const id = JSON.stringify(key);
		const old = views.get(id) ?? savedView(key, EMPTY);
		const layout = parseLayout(mutate(old.layout), key, Infinity);
		if (!layout) return false;
		const next = savedView(key, layout);
		const changed = old.raw !== next.raw;
		if (changed) views.set(id, next);
		if (views.has(id)) use(id, changed);
		return changed;
	}
	function prune(kind: "plugin" | "plugin-window", keep: (pluginId: string, id: string) => boolean): boolean {
		const changed: string[] = [];
		for (const [id, view] of views) {
			const layout = filterLayout(view.layout, id => id[0] !== kind || keep(id[1], id[2]));
			if (layout === view.layout) continue;
			views.set(id, savedView(view.key, layout));
			changed.push(id);
		}
		// Pruning isn't use, so these go before the pages already waiting.
		const before = changed.filter(id => !unsaved.has(id));
		for (const id of changed) if (unsaved.has(id)) unsaved.set(id, true);
		unsaved = new Map([...before.map(id => [id, true] as const), ...unsaved]);
		return changed.length > 0;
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
			unsaved.clear();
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
			if (!emptyLayout(view.layout)) use(id, false); // The next save tells storage.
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
