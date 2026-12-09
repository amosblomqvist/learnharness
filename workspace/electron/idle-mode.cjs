"use strict";

/**
 * Low-resource idle mode — the one shared inactivity timer (main process).
 *
 * Meaningful activity from the desktop window or the authenticated phone UI
 * restarts it. After `timeoutMinutes` without either, the app is idle:
 *   - every desktop window turns quiescent (renderer: no events channel, no
 *     run-scoped pollers or tickers, paused CSS animations);
 *   - Mobile Access pauses its periodic Tailscale check while no phone
 *     connection is open (a new connection re-checks on demand first).
 * Phone activity ends app idle but never wakes a desktop window: only
 * desktop input (or turning the feature off) does.
 *
 * Never suspends the computer, freezes a process, closes a listener, or
 * touches a turn, job, write or open stream. One timer, no polling: the
 * deadline is re-armed on activity, settings changes and OS resume.
 */

const fs = require("node:fs");
const path = require("node:path");

const DEFAULTS = Object.freeze({ enabled: true, timeoutMinutes: 5 });
const MIN_MINUTES = 1;
const MAX_MINUTES = 120;
const MINUTE_MS = 60_000;

/** The same field rules as src/core/settings.ts (sanitizeGeneral): absent or
 * invalid fields take the factory value. */
function idleSettingsFrom(record) {
	const raw = record?.general?.idleMode;
	const fields = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	const enabled = typeof fields.enabled === "boolean" ? fields.enabled : DEFAULTS.enabled;
	const minutes = fields.timeoutMinutes;
	const timeoutMinutes = Number.isInteger(minutes) && minutes >= MIN_MINUTES && minutes <= MAX_MINUTES ? minutes : DEFAULTS.timeoutMinutes;
	return { enabled, timeoutMinutes };
}

/** Read `<dataDir>/settings.json`; an unreadable record means defaults. */
function readIdleSettings(dataDir) {
	try { return idleSettingsFrom(JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"), "utf8"))); }
	catch { return { ...DEFAULTS }; }
}

/**
 * @param {{
 *   readSettings: () => { enabled: boolean, timeoutMinutes: number },
 *   onChange?: (state: { appIdle: boolean, desktopQuiescent: boolean }) => void,
 *   now?: () => number,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (handle: unknown) => void,
 *   log?: (line: string) => void,
 * }} options
 */
function createIdleMode({ readSettings, onChange = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = () => {} }) {
	let settings = readSettings();
	let lastActivity = now();
	let appIdle = false;
	let desktopQuiescent = false;
	let timer = null;
	let closed = false;

	const state = () => ({ appIdle, desktopQuiescent, enabled: settings.enabled, timeoutMinutes: settings.timeoutMinutes });

	function emit(previous) {
		if (previous.appIdle === appIdle && previous.desktopQuiescent === desktopQuiescent) return;
		log(`idle mode: app ${appIdle ? "idle" : "active"}, desktop ${desktopQuiescent ? "quiescent" : "awake"}`);
		try { onChange(state()); } catch (error) { log(`idle mode: listener failed: ${error?.message ?? error}`); }
	}

	function arm() {
		if (timer !== null) { clearTimer(timer); timer = null; }
		if (closed || !settings.enabled || appIdle) return;
		const remaining = lastActivity + settings.timeoutMinutes * MINUTE_MS - now();
		timer = setTimer(fire, Math.max(0, remaining));
		/** @type {any} */ (timer)?.unref?.();
	}

	function fire() {
		timer = null;
		if (closed) return;
		settings = readSettings();
		if (!settings.enabled) return;
		if (now() - lastActivity < settings.timeoutMinutes * MINUTE_MS) { arm(); return; }
		const previous = state();
		appIdle = true;
		desktopQuiescent = true;
		emit(previous);
	}

	/** One meaningful input. `desktop` wakes the desktop windows; `phone` only
	 * ends app idle and restarts the shared timer. */
	function activity(source) {
		if (closed) return;
		settings = readSettings();
		const previous = state();
		lastActivity = now();
		appIdle = false;
		if (source === "desktop" || !settings.enabled) desktopQuiescent = false;
		emit(previous);
		arm();
	}

	/** The saved setting changed: apply at once. Off wakes everything. */
	function settingsChanged() {
		if (closed) return;
		settings = readSettings();
		if (!settings.enabled) {
			const previous = state();
			appIdle = false;
			desktopQuiescent = false;
			emit(previous);
		}
		arm();
	}

	/** OS resume: timers may have been frozen through sleep. Re-arm from the
	 * wall clock; an overdue deadline goes idle now, and desktop input after
	 * the resume wakes it as usual. */
	function systemResumed() {
		if (closed) return;
		settings = readSettings();
		if (appIdle) return;
		if (settings.enabled && now() - lastActivity >= settings.timeoutMinutes * MINUTE_MS) { fire(); return; }
		arm();
	}

	function close() {
		closed = true;
		if (timer !== null) clearTimer(timer);
		timer = null;
	}

	arm();
	return { state, activity, settingsChanged, systemResumed, close };
}

module.exports = { createIdleMode, idleSettingsFrom, readIdleSettings, IDLE_DEFAULTS: DEFAULTS };
