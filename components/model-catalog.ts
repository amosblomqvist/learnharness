"use client";

import { useCallback, useEffect, useState } from "react";
import type { ModelCatalogRefreshResponse, ModelCatalogResponse } from "@/src/core";
import { onSettingsSaved } from "@/components/settings-signal";

// Shared stale-while-revalidate catalog. Metadata refreshes retain the last
// good snapshot; connection changes clear selectable models immediately.
let catalogCache: ModelCatalogResponse | undefined;
let catalogError = false;
let catalogInflight: Promise<void> | undefined;
let catalogGeneration = 0;
let catalogSignalsWindow: Window | undefined;
const catalogReaders = new Set<() => void>();
const publishCatalog = () => { for (const reader of catalogReaders) reader(); };

function fetchCatalog(revalidate = false): void {
	if (revalidate) { catalogGeneration++; catalogInflight = undefined; }
	if (catalogInflight) return;
	const generation = catalogGeneration;
	catalogError = false;
	publishCatalog();
	catalogInflight = fetch("/api/models")
		.then((r) => { if (!r.ok) throw new Error(`catalog request failed: ${r.status}`); return r.json() as Promise<ModelCatalogResponse>; })
		.then((c) => {
			if (generation === catalogGeneration) { catalogCache = c; catalogError = false; publishCatalog(); }
		})
		.catch(() => {
			if (generation === catalogGeneration) { catalogError = true; publishCatalog(); }
		})
		.finally(() => { if (generation === catalogGeneration) catalogInflight = undefined; });
}

/** Explicit settings action, separate from ordinary reads/rereads. */
export async function refreshRemoteModelCatalog() {
	const generation = catalogGeneration;
	const response = await fetch("/api/models", { method: "POST" });
	if (!response.ok) throw new Error("Model catalog refresh failed");
	const { outcome, catalog } = await response.json() as ModelCatalogRefreshResponse;
	if (generation === catalogGeneration) {
		catalogGeneration++;
		catalogInflight = undefined;
		catalogCache = catalog;
		catalogError = false;
		publishCatalog();
	} else {
		// A settings/connection change superseded this response. Re-read the
		// local catalog instead of reviving a stale selection or connection.
		fetchCatalog(true);
	}
	return outcome;
}

export function useModelCatalog(revalidateOnMount = false): { catalog: ModelCatalogResponse | undefined; failed: boolean; refresh: () => void } {
	const [snapshot, setSnapshot] = useState(() => ({ catalog: catalogCache, failed: catalogError }));
	useEffect(() => {
		const read = () => setSnapshot({ catalog: catalogCache, failed: catalogError });
		catalogReaders.add(read);
		if (catalogSignalsWindow !== window) {
			catalogSignalsWindow = window;
			// Keep invalidation alive between readers, without fetching for an empty view.
			onSettingsSaved((section) => {
				const connectionChanged = section === "keys" || section === "claudeCode";
				if (!connectionChanged && section !== "models") return;
				if (connectionChanged || !catalogReaders.size) catalogCache = undefined;
				if (catalogReaders.size) fetchCatalog(true);
				else { catalogGeneration++; catalogInflight = undefined; }
			});
		}
		if (revalidateOnMount || !catalogCache) fetchCatalog();
		read();
		return () => { catalogReaders.delete(read); };
	}, [revalidateOnMount]);
	const refresh = useCallback(() => fetchCatalog(true), []);
	return { ...snapshot, refresh };
}
