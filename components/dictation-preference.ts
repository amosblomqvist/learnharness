"use client";

import { useSyncExternalStore } from "react";
import {
	FACTORY_SETTINGS, sanitizeDictationSettings, sanitizeUserSettings,
	type DictationLanguage, type DictationSettings, type UserSettings,
} from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

export type DictationRunConfig = Required<DictationSettings>;
const resolve = (section: DictationSettings): DictationRunConfig => ({ ...FACTORY_SETTINGS.dictation, ...section });
const INITIAL = { section: undefined as DictationSettings | undefined, language: undefined as DictationLanguage | undefined, saving: false, error: null as string | null };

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
	const publishSection = (section: DictationSettings) => publish({ section, language: resolve(section).language, error: null });

	function loadConfig(refresh = false): Promise<DictationRunConfig> {
		if (writing) return getConfig();
		if (reading && !refresh) return reading;
		if (!refresh && !needsRead && snapshot.section !== undefined) return Promise.resolve(resolve(snapshot.section));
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
				if (version !== revision) return getConfig();
				const section = record?.dictation ?? {};
				needsRead = false;
				unconfirmedSelection = false;
				publishSection(section);
				return resolve(section);
			} catch {
				if (version !== revision) return getConfig();
				const message = "Could not load dictation settings. Try again.";
				publish({ error: message });
				throw new Error(message);
			} finally {
				if (version === revision) reading = null;
			}
		});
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
				publishSection(desired);
				saved();
				return true;
			} catch {
				if (changesRouting) unconfirmedSelection = true;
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

	async function getConfig(): Promise<DictationRunConfig> {
		for (;;) {
			if (writing) await writing;
			else if (reading) await reading;
			else if (unconfirmedSelection) throw new Error("Dictation engine change was not confirmed. Check Settings.");
			else if (needsRead || snapshot.section === undefined) await loadConfig();
			else return resolve(snapshot.section);
		}
	}

	return {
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
			if (section === "dictation" && !announcingSave) void store.loadConfig(true).catch(() => {});
		});
		void store.getConfig().catch(() => {});
	}
	return () => { off(); if (--readers === 0) { stopSignals?.(); stopSignals = undefined; } };
}

export function useDictationLanguage() {
	const snapshot = useSyncExternalStore(subscribe, store.getSnapshot, store.getServerSnapshot);
	return { ...snapshot, load: store.load, save: store.save, getLanguage: store.getLanguage, getConfig: store.getConfig, savePatch: store.savePatch };
}
