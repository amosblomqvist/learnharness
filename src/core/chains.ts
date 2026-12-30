import type { GraphNode } from "./contracts/graph.ts";
import type { GraphContextPick } from "./native-messages.ts";
import { stripModelValueDebris } from "./value-debris.ts";

/** Shared by the picker, both composers, and the session creation route. */
export const MAX_GRAPH_PICKS = 64;

export function graphSelectionOverflow(count: number): string | undefined {
	const extra = count - MAX_GRAPH_PICKS;
	if (extra > 0) return `Remove ${extra} ${extra === 1 ? "node" : "nodes"} to fit the limit of ${MAX_GRAPH_PICKS}.`;
}

/**
 * Selection-facing chain views — pure + browser-safe (the shell's chain
 * table consumes these; the barrel exports them). Born in the practice
 * contracts (2026-09-29), orphaned onto their own module when the batch
 * practice module was replaced by practice sessions (2026-10-04).
 */

/** A complete selected argument, or a singleton for a node that takes
 *  part in no complete argument within this selection. */
export interface ReasoningChain {
	/** Argument id, or the proposition id for a singleton. */
	id: string;
	/** Premise node ids — every follows-edge source into the conclusion,
	 *  sorted. Empty = a singleton chain (an edge-less node). */
	premises: string[];
	/** The conclusion node id. */
	conclusion: string;
}

/** The stored chains filtered to a selection (chains-primary, owner
 *  2026-09-30): a chain rides along iff its conclusion AND every premise
 *  are selected; a node in no surviving chain is a singleton chain
 *  (premises: []). Premise-only nodes whose chain was excluded are
 *  singletons — the same inclusion law as the pre-chains edge grouping.
 *  Every stored chain keeps its OWN id (arg_…) — two independent
 *  arguments for one conclusion stay distinct. Deterministic: chains
 *  sorted by id, premises sorted. */
export function chainsForSelection(
	nodes: ReadonlyArray<{ id: string }>,
	chains: readonly ReasoningChain[],
): ReasoningChain[] {
	return graphSelection(nodes, chains).chains;
}

/** A missing co-premise excludes the whole argument. Track its conclusion
 *  even when that node also participates in a different, complete chain. */
export function graphSelection(nodes: ReadonlyArray<{ id: string }>, chains: readonly ReasoningChain[]) {
	const selected = new Set(nodes.map((n) => n.id));
	const chained = new Set<string>();
	const outside = new Set<string>();
	const included: ReasoningChain[] = [];
	for (const chain of chains) {
		if (!selected.has(chain.conclusion)) continue;
		if (!chain.premises.every((premise) => selected.has(premise))) {
			outside.add(chain.conclusion);
			continue;
		}
		included.push({ id: chain.id, premises: [...chain.premises].sort(), conclusion: chain.conclusion });
		chained.add(chain.conclusion);
		for (const premise of chain.premises) chained.add(premise);
	}
	for (const node of nodes) {
		if (!chained.has(node.id)) {
			included.push({ id: node.id, premises: [], conclusion: node.id });
		}
	}
	included.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return { chains: included, outside };
}

/** Only the picker and creation request use expectedSupport. Older clients
 *  send plain picks. The server always rebuilds arguments from the graph. */
export type SessionGraphPick = GraphContextPick & { expectedSupport?: string };

/** Capture only relationships that affect the preview. Changes to layout,
 *  unrelated nodes and duplicate sources should never interrupt a draft. */
