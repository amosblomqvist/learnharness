import type { InteractionLayer, InteractionLayersController } from "./interaction-layers";
import { absorbPanels, panelIdentityKey, rightPanelLayouts, tidyPanels, type PanelIdentity, type PanelIntent, type PanelLayout, type PanelLayoutStore, type PanelViewKey } from "./right-panel-layout";

export interface RightPanelEntry {
	id: string;
	title: string;
	root: HTMLElement;
	opener: HTMLElement | null;
	close(): void;
	/** An entry may offer a keyboard route from its tab into its controls. */
	focusContent?(): boolean;
	/** Only a live pinned widget has a return presentation. */
	unpin?(): void;
	unpinLabel?: string;
	/** Stable layout identity, distinct from this live DOM entry's ID. */
	identity?: PanelIdentity;
}
/** One of the panels side by side, as shown now. When there isn't room for them
 * all, the last ones are shown as part of the one before them. One whose tabs
 * aren't here leaves its space to that one too, or to the next if it is first. */
export interface RightPanelColumn {
	readonly id: number;
	readonly panels: readonly number[];
	readonly entries: readonly RightPanelEntry[];
	readonly active: string;
	/** What it asks for. It gets less when there isn't room. */
	readonly width: number;
}
/** The room there is, and how wide panels are until that is chosen. */
export interface PanelFrame { readonly total: number; readonly chromeMinimum: number; readonly base: number; readonly first: number }
interface PanelWidth { readonly id: number; readonly width: number }
const sum = (items: readonly number[]) => items.reduce((all, item) => all + item, 0);
interface PanelSnapshot {
	/** Every tab, left to right. */
	entries: readonly RightPanelEntry[];
	columns: readonly RightPanelColumn[];
	/** The shown tab of the panel used last. */
	active: string | null;
	visible: boolean;
	preferredWidth?: number;
}
export interface PanelOpening {
	readonly signal: AbortSignal;
	readonly intent: PanelIntent;
	readonly explicit: boolean;
	attach(entry: RightPanelEntry): void;
	fail(): void;
	dispose(): void;
}
const EMPTY: PanelSnapshot = { entries: [], columns: [], active: null, visible: false };
const regions = new WeakMap<HTMLElement, ReturnType<typeof createRightPanelState>>();
export const NATIVE_SIDE_PANEL = "native-side-question";
export const NATIVE_SIDE_PANEL_IDENTITY = [NATIVE_SIDE_PANEL] as const;
const entryKey = (entry: RightPanelEntry) => entry.identity ? panelIdentityKey(entry.identity) : `live:${entry.id}`;
const sameIdentity = (a: PanelIdentity, b: PanelIdentity) => panelIdentityKey(a) === panelIdentityKey(b);
const emptyLayout: PanelLayout = { entries: [], recent: [], active: null, visible: false };
const touch = (keys: readonly string[], key: string) => [...keys.filter(item => item !== key), key];
const NO_COLUMNS: ReadonlySet<number> = new Set();
const inPanel = ({ panel: _, ...intent }: PanelIntent, panel: number | undefined): PanelIntent => panel ? { ...intent, panel } : intent;
/** A new tab goes in `panel`. One already there stays in its own. */
function remember(layout: PanelLayout, intent: PanelIntent, panel: number): PanelLayout {
	const exists = layout.entries.some(entry => sameIdentity(entry.id, intent.id));
	return tidyPanels({ ...layout, entries: exists ? layout.entries.map(entry => sameIdentity(entry.id, intent.id) ? inPanel(intent, entry.panel) : entry) : [...layout.entries, inPanel(intent, panel)],
		recent: [...layout.recent.filter(id => !sameIdentity(id, intent.id)), intent.id], active: intent.id, visible: true,
		floating: layout.floating?.filter(entry => !sameIdentity(entry.id, intent.id)) });
}
/** `panels` are those shown together with the tab's own. */
function forget(layout: PanelLayout, id: PanelIdentity, panels?: readonly number[]): PanelLayout {
	const entries = layout.entries.filter(entry => !sameIdentity(entry.id, id));
	let recent = layout.recent.filter(entry => !sameIdentity(entry, id));
	if (layout.active && sameIdentity(layout.active, id)) {
		// The panel it was in stays the one used last while it has other tabs.
		const panelOf = (id: PanelIdentity) => layout.entries.find(entry => sameIdentity(entry.id, id))?.panel ?? 0;
		const near = panels ?? [panelOf(id)], next = recent.findLast(entry => near.includes(panelOf(entry)));
		if (next) recent = [...recent.filter(entry => entry !== next), next];
	}
	return tidyPanels({ ...layout, entries, recent, active: recent.at(-1) ?? null, visible: entries.length > 0 && layout.visible });
}
function float(layout: PanelLayout, intent: PanelIntent, panels?: readonly number[]): PanelLayout {
	return { ...forget(layout, intent.id, panels), floating: [...layout.floating?.filter(entry => !sameIdentity(entry.id, intent.id)) ?? [], inPanel(intent, undefined)] };
}

/** Private page-local registry. Live DOM and remembered opening intent have
 * separate lifetimes; only the latter can survive an exact page boundary. */
