"use client";

/**
 * The page's side-by-side panels and which one the learner is in. A panel is
 * any element marked `data-lh-panel` ("main" for the page's own column), so a
 * new one only needs the mark. Each remembers where focus last was in it.
 */

import { IS_MAC, isTextField } from "@/src/core";
import { clearFocusFlash, flashFocus } from "./arrival-flash";
import { closestThroughShadow, followShadowRoots, placeFocus } from "./focus-origin";
import type { InteractionLayersController } from "./interaction-layers";
import { isShownOnPage } from "./plugin-input-focus";

export const PANEL = "[data-lh-panel]";
export const FLOATING_WINDOW = "[data-lh-floating-window]";
const remembered = new WeakMap<Element, HTMLElement>();
/** Where focus or the mouse last was, for when nothing holds focus. */
let lastPanel: HTMLElement | null = null;

const isShown = (panel: HTMLElement) => panel.isConnected &&
	!panel.closest("[hidden], [inert], [aria-hidden='true']") && panel.getBoundingClientRect().width > 0;

export const mainPanel = (doc: Document): HTMLElement | null =>
	[...doc.querySelectorAll<HTMLElement>('[data-lh-panel="main"]')].find(isShown) ?? null;

export function currentPanel(doc: Document, origin: Element | null): HTMLElement | null {
	const focused = origin && closestThroughShadow(origin, PANEL) as HTMLElement | null;
	if (focused) return focused;
	return lastPanel && lastPanel.ownerDocument === doc && isShown(lastPanel) ? lastPanel : mainPanel(doc);
}

/** A field with text in it keeps the arrow and deletion keys where they edit
 *  it. On macOS that is with any modifier. Elsewhere Alt and the Windows key
 *  edit nothing, except that Windows undoes with Alt+Backspace. */
export function fieldKeepsKey(event: KeyboardEvent, origin: HTMLElement | null, mac = IS_MAC): boolean {
	if (!origin || !isTextField(origin) || !/^(?:Arrow|Home|End|Backspace|Delete)/.test(event.key)) return false;
	if (!mac && (event.metaKey || (event.altKey && event.key !== "Backspace"))) return false;
	const value = (origin as HTMLInputElement).value;
	return typeof value === "string" ? value.length > 0 : !!origin.textContent;
}

/** Move to the neighbouring shown panel. Opens nothing and does not wrap. The
 *  panel flashes, or at either end the one you are already in. */
export function focusNeighbourPanel(doc: Document, origin: Element | null, step: -1 | 1,
	controller: InteractionLayersController | null): void {
	const panels = [...doc.querySelectorAll<HTMLElement>(PANEL)].filter(isShown)
		.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
	const from = currentPanel(doc, origin);
	const next = from && panels[panels.indexOf(from) + step];
	if (!next) {
		if (from) flashFocus(from, controller);
		return;
	}
	let target = remembered.get(next);
	if (!target || closestThroughShadow(target, PANEL) !== next || !isShownOnPage(target, controller)) {
		// A full-page view covering the column takes the focus meant for it.
		// Its frame, as the view's own root may have no box to focus.
		const cover = controller?.coverOf(next)?.rootRef.current;
		target = cover?.querySelector<HTMLElement>("[data-page-surface-frame]") ?? cover ??
			next.querySelector<HTMLElement>("[data-right-panel-entry]:not([hidden])") ?? next;
		if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
	}
	lastPanel = next;
	placeFocus(target);
	flashFocus(next, controller);
}

export function trackPanels(win: Window): () => void {
	const roots = new WeakSet<ShadowRoot>();
	let released = false;
	const find = (event: Event) => {
		const element = (event.composedPath?.()[0] ?? event.target) as HTMLElement;
		// Not from the path: a move inside a shadow root ends its path there.
		// A floating window belongs to no panel, wherever it is mounted.
		if (closestThroughShadow(element, FLOATING_WINDOW)) return null;
		const panel = closestThroughShadow(element, PANEL) as HTMLElement | null;
		return panel ? { panel, element } : null;
	};
	const onFocus = (event: Event) => {
		if (released) return;
		followShadowRoots(event.composedPath?.() ?? [], roots, onFocus);
		const found = find(event);
		if (!found) return;
		lastPanel = found.panel;
		// Keys never come back out of a frame, so do not return into one.
		if (found.element.tagName !== "IFRAME") remembered.set(found.panel, found.element);
	};
	const onPointerDown = (event: Event) => {
		const found = find(event);
		if (found) lastPanel = found.panel;
	};
	win.addEventListener("focusin", onFocus, true);
	win.addEventListener("pointerdown", onPointerDown, true);
	return () => {
		released = true;
		clearFocusFlash();
		lastPanel = null;
		win.removeEventListener("focusin", onFocus, true);
		win.removeEventListener("pointerdown", onPointerDown, true);
	};
}
