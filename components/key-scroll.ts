"use client";

/**
 * Scrolling by shortcut. It moves the scroll area of the panel or floating
 * window the learner is in, else the page's. Holding a continuous shortcut
 * scrolls at a steady speed until the key is let go; a half page jumps.
 */

import { isTextField } from "@/src/core";
import { closestThroughShadow, parentThroughShadow } from "./focus-origin";
import { physicalKey } from "./held-keys";
import type { InteractionLayersController } from "./interaction-layers";
import { currentPanel, FLOATING_WINDOW, mainPanel, panelContent, panelOf } from "./panel-focus";
import { isShownOnPage } from "./plugin-input-focus";

export type ScrollAction = "scroll-up" | "scroll-down" | "scroll-half-up" | "scroll-half-down";

/** Pixels per second. */
const SPEED = 900;
/** macOS reports no key release while ⌘ is held, so a ⌘ scroll lives on the
 *  key's repeats: this long for the first one, then this long between them. */
const FIRST_REPEAT_MS = 700;
const NEXT_REPEAT_MS = 250;

function scrolls(element: HTMLElement): boolean {
	if (element.scrollHeight - element.clientHeight < 2 || isTextField(element)) return false;
	const { overflowY } = element.ownerDocument.defaultView!.getComputedStyle(element);
	return overflowY === "auto" || overflowY === "scroll";
}

/** `root` and everything in it, open shadow roots included. */
function* everyElement(root: Element): Generator<HTMLElement> {
	yield root as HTMLElement;
	for (const children of [root.shadowRoot?.children, root.children]) {
		for (const child of children ?? []) yield* everyElement(child);
	}
}

/** The biggest shown scroll area inside `root`. */
function largest(root: HTMLElement, controller: InteractionLayersController | null): HTMLElement | null {
	const floating = root.matches(FLOATING_WINDOW);
	let best: HTMLElement | null = null;
	let size = 0;
	for (const element of everyElement(root)) {
		const area = element.clientWidth * element.clientHeight;
		if (area <= size || !scrolls(element) || (!floating && closestThroughShadow(element, FLOATING_WINDOW))) continue;
		if (!isShownOnPage(element, controller)) continue;
		best = element;
		size = area;
	}
	return best;
}

function scrollArea(doc: Document, origin: HTMLElement | null,
	controller: InteractionLayersController | null): HTMLElement | null {
	const floating = origin && closestThroughShadow(origin, FLOATING_WINDOW) as HTMLElement | null;
	const panel = floating ?? currentPanel(doc, origin);
	if (!panel) return null;
	const root = panelContent(panel);
	// The scroll area around the focused control comes first.
	if (origin && (floating ?? panelOf(origin)) === panel) {
		for (let node: HTMLElement | null = origin; node; node = parentThroughShadow(node) as HTMLElement | null) {
			if (scrolls(node) && isShownOnPage(node, controller)) return node;
			if (node === root || node === panel || node.hasAttribute("data-right-panel-in")) break;
		}
	}
	const main = mainPanel(doc);
	return largest(root, controller) ?? (main && main !== root ? largest(main, controller) : null);
}

/** A transcript following its reply stops on a wheel up; say the same here. */
function releaseFollow(area: HTMLElement): void {
	area.dispatchEvent(new (area.ownerDocument.defaultView!.WheelEvent)("wheel", { deltaY: -1 }));
}

let held: { key: string; action: ScrollAction; expires: number; stop: () => void } | null = null;

function startContinuous(event: KeyboardEvent, action: ScrollAction, area: HTMLElement): void {
	const win = area.ownerDocument.defaultView!;
	const key = physicalKey(event);
	const direction = action === "scroll-up" ? -1 : 1;
	let position = area.scrollTop;
	let written = position;
	let previous = win.performance.now();
	let frame = 0;
	const stop = () => {
		win.cancelAnimationFrame(frame);
		win.removeEventListener("keydown", onPress, true);
		win.removeEventListener("keyup", onRelease, true);
		win.removeEventListener("blur", stop);
		held = null;
	};
	const onPress = (next: KeyboardEvent) => { if (!next.repeat) stop(); };
	const onRelease = (next: KeyboardEvent) => {
		if (physicalKey(next) === key || ["Control", "Meta", "Alt", "Shift"].includes(next.key)) stop();
	};
	const step = (now: number) => {
		if (!held || now > held.expires || !area.isConnected) return stop();
		const elapsed = Math.min(Math.max(now - previous, 0), 50);
		previous = now;
		// Follow anything else that moved the area meanwhile.
		if (Math.abs(area.scrollTop - written) > 2) position = area.scrollTop;
		position = Math.min(Math.max(position + direction * SPEED * elapsed / 1000, 0), area.scrollHeight - area.clientHeight);
		area.scrollTo({ top: position, behavior: "instant" });
		written = area.scrollTop;
		frame = win.requestAnimationFrame(step);
	};
	held?.stop();
	held = { key, action, expires: event.metaKey ? previous + FIRST_REPEAT_MS : Infinity, stop };
	win.addEventListener("keydown", onPress, true);
	win.addEventListener("keyup", onRelease, true);
	win.addEventListener("blur", stop);
	frame = win.requestAnimationFrame(step);
}

export function scrollByKey(event: KeyboardEvent, action: ScrollAction, origin: HTMLElement | null,
	controller: InteractionLayersController | null): void {
	const continuous = action === "scroll-up" || action === "scroll-down";
	// A repeat keeps the running scroll alive and on the same area.
	if (continuous && held?.key === physicalKey(event) && held.action === action) {
		if (event.metaKey) held.expires = window.performance.now() + NEXT_REPEAT_MS;
		return;
	}
	const area = scrollArea(document, origin, controller);
	if (!area) return;
	if (action === "scroll-up" || action === "scroll-half-up") releaseFollow(area);
	if (continuous) startContinuous(event, action, area);
	else area.scrollBy({ top: (action === "scroll-half-up" ? -0.5 : 0.5) * area.clientHeight, behavior: "instant" });
}