export function rightPanelState(region: HTMLElement, interaction: InteractionLayersController) {
	let state = regions.get(region);
	if (!state) { state = createRightPanelState(region, interaction); regions.set(region, state); }
	return state;
}
function createRightPanelState(region: HTMLElement, interaction: InteractionLayersController) {
	let snapshot = EMPTY;
	let order: string[] = [], recent: string[] = [];
	let layout = emptyLayout;
	let layoutKey: PanelViewKey | undefined;
	let layoutStore: PanelLayoutStore | undefined;
	let detachLayout: (() => void) | undefined;
	let updatingLayout = false;
	/** Whether the saved widths were read, after which the ones here lead. */
	let widthsRead = true;
	/** Panels whose width changed since it was last saved. */
	const dirtyWidths = new Set<number>();
	/** The panel each tab is in, by its key. */
	const placement = new Map<string, number>();
	/** Panels left to right, with the widths chosen for them. */
	let panelOrder: number[] = [];
	const panelWidths = new Map<number, number>();
	/** How many panels there is room for. */
	let capacity = Infinity;
	let frame: PanelFrame = { total: 0, chromeMinimum: 0, base: 352, first: 352 };
	// Use of a live fallback is page-local authority, not a saved selection.
	let usedEntry: string | null = null;
	const attachedIntents = new Map<string, PanelIntent>();
	const attempts = new Map<string, { generation: object; controller: AbortController; opening: PanelOpening; failed: boolean }>();
	const listeners = new Set<() => void>();
	let lastPageOpener: HTMLElement | null = null;
	let cancelPendingFocus: (() => void) | undefined;
	let completeTabFocus: (() => void) | undefined;
	let motionTimer: ReturnType<typeof setTimeout> | undefined;
	let pageLifetime: AbortSignal | undefined;
	let detachPageLifetime: (() => void) | undefined;
	let revealButton: HTMLButtonElement | null = null;
	// The page's open intent is independent of temporary desktop suppression.
	let wantsVisible = false;
	let narrow = false;
	let expandWindow: (() => void) | undefined;
	const focus = (element: HTMLElement | null) => {
		if (interaction.getTopLayerFor(region) || !interaction.isElementEligible(element)) return false;
		element!.focus({ preventScroll: true });
		return region.ownerDocument.activeElement === element;
	};
	const finishMotion = () => {
		if (motionTimer !== undefined) clearTimeout(motionTimer);
		motionTimer = undefined;
		region.removeAttribute("data-right-panel-motion");
		revealButton?.removeAttribute("data-right-panel-motion");
	};
	const beginMotion = () => {
		if (motionTimer !== undefined) clearTimeout(motionTimer);
		region.setAttribute("data-right-panel-motion", "");
		revealButton?.setAttribute("data-right-panel-motion", "");
		// CSS uses the sidebar's 200ms transition. A bounded fallback also
		// settles reduced-motion or a detached/nonpainted view.
		motionTimer = setTimeout(finishMotion, 220);
	};
	const syncReveal = () => {
		if (!revealButton) return;
		const hidden = snapshot.visible || !snapshot.entries.length;
		revealButton.toggleAttribute("data-right-panel-retained", snapshot.entries.length > 0);
		revealButton.hidden = hidden;
		revealButton.toggleAttribute("inert", hidden);
		if (hidden) revealButton.setAttribute("aria-hidden", "true"); else revealButton.removeAttribute("aria-hidden");
	};
	const panelOf = (entry: RightPanelEntry) => placement.get(entryKey(entry)) ?? 0;
	const preferredWidth = () => panelWidths.get(0) ?? layoutStore?.legacyWidth;
	const widthOf = (panel: number) => (panel ? panelWidths.get(panel) : preferredWidth()) ?? (panel ? frame.base : frame.first);
	const setWidth = (panel: number, width: number) => { panelWidths.set(panel, width); dirtyWidths.add(panel); };
	const columnsFor = (entries: readonly RightPanelEntry[], active: string | null): RightPanelColumn[] => {
		const live = new Set(entries.map(panelOf)), groups = groupPanels([...new Set([...panelOrder, ...live])], live, capacity);
		const widths = fitPanels(groups.map(panels => sum(panels.map(widthOf))), frame.chromeMinimum);
		return groups.map((panels, index) => {
			const shown = panels.flatMap(id => entries.filter(entry => panelOf(entry) === id));
			return { id: panels.find(id => live.has(id))!, panels, entries: shown, active: shown.some(entry => entry.id === active) ? active! : activeFor(shown)!, width: widths[index]! };
		});
	};
	const shownWidths = (wanted: readonly number[]) => frame.total ? panelColumnWidths(wanted, frame.total, frame.chromeMinimum) : wanted;
	/** The widths after `change`, for panels `ids` of which `live` have tabs to show.
	 * While there isn't room for what they ask, the change is made to what is
	 * shown, and they ask for as much together as before. */
	const reshape = (ids: readonly number[], live: ReadonlySet<number>, change: (panels: readonly PanelWidth[]) => readonly PanelWidth[], near: readonly number[] = []): PanelWidth[] => {
		const { columns } = snapshot, groups = groupPanels(ids, live, capacity), wanted = columns.map(column => column.width);
		const apply = (widths: readonly number[]) => {
			const changed = new Map(change(columns.length ? shareWidths(columns.map(column => column.panels.map(id => ({ id, width: widthOf(id) }))), widths) : panelOrder.map(id => ({ id, width: widthOf(id) }))).map(panel => [panel.id, panel]));
			const panels = (groups.length ? groups : [ids]).map(group => group.map(id => changed.get(id) ?? { id, width: widthOf(id) })), sums = panels.map(items => sum(items.map(item => item.width)));
			return { panels, widths: groups.length ? fitPanels(sums, frame.chromeMinimum, groups.map(group => group.some(id => near.includes(id)))) : sums };
		};
		const asked = apply(wanted), seen = apply(shownWidths(wanted));
		if (!groups.length || shownWidths(asked.widths).every((width, index) => Math.abs(width - seen.widths[index]!) < 0.01)) return shareWidths(asked.panels, asked.widths);
		const min = panelMinimums(groups.length, frame.chromeMinimum), more = (sum(asked.widths) - sum(seen.widths)) / (sum(seen.widths) - sum(min));
		return shareWidths(seen.panels, seen.widths.map((width, index) => width + (width - min[index]!) * more));
	};
	/** Sets widths by shown panel, and makes the others ask for what they got. */
	const chooseWidths = (widths?: ReadonlyMap<number, number>) => {
		for (const { id, panels, width } of snapshot.columns) {
			for (const panel of shareWidths([panels.map(id => ({ id, width: widthOf(id) }))], [widths?.get(id) ?? width])) {
				if (widths?.has(id) || Math.abs(panel.width - widthOf(panel.id)) > 0.01) setWidth(panel.id, panel.width);
			}
		}
	};
	/** Whether panels shown as `groups` take the same places as now. Then what
	 * they are raised to for a minimum stays temporary. */
	const samePlaces = (groups: readonly (readonly number[])[], width: (panel: number) => number) => groups.length === snapshot.columns.length
		&& groups.every((panels, index) => Math.abs(sum(panels.map(width)) - sum(snapshot.columns[index]!.panels.map(widthOf))) < 0.01);
	/** Before a change after which only `live` panels have tabs to show. */
	const keepWidths = (live: ReadonlySet<number>) => {
		const groups = groupPanels(panelOrder, live, capacity);
		if (groups.length && !samePlaces(groups, widthOf)) chooseWidths();
	};
	/** The panels with tabs, also ones that aren't here yet or that this build doesn't know. */
	const keptPanels = () => new Set([...placement.values(), ...layout.newerPanels ?? []]);
	/** Closes the panels without tabs, and tells whether there were any. */
	const settlePanels = () => {
		const kept = keptPanels(), ids = panelOrder.filter(id => kept.has(id));
		if (ids.length === panelOrder.length) return false;
		if (ids.length) {
			const live = new Set(snapshot.entries.flatMap(entry => placement.get(entryKey(entry)) ?? []));
			const absorb = (panels: readonly PanelWidth[]) => absorbPanels(panels, id => kept.has(id));
			const own = absorb(panelOrder.map(id => ({ id, width: widthOf(id) }))), widths = new Map(own.map(panel => [panel.id, panel.width]));
			for (const { id, width } of samePlaces(groupPanels(ids, live, capacity), id => widths.get(id)!) ? own : reshape(ids, live, absorb)) setWidth(id, width);
		} else if (panelOrder.length > 1 || panelOrder[0]) {
			// The next panel to open is as wide as they were.
			setWidth(0, sum(panelOrder.map(widthOf)));
		}
		panelOrder = ids;
		return true;
	};
	/** The tab that has focus, or whose Close button has. */
	const focusedTab = () => region.ownerDocument.activeElement?.closest<HTMLElement>("[data-right-panel-tab-slot]")?.dataset.rightPanelTabSlot;
	const inOrder = (entries: readonly RightPanelEntry[]) => [...entries].sort((a, b) => order.indexOf(entryKey(a)) - order.indexOf(entryKey(b)));
	/** The shown panels whose tabs, or which of them is shown, publishing this changes. */
	const changedColumns = (entries: readonly RightPanelEntry[], active: string | null): ReadonlySet<number> => {
		const next = columnsFor(inOrder(entries), active), tabs = (column: RightPanelColumn | undefined) => column && JSON.stringify([column.active, column.entries.map(entry => entry.id)]);
		return new Set(snapshot.columns.filter(column => tabs(column) !== tabs(next.find(item => item.id === column.id))).map(column => column.id));
	};
	const columnOf = (id: string | null | undefined) => snapshot.columns.find(column => column.entries.some(entry => entry.id === id));
	const isShown = (id: string) => snapshot.visible && columnOf(id)?.active === id;
	const entryOf = (id: string | null | undefined) => snapshot.entries.find(entry => entry.id === id);
	/** The panel an element of this region is in, else the one used last. */
	const columnAt = (element: Element | null) => {
		const id = region.contains(element) ? element?.closest<HTMLElement>("[data-right-panel-in]")?.dataset.rightPanelIn : undefined;
		return snapshot.columns.find(column => String(column.id) === id) ?? columnOf(snapshot.active);
	};
	const panelsWith = (identity: PanelIdentity) => columnOf(snapshot.entries.find(entry => entry.identity && sameIdentity(entry.identity, identity))?.id)?.entries.map(panelOf);
	/** The tab that showing `id` hides. */
	const hiddenBy = (id: string | null) => { const shown = columnOf(id)?.active; return shown === id ? undefined : entryOf(shown); };
	const placeNew = (key: string) => {
		if (placement.has(key)) return;
		const used = entryOf(snapshot.active);
		placement.set(key, used ? panelOf(used) : panelOrder[0] ?? 0);
	};
	const syncPanels = () => {
		for (const { id, panel = 0 } of layout.entries) placement.set(panelIdentityKey(id), panel);
		const saved = layout.panels?.map(panel => panel.id) ?? (layout.entries.length || layout.newerPanels?.length ? [0] : []);
		const live = new Set(snapshot.entries.map(panelOf)), kept = panelOrder.filter(id => saved.includes(id) || live.has(id));
		panelOrder = String(kept.filter(id => saved.includes(id))) === String(saved) ? kept : [...saved, ...kept.filter(id => !saved.includes(id))];
		if (widthsRead) return;
		widthsRead = layoutStore?.ready ?? true;
		for (const { id, width } of [...layout.panels ?? [], { id: 0, width: layout.width }]) if (width !== undefined && !dirtyWidths.has(id)) panelWidths.set(id, width);
	};
	/** The saved panels with the widths they have here. Tabs that aren't saved
	 * leave the width of their panels to the others. */
	const withWidths = (previous: PanelLayout, ids: readonly number[] = panelOrder, widths: ReadonlyMap<number, number> = panelWidths): PanelLayout => {
		const saved = previous.panels?.map(panel => panel.id) ?? [0];
		// Saved panels that weren't read yet stay as they are.
		if ([...previous.entries.map(({ panel = 0 }) => panel), ...previous.newerPanels ?? []].some(id => !ids.includes(id))) ids = saved;
		const width = widths.get(0) ?? previous.width;
		return tidyPanels({ ...previous, ...(width !== undefined && { width }), panels: ids.map(id => {
			const width = id ? widths.get(id) ?? previous.panels?.find(panel => panel.id === id)?.width : undefined;
			return { id, ...(width !== undefined && { width }) };
		}) });
	};
	/** The saved layout with its tabs ordered and placed as they are here. */
	const arrange = (previous: PanelLayout): PanelLayout => {
		const at = (entry: PanelIntent) => order.indexOf(panelIdentityKey(entry.id));
		return withWidths({ ...previous, entries: previous.entries.map(entry => inPanel(entry, placement.get(panelIdentityKey(entry.id)) ?? entry.panel)).sort((a, b) => at(a) - at(b)) });
	};
	const publish = (entries: readonly RightPanelEntry[], active: string | null, visible = snapshot.visible, animate = false) => {
		const columns = columnsFor(inOrder(entries), active);
		entries = columns.flatMap(column => column.entries);
		visible &&= entries.length > 0 && !narrow;
		if (visible !== snapshot.visible) {
			if (animate && entries.length && !narrow) beginMotion(); else finishMotion();
		} else if (!entries.length) finishMotion();
		for (const entry of entries) {
			const column = columns.findIndex(item => item.entries.includes(entry));
			const hidden = columns[column]!.active !== entry.id;
			// Panels are grid columns, so a tab changes panel without its content
			// moving in the DOM, which would reload a frame in it.
			entry.root.style.gridColumn = String(column + 1);
			entry.root.style.gridRow = "2";
			entry.root.dataset.rightPanelIn = String(columns[column]!.id);
			entry.root.id = `${region.id}-entry-${entry.id}`;
			entry.root.setAttribute("role", "tabpanel");
			entry.root.setAttribute("aria-labelledby", `${region.id}-tab-${entry.id}`);
			entry.root.hidden = hidden;
			entry.root.style.display = hidden ? "none" : "";
			entry.root.toggleAttribute("inert", hidden);
			if (hidden) entry.root.setAttribute("aria-hidden", "true");
			else entry.root.removeAttribute("aria-hidden");
		}
		const focused = region.ownerDocument.activeElement, tab = focusedTab();
		const from = region.contains(focused) && focused!.closest("[data-right-panel-header]") ? columnAt(focused) : undefined, kept = from && captureRetirement(undefined);
		snapshot = { entries, columns, active, visible, preferredWidth: preferredWidth() };
		// Publish eligibility synchronously, before dependent widget/menu listeners.
		region.toggleAttribute("data-right-panel-retained", entries.length > 0);
		region.hidden = !visible;
		region.toggleAttribute("inert", !visible);
		if (visible) region.removeAttribute("aria-hidden"); else region.setAttribute("aria-hidden", "true");
		syncReveal();
		for (const listener of listeners) listener();
		if (!from || !kept || !visible) return;
		// React replaces a tab that changes panel, and the Unpin of the tab shown
		// there. The new tab gets the focus, or else the content does.
		const now = columns.find(column => column.id === from.id);
		if (tab ? columnOf(tab) && columnOf(tab) !== now : focused!.closest("[data-right-panel-native-pin], [data-right-panel-unpin]") && now?.active !== from.active) retire({ ...kept, moveFocus: true }, null, true, tab);
	};
	/** Whether an element is in the header of one of these panels. */
	const inHeader = (element: Element | null, headers: ReadonlySet<number>) => region.contains(element) && headers.has(Number(element?.closest<HTMLElement>("[data-right-panel-header]")?.dataset.rightPanelIn));
	const anchoredToPanel = (layers: readonly InteractionLayer[], entry: RightPanelEntry | undefined, wholeRegion = false, headers: ReadonlySet<number> = NO_COLUMNS) => {
		const belongs = (layer: InteractionLayer, seen = new Set<InteractionLayer>()): boolean => {
			// A whole-pane picker retains a panel origin just like an anchored
			// popup. Retiring that origin closes the picker, not global dialogs.
			const anchoredPicker = layer.kind === "view" && layer.rootRef.current?.hasAttribute("data-plugin-knowledge-picker-pane");
			if ((!entry && !wholeRegion && !headers.size) || (layer.kind !== "popup" && !anchoredPicker) || seen.has(layer)) return false;
			seen.add(layer);
			const anchor = layer.anchorRef?.current;
			if (anchor && ((wholeRegion ? region : entry?.root)?.contains(anchor) || inHeader(anchor, headers))) return true;
			const owner = interaction.ownerOf(anchor ?? null) ?? (layer.ownerId ? interaction.getLayer(layer.ownerId) : undefined);
			return !!owner && belongs(owner, seen);
		};
		return layers.filter(layer => belongs(layer));
	};
	// Capture ownership BEFORE publishing: a panel listener may dispose a
	// portaled menu synchronously, and its nested anchors can disappear with it.
	// `headers` are the panels whose header changes; the others keep their menus and focus.
	const captureRetirement = (entry: RightPanelEntry | undefined, { chromeChanges = false, wholeRegion = false, includeReveal = false, headers = NO_COLUMNS, retireTabsExcept = undefined as string | null | undefined } = {}) => {
		const layers = interaction.getSnapshot();
		const anchoredLayers = anchoredToPanel(layers, entry, wholeRegion, headers);
		const focused = region.ownerDocument.activeElement;
		const focusedSlot = (focused as Element | null)?.closest?.<HTMLElement>("[data-right-panel-tab-slot]")?.dataset.rightPanelTabSlot;
		const disappearingChrome = chromeChanges && inHeader(focused, headers) && (!!focusedSlot && (retireTabsExcept !== undefined ? focusedSlot !== retireTabsExcept : focusedSlot === entry?.id) ||
			!!(focused as Element | null)?.closest?.("[data-right-panel-more]") || entry?.id === NATIVE_SIDE_PANEL && !!(focused as Element | null)?.closest?.("[data-right-panel-native-pin]") ||
			!!entry?.unpin && !!(focused as Element | null)?.closest?.("[data-right-panel-unpin]"));
		const moveFocus = disappearingChrome || (wholeRegion && region.contains(focused)) || (includeReveal && focused === revealButton && !!revealButton) ||
			!!entry?.root.contains(focused) || anchoredLayers.some(layer => layer.rootRef.current?.contains(focused));
		return { layers, anchoredLayers, focused, moveFocus, revision: interaction.getFocusRevision(), lifetime: pageLifetime };
	};
	const retire = (capture: ReturnType<typeof captureRetirement>, opener: HTMLElement | null = null, restore = true, tabId?: string) => {
		for (const layer of [...capture.anchoredLayers].reverse()) {
			if (interaction.getLayer(layer.id) === layer) interaction.requestClose(layer.id, "dismiss");
		}
		if (!restore) { cancelPendingFocus?.(); return; }
		if (!capture.moveFocus && !tabId) return;
		cancelPendingFocus?.();
		const doc = region.ownerDocument;
		const current = () => region.isConnected && pageLifetime === capture.lifetime && !capture.lifetime?.aborted && interaction.getFocusRevision() === capture.revision &&
			(doc.activeElement === capture.focused || doc.activeElement === doc.body || !doc.activeElement) &&
			interaction.getSnapshot().every(layer => capture.layers.includes(layer));
		let canceled = false, unsubscribe: (() => void) | undefined;
		const afterCommit = () => restoreFocus(true);
		const cancel = () => {
			canceled = true; unsubscribe?.();
			if (cancelPendingFocus === cancel) cancelPendingFocus = undefined;
			if (completeTabFocus === afterCommit) completeTabFocus = undefined;
		};
		const restoreFocus = (committed = false) => {
			if (canceled) return;
			if (!current()) { cancel(); return; }
			const active = snapshot.entries.find(item => item.id === snapshot.active);
			if (tabId && snapshot.visible && active?.id === tabId) {
				const tab = doc.getElementById(`${region.id}-tab-${tabId}`);
				if (!committed && (!interaction.isElementEligible(tab) || !inHeader(tab, new Set([columnOf(tabId)!.id])))) {
					// The next React commit reveals a tab from the overflow, or
					// replaces one that changed panel. Keep the exact focus authority.
					completeTabFocus = afterCommit; cancelPendingFocus = cancel; return;
				}
				if (focus(tab)) { cancel(); return; }
			}
			cancel();
			if (focus(snapshot.visible ? active?.root ?? opener : snapshot.entries.length ? revealButton : opener) || focus(lastPageOpener)) return;
			const body = region.parentElement?.querySelector<HTMLElement>("[data-page-main-body]") ?? region.parentElement;
			const mainCover = interaction.getTopLayer();
			if (body && mainCover?.kind === "view" && body.contains(mainCover.rootRef.current)) {
				// If the last companion closes beside a main cover and its old
				// opener is covered, return to the surviving foreground view.
				mainCover.focusInitial?.();
			} else if (body && !mainCover && interaction.isElementEligible(body)) {
				if (!body.hasAttribute("tabindex")) body.tabIndex = -1;
				focus(body);
			}
		};
		if (!capture.anchoredLayers.length) { restoreFocus(); return; }
		// Popup unregister can precede React's DOM/coverage cleanup. Wait for
		// the exact retiring layers, then give that commit a microtask to settle.
		// Any new layer or actual focus movement revokes this transition's claim.
		const check = () => {
			if (!current()) { cancel(); return; }
			if (capture.anchoredLayers.some(layer => interaction.getLayer(layer.id) === layer)) return;
			queueMicrotask(() => restoreFocus());
		};
		cancelPendingFocus = cancel;
		unsubscribe = interaction.subscribe(check);
		check();
	};
	const currentPage = () => !pageLifetime?.aborted;
	const canPresentPin = (signal: AbortSignal) => pageLifetime === signal && !signal.aborted && region.isConnected && !narrow;
	const savedMutation = (mutate: (previous: PanelLayout) => PanelLayout) => {
		if (!layoutKey || !layoutStore || !currentPage()) return;
		updatingLayout = true;
		try { layoutStore.update(layoutKey, mutate); layout = layoutStore.get(layoutKey); }
		finally { updatingLayout = false; }
	};
	const saveVisibility = (visible: boolean) => savedMutation(previous => ({ ...previous, visible: visible && previous.entries.length > 0 }));
	const saveSelection = (entry: RightPanelEntry) => {
		if (entry.unpin && !entry.identity) return; // An ad hoc pin does not select or reveal a saved intent.
		const intent = attachedIntents.get(entryKey(entry));
		savedMutation(previous => intent ? remember(previous, intent, panelOf(entry)) : { ...previous, visible: previous.entries.length > 0 });
	};
	const activeFor = (entries: readonly RightPanelEntry[]) => {
		for (const key of [...recent].reverse()) {
			const entry = entries.find(item => entryKey(item) === key);
			if (entry) return entry.id;
		}
		return entries.at(-1)?.id ?? null;
	};
	const trackUse = (event: Event) => {
		if (!event.isTrusted || !currentPage() || !snapshot.visible || !snapshot.active) return;
		const target = event.target as Node | null;
		if (!target || typeof target.nodeType !== "number") return;
		// The panel the learner is in is where new tabs open and shortcuts act.
		if (snapshot.columns.length > 1) {
			const used = columnOf(snapshot.active);
			const column = region.contains(target) ? columnAt(target as Element) : snapshot.columns.find(item => item !== used &&
				anchoredToPanel(interaction.getSnapshot(), entryOf(item.active)).some(layer => layer.rootRef.current?.contains(target)));
			if (column && column !== used) {
				const entry = entryOf(column.active)!;
				usedEntry = null;
				recent = touch(recent, entryKey(entry));
				saveSelection(entry);
				publish(snapshot.entries, entry.id);
			}
		}
		if (event.type === "focusin" || snapshot.active === usedEntry) return;
		const entry = entryOf(snapshot.active);
		if (!entry) return;
		const slot = (target as Element).closest?.<HTMLElement>("[data-right-panel-tab-slot]");
		if (entry.root.contains(target) || (region.contains(slot ?? null) && slot?.dataset.rightPanelTabSlot === entry.id) ||
			anchoredToPanel(interaction.getSnapshot(), entry).some(layer => layer.rootRef.current?.contains(target))) usedEntry = entry.id;
	};
	const passiveActiveFor = (entries: readonly RightPanelEntry[]) => {
		const next = activeFor(entries);
		const current = entries.find(entry => entry.id === snapshot.active);
		if (!current || next === current.id) return next;
		// A delayed source still attaches below, but must not inert a live
		// fallback that the learner has started using. Check actual ownership
		// too, in case focus predates the event observer or a portal attached.
		if (usedEntry === current.id || (snapshot.visible && captureRetirement(current, { headers: changedColumns(entries, next), chromeChanges: true, retireTabsExcept: next }).moveFocus)) {
			usedEntry = current.id;
			return current.id;
		}
		return next;
	};
	// Reconcile saved keys without reordering live ephemeral tabs. A late
	// startup read can insert older saved keys ahead of an explicit opening.
	const mergeKeys = (keys: readonly string[], saved: readonly string[]) => {
		const live = new Set(snapshot.entries.map(entryKey));
		const wanted = new Set(saved);
		const next = keys.filter(key => wanted.has(key) || live.has(key));
		for (let index = saved.length - 1; index >= 0; index--) {
			const key = saved[index]!;
			if (next.includes(key)) continue;
			const before = saved[index + 1];
			const position = before === undefined ? -1 : next.indexOf(before);
			if (position >= 0) next.splice(position, 0, key);
			else {
				const earlier = saved.slice(0, index).reverse().find(item => next.includes(item));
				// All newly loaded saved keys predate an explicit live-only
				// opening made while storage was pending.
				next.splice(earlier === undefined ? 0 : next.indexOf(earlier) + 1, 0, key);
			}
		}
		let index = 0;
		return next.map(key => wanted.has(key) ? saved[index++]! : key);
	};
	const syncSavedLayout = () => {
		if (!layoutKey || !layoutStore || updatingLayout || !currentPage()) return;
		layout = layoutStore.get(layoutKey);
		order = mergeKeys(order, layout.entries.map(entry => panelIdentityKey(entry.id)));
		recent = mergeKeys(recent, layout.recent.map(panelIdentityKey));
		const known = new Set([...snapshot.entries.map(entryKey), ...layout.entries.map(entry => panelIdentityKey(entry.id))]);
		for (const key of placement.keys()) if (!known.has(key)) placement.delete(key);
		settlePanels();
		syncPanels();
		if (!snapshot.entries.some(entry => entry.unpin && !entry.identity) && (layout.entries.length || !snapshot.entries.some(entry => !entry.identity))) wantsVisible = layout.visible;
		const active = passiveActiveFor(snapshot.entries);
		const retirement = active !== snapshot.active || (snapshot.visible && !wantsVisible)
			? captureRetirement(wantsVisible ? hiddenBy(active) : entryOf(snapshot.active), { wholeRegion: !wantsVisible, headers: changedColumns(snapshot.entries, active), chromeChanges: active !== snapshot.active, retireTabsExcept: active }) : undefined;
		publish(snapshot.entries, active, wantsVisible);
		if (retirement) retire(retirement, null, false);
	};
	const select = (id: string, focusTab = false, animate = false) => {
		const entry = snapshot.entries.find(item => item.id === id);
		if (!entry) return;
		usedEntry = null;
		wantsVisible = true;
		saveSelection(entry);
		recent = touch(recent, entryKey(entry));
		if (snapshot.active === id && (snapshot.visible || narrow)) return;
		const retirement = captureRetirement(hiddenBy(id), { includeReveal: !snapshot.visible, headers: changedColumns(snapshot.entries, id), chromeChanges: snapshot.active !== id, retireTabsExcept: id });
		publish(snapshot.entries, id, true, animate);
		retire(retirement, null, true, focusTab ? id : undefined);
	};
	const attach = (entry: RightPanelEntry, explicit: boolean) => {
		if (!currentPage()) return;
		const key = entryKey(entry);
		if (!order.includes(key)) order.push(key);
		if (!recent.includes(key)) recent.push(key);
		placeNew(key);
		if (!panelOrder.includes(placement.get(key)!)) panelOrder.push(placement.get(key)!);
		if (explicit) {
			usedEntry = null;
			finishMotion(); wantsVisible = true; recent = touch(recent, key);
			// A legacy opening has no saved identity, but its explicit Show
			// still wins over an older hidden preference arriving asynchronously.
			if (!entry.identity && !entry.unpin) saveVisibility(true);
			if (entry.opener && !region.contains(entry.opener) && interaction.isElementEligible(entry.opener)) lastPageOpener = entry.opener;
		}
		const entries = [...snapshot.entries.filter(item => item.id !== entry.id), entry];
		const active = explicit ? activeFor(entries) : passiveActiveFor(entries);
		const shown = active === entry.id ? columnsFor(inOrder(entries), active).find(column => column.active === active)!.entries
			.find(item => item.id !== active && snapshot.columns.some(column => column.active === item.id)) : hiddenBy(active);
		const retirement = active !== snapshot.active ? captureRetirement(shown, { chromeChanges: true, includeReveal: !snapshot.visible, headers: changedColumns(entries, active), retireTabsExcept: active }) : undefined;
		publish(entries, active, wantsVisible);
		// A move owns its own focus handoff. Retire the other tab's
		// popups, but don't jump focus ahead of the moved content.
		if (retirement) retire(retirement, null, explicit && !entry.unpin);
	};
	const rememberIntent = (intent: PanelIntent) => {
		const key = panelIdentityKey(intent.id);
		placeNew(key);
		if (!order.includes(key)) order.push(key);
		savedMutation(previous => arrange(remember(previous, intent, placement.get(key)!)));
		recent = touch(recent, key);
		wantsVisible = true;
	};
	const flushWidth = () => {
		if (!dirtyWidths.size || !layoutKey || !layoutStore) return;
		const ids = [...panelOrder], widths = new Map(panelWidths);
		dirtyWidths.clear();
		// Page cleanup may already have fired the exact signal: the final user
		// drag still belongs to this key, never the successor's boundary.
		updatingLayout = true;
		try { layoutStore.update(layoutKey, previous => withWidths(previous, ids, widths)); layout = layoutStore.get(layoutKey); }
		finally { updatingLayout = false; }
	};
	const remove = (id: string, restoreFocus = true) => {
		const entry = snapshot.entries.find(item => item.id === id);
		if (!entry) return;
		if (usedEntry === id) usedEntry = null;
		finishMotion();
		const key = entryKey(entry);
		if (currentPage()) keepWidths(new Set(snapshot.entries.filter(item => item !== entry).map(panelOf)));
		attachedIntents.delete(key);
		if (!entry.identity || !layout.entries.some(item => sameIdentity(item.id, entry.identity!))) {
			recent = recent.filter(item => item !== key); order = order.filter(item => item !== key); placement.delete(key);
			if (currentPage()) { settlePanels(); flushWidth(); }
		}
		const remaining = snapshot.entries.filter(item => item.id !== id);
		// Its panel stays the one used last while it has other tabs.
		const active = snapshot.active === id ? activeFor(columnOf(id)!.entries.filter(item => item.id !== id)) ?? activeFor(remaining) : snapshot.active;
		const heir = remaining.find(item => item.id === active);
		if (snapshot.active === id && heir && !recent.includes(key)) recent = touch(recent, entryKey(heir));
		const retirement = captureRetirement(entry, { chromeChanges: true, headers: changedColumns(remaining, active), wholeRegion: snapshot.entries.length === 1, includeReveal: !snapshot.visible && snapshot.entries.length === 1,
			retireTabsExcept: snapshot.active === id ? active : undefined });
		if (!remaining.length && !layout.entries.length) wantsVisible = false;
		publish(remaining, active, wantsVisible);
		retire(retirement, entry.opener, restoreFocus && currentPage());
	};
	const forgetIntent = (identity: PanelIdentity, bothPlacements = false) => {
		if (!currentPage()) return;
		savedMutation(previous => {
			const next = forget(previous, identity, panelsWith(identity));
			return bothPlacements ? { ...next, floating: next.floating?.filter(entry => !sameIdentity(entry.id, identity)) } : next;
		});
		const key = panelIdentityKey(identity), attempt = attempts.get(key);
		attempts.delete(key);
		// Retire the live root before aborting its content; focus and picker
		// ownership must be captured while the root is still connected.
		const entry = snapshot.entries.find(item => entryKey(item) === key);
		if (entry) remove(entry.id);
		attempt?.controller.abort();
		order = order.filter(item => item !== key); recent = recent.filter(item => item !== key);
		if (placement.delete(key) && settlePanels()) { flushWidth(); publish(snapshot.entries, snapshot.active); }
	};
	/** Puts a tab in `panel`, before the tab `before` or last, and shows it. */
	const move = (entry: RightPanelEntry, panel: number, before?: RightPanelEntry) => {
		const key = entryKey(entry), next = order.filter(item => item !== key);
		const last = next.findLastIndex(item => placement.get(item) === panel);
		next.splice(before ? next.indexOf(entryKey(before)) : last < 0 ? next.length : last + 1, 0, key);
		const target = snapshot.columns.find(column => column.panels.includes(panel)), hides = target && target.active !== entry.id ? entryOf(target.active) : undefined;
		order = next;
		placement.set(key, panel);
		settlePanels();
		finishMove(entry, hides);
	};
	/** Saves and shows where the tabs are now, with this one shown. */
	const finishMove = (entry: RightPanelEntry, hides?: RightPanelEntry) => {
		recent = touch(recent, entryKey(entry));
		const retirement = captureRetirement(hides, { chromeChanges: true, headers: changedColumns(snapshot.entries, entry.id), retireTabsExcept: entry.id });
		usedEntry = null;
		savedMutation(arrange);
		flushWidth();
		saveSelection(entry);
		publish(snapshot.entries, entry.id);
		retire(retirement);
	};
	/** What giving a tab its own panel on that side of a shown one would do: open
	 * it, nothing as the tab is already there, or need more room than there is.
	 * Right of panels joined for lack of room, it would be joined to them too. */
	const splitResult = (id: string, column: number, side: "left" | "right"): "opens" | "same" | "full" => {
		const from = snapshot.columns.findIndex(item => item.entries.some(entry => entry.id === id)), to = snapshot.columns.findIndex(item => item.id === column);
		if (from < 0 || to < 0) return "same";
		const alone = snapshot.columns[from]!.entries.length === 1;
		if (alone && (from === to || from === to + (side === "left" ? -1 : 1))) return "same";
		if (side === "right" && new Set(snapshot.columns[to]!.entries.map(panelOf)).size > 1) return "full";
		return snapshot.columns.length + (alone ? 0 : 1) <= capacity ? "opens" : "full";
	};
	/** The panels after such a split, left to right. The new one gets half of the
	 * one split, and one that empties leaves its width to the one beside it. */
	const splitPanels = (id: string, column: number, side: "left" | "right") => {
		const entry = entryOf(id), target = snapshot.columns.find(item => item.id === column);
		if (!entry || !target || splitResult(id, column, side) !== "opens") return;
		const panel = 1 + Math.max(0, ...panelOrder, ...keptPanels()), beside = side === "left" ? target.panels[0]! : target.panels.at(-1)!;
		const key = entryKey(entry), kept = new Set([panel, ...layout.newerPanels ?? [], ...[...placement].flatMap(([item, at]) => item === key ? [] : [at])]);
		const insert = (items: readonly number[]) => items.flatMap(item => item !== beside ? [item] : side === "left" ? [panel, item] : [item, panel]);
		const ids = insert(panelOrder).filter(id => kept.has(id)), live = new Set([panel, ...snapshot.entries.filter(item => item !== entry).map(panelOf)]);
		const groups = groupPanels(ids, live, capacity), at = groups.findIndex(group => group.includes(panel));
		const widths = reshape(ids, live, panels => {
			const width = new Map(panels.map(item => [item.id, item.width])), half = sum(target.panels.map(id => width.get(id)!)) / 2;
			width.set(panel, half);
			// A panel whose tabs aren't here may now be shown with the new one.
			const all = [panel, ...target.panels].filter(id => kept.has(id)), beside = all.filter(id => groups[at]!.includes(id));
			for (const part of [beside, all.filter(id => !beside.includes(id))]) for (const { id, width: share } of shareWidths([part.map(id => ({ id, width: width.get(id)! }))], [half])) width.set(id, share);
			return absorbPanels(insert(panels.map(item => item.id)).filter(id => kept.has(id) || !target.panels.includes(id)).map(id => ({ id, width: width.get(id)! })), id => kept.has(id));
		}, [panel, ...target.panels]);
		return { entry, panel, ids, widths };
	};
	return {
		region,
		/** Activity can retain this DOM registry across page entries. Bind focus
		 * authority to the exact live boundary, not the region's connectivity. */
		bindPageLifetime(signal: AbortSignal, key?: PanelViewKey) {
			if (pageLifetime === signal) return;
			cancelPendingFocus?.(); finishMotion(); flushWidth(); detachLayout?.(); detachPageLifetime?.();
			lastPageOpener = null;
			usedEntry = null;
			pageLifetime = signal;
			layoutKey = key; layoutStore = key ? rightPanelLayouts(region.ownerDocument) : undefined;
			layout = key && layoutStore ? layoutStore.get(key) : emptyLayout;
			order = layout.entries.map(entry => panelIdentityKey(entry.id)); recent = layout.recent.map(panelIdentityKey);
			dirtyWidths.clear(); widthsRead = false;
			panelWidths.clear(); panelOrder = [];
			const live = new Set(snapshot.entries.map(entryKey));
			for (const item of placement.keys()) if (!live.has(item)) placement.delete(item);
			syncPanels();
			wantsVisible = layout.visible;
			publish(snapshot.entries, activeFor(snapshot.entries), wantsVisible);
			detachLayout = layoutStore?.subscribe(syncSavedLayout);
			// Capture before plugin handlers can stop propagation, including
			// interactions in panel-owned controls portaled outside the split.
			// Scripted focus can emit trusted focusin; only actual current
			// focus (checked at passive activation) is authority on its own.
			const useEvents = ["pointerdown", "click", "keydown", "input", "change", "focusin"];
			const doc = region.ownerDocument;
			for (const type of useEvents) doc.addEventListener(type, trackUse, true);
			const stopTracking = () => { for (const type of useEvents) doc.removeEventListener(type, trackUse, true); };
			const expire = () => {
				if (pageLifetime !== signal) return;
				stopTracking(); usedEntry = null;
				detachLayout?.(); detachLayout = undefined; flushWidth();
				cancelPendingFocus?.(); finishMotion();
				for (const attempt of attempts.values()) attempt.controller.abort();
				attempts.clear();
			};
			signal.addEventListener("abort", expire, { once: true });
			detachPageLifetime = () => { stopTracking(); signal.removeEventListener("abort", expire); };
			if (signal.aborted) expire();
		},
		getLayout: () => layout,
		getPageLifetime: () => pageLifetime,
		isLayoutReady: () => layoutStore?.ready ?? true,
		/** Widths by shown panel, as far as they changed. Joined ones share theirs. */
		setWidths(widths: ReadonlyMap<number, number>, commit = true) {
			chooseWidths(widths);
			for (const [id, width] of widths) if (!snapshot.columns.some(column => column.id === id)) setWidth(id, width);
			if (commit) flushWidth();
			publish(snapshot.entries, snapshot.active, snapshot.visible);
		},
		flushWidth,
		/** Native/host adapters attach their own live roots to the same logical
		 * intent as plugin factories. Reattachment never selects or reveals. */
		attachRemembered(entry: RightPanelEntry, intent: PanelIntent, explicit: boolean) {
			if (explicit) rememberIntent(intent);
			attachedIntents.set(panelIdentityKey(intent.id), intent);
			attach({ ...entry, identity: intent.id }, explicit);
		},
		/** Replace source metadata without turning an async content switch into
		 * a new selection or undoing a more recent explicit Hide. */
		updateIntent(intent: PanelIntent) {
			if (attachedIntents.has(panelIdentityKey(intent.id))) attachedIntents.set(panelIdentityKey(intent.id), intent);
			savedMutation(previous => ({ ...previous, entries: previous.entries.map(entry => sameIdentity(entry.id, intent.id) ? inPanel(intent, entry.panel) : entry) }));
		},
		forgetIntent,
		/** Explicit placement: remember the floating opening and remove its pin
		 * in the same store mutation. The adapter owns the live DOM move. */
		rememberFloating(intent: PanelIntent) { savedMutation(previous => float(previous, intent, panelsWith(intent.id))); },
		updateFloating(intent: PanelIntent) {
			savedMutation(previous => ({ ...previous, floating: previous.floating?.map(entry => sameIdentity(entry.id, intent.id) ? intent : entry) }));
		},
		forgetFloating(identity: PanelIdentity) {
			savedMutation(previous => ({ ...previous, floating: previous.floating?.filter(entry => !sameIdentity(entry.id, identity)) }));
		},
		/** Start one mount attempt per exact page and source generation. Failed
		 * attempts retain intent but don't retry on unrelated store publishes. */
		requestRemembered(intent: PanelIntent, generation: object, mount: (opening: PanelOpening) => void, signal?: AbortSignal, explicit = false): { dispose(): void } {
			const inert = { dispose() {} };
			if (!currentPage() || signal?.aborted) return inert;
			const key = panelIdentityKey(intent.id);
			if (!explicit && !layout.entries.some(entry => sameIdentity(entry.id, intent.id))) return inert;
			let previous = attempts.get(key);
			if (explicit) {
				rememberIntent(intent);
				const entry = snapshot.entries.find(item => entryKey(item) === key);
				if (entry) select(entry.id);
			} else if (!previous && snapshot.entries.some(item => entryKey(item) === key)) return inert;
			if (previous?.generation === generation && (!explicit || !previous.failed && !previous.controller.signal.aborted)) {
				if (explicit) publish(snapshot.entries, activeFor(snapshot.entries), wantsVisible);
				return previous.opening;
			}
			if (previous) { attempts.delete(key); previous.controller.abort(); previous = undefined; }
			const controller = new AbortController(), lifetime = pageLifetime;
			const live = () => attempts.get(key)?.opening === opening && pageLifetime === lifetime && currentPage() && !signal?.aborted;
			const abort = () => controller.abort();
			signal?.addEventListener("abort", abort, { once: true });
			controller.signal.addEventListener("abort", () => signal?.removeEventListener("abort", abort), { once: true });
			const opening: PanelOpening = {
				signal: controller.signal, intent, explicit,
				attach(entry) {
					if (!live() || controller.signal.aborted) return;
					attachedIntents.set(key, intent);
					attach({ ...entry, identity: intent.id }, explicit);
				},
				fail() {
					if (!live() || controller.signal.aborted) return;
					attempts.get(key)!.failed = true;
					controller.abort();
				},
				dispose() { if (live()) forgetIntent(intent.id); },
			};
			attempts.set(key, { generation, controller, opening, failed: false });
			try { mount(opening); }
			catch (error) { opening.fail(); throw error; }
			return opening;
		},
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		getSnapshot: () => snapshot,
		getServerSnapshot: () => EMPTY,
		bindRevealButton(button: HTMLButtonElement) {
			revealButton = button; syncReveal();
			button.toggleAttribute("data-right-panel-motion", motionTimer !== undefined);
			return () => { if (revealButton === button) revealButton = null; };
		},
		select,
		/** Explicit Open from a page widget can reveal its already-open tab. */
		revealEntry(id: string) {
			select(id);
			if (narrow) expandWindow?.();
		},
		isShown,
		/** Moves a tab into a shown panel, before another of its tabs or last. */
		moveTab(id: string, column: number, before: string | null) {
			const entry = entryOf(id), target = snapshot.columns.find(item => item.id === column);
			if (!entry || !target || before === id) return;
			const next = target.entries.find(item => item.id === before);
			const last = target.entries.findLast(item => item.id !== id);
			const panel = next ? panelOf(next) : last ? panelOf(last) : panelOf(entry);
			keepWidths(new Set([panel, ...snapshot.entries.filter(item => item !== entry).map(panelOf)]));
			move(entry, panel, next);
		},
		splitResult,
		/** Moves a tab into a new panel on that side of a shown one. */
		splitTab(id: string, column: number, side: "left" | "right") {
			const split = splitPanels(id, column, side);
			if (!split) return;
			panelOrder = split.ids;
			for (const { id, width } of split.widths) setWidth(id, width);
			move(split.entry, split.panel);
		},
		/** Switches the panel of a tab that is alone in it with a shown one, or with
		 * the panel seen there if several are joined. Places keep their widths, so
		 * no line between panels moves. */
		switchPanels(id: string, column: number) {
			const entry = entryOf(id), from = columnOf(id), to = snapshot.columns.find(item => item.id === column), other = entryOf(to?.active);
			if (!entry || !other || from === to || from!.entries.length > 1) return;
			const one = panelOf(entry), two = panelOf(other), width = widthOf(one);
			panelOrder = panelOrder.map(panel => panel === one ? two : panel === two ? one : panel);
			setWidth(one, widthOf(two)); setWidth(two, width);
			finishMove(entry);
		},
		setFrame(next: PanelFrame) {
			const changed = next.base !== frame.base || next.first !== frame.first || next.chromeMinimum !== frame.chromeMinimum;
			frame = next;
			this.setCapacity(panelCapacity(next.total, next.chromeMinimum));
			if (changed && snapshot.entries.length) publish(snapshot.entries, snapshot.active);
		},
		/** Shows as many panels as fit, joining the others to the one before them. */
		setCapacity(next: number) {
			if (capacity === next) return;
			capacity = next;
			const columns = columnsFor(snapshot.entries, snapshot.active);
			if (columns.length === snapshot.columns.length) return;
			// Menus of the headers that change close, and popups of the tabs that
			// become hidden. The tab used last stays shown.
			const headers = changedColumns(snapshot.entries, snapshot.active), hidden = snapshot.columns.filter(column => !columns.some(item => item.active === column.active));
			const retirements = [undefined, ...hidden.map(column => entryOf(column.active))].map(entry => captureRetirement(entry, { chromeChanges: true, headers }));
			publish(snapshot.entries, snapshot.active);
			for (const retirement of retirements) retire(retirement);
		},
		finishMotion,
		completeTabFocus() { completeTabFocus?.(); },
		/** A fit change can retire a focused tab or its anchored More menu. */
		retireHeaderFocus(column: number) {
			const retirement = captureRetirement(undefined, { chromeChanges: true, headers: new Set([column]), retireTabsExcept: null });
			retire(retirement, null, true);
		},
		/** Desktop geometry may suppress presentation, without closing entries
		 * or overwriting the page-local explicit open/hidden intent. */
		setNarrow(next: boolean, expand?: () => void) {
			expandWindow = expand;
			if (narrow === next) return;
			narrow = next;
			finishMotion();
			const visible = wantsVisible && !narrow && snapshot.entries.length > 0;
			if (visible === snapshot.visible) {
				// The pane can remain closed while the owning cover's Pin becomes available.
				for (const listener of listeners) listener();
				return;
			}
			const retirement = captureRetirement(snapshot.entries.find(entry => entry.id === snapshot.active), { wholeRegion: !visible, includeReveal: visible });
			publish(snapshot.entries, snapshot.active, visible);
			retire(retirement);
		},
		hide() {
			flushWidth(); wantsVisible = false; saveVisibility(false);
			if (!snapshot.visible) return;
			const retirement = captureRetirement(snapshot.entries.find(entry => entry.id === snapshot.active), { wholeRegion: true });
			publish(snapshot.entries, snapshot.active, false, true);
			retire(retirement);
		},
		show() {
			const entry = snapshot.entries.find(item => item.id === snapshot.active);
			if (!entry) return;
			// Reveal the live selection without promoting a temporary fallback
			// into saved active/MRU or discarding its page-local use authority.
			wantsVisible = true;
			saveVisibility(true);
			if (!snapshot.visible && !narrow) {
				const retirement = captureRetirement(entry, { includeReveal: true });
				publish(snapshot.entries, entry.id, true, true);
				retire(retirement);
			}
			if (narrow) expandWindow?.();
		},
		cycleTab(backwards: boolean) {
			const current = region.ownerDocument.activeElement;
			const column = columnAt(current);
			if (!region.contains(current) || !interaction.isElementEligible(current as HTMLElement) || !column || column.entries.length < 2) return;
			const { entries } = column, index = entries.findIndex(entry => entry.id === column.active);
			const next = entries[(index + (backwards ? -1 : 1) + entries.length) % entries.length]!;
			const fromTab = (current as HTMLElement)?.hasAttribute("data-right-panel-tab");
			select(next.id, fromTab);
		},
		hasTabFocus() {
			if (!currentPage() || !snapshot.visible) return false;
			const focused = region.ownerDocument.activeElement as HTMLElement | null;
			const active = entryOf(columnAt(focused)?.active);
			return !!active && region.contains(focused) && interaction.isElementEligible(focused) &&
				(active.root.contains(focused) || !!focused?.closest("[data-right-panel-tab-strip]"));
		},
		/** Closes the shown tab of the panel the element is in. */
		closeActive(from: Element | null = region.ownerDocument.activeElement) { entryOf(columnAt(from)?.active)?.close(); },
		add(entry: RightPanelEntry) { attach(entry, true); },
		canPresentPin,
		attachPin(entry: RightPanelEntry & { unpin(): void }, signal: AbortSignal, move: () => boolean, intent?: PanelIntent) {
			if (!canPresentPin(signal) || !region.contains(entry.root)) return false;
			// Moving a connected widget may throw. Do not select, reveal, finish
			// motion, or retire the previous tab until the move has succeeded.
			if (!move() || pageLifetime !== signal || signal.aborted || !region.contains(entry.root)) return false;
			if (intent) {
				rememberIntent(intent);
				attachedIntents.set(panelIdentityKey(intent.id), intent);
			}
			attach(intent ? { ...entry, identity: intent.id } : entry, true);
			return true;
		},
		releasePin(id: string, identity?: PanelIdentity, floating?: PanelIntent) {
			if (floating) savedMutation(previous => float(previous, floating, panelsWith(floating.id)));
			else if (identity) savedMutation(previous => forget(previous, identity, panelsWith(identity)));
			remove(id, false);
		},
		update(id: string, title: string) {
			if (snapshot.entries.some(entry => entry.id === id && entry.title !== title)) publish(snapshot.entries.map(entry => entry.id === id ? { ...entry, title } : entry), snapshot.active);
		},
		remove,
	};
}
export type RightPanelState = ReturnType<typeof rightPanelState>;

