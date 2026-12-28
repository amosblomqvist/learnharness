import type { PluginSurfaceTarget } from "@/src/core";
import { floatingViewport } from "./floating-window";
import { defaultPluginFloatingFrame } from "./plugin-floating-window";
import type { PluginFrontendManager, RegisteredPageWindowSource } from "./plugin-manager";
import { findCurrentSurfaceBoundary, requireSurfaceBoundary, type SurfaceBoundary } from "./plugin-surface-targets";
import type { PluginUiStore } from "./plugin-ui-host";
import { panelIdentityKey, rightPanelLayouts, type PanelIntent } from "./right-panel-layout";

interface Opening {
	readonly source: RegisteredPageWindowSource;
	failed: boolean;
	dispose(): void;
}
const pages = new WeakMap<SurfaceBoundary, Map<string, Opening>>();
const windowId = (source: RegisteredPageWindowSource) => ["plugin-window", source.pluginId, source.id] as const;
const matches = (entry: PanelIntent, key: string) => panelIdentityKey(entry.id) === key;

// Like Side Questions, remember explicit Pin/Unpin in browser storage, separately
// from whether the window is open on any particular page.
function dockPreference(win: Window | null, key: string) {
	const storageKey = `lh:plugin-window-dock:${key}`;
	return {
		prefersDocked() {
			try { return win?.localStorage.getItem(storageKey) === "docked"; }
			catch { return false; }
		},
		remember(docked: boolean) {
			try { win?.localStorage.setItem(storageKey, docked ? "docked" : "undocked"); }
			catch { /* Storage unavailable. */ }
		},
	};
}

function openWindow(ui: PluginUiStore, boundary: SurfaceBoundary, source: RegisteredPageWindowSource, explicit: boolean): Opening | undefined {
	const { panelView, readPanelContext, rightPanel: panel, signal, body } = boundary;
	if (signal.aborted || source.signal.aborted || !panelView || !readPanelContext) return;
	const layouts = rightPanelLayouts(body.ownerDocument);
	const id = windowId(source), key = panelIdentityKey(id);
	let openings = pages.get(boundary);
	if (!openings) { openings = new Map(); pages.set(boundary, openings); }
	const live = openings;
	const existing = live.get(key);
	const panelEntry = () => panel?.getSnapshot().entries.find(entry => entry.identity && panelIdentityKey(entry.identity) === key);
	const select = () => {
		const entry = panelEntry();
		if (entry) panel?.select(entry.id);
	};
	if (existing?.source === source && (!explicit || !existing.failed)) {
		if (explicit) select();
		return existing;
	}

	let handle: { dispose(): void } | undefined, offLoad: (() => void) | undefined;
	const current = () => live.get(key) === opening && !signal.aborted && !source.signal.aborted;
	const stop = () => {
		offLoad?.(); offLoad = undefined;
		if (live.get(key) === opening) live.delete(key);
		signal.removeEventListener("abort", stop);
		source.signal.removeEventListener("abort", stop);
		handle?.dispose(); handle = undefined;
	};
	const opening: Opening = {
		source, failed: false,
		dispose() {
			if (!current()) return;
			// Leave the generation registered while observers see the deletion.
			// Page/activation abort takes the separate stop path and keeps layout.
			if (panel) panel.forgetIntent(id, true);
			else layouts.update(panelView, layout => ({ ...layout, floating: layout.floating?.filter(entry => !matches(entry, key)) }));
			stop();
		},
	};
	const failed = () => { opening.failed = true; handle?.dispose(); handle = undefined; };
	const start = () => {
		if (!current() || !layouts.ready) return;
		offLoad?.(); offLoad = undefined;
		const layout = layouts.get(panelView);
		const pinned = layout.entries.find(entry => matches(entry, key));
		const floating = layout.floating?.find(entry => matches(entry, key));
		if (pinned && (!source.dockable || !panel)) {
			// An unavailable exact companion is not a request for a cover.
			// A revised registration that opted out can no longer restore its pin.
			if (!source.dockable) panel?.forgetIntent(id);
			if (source.dockable || !explicit) { stop(); return; }
		}
		if (floating && source.presentation === "surface") {
			if (panel) panel.forgetFloating(id);
			else layouts.update(panelView, layout => ({ ...layout, floating: layout.floating?.filter(entry => !matches(entry, key)) }));
		}
		if (!explicit && !pinned && !(floating && source.presentation === "floating")) { stop(); return; }
		const intent = (frame?: PanelIntent["frame"]): PanelIntent => ({ id, ...(frame && { frame }) });
		const win = body.ownerDocument.defaultView;
		const preference = source.dockable ? dockPreference(win, key) : undefined;
		const preferDocked = explicit && !pinned && !(floating && source.presentation === "floating") && preference?.prefersDocked();
		let frame = source.presentation === "floating" ? (pinned ?? floating)?.frame : undefined;
		if (!frame && source.presentation === "floating" && win) {
			const next = defaultPluginFloatingFrame(boundary, floatingViewport(win, true));
			if (next.width > 0 && next.height > 0) frame = next;
		}
		try {
			handle = ui.mountRegisteredWindow(source, { boundary, passive: !explicit, pinned: source.dockable ? pinned : undefined, frame, intent,
				preferDocked, rememberDock: preference?.remember, close: opening.dispose, failed,
				commitFrame(next) {
					if (!current() || opening.failed) return;
					if (panel) panel.updateFloating(intent(next));
					else layouts.update(panelView, layout => ({ ...layout, floating: layout.floating?.map(entry => matches(entry, key) ? intent(next) : entry) }));
				},
			});
			if (!current() || opening.failed) { handle.dispose(); handle = undefined; return; }
			if (explicit && pinned && source.dockable) select();
			else if (explicit && source.presentation === "floating" && !floating && !panelEntry()) {
				if (panel) panel.rememberFloating(intent(frame));
				else layouts.update(panelView, previous => ({ ...previous, floating: [...previous.floating ?? [], intent(frame)] }));
			}
		} catch (error) { failed(); source.report(error); }
	};
	live.set(key, opening);
	signal.addEventListener("abort", stop, { once: true });
	source.signal.addEventListener("abort", stop, { once: true });
	if (layouts.ready) start(); else offLoad = layouts.subscribe(start);
	return opening;
}

