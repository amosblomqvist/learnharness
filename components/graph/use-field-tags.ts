"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { displayFieldPath, type FieldNode } from "@/src/core";
import type { Claim } from "./graph-model";

export type FieldsView = {
	tags: Record<string, string[]>;
	tree: FieldNode[];
	groupingLayers: string[];
	attribution: { text: string; source: string; license: string; revision: number | null; edited: boolean };
	untagged: number;
};

const POLL_MS = 4000;

/** Field tags from /api/graph/fields. While claims are still waiting for
 *  the backfill, it re-reads every few seconds so they move into their
 *  fields as they are classified. */
export function useFieldTags(): { view: FieldsView | null; failed: boolean; refresh: () => void } {
	const [view, setView] = useState<FieldsView | null>(null);
	const [failed, setFailed] = useState(false);
	const seq = useRef(0);
	const refresh = useCallback(() => {
		const mine = ++seq.current;
		fetch("/api/graph/fields", { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<FieldsView>) : Promise.reject(new Error(String(r.status)))))
			.then((v) => {
				if (!v || typeof v.tags !== "object" || !Array.isArray(v.tree)) throw new Error("malformed fields view");
				if (mine === seq.current) { setView(v); setFailed(false); }
			})
			.catch(() => { if (mine === seq.current) setFailed(true); });
	}, []);
	useEffect(() => {
		refresh();
		window.addEventListener("lh:graph-revision", refresh);
		return () => window.removeEventListener("lh:graph-revision", refresh);
	}, [refresh]);
	useEffect(() => {
		if (!view || view.untagged === 0) return;
		const timer = setTimeout(refresh, POLL_MS);
		return () => clearTimeout(timer);
	}, [view, refresh]);
	return { view, failed, refresh };
}

export const UNSORTED = "Unsorted";

/** Group claims by discipline → subdiscipline from their field tag. */
export function fieldGroupOf(view: FieldsView): (claim: Omit<Claim, "group">) => string[] {
	return (claim) => {
		const path = view.tags[claim.id];
		if (!path) return [UNSORTED];
		const { discipline, subdiscipline } = displayFieldPath(path, view.groupingLayers);
		return subdiscipline ? [discipline, subdiscipline] : [discipline];
	};
}

/** Wikipedia's branches in order, each with the disciplines under it. */
export function fieldBranches(view: FieldsView): { name: string; disciplines: Set<string> }[] {
	const grouping = new Set(view.groupingLayers.map((g) => g.toLowerCase()));
	return view.tree.map((branch) => {
		const disciplines = new Set<string>();
		const walk = (nodes: readonly FieldNode[]) => {
			for (const n of nodes) {
				if (grouping.has(n.name.toLowerCase())) walk(n.children ?? []);
				else disciplines.add(n.name);
			}
		};
		walk(branch.children ?? []);
		if (disciplines.size === 0) disciplines.add(branch.name);
		return { name: branch.name, disciplines };
	});
}