/** Panel-origin command routing, independent of the modal/view stack. */
export function rightPanelOrigin(target: EventTarget | null): HTMLElement | null {
	return (target as Element | null)?.closest?.<HTMLElement>("[data-right-panel]") ?? null;
}

export function cycleRightPanelTabs(target: EventTarget | null, backwards: boolean): void {
	const root = rightPanelOrigin(target);
	if (root && !root.hidden && !(target as Element).closest("[data-right-panel-entry][hidden]")) regions.get(root)?.cycleTab(backwards);
}

export function closeFocusedRightPanel(target: EventTarget | null): boolean {
	const root = rightPanelOrigin(target);
	if (!root) return false;
	if (!root.hidden && !(target as Element).closest?.("[data-right-panel-entry][hidden]")) regions.get(root)?.closeActive(target as Element);
	return true;
}

/** Pending/open picker origins cannot outlive their shown panel and selected tab.
 * A main-only surface opening is deliberately not a tab switch. */
export function onRightPanelEntryHidden(target: HTMLElement | null, close: () => void): (() => void) | undefined {
	const region = rightPanelOrigin(target);
	const entry = target?.closest<HTMLElement>("[data-right-panel-entry]");
	const state = region && regions.get(region);
	if (!state || !entry) return;
	return state.subscribe(() => {
		if (!state.getSnapshot().visible || entry.hidden || !state.getSnapshot().entries.some(item => item.root === entry)) close();
	});
}

