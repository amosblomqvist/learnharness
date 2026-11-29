"use client";

import { useMemo } from "react";
import { buildGraphModel, type GraphModel } from "@/components/graph/graph-model";
import { useGraphSnapshot } from "@/components/graph/use-graph-snapshot";
import { fieldGroupOf, useFieldTags } from "@/components/graph/use-field-tags";
import { texPlain } from "@/components/graph/inline-tex";

export type TopicSuggestion = { label: string; meta: string; claimIds: string[] };

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Suggestions from the graph: fields and subfields (with claim counts),
 *  lessons, and single claims. Pure, for tests. */
export function topicSuggestions(model: GraphModel): TopicSuggestion[] {
	const out: TopicSuggestion[] = [];
	for (const g of model.groups) {
		if (g.name === "Unsorted") continue;
		out.push({ label: g.name, meta: `${g.depth === 1 ? "Field" : "Subfield"}, ${plural(g.members.length, "claim")}`, claimIds: g.members });
	}
	const bySession = new Map<string, string[]>();
	for (const c of model.claims) for (const s of c.sessions) bySession.set(s, [...(bySession.get(s) ?? []), c.id]);
	for (const [session, ids] of bySession) {
		const title = model.sessions[session];
		if (title) out.push({ label: title, meta: `Lesson, ${plural(ids.length, "claim")}`, claimIds: ids });
	}
	for (const c of model.claims) {
		out.push({ label: texPlain(c.name), meta: `Claim in ${c.group.at(-1) ?? "your graph"}`, claimIds: [c.id] });
	}
	return out;
}

/** Up to `limit` suggestions matching the query, skipping chosen labels. */
export function matchSuggestions(all: readonly TopicSuggestion[], query: string, chosen: readonly string[], limit = 5): TopicSuggestion[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const taken = new Set(chosen.map((c) => c.toLowerCase()));
	const hits = all.filter((s) => !taken.has(s.label.toLowerCase()) && s.label.toLowerCase().includes(q));
	hits.sort((a, b) => Number(!a.label.toLowerCase().startsWith(q)) - Number(!b.label.toLowerCase().startsWith(q)));
	return hits.slice(0, limit);
}

export function useTopicSuggestions(): TopicSuggestion[] {
	const { snapshot } = useGraphSnapshot();
	const fields = useFieldTags();
	return useMemo(() => {
		if (!snapshot) return [];
		return topicSuggestions(buildGraphModel(snapshot, fields.view ? fieldGroupOf(fields.view) : undefined));
	}, [snapshot, fields.view]);
}
