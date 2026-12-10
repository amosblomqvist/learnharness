import type { InteractionLayer, InteractionLayersController } from "./interaction-layers";

export interface RightPanelEntry {
	id: string;
	title: string;
	root: HTMLElement;
	opener: HTMLElement | null;
	close(): void;
}
interface PanelSnapshot { entries: readonly RightPanelEntry[]; active: string | null; visible: boolean }
const EMPTY: PanelSnapshot = { entries: [], active: null, visible: false };
const regions = new WeakMap<HTMLElement, ReturnType<typeof createRightPanelState>>();
export const NATIVE_SIDE_PANEL = "native-side-question";

/** Private page-local registry. An entry is a live mount, never a saved intent. */
export function rightPanelState(region: HTMLElement, interaction: InteractionLayersController) {
	let state = regions.get(region);
	if (!state) { state = createRightPanelState(region, interaction); regions.set(region, state); }
	return state;
}
function createRightPanelState(region: HTMLElement, interaction: InteractionLayersController) {
	let snapshot = EMPTY;
	let recent: string[] = [];
	const listeners = new Set<() => void>();
	let lastPageOpener: HTMLElement | null = null;
	let cancelPendingFocus: (() => void) | undefined;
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
	const syncReveal = () => {
		if (!revealButton) return;
		const hidden = snapshot.visible || !snapshot.entries.length;
		revealButton.hidden = hidden;
		revealButton.style.display = hidden ? "none" : "";
	};
	const publish = (entries: readonly RightPanelEntry[], active: string | null, visible = snapshot.visible) => {
		visible &&= entries.length > 0 && !narrow;
		for (const entry of entries) {
			const hidden = entry.id !== active;
			entry.root.id = `${region.id}-entry-${entry.id}`;
			if (entries.length > 1) {
				entry.root.setAttribute("role", "tabpanel");
				entry.root.setAttribute("aria-labelledby", `${region.id}-tab-${entry.id}`);
			} else {
				entry.root.removeAttribute("role");
				entry.root.removeAttribute("aria-labelledby");
			}
			entry.root.hidden = hidden;
			entry.root.style.display = hidden ? "none" : "";
			entry.root.toggleAttribute("inert", hidden);
			if (hidden) entry.root.setAttribute("aria-hidden", "true");
			else entry.root.removeAttribute("aria-hidden");
		}
		snapshot = { entries, active, visible };
		// Publish eligibility synchronously, before dependent widget/menu listeners.
		region.hidden = !visible;
		region.style.display = visible ? "" : "none";
		region.toggleAttribute("inert", !visible);
		if (visible) region.removeAttribute("aria-hidden"); else region.setAttribute("aria-hidden", "true");
		syncReveal();
		for (const listener of listeners) listener();
	};
	// Capture ownership BEFORE publishing: a panel listener may dispose a
	// portaled menu synchronously, and its nested anchors can disappear with it.
	const captureRetirement = (entry: RightPanelEntry | undefined, { chromeChanges = false, wholeRegion = false, includeReveal = false } = {}) => {
		const layers = interaction.getSnapshot();
		const belongs = (layer: InteractionLayer, seen = new Set<InteractionLayer>()): boolean => {
			// A whole-pane picker retains a panel origin just like an anchored
			// popup. Retiring that origin closes the picker, not global dialogs.
			const anchoredPicker = layer.kind === "view" && layer.rootRef.current?.hasAttribute("data-plugin-knowledge-picker-pane");
			if ((!entry && !wholeRegion) || (layer.kind !== "popup" && !anchoredPicker) || seen.has(layer)) return false;
			seen.add(layer);
			const anchor = layer.anchorRef?.current;
			if (anchor && (wholeRegion ? region : entry!.root).contains(anchor)) return true;
			const owner = interaction.ownerOf(anchor ?? null) ?? (layer.ownerId ? interaction.getLayer(layer.ownerId) : undefined);
			return !!owner && belongs(owner, seen);
		};
		const anchoredLayers = layers.filter(layer => belongs(layer));
		const focused = region.ownerDocument.activeElement;
		const tab = (focused as HTMLElement | null)?.dataset;
		const disappearingChrome = chromeChanges && region.contains(focused) && (
			snapshot.entries.length === 1 || (snapshot.entries.length === 2 && !!(focused as Element | null)?.closest?.("[data-right-panel-header]")));
		const moveFocus = disappearingChrome || (wholeRegion && region.contains(focused)) || (includeReveal && focused === revealButton && !!revealButton) ||
			!!entry && (entry.root.contains(focused) || anchoredLayers.some(layer => layer.rootRef.current?.contains(focused)) ||
			(chromeChanges && (tab?.rightPanelTab === entry.id || tab?.rightPanelTabClose === entry.id)));
		return { layers, anchoredLayers, focused, moveFocus, revision: interaction.getFocusRevision(), lifetime: pageLifetime };
	};
	const retire = (capture: ReturnType<typeof captureRetirement>, opener: HTMLElement | null = null, restore = true) => {
		for (const layer of [...capture.anchoredLayers].reverse()) {
			if (interaction.getLayer(layer.id) === layer) interaction.requestClose(layer.id, "dismiss");
		}
		if (!restore) { cancelPendingFocus?.(); return; }
		if (!capture.moveFocus) return;
		cancelPendingFocus?.();
		const doc = region.ownerDocument;
		const current = () => region.isConnected && pageLifetime === capture.lifetime && !capture.lifetime?.aborted && interaction.getFocusRevision() === capture.revision &&
			(doc.activeElement === capture.focused || doc.activeElement === doc.body || !doc.activeElement) &&
			interaction.getSnapshot().every(layer => capture.layers.includes(layer));
		let canceled = false, unsubscribe: (() => void) | undefined;
		const cancel = () => { canceled = true; unsubscribe?.(); if (cancelPendingFocus === cancel) cancelPendingFocus = undefined; };
		const restoreFocus = () => {
			if (canceled) return;
			cancel();
			if (!current()) return;
			const active = snapshot.entries.find(item => item.id === snapshot.active);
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
			queueMicrotask(restoreFocus);
		};
		cancelPendingFocus = cancel;
		unsubscribe = interaction.subscribe(check);
		check();
	};
	const select = (id: string) => {
		const entry = snapshot.entries.find(item => item.id === id);
		if (!entry) return;
		wantsVisible = true;
		if (snapshot.active === id && (snapshot.visible || narrow)) return;
		const retirement = captureRetirement(snapshot.entries.find(item => item.id === snapshot.active), { includeReveal: !snapshot.visible });
		recent = [...recent.filter(item => item !== id), id];
		publish(snapshot.entries, id, true);
		retire(retirement);
	};
	return {
		region,
		/** Activity can retain this DOM registry across page entries. Bind focus
		 * authority to the exact live boundary, not the region's connectivity. */
		bindPageLifetime(signal: AbortSignal) {
			if (pageLifetime === signal) return;
			cancelPendingFocus?.();
			detachPageLifetime?.();
			lastPageOpener = null;
			pageLifetime = signal;
			const expire = () => { if (pageLifetime === signal) cancelPendingFocus?.(); };
			signal.addEventListener("abort", expire, { once: true });
			detachPageLifetime = () => signal.removeEventListener("abort", expire);
			if (signal.aborted) expire();
		},
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		getSnapshot: () => snapshot,
		getServerSnapshot: () => EMPTY,
		bindRevealButton(button: HTMLButtonElement) {
			revealButton = button; syncReveal();
			return () => { if (revealButton === button) revealButton = null; };
		},
		select,
		/** Desktop geometry may suppress presentation, without closing entries
		 * or overwriting the page-local explicit open/hidden intent. */
		setNarrow(next: boolean, expand?: () => void) {
			expandWindow = expand;
			if (narrow === next) return;
			narrow = next;
			const visible = wantsVisible && !narrow && snapshot.entries.length > 0;
			if (visible === snapshot.visible) return;
			const retirement = captureRetirement(snapshot.entries.find(entry => entry.id === snapshot.active), { wholeRegion: !visible, includeReveal: visible });
			publish(snapshot.entries, snapshot.active, visible);
			retire(retirement);
		},
		hide() {
			wantsVisible = false;
			if (!snapshot.visible) return;
			const retirement = captureRetirement(snapshot.entries.find(entry => entry.id === snapshot.active), { wholeRegion: true });
			publish(snapshot.entries, snapshot.active, false);
			retire(retirement);
		},
		show() {
			if (!snapshot.active) return;
			select(snapshot.active);
			if (narrow) expandWindow?.();
		},
		/** Keep traversal entirely inside this split, including its host controls.
		 * Background entries remain mounted but are never eligible candidates. */
		cycleFocus(backwards: boolean) {
			const current = region.ownerDocument.activeElement;
			if (!region.contains(current) || !interaction.isElementEligible(current as HTMLElement)) return;
			const candidates = Array.from(region.querySelectorAll<HTMLElement>("a[href], area[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable], [tabindex]"))
				.filter(element => element.tabIndex >= 0 && interaction.isElementEligible(element))
				.sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
			const index = candidates.indexOf(current as HTMLElement);
			for (let step = 1; step <= candidates.length; step++) {
				const next = index < 0 ? (backwards ? candidates.length - step : step - 1) : (index + (backwards ? -step : step) + candidates.length) % candidates.length;
				if (focus(candidates[next] ?? null)) break;
			}
		},
		cycleTab(backwards: boolean) {
			const current = region.ownerDocument.activeElement;
			if (!region.contains(current) || !interaction.isElementEligible(current as HTMLElement) || snapshot.entries.length < 2) return;
			const index = snapshot.entries.findIndex(entry => entry.id === snapshot.active);
			const next = snapshot.entries[(index + (backwards ? -1 : 1) + snapshot.entries.length) % snapshot.entries.length]!;
			const fromTab = (current as HTMLElement)?.hasAttribute("data-right-panel-tab");
			select(next.id);
			if (fromTab) focus(region.ownerDocument.getElementById(`${region.id}-tab-${next.id}`));
		},
		closeActive() { snapshot.entries.find(entry => entry.id === snapshot.active)?.close(); },
		add(entry: RightPanelEntry) {
			wantsVisible = true;
			if (entry.opener && !region.contains(entry.opener) && interaction.isElementEligible(entry.opener)) lastPageOpener = entry.opener;
			const retirement = captureRetirement(snapshot.entries.find(item => item.id === snapshot.active), { chromeChanges: snapshot.entries.length === 1, includeReveal: !snapshot.visible });
			recent = [...recent, entry.id];
			publish([...snapshot.entries, entry], entry.id, true);
			retire(retirement);
		},
		update(id: string, title: string) {
			if (snapshot.entries.some(entry => entry.id === id && entry.title !== title)) publish(snapshot.entries.map(entry => entry.id === id ? { ...entry, title } : entry), snapshot.active);
		},
		remove(id: string, restoreFocus = true) {
			const entry = snapshot.entries.find(item => item.id === id);
			if (!entry) return;
			const retirement = captureRetirement(entry, { chromeChanges: true, includeReveal: !snapshot.visible && snapshot.entries.length === 1 });
			recent = recent.filter(item => item !== id);
			const remaining = snapshot.entries.filter(item => item.id !== id);
			if (!remaining.length) wantsVisible = false;
			const active = snapshot.active === id ? recent.at(-1) ?? null : snapshot.active;
			publish(remaining, active);
			retire(retirement, entry.opener, restoreFocus);
		},
	};
}
export type RightPanelState = ReturnType<typeof rightPanelState>;

