import type { PluginSurfaceTarget } from "@/src/core";
import type { PluginFrontendManager, RegisteredSidePanelSource } from "./plugin-manager";
import { findCurrentSurfaceBoundary, findSurfaceBoundary, type SurfaceBoundary } from "./plugin-surface-targets";
import type { PanelIntent } from "./right-panel-layout";
import type { PanelOpening } from "./right-panel-state";

let serial = 0;

/** Registered and ad hoc mounts use the same live host region, controls and
 * interaction registry. The factory's child is private to this opening. */
function mountRegistered(boundary: SurfaceBoundary, source: RegisteredSidePanelSource, opening: PanelOpening) {
	const panel = boundary.rightPanel;
	const slot = panel?.region.querySelector<HTMLElement>("[data-right-panel-mounts]");
	if (!panel || !slot?.isConnected || opening.signal.aborted || boundary.signal.aborted) { opening.fail(); return; }
	const doc = slot.ownerDocument;
	const root = doc.createElement("div");
	root.className = "relative flex min-h-0 min-w-0 flex-1 flex-col outline-none";
	root.tabIndex = -1;
	root.dataset.rightPanelEntry = "";
	const body = doc.createElement("div");
	body.setAttribute("role", "region");
	body.setAttribute("aria-label", source.title);
	body.dataset.pluginShortcutOwner = source.pluginId;
	body.dataset.pluginShortcutView = source.id;
	body.className = "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden";
	const scroll = doc.createElement("div");
	scroll.className = "min-h-0 flex-1 overflow-auto";
	const content = doc.createElement("div");
	content.className = "flex h-full w-full min-h-0 min-w-0 flex-col";
	scroll.append(content); body.append(scroll); root.append(body); slot.append(root);
	const id = `registered-panel-${++serial}`;
	const active = doc.activeElement;
	const opener = opening.explicit && active instanceof HTMLElement ? active : null;
	let offMount: (() => void) | undefined;
	const dispose = () => {
		panel.remove(id, !boundary.signal.aborted);
		offMount?.(); root.remove();
	};
	opening.signal.addEventListener("abort", dispose, { once: true });
	opening.attach({ id, title: source.title, root, opener, close: opening.dispose });
	if (opening.signal.aborted) return;
	offMount = source.mount(content, signal => {
		if (opening.signal.aborted || signal.aborted || findSurfaceBoundary(boundary.target) !== boundary) return;
		return boundary.readPanelContext?.(signal);
	}, () => opening.fail());
	if (opening.signal.aborted) offMount();
}

const intentFor = (source: RegisteredSidePanelSource): PanelIntent => ({ id: ["plugin", source.pluginId, source.id] });

export function openRegisteredSidePanel(source: RegisteredSidePanelSource, target?: PluginSurfaceTarget) {
	const boundary = target ? findSurfaceBoundary(target) : findCurrentSurfaceBoundary(document);
	if (!boundary?.rightPanel || !boundary.panelView || !boundary.readPanelContext) throw new Error("Right panel target is no longer active");
	return boundary.rightPanel.requestRemembered(intentFor(source), source, opening => mountRegistered(boundary, source, opening), source.signal, true);
}

/** Resolve only registered sources that have actually activated. Loading,
 * failed activation and temporary unavailable reads never create ghost tabs.
 * Reconcile after every relevant publish, but the panel owns attempt identity
 * so a failed source is never retried by incidental notifications. */
export function restoreRegisteredSidePanels(boundary: SurfaceBoundary, manager: PluginFrontendManager): () => void {
	const panel = boundary.rightPanel;
	if (!panel || !boundary.panelView) return () => {};
	let syncing = false, closed = false;
	const sync = () => {
		if (syncing || closed || boundary.signal.aborted || !panel.isLayoutReady() || !boundary.readPanelContext) return;
		syncing = true;
		try {
			for (const intent of panel.getLayout().entries) {
				if (intent.id[0] !== "plugin") continue;
				const source = manager.getRegisteredSidePanel(intent.id[1], intent.id[2]);
				if (source) panel.requestRemembered(intent, source, opening => mountRegistered(boundary, source, opening), source.signal);
			}
		} finally { syncing = false; }
	};
	const offPanel = panel.subscribe(sync), offManager = manager.subscribe(sync);
	const close = () => { closed = true; offPanel(); offManager(); boundary.signal.removeEventListener("abort", close); };
	boundary.signal.addEventListener("abort", close, { once: true });
	sync();
	return close;
}
