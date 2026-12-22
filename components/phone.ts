"use client";

/**
 * The phone layout's one behavioral seam. "Phone" is a browser below 768px;
 * the desktop app keeps its own narrow-window rules at every width. CSS uses
 * the matching `phone:` variant and the PHONE section in app/globals.css.
 */
import { useEffect, useSyncExternalStore } from "react";

const PHONE_QUERY = "(width < 48rem)";
const isElectron = () => navigator.userAgent.includes("Electron");
const query = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && !isElectron() ? window.matchMedia(PHONE_QUERY) : null;

function subscribe(notify: () => void) {
	const media = query();
	media?.addEventListener?.("change", notify);
	return () => media?.removeEventListener?.("change", notify);
}
export const isPhone = () => query()?.matches ?? false;
/** False on the server and in the first client render. */
export function usePhone(): boolean { return useSyncExternalStore(subscribe, isPhone, () => false); }

/** iOS lays its keyboard over the page: neither dvh nor fixed boxes shrink.
 * Publish the visible height, so the whole app frame ends above the keyboard. */
function trackVisibleHeight(): () => void {
	const viewport = window.visualViewport;
	if (!viewport) return () => {};
	const root = document.documentElement;
	let frame = 0;
	const update = () => {
		// A pinch zoom also shrinks the visual viewport; it is not a keyboard.
		if (viewport.scale > 1.01) return;
		const height = `${viewport.height}px`;
		const keyboard = window.innerHeight - viewport.height > 120;
		// Everything just got shorter: bring the field being typed in back into
		// view, once the docks have measured their new height.
		if (keyboard && height !== root.style.getPropertyValue("--lh-visible-height")) {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => document.activeElement?.scrollIntoView({ block: "center" })); });
		}
		root.style.setProperty("--lh-visible-height", height);
		root.toggleAttribute("data-keyboard", keyboard);
		// The frame already ends above the keyboard; undo Safari's own scroll.
		if (window.scrollY || viewport.offsetTop) window.scrollTo(0, 0);
	};
	update();
	viewport.addEventListener("resize", update);
	viewport.addEventListener("scroll", update);
	return () => {
		cancelAnimationFrame(frame);
		viewport.removeEventListener("resize", update);
		viewport.removeEventListener("scroll", update);
		root.style.removeProperty("--lh-visible-height");
		root.removeAttribute("data-keyboard");
	};
}

const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE = 10;

/** iOS Safari sends no contextmenu event. A held touch supplies it, so every
 * existing right-click menu (sessions, folders, sources, plugins) also works
 * on a phone. Without a handler nothing happens: text selection stays native. */
export function trackLongPress(doc: Document): () => void {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let start = { x: 0, y: 0 };
	let swallowClick = false;
	const cancel = () => { clearTimeout(timer); timer = undefined; };
	const down = (event: PointerEvent) => {
		cancel();
		swallowClick = false;
		const target = event.target;
		if (event.pointerType !== "touch" || !event.isPrimary || !(target instanceof doc.defaultView!.Element)) return;
		start = { x: event.clientX, y: event.clientY };
		timer = setTimeout(() => {
			timer = undefined;
			swallowClick = !target.dispatchEvent(new (doc.defaultView!.MouseEvent)("contextmenu", {
				bubbles: true, cancelable: true, clientX: start.x, clientY: start.y, button: 2,
			}));
		}, LONG_PRESS_MS);
	};
	const move = (event: PointerEvent) => { if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_TOLERANCE) cancel(); };
	const native = (event: Event) => { if (event.isTrusted) cancel(); };
	// The release after an opened menu must not also activate the row below.
	const click = (event: Event) => {
		if (!swallowClick) return;
		swallowClick = false;
		event.preventDefault(); event.stopPropagation();
	};
	const listeners: [string, (event: never) => void][] = [
		["pointerdown", down], ["pointermove", move], ["pointerup", cancel], ["pointercancel", cancel], ["contextmenu", native], ["click", click],
	];
	for (const [type, listener] of listeners) doc.addEventListener(type, listener as EventListener, true);
	return () => {
		cancel();
		for (const [type, listener] of listeners) doc.removeEventListener(type, listener as EventListener, true);
	};
}

/** Mounted once in the app shell. */
export function PhoneRuntime(): null {
	const phone = usePhone();
	useEffect(() => {
		if (!phone) return;
		const stops = [trackVisibleHeight(), trackLongPress(document)];
		return () => { for (const stop of stops) stop(); };
	}, [phone]);
	return null;
}
