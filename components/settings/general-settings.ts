"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { FACTORY_SETTINGS, sanitizeUserSettings, type GeneralSettings, type UserSettings } from "@/src/core";
import { onSettingsSaved } from "@/components/settings-signal";

export interface ResolvedGeneralSettings {
	autoUpdate: boolean;
	activities: boolean;
	sidebarPlugins: readonly string[];
	notes: boolean;
	/** True once the first /api/settings attempt has settled, successfully or not. */
	loaded: boolean;
	/** True when the last load attempt failed; the values are then defaults. */
	loadFailed: boolean;
}

export type GeneralSettingsValues = Omit<ResolvedGeneralSettings, "loaded" | "loadFailed">;

const DEFAULT_GENERAL: ResolvedGeneralSettings = {
	autoUpdate: FACTORY_SETTINGS.general.autoUpdate,
	activities: FACTORY_SETTINGS.general.activities,
	sidebarPlugins: [],
	notes: FACTORY_SETTINGS.general.notes,
	loaded: false,
	loadFailed: false,
};

let currentSnapshot: ResolvedGeneralSettings = DEFAULT_GENERAL;
const listeners = new Set<() => void>();
let inFlight: Promise<ResolvedGeneralSettings> | null = null;
let initialized = false;

function emitChange() {
	for (const listener of listeners) listener();
}

function markFailed(): ResolvedGeneralSettings {
	if (!currentSnapshot.loaded) {
		currentSnapshot = { ...currentSnapshot, loaded: true, loadFailed: true };
		emitChange();
	}
	return currentSnapshot;
}

export function fetchGeneralSettings(): Promise<ResolvedGeneralSettings> {
	if (inFlight) return inFlight;
	inFlight = fetch("/api/settings")
		.then((res) => (res.ok ? res.json() : null))
		.then((body: { settings?: UserSettings | null } | null) => {
			inFlight = null;
			if (!body) return markFailed();
			const sanitized = sanitizeUserSettings(body.settings ?? undefined);
			const next: ResolvedGeneralSettings = {
				autoUpdate: sanitized?.general?.autoUpdate ?? FACTORY_SETTINGS.general.autoUpdate,
				activities: sanitized?.general?.activities ?? FACTORY_SETTINGS.general.activities,
				sidebarPlugins: sanitized?.general?.sidebarPlugins ?? [],
				notes: sanitized?.general?.notes ?? FACTORY_SETTINGS.general.notes,
				loaded: true,
				loadFailed: false,
			};
			if (
				next.loaded !== currentSnapshot.loaded ||
				next.loadFailed !== currentSnapshot.loadFailed ||
				next.autoUpdate !== currentSnapshot.autoUpdate ||
				next.activities !== currentSnapshot.activities ||
				next.sidebarPlugins.length !== currentSnapshot.sidebarPlugins.length ||
				next.sidebarPlugins.some((id, i) => id !== currentSnapshot.sidebarPlugins[i]) ||
				next.notes !== currentSnapshot.notes
			) {
				currentSnapshot = next;
				emitChange();
			}
			return currentSnapshot;
		})
		.catch(() => {
			inFlight = null;
			return markFailed();
		});
	return inFlight;
}

function subscribe(callback: () => void): () => void {
	listeners.add(callback);
	if (!initialized && typeof window !== "undefined") {
		initialized = true;
		void fetchGeneralSettings();
	}
	return () => {
		listeners.delete(callback);
	};
}

function getSnapshot(): ResolvedGeneralSettings {
	return currentSnapshot;
}

function getServerSnapshot(): ResolvedGeneralSettings {
	return currentSnapshot;
}

if (typeof window !== "undefined") {
	onSettingsSaved((section) => {
		if (section === "general") {
			void fetchGeneralSettings();
		}
	});
}

/**
 * Live, reactive hook for GeneralSettings across the entire app.
 * Re-reads immediately whenever settings are saved.
 */
export function useGeneralSettings(): ResolvedGeneralSettings {
	return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function _setGeneralSettingsForTest(next: GeneralSettingsValues) {
	currentSnapshot = { ...next, loaded: true, loadFailed: false };
	emitChange();
}

export function _resetGeneralSettingsForTest() {
	currentSnapshot = DEFAULT_GENERAL;
	initialized = false;
	inFlight = null;
	emitChange();
}