/** WCO is measured in CSS pixels (already zoom-adjusted). In addition to the
 * real overlay reserve 14rem: full-size Hide, useful active tab and X,
 * More and native pin, gaps and outer padding in every 60px header. The
 * ordinary 240px minimum still wins without WCO at ordinary frame sizes. */
export function panelChromeMinimum(overlay: number, rem: number): number {
	return Math.max(0, overlay) + 14 * rem;
}

/** Original order is stable; the active entry always occupies a visible slot.
 * Use natural tab widths when possible, then shrink/truncate down to a
 * useful minimum before dedicating one fixed slot to the More menu. */
export function fitRightPanelTabs(ids: readonly string[], active: string | null, available: number, rem: number, natural: readonly number[] = []) {
	const min = 4 * rem, gap = rem / 4, more = 2.25 * rem;
	const fitsAll = ids.length * min + Math.max(0, ids.length - 1) * gap <= available;
	const capacity = fitsAll ? ids.length : Math.max(1, Math.floor((available - more) / (min + gap)));
	const visible = new Set(ids.slice(0, capacity));
	if (active && ids.includes(active) && !visible.has(active)) { visible.delete(ids[capacity - 1]!); visible.add(active); }
	const hidden = ids.filter(id => !visible.has(id));
	const budget = available - (hidden.length ? more + gap : 0) - Math.max(0, visible.size - 1) * gap;
	const needed = ids.reduce((sum, id, i) => sum + (visible.has(id) ? Math.max(min, Math.min(12 * rem, natural[i] ?? min)) : 0), 0);
	return { visible, hidden, reserveInactive: needed <= budget, minWidth: Math.max(0, Math.min(min, budget / Math.max(1, visible.size))) };
}

