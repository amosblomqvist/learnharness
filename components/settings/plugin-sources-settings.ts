"use client";

import { useSyncExternalStore } from "react";
import {
	DEFAULT_PLUGIN_SOURCES,
	resolveSettings,
	sanitizeUserSettings,
	type PluginSourceRepo,
	type UserSettings,
} from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

let currentSnapshot: PluginSourceRepo[] = DEFAULT_PLUGIN_SOURCES;
const listeners = new Set<() => void>();
let inFlight: Promise<PluginSourceRepo[]> | null = null;
let initialized = false;
let unsubscribeSavedSignal: (() => void) | null = null;

function emitChange() {
	for (const listener of listeners) listener();
}

function areReposEqual(a: readonly PluginSourceRepo[], b: readonly PluginSourceRepo[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const left = a[i]!;
		const right = b[i]!;
		if (
			left.id !== right.id ||
			left.url !== right.url ||
			left.label !== right.label ||
			left.enabled !== right.enabled
		) {
			return false;
		}
	}
	return true;
}

export function fetchPluginSourcesSettings(): Promise<PluginSourceRepo[]> {
	if (inFlight) return inFlight;
	inFlight = fetch("/api/settings")
		.then((res) => (res.ok ? res.json() : null))
		.then((body: { settings?: UserSettings | null } | null) => {
			inFlight = null;
			if (!body) return currentSnapshot;
			const sanitized = sanitizeUserSettings(body.settings ?? undefined);
			const next = resolveSettings(sanitized).pluginSources.repositories;
			if (!areReposEqual(next, currentSnapshot)) {
				currentSnapshot = next;
				emitChange();
			}
			return currentSnapshot;
		})
		.catch(() => {
			inFlight = null;
			return currentSnapshot;
		});
	return inFlight;
}

async function putPluginSources(
	payload: { repositories?: PluginSourceRepo[] },
	fallback: PluginSourceRepo[],
): Promise<PluginSourceRepo[]> {
	const res = await fetch("/api/settings/pluginSources", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(payload),
	});
	const body = (await res.json().catch(() => null)) as {
		settings?: UserSettings | null;
		error?: string;
	} | null;
	if (!res.ok) {
		throw new Error(body?.error || `Failed to save plugin repositories (${res.status})`);
	}
	const next =
		body?.settings !== undefined
			? resolveSettings(sanitizeUserSettings(body.settings ?? undefined)).pluginSources.repositories
			: fallback;
	if (!areReposEqual(next, currentSnapshot)) {
		currentSnapshot = next;
		emitChange();
	}
	if (typeof window !== "undefined") {
		notifySettingsSaved("pluginSources");
	}
	return currentSnapshot;
}

export function savePluginSources(repositories: PluginSourceRepo[]): Promise<PluginSourceRepo[]> {
	return putPluginSources({ repositories }, repositories);
}

export function resetPluginSources(): Promise<PluginSourceRepo[]> {
	return putPluginSources({}, DEFAULT_PLUGIN_SOURCES);
}

function subscribe(callback: () => void): () => void {
	listeners.add(callback);
	if (typeof window !== "undefined") {
		if (!unsubscribeSavedSignal) {
			unsubscribeSavedSignal = onSettingsSaved((section) => {
				if (section === "pluginSources") {
					void fetchPluginSourcesSettings();
				}
			});
		}
		if (!initialized) {
			initialized = true;
			void fetchPluginSourcesSettings();
		}
	}
	return () => {
		listeners.delete(callback);
	};
}

function getSnapshot(): PluginSourceRepo[] {
	return currentSnapshot;
}

function getServerSnapshot(): PluginSourceRepo[] {
	return currentSnapshot;
}

/**
 * Live, reactive hook for PluginSourcesSettings across the app.
 * Re-reads immediately whenever pluginSources settings are saved.
 */
export function usePluginSourcesSettings(): PluginSourceRepo[] {
	return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function _setPluginSourcesSettingsForTest(next: PluginSourceRepo[]) {
	currentSnapshot = next;
	emitChange();
}

export function _resetPluginSourcesSettingsForTest() {
	currentSnapshot = DEFAULT_PLUGIN_SOURCES;
	initialized = false;
	inFlight = null;
	unsubscribeSavedSignal?.();
	unsubscribeSavedSignal = null;
	emitChange();
}
