// Renderer-owned layout preference, not a registry of live panel mounts and
// not plugin/learner data. Only identities, ordering and geometry belong here.
import {
	emptyLayout, isWidth, MAX_BYTES, openedView, panelIdentityKey, parseLayout, parseViewKey, readDesktopViews, readViews, RIGHT_PANEL_LAYOUT_KEY, savedView, usedView, writeViews,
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

/** Removes panels, each leaving its width to the one left of it, or the first
 * ones to the next, so together they stay as wide. */
export function absorbPanels<Panel extends { readonly id: number; readonly width?: number }>(panels: readonly Panel[], keep: (id: number) => boolean): Panel[] {
	const kept: Panel[] = [];
	let spare = 0;
	const widen = (panel: Panel, by: number): Panel => by && panel.width !== undefined ? { ...panel, width: panel.width + by } : panel;
	for (const panel of panels) {
		if (keep(panel.id)) { kept.push(widen(panel, spare)); spare = 0; }
		else if (kept.length) kept.push(widen(kept.pop()!, panel.width ?? 0));
		else spare += panel.width ?? 0;
	}
	return kept;
}
/** Lists exactly the panels that hold tabs, and none for just panel 0. */
export function tidyPanels({ panels: listed, ...layout }: PanelLayout): PanelLayout {
	if (!listed) listed = [{ id: 0 }];
	const used = new Set([...layout.entries.map(({ panel = 0 }) => panel), ...layout.newerPanels ?? []]);
	const all = listed.map(panel => panel.id ? panel : { id: 0, width: layout.width });
	const kept = absorbPanels(all, id => used.has(id));
	// The next panel to open is as wide as they were.
	const width = (used.size ? kept.find(panel => !panel.id)?.width : all.reduce((sum, panel) => sum + (panel.width ?? 0), 0)) || layout.width;
	for (const panel of kept) used.delete(panel.id);
	const panels = [...kept.map(panel => panel.id ? panel : { id: 0 }), ...[...used].map(id => ({ id }))];
	return { ...layout, ...(width !== undefined && { width }), ...((panels.length > 1 || panels[0]?.id) && { panels }) };
}
function filterLayout(layout: PanelLayout, keep: (id: PanelIdentity) => boolean): PanelLayout {
	const entries = layout.entries.filter(entry => keep(entry.id));
	const floating = layout.floating?.filter(entry => keep(entry.id));
	if (entries.length === layout.entries.length && floating?.length === layout.floating?.length) return layout;
	const recent = Object.freeze(layout.recent.filter(keep));
	const { floating: previousFloating, ...previous } = layout;
	return tidyPanels({ ...previous, entries: Object.freeze(entries), recent, active: recent.at(-1) ?? null, visible: entries.length > 0 && layout.visible,
		...(floating?.length && previousFloating ? { floating: Object.freeze(floating) } : {}) });
}
export function createPanelLayoutStore(preference: UIPreference, legacyWidth?: number): PanelLayoutStore {
	let views: Views = new Map();
	let ready = false, writable = true;
	/** Pages used since they were last stored, the last one used last, and what
	 * the learner did there. */
	let unsaved = new Map<string, "looked" | "changed" | "opened">();
	let saving = false;
	const startup: (() => boolean)[] = [];
	const listeners = new Set<() => void>();
	const notify = () => { for (const listener of listeners) listener(); };
	function persist() {
		if (!ready || !writable || saving) return;
		saving = true;
		if (preference.batch) preference.batch(save); else save();
	}
	/** Sends every waiting page, in parts small enough for storage to accept. A
	 * page waits until its part is stored, so the next change sends it again
	 * after a failure, without any timer. */
	function save() {
		saving = false;
		let part: Views = new Map(), sent = new Map<string, { raw: string; layout?: PanelLayout; key: PanelViewKey }>(), size = 0;
		const send = () => {
			const pages = part;
			const stored = () => { for (const [id, view] of pages) if (views.get(id) === view) unsaved.delete(id); };
			try {
				const written = preference.write(writeViews(sent));
				if (written) void written.then(stored, () => {});
				else stored();
			} catch { /* A failed save does not undo the live layout. */ }
			part = new Map(); sent = new Map(); size = 0;
		};
		for (const [id, use] of [...unsaved]) {
			const view = views.get(id)!;
			const page = use === "looked" ? usedView(view.key) : use === "opened" ? openedView(view.key, view.layout) : view;
			if (sent.size && size + page.raw.length > MAX_BYTES) send();
			part.set(id, view); sent.set(id, page);
			size += page.raw.length;
		}
		if (sent.size) send();
	}
	function use(id: string, how: "looked" | "changed" | "opened") {
		const waiting = unsaved.get(id);
		unsaved.delete(id);
		unsaved.set(id, waiting === "opened" || (waiting === "changed" && how === "looked") ? waiting : how);
	}
	function change(key: PanelViewKey, mutate: (layout: PanelLayout) => PanelLayout): boolean {
		const id = JSON.stringify(key);
		const old = views.get(id) ?? savedView(key, EMPTY);
		const layout = parseLayout(mutate(old.layout), key);
		if (!layout) return false;
		const next = savedView(key, layout);
		const changed = old.raw !== next.raw;
		if (changed) views.set(id, next);
		const known = new Set([...old.layout.entries, ...old.layout.floating ?? []].map(entry => panelIdentityKey(entry.id)));
		const opened = [...layout.entries, ...layout.floating ?? []].some(entry => !known.has(panelIdentityKey(entry.id)));
		if (views.has(id)) use(id, opened ? "opened" : changed ? "changed" : "looked");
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
		for (const id of changed) if (unsaved.get(id) === "looked") unsaved.set(id, "changed");
		unsaved = new Map([...before.map(id => [id, "changed"] as const), ...unsaved]);
		return changed.length > 0;
	}
	function apply(operation: () => boolean) {
		const changed = operation();
		// Even a provisional no-op may affect persisted entries not loaded yet.
		if (!ready) startup.push(operation);
		if (changed) { persist(); notify(); }
	}
	function loaded(raw?: string | null) {
		const saved = raw === undefined ? undefined : preference.desktop ? readDesktopViews(raw) : readViews(raw);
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
			if (!emptyLayout(view.layout)) use(id, "looked"); // The next save tells storage.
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
