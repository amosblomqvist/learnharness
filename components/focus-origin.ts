"use client";

/**
 * How focus reached a control: by keyboard or by mouse.
 *
 * `:focus-visible` cannot answer this at key time: Chrome turns it on during
 * a keydown on an element the mouse focused. So it is recorded when focus
 * arrives. A control counts as keyboard-focused only when:
 * - a navigation key moved focus there;
 * - focus was put back on it, it counted before, and no pointer was used
 *   in between; or
 * - a key press made a plugin move focus between its own controls.
 * Focus the app places on a different control does not count, and moving to
 * another panel by shortcut does not make a control count. Outside
 * dialogs and menus, a mouse-focused control is marked so that
 * focus-visible styles skip it. A text field is never marked: its focus
 * ring shows where typing goes, however focus got there.
 */

import { isTextField } from "@/src/core";

export const MOUSE_FOCUS_ATTRIBUTE = "data-lh-mouse-focus";

const NAVIGATION_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Tab"]);
const DIALOG_OR_MENU = '[data-lh-menu], [data-radix-popper-content-wrapper], [role="menu"], [role="dialog"]';
const PLUGIN_ROOTS = "[data-plugin-shortcut-owner], [data-plugin-renderer], [data-plugin-top-bar-item], [data-plugin-setting], [data-plugin-mount]";

const records = new WeakMap<Element, { keyboard: boolean; pointers: number }>();
const tracked = new WeakSet<Document>();

let placing = false;

/** Put focus somewhere without choosing a control: the key that asked for it
 *  is not a walk to it. A control the keyboard had walked to before, with no
 *  pointer since, still counts, so Enter presses it. */
export function placeFocus(element: HTMLElement): void {
	placing = true;
	try { element.focus({ preventScroll: true }); }
	finally { placing = false; }
}

/** The parent as painted: the slot holding slotted content, and a shadow
 *  root's host above its top elements. */
export function parentThroughShadow(node: Element): Element | null {
	const parent = node.assignedSlot ?? node.parentElement;
	if (parent) return parent;
	const root = node.getRootNode?.() as ShadowRoot | undefined;
	return root?.nodeType === 11 ? root.host ?? null : null;
}

export function containsThroughShadow(outer: Element, element: Element): boolean {
	for (let node: Element | null = element; node; node = parentThroughShadow(node)) if (node === outer) return true;
	return false;
}

/** Focus moving inside a shadow root never reaches the window, so listen in
 *  each root an event passed through. The roots are held weakly, so a closed
 *  view can be collected; the listener must do nothing once its owner is gone. */
export function followShadowRoots(path: readonly EventTarget[], roots: WeakSet<ShadowRoot>, listener: EventListener): void {
	for (const node of path) {
		const root = node as ShadowRoot;
		if (root?.nodeType !== 11 || !root.host || roots.has(root)) continue;
		roots.add(root);
		root.addEventListener("focusin", listener, true);
	}
}

/** The nearest match, looking out through shadow roots. */
export function closestThroughShadow(element: Element | null | undefined, selector: string): Element | null {
	for (let node = element; node; node = (node.getRootNode?.() as ShadowRoot | undefined)?.host) {
		const match = node.closest?.(selector);
		if (match) return match;
	}
	return null;
}

/** A nonmodal floating window is a dialog only in its markup. */
export function isInDialogOrMenu(element: Element | null | undefined): boolean {
	const root = closestThroughShadow(element, DIALOG_OR_MENU);
	return !!root && !root.hasAttribute("data-lh-floating-window");
}

export function isKeyboardFocused(element: Element): boolean {
	const record = records.get(element);
	if (record) return record.keyboard;
	// Focus that arrived before tracking started was placed by the app. Without
	// a tracker (standalone fixtures), the pseudo-class is all there is.
	if (element.ownerDocument && tracked.has(element.ownerDocument)) return false;
	try { return element.matches(":focus-visible"); }
	catch { return false; }
}

export function trackFocusOrigin(win: Window): () => void {
	const doc = win.document;
	let pointers = 0;
	let pressed: readonly EventTarget[] = [];
	let navigating = false;
	let keyed = false;
	let plugin: Element | null = null;
	let current: Element | null = null;
	const roots = new WeakSet<ShadowRoot>();
	let released = false;

	const record = (element: Element, keyboard: boolean) => {
		records.set(element, { keyboard, pointers });
		if (keyboard || isInDialogOrMenu(element) || isTextField(element as HTMLElement)) element.removeAttribute(MOUSE_FOCUS_ATTRIBUTE);
		else element.setAttribute(MOUSE_FOCUS_ATTRIBUTE, "");
	};
	const onFocus = (event: Event) => {
		if (released) return;
		const path = event.composedPath?.() ?? [event.target];
		followShadowRoots(path, roots, onFocus);
		const element = path[0] as Element | undefined;
		if (!element?.setAttribute || element === current) return;
		current = element;
		const owner = closestThroughShadow(element, PLUGIN_ROOTS);
		const before = records.get(element);
		const keyboard = !pressed.includes(element) && ((!placing && (navigating || (keyed && !!owner && owner === plugin))) ||
			(!!before?.keyboard && before.pointers === pointers));
		plugin = owner;
		record(element, keyboard);
	};
	// From outside a shadow root, the target is only its host.
	const onBlur = (event: Event) => { if ((event.composedPath?.()[0] ?? event.target) === current) current = null; };
	const onPointerDown = (event: Event) => {
		pointers++;
		pressed = event.composedPath?.() ?? [];
		navigating = keyed = false;
		plugin = null;
		// Pressing the focused control itself moves no focus.
		if (current && pressed.includes(current)) record(current, false);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		pressed = [];
		keyed = true;
		navigating = NAVIGATION_KEYS.has(event.key);
	};
	const onKeyUp = () => { navigating = false; };
	tracked.add(doc);
	win.addEventListener("focusin", onFocus, { capture: true });
	win.addEventListener("focusout", onBlur, { capture: true });
	win.addEventListener("pointerdown", onPointerDown, { capture: true });
	win.addEventListener("keydown", onKeyDown, { capture: true });
	win.addEventListener("keyup", onKeyUp, { capture: true });
	return () => {
		released = true;
		tracked.delete(doc);
		win.removeEventListener("focusin", onFocus, { capture: true });
		win.removeEventListener("focusout", onBlur, { capture: true });
		win.removeEventListener("pointerdown", onPointerDown, { capture: true });
		win.removeEventListener("keydown", onKeyDown, { capture: true });
		win.removeEventListener("keyup", onKeyUp, { capture: true });
	};
}
