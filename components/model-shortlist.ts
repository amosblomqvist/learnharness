"use client";

import { useCallback, useState } from "react";

/**
 * The model menu's shortlist: the models the user ticked in the menu. VIEW
 * ONLY — it narrows what the shared model menu lists and changes nothing
 * about which models exist or can run. Remembered per device (the sidebar's
 * and the graph folder filter's discipline). Entries are never pruned: a
 * provider that is disconnected for a while keeps its ticks.
 */
const STORAGE_KEY = "lh:model-shortlist";

/** provider:id — the catalog's two coordinates (ids collide across providers). */
export const shortlistKey = (model: { provider: string; id: string }) => `${model.provider}:${model.id}`;

function readShortlist(): ReadonlySet<string> {
	try {
		const raw: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
		if (Array.isArray(raw)) return new Set(raw.filter((key): key is string => typeof key === "string"));
	} catch { /* server render, storage denied or a corrupt value: nothing ticked */ }
	return new Set();
}

/** Read once per mount: a model menu mounts when it opens, and only one is
 *  open at a time, so every opening sees the latest ticks. */
export function useModelShortlist() {
	const [shortlist, setShortlist] = useState(readShortlist);
	const toggle = useCallback((key: string) => {
		setShortlist((previous) => {
			const next = new Set(previous);
			if (!next.delete(key)) next.add(key);
			try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...next])); } catch { /* storage full/denied */ }
			return next;
		});
	}, []);
	return { shortlist, toggle };
}
