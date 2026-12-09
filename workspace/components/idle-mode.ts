"use client";

/**
 * Low-resource idle mode, renderer half. The Electron main process owns the
 * one shared inactivity timer (electron/idle-mode.cjs); this module only
 * (1) reports meaningful input from the desktop window or the authenticated
 * phone UI, and (2) exposes whether THIS desktop window is quiescent, so
 * periodic renderer work (the events channel, run-scoped pollers, tickers,
 * CSS animations) can stop until the next desktop input.
 *
 * The phone UI and browser-only servers are never quiescent: idle mode only
 * quiets the desktop window. Turn streams, writes and server work are never
 * touched.
 */
import { useEffect, useSyncExternalStore } from "react";

/** Preload bridge (electron/preload.cjs). */
export interface DesktopIdleBridge {
	/** Whether this desktop window is currently quiescent. */
	state: () => Promise<{ quiescent: boolean }>;
	onChange: (cb: (state: { quiescent: boolean }) => void) => () => void;
	/** One meaningful desktop input (main re-reads settings and restarts the timer). */
	activity: () => void;
	/** The idle-mode setting was saved; main applies it immediately. */
	settingsChanged: () => void;
}

/** Input that means a person is using the UI. Polls, keepalives and stream
 *  bytes never pass through here. `scroll` is captured so inner scrollers count. */
export const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
/** Steady-state reports are throttled: the timer has minute granularity. */
export const ACTIVITY_REPORT_INTERVAL_MS = 30_000;

interface ListenerTarget {
	addEventListener(type: string, listener: () => void, options?: AddEventListenerOptions): void;
	removeEventListener(type: string, listener: () => void, options?: EventListenerOptions): void;
}

/** Attach throttled activity reporting to `target`. The first input always
 *  reports; while `urgent()` is true (a quiescent window) every input reports
 *  so the wake is immediate. Returns the detach. */
export function startActivityReporter({ target, report, urgent = () => false, now = Date.now, intervalMs = ACTIVITY_REPORT_INTERVAL_MS }: {
	target: ListenerTarget;
	report: () => void;
	urgent?: () => boolean;
	now?: () => number;
	intervalMs?: number;
}): () => void {
	let last = -Infinity;
	const onInput = () => {
		const at = now();
		if (!urgent() && at - last < intervalMs) return;
		last = at;
		try { report(); } catch { /* reporting must never break input */ }
	};
	const options = { capture: true, passive: true } as const;
	for (const type of ACTIVITY_EVENTS) target.addEventListener(type, onInput, options);
	return () => { for (const type of ACTIVITY_EVENTS) target.removeEventListener(type, onInput, { capture: true }); };
}

// ── quiescence store (desktop window only) ─────────────────────────────────

let quiescent = false;
const listeners = new Set<() => void>();
let detachBridge: (() => void) | null = null;

function setQuiescent(next: boolean) {
	if (next === quiescent) return;
	quiescent = next;
	if (typeof document !== "undefined") document.documentElement.toggleAttribute("data-lh-idle", next);
	for (const listener of [...listeners]) listener();
}

function attachBridge() {
	const bridge = typeof window !== "undefined" ? window.lh?.idle : undefined;
	if (!bridge || detachBridge) return;
	const off = bridge.onChange((state) => setQuiescent(state.quiescent === true));
	void bridge.state().then((state) => setQuiescent(state.quiescent === true)).catch(() => {});
	detachBridge = off;
}

function subscribe(listener: () => void) {
	attachBridge();
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

/** True while this desktop window is quiescent. Always false on the phone,
 *  in a browser, and during SSR. */
export function useDesktopQuiescent(): boolean {
	return useSyncExternalStore(subscribe, () => quiescent, () => false);
}

/** Test seam: reset module state between cases. */
export function resetIdleStoreForTests() {
	detachBridge?.();
	detachBridge = null;
	listeners.clear();
	setQuiescent(false);
}

/** Phone activity: the desktop gateway handles this path itself and never
 *  forwards it to the server. */
function reportPhoneActivity() {
	void fetch("/api/mobile-host", {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ kind: "activity" }), keepalive: true,
	}).catch(() => {});
}

/** Mount once per window. Desktop windows report over IPC; the phone UI
 *  reports through the gateway once MobileRuntime has detected the remote
 *  link; a browser-only server reports nothing. */
export function IdleActivity() {
	useEffect(() => {
		let detach: (() => void) | null = null;
		const start = () => {
			if (detach) return;
			const idle = window.lh?.idle;
			if (idle) {
				attachBridge();
				detach = startActivityReporter({ target: window, report: () => idle.activity(), urgent: () => quiescent });
			} else if (window.lh?.mobileRemote) {
				detach = startActivityReporter({ target: window, report: reportPhoneActivity });
			}
		};
		start();
		window.addEventListener("lh:mobile-ready", start);
		return () => { window.removeEventListener("lh:mobile-ready", start); detach?.(); };
	}, []);
	return null;
}