/** Panel-origin command routing, independent of the modal/view stack. */
export function rightPanelOrigin(target: EventTarget | null): HTMLElement | null {
	return (target as Element | null)?.closest?.<HTMLElement>("[data-right-panel]") ?? null;
}

export function cycleRightPanel(target: EventTarget | null, backwards: boolean, tabs: boolean): void {
	const root = rightPanelOrigin(target);
	const state = root && regions.get(root);
	if (!state || root.hidden || !(target as Element).closest || (target as Element).closest("[data-right-panel-entry][hidden]")) return;
	if (tabs) state.cycleTab(backwards);
	else state.cycleFocus(backwards);
}

export function closeFocusedRightPanel(target: EventTarget | null): boolean {
	const root = rightPanelOrigin(target);
	if (!root) return false;
	if (!root.hidden && !(target as Element).closest?.("[data-right-panel-entry][hidden]")) regions.get(root)?.closeActive();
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
 * real overlay reserve 11rem: native pin/hide/X, icon, gaps and outer padding,
 * or a scrollable tab strip and hide button in the shared 60px bar. A browser
 * or fullscreen without an overlay keeps the ordinary width law. */
export function panelChromeMinimum(overlay: number, rem: number): number {
	return overlay > 0 ? overlay + 11 * rem : 0;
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

export function panelWidth(desired: number, total: number, chromeMinimum = 0): number {
	const available = Math.max(0, total);
	// Prefer both ordinary column minima. When WCO clearance cannot fit in
	// the normal ratio, give the controls priority but keep a nonzero main
	// column even at impossible synthetic dimensions.
	const min = Math.max(Math.min(240, available * 240 / 560), Math.min(chromeMinimum, Math.max(0, available - 1)));
	const max = Math.max(min, available - Math.min(320, available * 320 / 560));
	return Math.max(min, Math.min(desired, max));
}