export function panelMinimumFrame(chromeMinimum: number): number {
	return 320 + Math.max(240, chromeMinimum);
}

/** Widening is a request, not a relaxation of the actual minimum. Native
 * WCO/viewport lengths reround on resize (one native DIP is up to 1.34 CSS
 * px at the supported .75 zoom); client/frame integer measurement can also
 * differ by a CSS pixel. Reserve four CSS px so a one-shot reveal clears
 * these errors. The desktop still caps the request at the actual work area. */
export function panelExpansionTarget(minimumFrame: number, outsideFrame: number, sidebarRequested: boolean, sidebarWidth: number, sidebarThreshold: number): number {
	const margin = 4;
	let target = Math.ceil(minimumFrame + outsideFrame + margin);
	// Native ceil may add up to two CSS pixels before the sidebar threshold.
	if (sidebarRequested && target + 2 >= sidebarThreshold) target = Math.ceil(minimumFrame + Math.max(outsideFrame, sidebarWidth) + margin);
	return target;
}

/** How many panels fit beside the main column. */
export function panelCapacity(total: number, chromeMinimum = 0): number {
	return Math.max(1, 1 + Math.floor((total - panelMinimumFrame(chromeMinimum)) / 240));
}

/** The last panel also has room for the window's own buttons. */
export const panelMinimums = (count: number, chromeMinimum = 0): number[] =>
	Array.from({ length: count }, (_, index) => index === count - 1 ? Math.max(240, chromeMinimum) : 240);