export function openRegisteredPageWindow(ui: PluginUiStore, source: RegisteredPageWindowSource, target?: PluginSurfaceTarget) {
	const boundary = requireSurfaceBoundary(target ?? findCurrentSurfaceBoundary(document)?.target);
	const opening = openWindow(ui, boundary, source, true);
	if (!opening) throw new Error("Page window target is no longer active");
	return Object.freeze({ dispose: opening.dispose });
}

export function closeRegisteredPageWindow(source: RegisteredPageWindowSource, target?: PluginSurfaceTarget): void {
	const boundary = target === undefined ? findCurrentSurfaceBoundary(document) : requireSurfaceBoundary(target);
	if (!boundary?.stack?.isConnected) return;
	const opening = pages.get(boundary)?.get(panelIdentityKey(windowId(source)));
	if (opening?.source === source) opening.dispose();
}

export function restoreRegisteredPageWindows(boundary: SurfaceBoundary, manager: PluginFrontendManager, ui: PluginUiStore): () => void {
	if (!boundary.panelView || !boundary.rightPanel) return () => {};
	const layouts = rightPanelLayouts(boundary.body.ownerDocument);
	const page = boundary.panelView;
	let restoring = false;
	const restore = () => {
		if (restoring || !layouts.ready || boundary.signal.aborted) return;
		restoring = true;
		try {
			const layout = layouts.get(page);
			for (const { id } of [...layout.entries, ...layout.floating ?? []]) {
				if (id[0] !== "plugin-window") continue;
				const source = manager.getRegisteredPageWindow(id[1], id[2]);
				if (source) openWindow(ui, boundary, source, false);
			}
		} finally { restoring = false; }
	};
	const off = layouts.subscribe(restore), offPlugins = manager.subscribe(restore);
	restore();
	return () => { off(); offPlugins(); };
}
