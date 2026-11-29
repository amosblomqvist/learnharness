"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useServerEvent, useServerResync } from "@/components/server-events";
import type { GraphSnapshot } from "@/src/core";

/** The graph snapshot, kept fresh: refetched on `lh:graph-revision`
 *  (deletes) and whenever an extraction run leaves the status feed (its
 *  merge has landed). `null` while the first read is in flight. */
export function useGraphSnapshot(): { snapshot: GraphSnapshot | null; failed: boolean; refresh: () => void } {
	const [snapshot, setSnapshot] = useState<GraphSnapshot | null>(null);
	const [failed, setFailed] = useState(false);
	const seq = useRef(0);
	const refresh = useCallback(() => {
		const mine = ++seq.current;
		fetch("/api/graph", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<GraphSnapshot>) : Promise.reject(new Error(String(r.status)))))
			.then((s) => { if (mine === seq.current) { setSnapshot(s); setFailed(false); } })
			.catch(() => { if (mine === seq.current) setFailed(true); });
	}, []);

	const runIds = useRef(new Set<string>());
	const readStatus = useCallback(() => {
		fetch("/api/graph/status")
			.then((r) => r.json() as Promise<{ runs: { id: string }[] }>)
			.then(({ runs }) => {
				const ids = new Set(runs.map((r) => r.id));
				if ([...runIds.current].some((id) => !ids.has(id))) refresh();
				runIds.current = ids;
			})
			.catch(() => {});
	}, [refresh]);
	const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useServerEvent("activity-changed", () => {
		clearTimeout(debounce.current);
		debounce.current = setTimeout(readStatus, 250);
	});
	useServerResync(() => { readStatus(); refresh(); });

	useEffect(() => {
		refresh();
		readStatus();
		window.addEventListener("lh:graph-revision", refresh);
		return () => {
			window.removeEventListener("lh:graph-revision", refresh);
			clearTimeout(debounce.current);
		};
	}, [refresh, readStatus]);

	return { snapshot, failed, refresh };
}
