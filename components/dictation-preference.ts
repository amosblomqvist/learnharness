"use client";

import { useSyncExternalStore } from "react";
import {
	FACTORY_SETTINGS, sanitizeDictationSettings, sanitizeUserSettings, isDictationEngineId,
	type DictationEngineId, type DictationLanguage, type DictationSettings, type UserSettings,
} from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";
import { clientTranslate } from "@/components/i18n";

export type DictationRunConfig = Required<DictationSettings>;
export type ConfirmedDictationRunConfig = DictationRunConfig & { deepgramKeyPresent?: boolean };
const resolve = (section: DictationSettings): DictationRunConfig => ({ ...FACTORY_SETTINGS.dictation, ...section });
const INITIAL = { section: undefined as DictationSettings | undefined, language: undefined as DictationLanguage | undefined,
	selectedEngine: undefined as DictationEngineId | null | undefined, deepgramKeyPresent: undefined as boolean | undefined,
	saving: false, error: null as string | null };

/** One confirmed section and one write in flight, shared by every surface. */
export function createDictationLanguageStore(request: typeof fetch, saved: () => void = () => {}) {
	let snapshot = INITIAL;
	let reading: Promise<DictationRunConfig> | null = null;
	let writing: Promise<boolean> | null = null;
	let revision = 0;
	let needsRead = true;
	let unconfirmedSelection = false;
	const listeners = new Set<() => void>();
	const publish = (patch: Partial<typeof INITIAL>) => {
		snapshot = { ...snapshot, ...patch };
		for (const listener of listeners) listener();
	};

	function loadConfig(refresh = false, preserveSaveError = false): Promise<DictationRunConfig> {
		if (writing) return refresh ? writing.then(() => loadConfig(true, preserveSaveError)) : getConfig();
		if (reading && !refresh) return reading;
		if (!refresh && !needsRead && snapshot.section !== undefined) return Promise.resolve(resolve(snapshot.section));
		const version = ++revision;
		needsRead = true;
		reading = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings", { cache: "no-store" });
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings | null; dictationEngine?: unknown; deepgramKeyPresent?: unknown };
				if (!("settings" in body)) throw new Error();
				const record = sanitizeUserSettings(body.settings);
				if (body.settings !== null && record === null) throw new Error();
				if (version !== revision) return getConfig();
				const section = record?.dictation ?? {};
				needsRead = false;
				unconfirmedSelection = false;
				const selectedEngine = isDictationEngineId(body.dictationEngine) || body.dictationEngine === null ? body.dictationEngine : undefined;
				const deepgramKeyPresent = selectedEngine === "deepgram" && typeof body.deepgramKeyPresent === "boolean" ? body.deepgramKeyPresent : undefined;
				publish({ section, language: resolve(section).language, selectedEngine, deepgramKeyPresent,
					error: preserveSaveError && snapshot.error === clientTranslate("dictationPreferenceErrors.saveFailed") ? snapshot.error : null });
				return resolve(section);
			} catch {
				if (version !== revision) return getConfig();
				const message = clientTranslate("dictationPreferenceErrors.loadFailed");
				publish({ selectedEngine: undefined, error: message });
				throw new Error(message);
			} finally {
				if (version === revision) reading = null;
			}
		});
		// A key-change signal starts a fresh read: don't enable Done with an
		// earlier positive observation while the new effective key is unknown.
		if (snapshot.deepgramKeyPresent !== undefined) publish({ deepgramKeyPresent: undefined });
		return reading;
	}

	function savePatch(patch: Partial<DictationSettings>): Promise<boolean> {
		if (writing || snapshot.section === undefined) return Promise.resolve(false);
		const desired = sanitizeDictationSettings({ ...snapshot.section, ...patch });
		const changesRouting = Object.keys(patch).some(key => key !== "language");
		revision++;
		reading = null;
		writing = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings/dictation", {
					method: "PUT", headers: { "Content-Type": "application/json" },
					body: JSON.stringify(desired),
				});
				if (!res.ok) throw new Error();
				const body = await res.json() as { settings: UserSettings };
				const confirmed = body.settings?.dictation;
				if (!confirmed || JSON.stringify(sanitizeDictationSettings(confirmed as Record<string, unknown>)) !== JSON.stringify(desired)) throw new Error();
				needsRead = false;
				unconfirmedSelection = false;
				const selectedEngine = desired.engine ?? snapshot.selectedEngine;
				publish({ section: desired, language: resolve(desired).language, selectedEngine,
					deepgramKeyPresent: selectedEngine === "deepgram" ? snapshot.deepgramKeyPresent : undefined, error: null });
				saved();
				return true;
			} catch {
				if (changesRouting) unconfirmedSelection = true;
				publish({ error: clientTranslate("dictationPreferenceErrors.saveFailed") });
				return false;
			} finally {
				writing = null;
				publish({ saving: false });
			}
		});
		publish({ saving: true, error: null });
		return writing;
	}

	async function getConfig(): Promise<DictationRunConfig> {
		for (;;) {
			if (writing) await writing;
			else if (reading) await reading;
			else if (unconfirmedSelection) throw new Error(clientTranslate("dictationPreferenceErrors.engineChangeUnconfirmed"));
			else if (needsRead || snapshot.section === undefined) await loadConfig();
			else return resolve(snapshot.section);
		}
	}

	/** Preferences can remain cached for UI/navigation, but audio routing
	 * must use a fresh server snapshot at each start. Failed engine writes
	 * remain fail-closed until a confirmed save/explicit refresh. */
	async function confirmRecordingConfig(): Promise<ConfirmedDictationRunConfig | null> {
		await getConfig();
		await loadConfig(true, true);
		const config = await getConfig();
		if (snapshot.selectedEngine === undefined) throw new Error(clientTranslate("dictationPreferenceErrors.engineConfirmFailed"));
		return snapshot.selectedEngine === null ? null : { ...config, engine: snapshot.selectedEngine,
			...(snapshot.selectedEngine === "deepgram" ? { deepgramKeyPresent: snapshot.deepgramKeyPresent } : {}) };
	}

	return {
		confirmRecordingConfig,
		load: async (refresh = false) => (await loadConfig(refresh)).language,
		save: (language: DictationLanguage) => savePatch({ language }),
		getLanguage: async () => (await getConfig()).language,
		loadConfig, savePatch, getConfig,
		getSnapshot: () => snapshot,
		getServerSnapshot: () => INITIAL,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
}

let announcingSave = false;
const store = createDictationLanguageStore((...args) => fetch(...args), () => {
	announcingSave = true;
	try { notifySettingsSaved("dictation"); } finally { announcingSave = false; }
});
let readers = 0;
let stopSignals: (() => void) | undefined;

function subscribe(listener: () => void) {
	const off = store.subscribe(listener);
	if (readers++ === 0) {
		stopSignals = onSettingsSaved((section) => {
			if ((section === "dictation" && !announcingSave) || section === "keys") void store.loadConfig(true).catch(() => {});
		});
		void store.getConfig().catch(() => {});
	}
	return () => { off(); if (--readers === 0) { stopSignals?.(); stopSignals = undefined; } };
}

export function useDictationLanguage() {
	const snapshot = useSyncExternalStore(subscribe, store.getSnapshot, store.getServerSnapshot);
	return { ...snapshot, load: store.load, save: store.save, getLanguage: store.getLanguage, getConfig: store.getConfig, confirmRecordingConfig: store.confirmRecordingConfig, savePatch: store.savePatch };
}
