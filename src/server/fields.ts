import disciplines from "../core/fields/disciplines.json" with { type: "json" };
import { flattenFields, hasFieldPath, parseOutlineText, type FieldTaxonomy } from "../core/fields.ts";
import { readFieldListOverride, readFieldTags, writeFieldListOverride, writeFieldTags } from "../store/field-tags.ts";
import { stores } from "./stores.ts";

/** Field tags for claims (Just Learn Things, plan 4). Tags are a sidecar
 *  keyed by proposition id; every write here is synchronous, so a
 *  read-modify-write never interleaves with another one. */

export const DEFAULT_TAXONOMY = disciplines as FieldTaxonomy;

export function currentTaxonomy(): FieldTaxonomy {
	return readFieldListOverride() ?? DEFAULT_TAXONOMY;
}

function liveNodeIds(): Set<string> {
	return new Set(stores.graphStore.readNodes().map((n) => n.id));
}

export interface FieldsView {
	tags: Record<string, string[]>;
	tree: FieldTaxonomy["tree"];
	groupingLayers: string[];
	attribution: { text: string; source: string; license: string; revision: number | null; edited: boolean };
	/** Live claims with no tag yet (the backfill's queue). */
	untagged: number;
}

export function fieldsView(): FieldsView {
	const taxonomy = currentTaxonomy();
	const live = liveNodeIds();
	const tags = Object.fromEntries(Object.entries(readFieldTags()).filter(([id]) => live.has(id)));
	return {
		tags,
		tree: taxonomy.tree,
		groupingLayers: taxonomy.groupingLayers,
		attribution: {
			text: DEFAULT_TAXONOMY.attribution,
			source: DEFAULT_TAXONOMY.source,
			license: DEFAULT_TAXONOMY.license,
			revision: DEFAULT_TAXONOMY.revision,
			edited: readFieldListOverride() !== null,
		},
		untagged: [...live].filter((id) => !tags[id]).length,
	};
}

/** Tag claims. Without `overwrite`, a claim that already has a tag keeps
 *  it (the first tag wins). Paths not in the current list are ignored,
 *  and tags for deleted claims are pruned on the way through. */
export function tagClaims(entries: Readonly<Record<string, readonly string[]>>, options: { overwrite?: boolean } = {}): number {
	const taxonomy = currentTaxonomy();
	const live = liveNodeIds();
	const tags = Object.fromEntries(Object.entries(readFieldTags()).filter(([id]) => live.has(id)));
	let written = 0;
	for (const [id, path] of Object.entries(entries)) {
		if (!live.has(id) || !hasFieldPath(taxonomy.tree, path)) continue;
		if (tags[id] && !options.overwrite) continue;
		tags[id] = [...path];
		written++;
	}
	writeFieldTags(tags);
	return written;
}

/** Resolve a list number (as the model sees it) to a path. */
export function fieldPathForId(id: string | number | undefined, tree = currentTaxonomy().tree): string[] | null {
	const n = typeof id === "number" ? id : Number(String(id ?? "").trim());
	if (!Number.isInteger(n) || n < 1) return null;
	return flattenFields(tree).find((e) => e.id === n)?.path ?? null;
}

/** Drop tags whose path is no longer an entry; those claims are
 *  re-tagged by the next backfill. Returns how many were dropped. */
function pruneTagsTo(taxonomy: FieldTaxonomy): number {
	const tags = readFieldTags();
	let dropped = 0;
	for (const [id, path] of Object.entries(tags)) {
		if (!hasFieldPath(taxonomy.tree, path)) { delete tags[id]; dropped++; }
	}
	if (dropped > 0) writeFieldTags(tags);
	return dropped;
}

export type FieldListResult = { ok: true; dropped: number } | { ok: false; error: string; line: number };

export function setFieldList(text: string): FieldListResult {
	const parsed = parseOutlineText(text);
	if ("error" in parsed) return { ok: false, error: parsed.error, line: parsed.line };
	const taxonomy: FieldTaxonomy = { ...DEFAULT_TAXONOMY, tree: parsed.tree };
	writeFieldListOverride(taxonomy);
	return { ok: true, dropped: pruneTagsTo(taxonomy) };
}

export function resetFieldList(): FieldListResult {
	writeFieldListOverride(null);
	return { ok: true, dropped: pruneTagsTo(DEFAULT_TAXONOMY) };
}