/** The width of each panel, left to right. Without room for what they ask, each
 * gives up the same share of what it has over its minimum. */
export function panelColumnWidths(desired: readonly number[], total: number, chromeMinimum = 0): number[] {
	if (desired.length < 2) return desired.map(width => panelWidth(width, total, chromeMinimum));
	const min = panelMinimums(desired.length, chromeMinimum);
	const wanted = desired.map((width, index) => Math.max(min[index]!, width));
	const share = Math.min(1, Math.max(0, total - 320 - sum(min)) / Math.max(1, sum(wanted) - sum(min)));
	return wanted.map((width, index) => min[index]! + (width - min[index]!) * share);
}

/** Which panels are shown together, left to right. */
function groupPanels(ids: readonly number[], live: ReadonlySet<number>, capacity: number): number[][] {
	const groups: number[][] = [];
	let first: number[] = [];
	for (const id of ids) {
		if (live.has(id)) { groups.push([...first, id]); first = []; }
		else (groups.at(-1) ?? first).push(id);
	}
	while (groups.length > Math.max(1, capacity)) { const last = groups.pop()!; groups.at(-1)!.push(...last); }
	return groups;
}

/** Gives each group its width, shared as its panels share theirs now. */
const shareWidths = (groups: readonly (readonly PanelWidth[])[], widths: readonly number[]): PanelWidth[] => groups.flatMap((panels, index) => {
	const all = sum(panels.map(panel => panel.width));
	return panels.map(panel => ({ ...panel, width: panel.width * widths[index]! / all }));
});

