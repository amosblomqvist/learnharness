import { trackFocusOrigin } from "../../components/focus-origin.ts";

/** linkedom emits no focus events of its own: report that a navigation key
 * moved focus to this element, as a browser would. The record outlives the
 * tracker, so fixtures without the app shell can use this too. */
export function keyboardFocus(element: Element, view: unknown = globalThis.window): void {
	const win = view as Window & typeof globalThis;
	const fire = (target: EventTarget, type: string, extra: object = {}) =>
		target.dispatchEvent(Object.assign(new win.Event(type, { bubbles: true }), extra));
	const release = trackFocusOrigin(win);
	fire(win, "keydown", { key: "ArrowDown" });
	(element as HTMLElement).focus?.();
	fire(element, "focusin");
	fire(win, "keyup", { key: "ArrowDown" });
	release();
}