export function previewGraphPicks(ids: Iterable<string>, nodes: readonly GraphContextPick[], visibleChains: readonly ReasoningChain[]) {
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const selected = Array.from(ids, (id) => byId.get(id)).filter((n) => n !== undefined);
	const { chains, outside } = graphSelection(selected, visibleChains);
	const incoming = new Map<string, string[][]>();
	for (const { conclusion, premises } of chains) {
		if (!premises.length) continue;
		const routes = incoming.get(conclusion) ?? [];
		routes.push(premises);
		incoming.set(conclusion, routes);
	}
	const picks = selected.map(({ id, name, statement }) => ({
		id, name, statement, expectedSupport: JSON.stringify([incoming.get(id) ?? [], outside.has(id)]),
	}));
	// If a complete argument survives, flag the omitted alternative separately.
	const alternatives = [...outside].filter((id) => incoming.has(id));
	for (const id of alternatives) outside.delete(id);
	return { picks, chains, outside, alternatives };
}

export function graphPickChanges(saved: readonly SessionGraphPick[], live: readonly SessionGraphPick[]) {
	const byId = new Map(live.map((p) => [p.id, p]));
	const removed: string[] = [];
	const changed: string[] = [];
	for (const pick of saved) {
		const next = byId.get(pick.id);
		if (!next) removed.push(pick.name);
		else if (pick.name !== next.name || pick.statement !== next.statement ||
			(pick.expectedSupport !== undefined && pick.expectedSupport !== next.expectedSupport)) changed.push(pick.name);
	}
	return removed.length || changed.length ? { removed, changed } : null;
}

/** Resolve ONE target string to a canonical proposition id (owner round
 *  9, 2026-10-05 — the mastery-trace contract): id first (exact), then
 *  name (case-insensitive, trimmed — names are presentational handles,
 *  not unique; an ambiguous name resolves to the FIRST node in store
 *  order). Returns null when nothing matches — the caller rejects.
 *  Validation set is the WHOLE graph, not the session's picks: pickless
 *  sessions and future graph-tools poses stay valid. The debris strip
 *  (whitehead, 2026-10-09) heals copy-syntax (`:node-id`, quoted ids)
 *  before matching — targets are membership values like correctAnswer. */
export function resolveTargetId(
	target: string,
	nodes: ReadonlyArray<Pick<GraphNode, "id" | "name">>,
): string | null {
	const t = stripModelValueDebris(target);
	if (t.length === 0) return null;
	if (nodes.some((n) => n.id === t)) return t;
	const lower = t.toLowerCase();
	for (const n of nodes) {
		if (stripModelValueDebris(n.name).toLowerCase() === lower) return n.id;
	}
	return null;
}

/** A short name is not a unique identifier. Disambiguate collisions in
 *  both the card and the reasoning lines, keeping ordinary names legible. */
export function graphContextLabels(nodes: ReadonlyArray<Pick<GraphNode, "id" | "name">>) {
	const counts = new Map<string, number>();
	const key = (name: string) => name.trim().toLowerCase();
	for (const { name } of nodes) counts.set(key(name), (counts.get(key(name)) ?? 0) + 1);
	return Object.fromEntries(nodes.map(({ id, name }) => {
		// A single "X, Y" must not look like the pair X and Y.
		const label = /[,→"\n\r]|^\[|\((?:no premises|premises outside selection)\)/.test(name) ? JSON.stringify(name) : name;
		return [id, { name: counts.get(key(name)) === 1 ? label : `[${id}] ${label}` }];
	}));
}

/** Format the selected premises and conclusion using the same labels
 *  as the propositions. Fall back to the id for an unknown name. */
export function formatChainLine(
	chain: Pick<ReasoningChain, "premises" | "conclusion">,
	propositions: Readonly<Record<string, { name: string }>>,
	outside?: ReadonlySet<string>,
): string {
	const nameOf = (id: string) => {
		const name = propositions[id]?.name ?? id;
		return outside?.has(id) ? `${name} (premises outside selection)` : name;
	};
	const premises = [...chain.premises].sort().map(nameOf).join(", ");
	const conclusion = nameOf(chain.conclusion);
	if (chain.premises.length > 0) return `${premises} → ${conclusion}`;
	return outside?.has(chain.conclusion) ? conclusion : `${conclusion} (no premises)`;
}