/** Raises panels to their minimum. The room comes from the ones `near` a split
 * first, then from the others, and only what is still missing is added. */
export function fitPanels(desired: readonly number[], chromeMinimum = 0, near: readonly boolean[] = []): number[] {
	const min = panelMinimums(desired.length, chromeMinimum), widths = desired.map((width, index) => Math.max(width, min[index]!));
	let missing = sum(widths) - sum(desired);
	for (const isNear of [true, false]) {
		const spare = widths.map((width, index) => !!near[index] === isNear ? width - min[index]! : 0), all = sum(spare), taken = Math.min(missing, all);
		if (!(taken > 0)) continue;
		spare.forEach((item, index) => { widths[index]! -= item * taken / all; });
		missing -= taken;
	}
	return widths;
}

export function panelWidth(desired: number, total: number, chromeMinimum = 0): number {
	const available = Math.max(0, total);
	// Prefer both ordinary column minima. When WCO clearance cannot fit in
	// the normal ratio, give the controls priority but keep a nonzero main
	// column even at impossible synthetic dimensions.
	const min = Math.max(Math.min(240, available * 240 / 560), Math.min(chromeMinimum, Math.max(0, available - 1)));
	const max = Math.max(min, available - Math.min(320, available * 320 / 560));
	return Math.max(min, Math.min(desired, max));
}
