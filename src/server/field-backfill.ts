import { fieldPromptList } from "../core/fields.ts";
import { classifyClaims, type ClaimToClassify } from "../agent/subagents/field-classifier.ts";
import { fieldTagging } from "../agent/subagents/extraction.ts";
import { currentTaxonomy, fieldPathForId, tagClaims } from "./fields.ts";
import { readFieldTags } from "../store/field-tags.ts";
import { stores } from "./stores.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { piEngineForSpec } from "../agent/models.ts";

/** Classify every live claim that has no field yet, in batches, with the
 *  Light model. Single-flight: a kick while one runs schedules one more
 *  pass after it (claims that arrived meanwhile). */

export const FIELD_BACKFILL_BATCH = 40;

export const fieldBackfillDeps: {
	classify: (claims: readonly ClaimToClassify[], fieldList: string) => Promise<Record<string, string>>;
} = {
	// The engine is resolved per batch from the Light slot (the extractor
	// role), as the chat handler does; without one the batch fails and the
	// cooldown waits before trying again.
	classify: (claims, fieldList) => {
		const spec = resolveRoleSpec("extractor", stores.settingsStore.readSettings());
		if (!spec) return Promise.reject(new Error("no Light model is set"));
		return classifyClaims({ claims, fieldList, engine: piEngineForSpec(spec, true) });
	},
};

function untaggedClaims(): ClaimToClassify[] {
	const tags = readFieldTags();
	const seen = new Map<string, ClaimToClassify>();
	for (const n of stores.graphStore.readNodes()) {
		if (tags[n.id] || seen.has(n.id)) continue;
		seen.set(n.id, { id: n.id, name: n.name, statement: n.statement });
	}
	return [...seen.values()];
}

/** One pass over the untagged claims. Returns how many were tagged. */
export async function runFieldBackfill(): Promise<number> {
	let tagged = 0;
	const failed = new Set<string>();
	for (;;) {
		const batch = untaggedClaims().filter((c) => !failed.has(c.id)).slice(0, FIELD_BACKFILL_BATCH);
		if (batch.length === 0) break;
		const tree = currentTaxonomy().tree;
		let picks: Record<string, string> = {};
		try {
			picks = await fieldBackfillDeps.classify(batch, fieldPromptList(tree));
		} catch (error) {
			console.warn(`[fields] backfill batch failed: ${error instanceof Error ? error.message : String(error)}`);
			B.lastFailureAt = Date.now();
			break; // try again on a later kick, after the cooldown
		}
		const entries: Record<string, string[]> = {};
		for (const c of batch) {
			const path = fieldPathForId(picks[c.id], tree);
			if (path) entries[c.id] = path;
			else failed.add(c.id); // no usable answer this pass; never loop on it
		}
		tagged += tagClaims(entries);
	}
	return tagged;
}

// Single-flight state on globalThis: Next dev gives each route its own
// module instances, and two backfills would classify the same claims twice.
type BackfillGlobal = { running: Promise<number> | null; again: boolean; lastFailureAt: number };
const bg = globalThis as typeof globalThis & { __jltFieldBackfill?: BackfillGlobal };
const B = (bg.__jltFieldBackfill ??= { running: null, again: false, lastFailureAt: 0 });
/** After a failed call (no key, provider error), wait before trying again. */
export const FIELD_BACKFILL_COOLDOWN_MS = 60_000;

/** Start a backfill if none is running; otherwise queue one more pass. */
export function kickFieldBackfill(): Promise<number> {
	if (!B.running && Date.now() - B.lastFailureAt < FIELD_BACKFILL_COOLDOWN_MS) return Promise.resolve(0);
	if (B.running) {
		B.again = true;
		return B.running;
	}
	B.running = (async () => {
		let total = 0;
		do {
			B.again = false;
			total += await runFieldBackfill();
		} while (B.again);
		return total;
	})().finally(() => { B.running = null; });
	return B.running;
}

// The extractor tags new claims in the same call that extracts them; the
// backfill picks up anything it left untagged.
fieldTagging.list = () => fieldPromptList(currentTaxonomy().tree);
fieldTagging.tag = (byNode) => {
	const tree = currentTaxonomy().tree;
	const entries: Record<string, string[]> = {};
	for (const [id, n] of Object.entries(byNode)) {
		const path = fieldPathForId(n, tree);
		if (path) entries[id] = path;
	}
	tagClaims(entries);
	void kickFieldBackfill();
};
