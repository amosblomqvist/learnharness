"use client";

import { useSyncExternalStore } from "react";
import {
	BUILTIN_DICTATION_ENGINE, FACTORY_SETTINGS, isDictationEngine, isDictationLanguage, sanitizeUserSettings,
	type DictationEngine, type DictationLanguage, type DictationSettings, type UserSettings,
} from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

const INITIAL = {
	language: undefined as DictationLanguage | undefined,
	engine: undefined as DictationEngine | undefined,
	saving: false,
	error: null as string | null,
};
type Snapshot = typeof INITIAL;
/** The resolved preference: `load`/`getPreference` never hand out an absent
 *  field, so callers need no fallback of their own. */
export interface DictationPreference {
	language: DictationLanguage;
	engine: DictationEngine;
}

/** The section PUT replaces the whole `dictation` object, so every write sends
 * the complete desired section — a language-only save would drop the engine
 * and an engine-only save would drop the language. */
function section(patch: Partial<DictationSettings>, confirmed: Snapshot): DictationSettings {
	return { language: patch.language ?? confirmed.language, engine: patch.engine ?? confirmed.engine };
}

/** One confirmed preference and one write in flight, shared by every surface.
 * The factory keeps transport tests isolated without a second persistence path.
 */
export function createDictationPreferenceStore(request: typeof fetch, saved: () => void = () => {}) {
	let snapshot = INITIAL;
	let reading: Promise<DictationPreference> | null = null;
	let writing: Promise<boolean> | null = null;
	let revision = 0;
	let needsRead = true;
	const listeners = new Set<() => void>();
	const publish = (patch: Partial<Snapshot>) => {
		snapshot = { ...snapshot, ...patch };
		for (const listener of listeners) listener();
	};
	const settled = (): DictationPreference => ({
		language: snapshot.language ?? FACTORY_SETTINGS.dictation.language,
		engine: snapshot.engine ?? FACTORY_SETTINGS.dictation.engine,
	});

	function load(refresh = false): Promise<DictationPreference> {
		if (writing) return getPreference();
		if (reading && !refresh) return reading;
		if (!refresh && !needsRead && snapshot.language !== undefined) return Promise.resolve(settled());
		const version = ++revision;
		needsRead = true;
		reading = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings");
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings | null };
				if (!("settings" in body)) throw new Error();
				const record = sanitizeUserSettings(body.settings);
				if (body.settings !== null && record === null) throw new Error();
				if (version !== revision) return getPreference();
				const stored = record?.dictation;
				needsRead = false;
				publish({
					language: stored?.language ?? FACTORY_SETTINGS.dictation.language,
					engine: stored?.engine ?? FACTORY_SETTINGS.dictation.engine,
					error: null,
				});
				return settled();
			} catch {
				if (version !== revision) return getPreference();
				const message = "Could not load dictation settings. Try again.";
				publish({ error: message });
				throw new Error(message);
			} finally {
				if (version === revision) reading = null;
			}
		});
		return reading;
	}

	function save(patch: DictationSettings): Promise<boolean> {
		// A different selection must never inherit the previous write's success.
		if (writing || snapshot.language === undefined || snapshot.engine === undefined) return Promise.resolve(false);
		revision++;
		reading = null;
		writing = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings/dictation", {
					method: "PUT", headers: { "Content-Type": "application/json" },
					body: JSON.stringify(section(patch, snapshot)),
				});
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings };
				const confirmed = body.settings?.dictation;
				if (!isDictationLanguage(confirmed?.language)) throw new Error();
				// The section sanitizer drops a field it cannot validate, so an
				// echoed section missing `engine` is ambiguous — keep the value
				// this write sent rather than inventing a different one.
				needsRead = false;
				publish({
					language: confirmed.language,
					engine: isDictationEngine(confirmed.engine) ? confirmed.engine : patch.engine ?? snapshot.engine,
					error: null,
				});
				saved();
				return true;
			} catch {
				publish({ error: "Could not save dictation settings. Try again." });
				return false;
			} finally {
				writing = null;
				publish({ saving: false });
			}
		});
		publish({ saving: true, error: null });
		return writing;
	}

	async function getPreference(): Promise<DictationPreference> {
		for (;;) {
			if (writing) await writing;
			else if (reading) await reading;
			else if (needsRead || snapshot.language === undefined) await load();
			else return settled();
		}
	}

	return {
		load, save, getPreference,
		getSnapshot: () => snapshot,
		getServerSnapshot: () => INITIAL,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
}

let announcingSave = false;
const store = createDictationPreferenceStore((...args) => fetch(...args), () => {
	// All our readers already received the confirmed PUT response. Keep the
	// repo's notification contract without depending on a redundant GET.
	announcingSave = true;
	try { notifySettingsSaved("dictation"); } finally { announcingSave = false; }
});
let readers = 0;
let stopSignals: (() => void) | undefined;

function subscribe(listener: () => void) {
	const off = store.subscribe(listener);
	if (readers++ === 0) {
		stopSignals = onSettingsSaved((section) => {
			if (section === "dictation" && !announcingSave) void store.load(true).catch(() => {});
		});
		// A confirmed preference lives for the window, not the page. Navigation
		// and reopening Settings must not add a new network failure point.
		void store.getPreference().catch(() => {});
	}
	return () => { off(); if (--readers === 0) { stopSignals?.(); stopSignals = undefined; } };
}

export function useDictationPreference() {
	const snapshot = useSyncExternalStore(subscribe, store.getSnapshot, store.getServerSnapshot);
	return { ...snapshot, load: store.load, save: store.save, getPreference: store.getPreference };
}

/** The built-in engine is always available; a stored plugin id only wins while
 * that plugin is still registered, so uninstalling one falls back instead of
 * trapping dictation on a missing engine. */
export function resolveDictationEngine(
	selected: DictationEngine | undefined,
	installed: readonly { engine: { id: string } }[],
): DictationEngine {
	if (!selected || selected === BUILTIN_DICTATION_ENGINE) return BUILTIN_DICTATION_ENGINE;
	return installed.some((row) => row.engine.id === selected) ? selected : BUILTIN_DICTATION_ENGINE;
}
