"use client";

/**
 * The brief flash that says where you arrived: the band on a transcript
 * passage you jumped to, and the outline on the panel or field a key moved
 * you to. Both last `ARRIVAL_MS` and share their animation in globals.css.
 */

import type { InteractionLayersController } from "./interaction-layers";
import { pageSurfaceRank } from "./page-surface-frame";

export const ARRIVAL_MS = 650;

/** A field's visible box, when the focused element is only part of it. */
const BOX = "[data-lh-flash-box], [data-attachment-composer]";
/** Over page content and the docks, under floating windows (z 60). */
const PAGE_Z = 59;

let shown: { outline: HTMLElement; timer: number } | null = null;

export function clearFocusFlash(): void {
	if (!shown) return;
	shown.outline.ownerDocument.defaultView?.clearTimeout(shown.timer);
	shown.outline.remove();
	shown = null;
}

const styleOf = (element: Element, view: Window) => view.getComputedStyle?.(element) ?? (element as HTMLElement).style;

/** The part of the box that its scrolling and clipping ancestors leave visible. */
function visibleRect(box: Element, view: Window) {
	let { left, top, right, bottom } = box.getBoundingClientRect();
	for (let node = box.parentElement; node && node !== node.ownerDocument.body; node = node.parentElement) {
		const { overflowX, overflowY } = styleOf(node, view);
		const clip = node.getBoundingClientRect();
		if (overflowX && overflowX !== "visible") { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
		if (overflowY && overflowY !== "visible") { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
	}
	return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** High enough to show over a full-page view that holds or covers the box. */
function stackLevel(box: Element, view: Window, controller: InteractionLayersController | null): number {
	const cover = controller?.coverOf(box as HTMLElement);
	let level = Math.max(PAGE_Z, cover ? pageSurfaceRank(cover.order) : 0);
	for (let node: Element | null = box; node; node = node.parentElement) {
		const own = Number(styleOf(node, view).zIndex);
		if (own > level) level = own;
	}
	return level;
}

/** Outline where `target` is for a moment. There is one outline at a time,
 *  drawn over the page so nothing moves and nothing clips it. */
export function flashFocus(target: Element, controller: InteractionLayersController | null): void {
	clearFocusFlash();
	const box = target.closest(BOX) ?? target;
	const doc = box.ownerDocument, view = doc.defaultView;
	if (!view) return;
	const rect = visibleRect(box, view);
	const outline = doc.createElement("div");
	outline.className = "lh-focus-flash";
	outline.setAttribute("aria-hidden", "true");
	outline.style.left = `${rect.left}px`;
	outline.style.top = `${rect.top}px`;
	outline.style.width = `${rect.width}px`;
	outline.style.height = `${rect.height}px`;
	outline.style.borderRadius = styleOf(box, view).borderRadius;
	outline.style.zIndex = String(stackLevel(box, view, controller));
	outline.style.animationDuration = `${ARRIVAL_MS}ms`;
	doc.body.append(outline);
	shown = { outline, timer: view.setTimeout(clearFocusFlash, ARRIVAL_MS) };
}
