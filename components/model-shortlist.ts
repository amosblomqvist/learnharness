"use client";

import { useSyncExternalStore } from "react";
import { sanitizeUserSettings, type UserSettings } from "@/src/core";
import { notifySettingsSaved, onSettingsSaved } from "@/components/settings-signal";

/**
 * The model menu's shortlist: the models the user ticked in the menu. VIEW
 * ONLY — it narrows what the shared model menu lists and changes nothing
 * about which models exist or can run. Saved in the settings record
 * (settings.json, the `modelShortlist` section) — localStorage is scoped to
 * the origin, and the packaged app serves from a new port on every launch.
 * Entries are never pruned: a provider that is disconnected for a while keeps
 * its ticks.
 */
type Model = { provider: string; id: string };

/** provider:id — the catalog's two coordinates (ids collide across providers). */
export const shortlistKey = (model: Model) => `${model.provider}:${model.id}`;

const NOTHING_TICKED: ReadonlySet<string> = new Set();

/** One list per window, shared by every model menu: read on the first menu
 *  opening, then kept in memory; each tick writes the whole list back
 *  (replace-whole, like every settings section). The factory keeps transport
 *  tests isolated without a second persistence path. */
export function createModelShortlistStore(request: typeof fetch, saved: () => void = () => {}) {
	let ticked = new Map<string, Model>();
	/** undefined until the first read settles (the menu's loading state). */
	let snapshot: ReadonlySet<string> | undefined;
	/** A successful read backs `ticked`. Until then a write would replace the
	 *  saved list with a partial one, so ticks stay in memory only. */
	let loaded = false;
	let reading: Promise<void> | null = null;
	let writing = false;
	let unsaved = false;
	let revision = 0;
	const listeners = new Set<() => void>();
	const publish = () => {
		snapshot = new Set(ticked.keys());
		for (const listener of listeners) listener();
	};

	function load(refresh = false): Promise<void> {
		if (writing) return Promise.resolve(); // the list in memory is the newer one
		if (reading) return reading;
		if (loaded && !refresh) return Promise.resolve();
		const version = revision;
		reading = Promise.resolve().then(async () => {
			try {
				const res = await request("/api/settings");
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				const body = await res.json() as { settings: UserSettings | null };
				if (!("settings" in body)) throw new Error("no settings in the response");
				const models = sanitizeUserSettings(body.settings)?.modelShortlist?.models ?? [];
				if (version !== revision) return; // ticked meanwhile: memory is newer
				ticked = new Map(models.map((model) => [shortlistKey(model), model]));
				loaded = true;
				publish();
			} catch (error) {
				console.warn("[model-shortlist] could not read the ticked models", error);
				// Unknown list: the menu lists everything; the next opening retries.
				if (snapshot === undefined) publish();
			} finally {
				reading = null;
			}
		});
		return reading;
	}

	async function flush() {
		writing = true;
		while (unsaved) {
			unsaved = false;
			try {
				const res = await request("/api/settings/modelShortlist", {
					method: "PUT", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ models: [...ticked.values()] }),
				});
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				saved();
			} catch (error) {
				// The tick holds for this window; the next tick sends the whole list again.
				console.warn("[model-shortlist] could not save the ticked models", error);
			}
		}
		writing = false;
	}

	function toggle(model: Model) {
		revision++;
		const key = shortlistKey(model);
		if (!ticked.delete(key)) ticked.set(key, { provider: model.provider, id: model.id });
		publish();
		if (!loaded) {
			console.warn("[model-shortlist] not saved: the saved list has not been read");
			return;
		}
		unsaved = true;
		if (!writing) void flush();
	}

	return {
		load, toggle,
		getSnapshot: () => snapshot,
		// Nothing is ticked in a static render (no menu is open on the server).
		getServerSnapshot: (): ReadonlySet<string> | undefined => NOTHING_TICKED,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
}

let announcingSave = false;
const store = createModelShortlistStore((...args) => fetch(...args), () => {
	// Our own readers already hold the list that was just written.
	announcingSave = true;
	try { notifySettingsSaved("modelShortlist"); } finally { announcingSave = false; }
});
let readers = 0;
let stopSignals: (() => void) | undefined;

function subscribe(listener: () => void) {
	const off = store.subscribe(listener);
	if (readers++ === 0) {
		stopSignals = onSettingsSaved((section) => {
			if (section === "modelShortlist" && !announcingSave) void store.load(true);
		});
		void store.load();
	}
	return () => { off(); if (--readers === 0) { stopSignals?.(); stopSignals = undefined; } };
}

/** `shortlist` is undefined until the saved list is known (the first menu
 *  opening of a window) — the menu shows its loading state meanwhile. */
export function useModelShortlist() {
	const shortlist = useSyncExternalStore(subscribe, store.getSnapshot, store.getServerSnapshot);
	return { shortlist, toggle: store.toggle };
}
