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
	const publish = (entries: readonly RightPanelEntry[], active: string | null, visible = snapshot.visible, animate = false) => {
		visible &&= entries.length > 0 && !narrow;
		if (visible !== snapshot.visible) {
			if (animate && entries.length && !narrow) beginMotion(); else finishMotion();
		} else if (!entries.length) finishMotion();
		for (const entry of entries) {
			const hidden = entry.id !== active;
			entry.root.id = `${region.id}-entry-${entry.id}`;
			entry.root.setAttribute("role", "tabpanel");
			entry.root.setAttribute("aria-labelledby", `${region.id}-tab-${entry.id}`);
			entry.root.hidden = hidden;
			entry.root.style.display = hidden ? "none" : "";
			entry.root.toggleAttribute("inert", hidden);
			if (hidden) entry.root.setAttribute("aria-hidden", "true");
			else entry.root.removeAttribute("aria-hidden");
		}
		snapshot = { entries, active, visible };
		// Publish eligibility synchronously, before dependent widget/menu listeners.
		region.toggleAttribute("data-right-panel-retained", entries.length > 0);
		region.hidden = !visible;
		region.toggleAttribute("inert", !visible);
		if (visible) region.removeAttribute("aria-hidden"); else region.setAttribute("aria-hidden", "true");
		syncReveal();
		for (const listener of listeners) listener();
	};
	// Capture ownership BEFORE publishing: a panel listener may dispose a
	// portaled menu synchronously, and its nested anchors can disappear with it.
	const captureRetirement = (entry: RightPanelEntry | undefined, { chromeChanges = false, wholeRegion = false, includeReveal = false, includeHeader = false, retireTabsExcept = undefined as string | null | undefined } = {}) => {
		const layers = interaction.getSnapshot();
		const belongs = (layer: InteractionLayer, seen = new Set<InteractionLayer>()): boolean => {
			// A whole-pane picker retains a panel origin just like an anchored
			// popup. Retiring that origin closes the picker, not global dialogs.
			const anchoredPicker = layer.kind === "view" && layer.rootRef.current?.hasAttribute("data-plugin-knowledge-picker-pane");
			if ((!entry && !wholeRegion && !includeHeader) || (layer.kind !== "popup" && !anchoredPicker) || seen.has(layer)) return false;
			seen.add(layer);
			const anchor = layer.anchorRef?.current;
			if (anchor && ((wholeRegion ? region : entry?.root)?.contains(anchor) || (includeHeader && region.contains(anchor) && anchor.closest("[data-right-panel-header]")))) return true;
			const owner = interaction.ownerOf(anchor ?? null) ?? (layer.ownerId ? interaction.getLayer(layer.ownerId) : undefined);
			return !!owner && belongs(owner, seen);
		};
		const anchoredLayers = layers.filter(layer => belongs(layer));
		const focused = region.ownerDocument.activeElement;
		const focusedSlot = (focused as Element | null)?.closest?.<HTMLElement>("[data-right-panel-tab-slot]")?.dataset.rightPanelTabSlot;
		const disappearingChrome = chromeChanges && region.contains(focused) && (!!focusedSlot && (retireTabsExcept !== undefined ? focusedSlot !== retireTabsExcept : focusedSlot === entry?.id) ||
			!!(focused as Element | null)?.closest?.("[data-right-panel-more]") || entry?.id === NATIVE_SIDE_PANEL && !!(focused as Element | null)?.closest?.("[data-right-panel-native-pin]"));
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
				if (!committed && !interaction.isElementEligible(tab)) {
					// Overflow selection can reveal a previously hidden tab only
					// in the next React commit. Keep the exact focus authority.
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
	const select = (id: string, focusTab = false, animate = false) => {
		const entry = snapshot.entries.find(item => item.id === id);
		if (!entry) return;
		wantsVisible = true;
		if (snapshot.active === id && (snapshot.visible || narrow)) return;
		const retirement = captureRetirement(snapshot.entries.find(item => item.id === snapshot.active), { includeReveal: !snapshot.visible, includeHeader: true, chromeChanges: snapshot.active !== id, retireTabsExcept: id });
		recent = [...recent.filter(item => item !== id), id];
		publish(snapshot.entries, id, true, animate);
		retire(retirement, null, true, focusTab ? id : undefined);
	};
	return {
		region,
		/** Activity can retain this DOM registry across page entries. Bind focus
		 * authority to the exact live boundary, not the region's connectivity. */
		bindPageLifetime(signal: AbortSignal) {
			if (pageLifetime === signal) return;
			cancelPendingFocus?.();
			finishMotion();
			detachPageLifetime?.();
			lastPageOpener = null;
			pageLifetime = signal;
			const expire = () => { if (pageLifetime === signal) { cancelPendingFocus?.(); finishMotion(); } };
			signal.addEventListener("abort", expire, { once: true });
			detachPageLifetime = () => signal.removeEventListener("abort", expire);
			if (signal.aborted) expire();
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
		finishMotion,
		completeTabFocus() { completeTabFocus?.(); },
		/** A fit change can retire a focused tab or its anchored More menu. */
		retireHeaderFocus() {
			const retirement = captureRetirement(undefined, { chromeChanges: true, includeHeader: true, retireTabsExcept: null });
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
			if (visible === snapshot.visible) return;
			const retirement = captureRetirement(snapshot.entries.find(entry => entry.id === snapshot.active), { wholeRegion: !visible, includeReveal: visible });
			publish(snapshot.entries, snapshot.active, visible);
			retire(retirement);
		},
		hide() {
			wantsVisible = false;
			if (!snapshot.visible) return;
			const retirement = captureRetirement(snapshot.entries.find(entry => entry.id === snapshot.active), { wholeRegion: true });
			publish(snapshot.entries, snapshot.active, false, true);
			retire(retirement);
		},
		show() {
			if (!snapshot.active) return;
			select(snapshot.active, false, true);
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
			select(next.id, fromTab);
		},
		closeActive() { snapshot.entries.find(entry => entry.id === snapshot.active)?.close(); },
		add(entry: RightPanelEntry) {
			finishMotion();
			wantsVisible = true;
			if (entry.opener && !region.contains(entry.opener) && interaction.isElementEligible(entry.opener)) lastPageOpener = entry.opener;
			const retirement = captureRetirement(snapshot.entries.find(item => item.id === snapshot.active), { chromeChanges: true, includeReveal: !snapshot.visible, includeHeader: true, retireTabsExcept: entry.id });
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
			finishMotion();
			const nextRecent = recent.filter(item => item !== id);
			const active = snapshot.active === id ? nextRecent.at(-1) ?? null : snapshot.active;
			const retirement = captureRetirement(entry, { chromeChanges: true, includeHeader: true, wholeRegion: snapshot.entries.length === 1, includeReveal: !snapshot.visible && snapshot.entries.length === 1,
				retireTabsExcept: snapshot.active === id ? active : undefined });
			recent = nextRecent;
			const remaining = snapshot.entries.filter(item => item.id !== id);
			if (!remaining.length) wantsVisible = false;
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

export function panelWidth(desired: number, total: number, chromeMinimum = 0): number {
	const available = Math.max(0, total);
	// Prefer both ordinary column minima. When WCO clearance cannot fit in
	// the normal ratio, give the controls priority but keep a nonzero main
	// column even at impossible synthetic dimensions.
	const min = Math.max(Math.min(240, available * 240 / 560), Math.min(chromeMinimum, Math.max(0, available - 1)));
	const max = Math.max(min, available - Math.min(320, available * 320 / 560));
	return Math.max(min, Math.min(desired, max));
}
