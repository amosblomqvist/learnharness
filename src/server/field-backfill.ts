import { fieldPromptList } from "../core/fields.ts";
import { classifyClaims, type ClaimToClassify } from "../agent/subagents/field-classifier.ts";
import { fieldTagging } from "../agent/subagents/extraction.ts";
import { currentTaxonomy, fieldPathForId, tagClaims } from "./fields.ts";
import { readFieldTags } from "../store/field-tags.ts";
import { stores } from "./stores.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { piEngineForSpec } from "../agent/models.ts";

export const FIELD_BACKFILL_BATCH = 40;
// After the first batch has written the field-list prompt cache, later batches run this many at a time.
const FIELD_BACKFILL_AT_ONCE = 3;

function classify(claims: readonly ClaimToClassify[], fieldList: string): Promise<Record<string, string>> {
	const spec = resolveRoleSpec("extractor", stores.settingsStore.readSettings());
	if (!spec) return Promise.reject(new Error("no Light model is set"));
	return classifyClaims({ claims, fieldList, engine: piEngineForSpec(spec, true) });
}

function untaggedClaims(): ClaimToClassify[] {
	const tags = readFieldTags();
	const seen = new Map<string, ClaimToClassify>();
	for (const n of stores.graphStore.readNodes()) {
		if (tags[n.id] || seen.has(n.id)) continue;
		seen.set(n.id, { id: n.id, name: n.name, statement: n.statement });
	}
	return [...seen.values()];
}

export async function runFieldBackfill(): Promise<number> {
	let tagged = 0;
	const failed = new Set<string>();
	for (let round = 0; ; round++) {
		const pending = untaggedClaims().filter((c) => !failed.has(c.id));
		if (pending.length === 0) break;
		const tree = currentTaxonomy().tree;
		const list = fieldPromptList(tree);
		const batches = Array.from({ length: Math.min(round === 0 ? 1 : FIELD_BACKFILL_AT_ONCE, Math.ceil(pending.length / FIELD_BACKFILL_BATCH)) },
			(_, i) => pending.slice(i * FIELD_BACKFILL_BATCH, (i + 1) * FIELD_BACKFILL_BATCH));
		const settled = await Promise.allSettled(batches.map(async (batch) => {
			const picks = await classify(batch, list);
			const entries: Record<string, string[]> = {};
			for (const c of batch) {
				const path = fieldPathForId(picks[c.id], tree);
				if (path) entries[c.id] = path;
				else failed.add(c.id); // never loop on it
			}
			tagged += tagClaims(entries);
		}));
		const failure = settled.find((r) => r.status === "rejected");
		if (failure) {
			const error = failure.reason;
			console.warn(`[fields] backfill batch failed: ${error instanceof Error ? error.message : String(error)}`);
			B.lastFailureAt = Date.now();
			break;
		}
	}
	return tagged;
}

// globalThis: Next dev gives each route its own module copy; two backfills would classify claims twice.
type BackfillGlobal = { running: Promise<number> | null; again: boolean; lastFailureAt: number };
const bg = globalThis as typeof globalThis & { __jltFieldBackfill?: BackfillGlobal };
const B = (bg.__jltFieldBackfill ??= { running: null, again: false, lastFailureAt: 0 });
export const FIELD_BACKFILL_COOLDOWN_MS = 60_000;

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
