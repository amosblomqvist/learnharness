import type { GraphSnapshot } from "@/src/core";

/** One proposition as the graph view sees it. `group` is the path the view
 *  clusters and zooms by: the lesson for now, [discipline, subdiscipline]
 *  once fields land. */
export type Claim = {
	id: string;
	name: string;
	statement: string;
	group: string[];
	/** Chat ids that touched the claim, provenance order. */
	sessions: string[];
	/** Imported notes source ids that touched the claim. */
	files: string[];
};

/** A stored argument: premises jointly imply the conclusion. */
export type Arg = { id: string; premises: string[]; conclusion: string };

export type GroupNode = { key: string; path: string[]; name: string; depth: number; members: string[] };

export type GraphModel = {
	claims: Claim[];
	byId: Map<string, Claim>;
	args: Arg[];
	/** claim id → arguments that conclude it. */
	premisesOf: Map<string, Arg[]>;
	/** claim id → arguments it is a premise of. */
	conclusionsOf: Map<string, Arg[]>;
	/** Every group at every depth, parents before children, larger first. */
	groups: GroupNode[];
	sessions: Record<string, string>;
	fileSources: Record<string, string>;
};

export const groupKey = (path: readonly string[]) => path.join("\u0000");

const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

type SnapshotPart = Pick<GraphSnapshot, "propositions" | "chains" | "sessions" | "fileSources" | "nodeSessions">;

/** The default grouping: the claim's first lesson, else its first notes file. */
export function lessonGroup(snap: SnapshotPart) {
	return (claim: Pick<Claim, "sessions" | "files">): string[] => {
		const session = claim.sessions[0];
		if (session) return [snap.sessions[session] || "Untitled lesson"];
		const file = claim.files[0];
		if (file) return [basename(snap.fileSources[file] ?? file)];
		return ["Unsorted"];
	};
}

export function buildGraphModel(snap: SnapshotPart, groupOf?: (claim: Omit<Claim, "group">) => string[]): GraphModel {
	const pick = groupOf ?? lessonGroup(snap);
	const claims: Claim[] = snap.propositions.map((p) => {
		const touched = snap.nodeSessions[p.id] ?? [];
		const base = {
			id: p.id,
			name: p.name,
			statement: p.statement,
			sessions: touched.filter((id) => snap.sessions[id] !== undefined),
			files: touched.filter((id) => snap.fileSources[id] !== undefined),
		};
		return { ...base, group: pick(base) };
	});
	const byId = new Map(claims.map((c) => [c.id, c]));
	const args: Arg[] = snap.chains
		.filter((c) => byId.has(c.conclusion) && c.premises.length > 0 && c.premises.every((p) => byId.has(p)))
		.map((c) => ({ id: c.id, premises: [...c.premises], conclusion: c.conclusion }));
	const premisesOf = new Map<string, Arg[]>();
	const conclusionsOf = new Map<string, Arg[]>();
	for (const a of args) {
		premisesOf.set(a.conclusion, [...(premisesOf.get(a.conclusion) ?? []), a]);
		for (const p of new Set(a.premises)) conclusionsOf.set(p, [...(conclusionsOf.get(p) ?? []), a]);
	}
	const groupMap = new Map<string, GroupNode>();
	for (const c of claims) {
		for (let depth = 1; depth <= c.group.length; depth++) {
			const path = c.group.slice(0, depth);
			const key = groupKey(path);
			const g = groupMap.get(key) ?? { key, path, name: path[depth - 1]!, depth, members: [] };
			g.members.push(c.id);
			groupMap.set(key, g);
		}
	}
	const groups = [...groupMap.values()].sort((a, b) => a.depth - b.depth || b.members.length - a.members.length || a.name.localeCompare(b.name));
	return { claims, byId, args, premisesOf, conclusionsOf, groups, sessions: snap.sessions, fileSources: snap.fileSources };
}

/** Everything upstream (premises, transitively) and downstream
 *  (conclusions, transitively). Cycle-safe. */
export function lineage(model: GraphModel, id: string): { up: Set<string>; down: Set<string> } {
	const walk = (next: (x: string) => string[]) => {
		const seen = new Set<string>();
		const stack = [id];
		while (stack.length) {
			for (const y of next(stack.pop()!)) {
				if (y === id || seen.has(y)) continue;
				seen.add(y);
				stack.push(y);
			}
		}
		return seen;
	};
	return {
		up: walk((x) => (model.premisesOf.get(x) ?? []).flatMap((a) => a.premises)),
		down: walk((x) => (model.conclusionsOf.get(x) ?? []).map((a) => a.conclusion)),
	};
}

/** Hop distance from `id` along its chain (both directions), restricted to
 *  the claim's own lineage so siblings of a premise are not lit. */
export function hops(model: GraphModel, id: string): Map<string, number> {
	const { up, down } = lineage(model, id);
	const allowed = (y: string) => up.has(y) || down.has(y);
	const dist = new Map([[id, 0]]);
	const queue = [id];
	while (queue.length) {
		const x = queue.shift()!;
		const neighbours = [
			...(model.premisesOf.get(x) ?? []).flatMap((a) => a.premises),
			...(model.conclusionsOf.get(x) ?? []).map((a) => a.conclusion),
		];
		for (const y of neighbours) {
			if (dist.has(y) || !allowed(y)) continue;
			dist.set(y, dist.get(x)! + 1);
			queue.push(y);
		}
	}
	return dist;
}

/** Arguments on the lit chain, each with the hop distance it fades by. */
export function litArgs(model: GraphModel, id: string, hopMap: Map<string, number>): Map<string, number> {
	const { up, down } = lineage(model, id);
	const lit = new Map<string, number>();
	for (const a of model.args) {
		if (a.conclusion === id || up.has(a.conclusion)) {
			lit.set(a.id, Math.max(...a.premises.map((p) => hopMap.get(p) ?? 9)));
		} else if (down.has(a.conclusion) && a.premises.some((p) => p === id || down.has(p))) {
			lit.set(a.id, hopMap.get(a.conclusion) ?? 9);
		}
	}
	return lit;
}

export const FADE = [1, 0.82, 0.58, 0.4, 0.28] as const;
export const OUT_OPACITY = 0.07;

export function fadeFor(n: number | undefined): number {
	if (n === undefined) return OUT_OPACITY;
	return FADE[Math.min(Math.max(0, n), FADE.length - 1)]!;
}

export function degree(model: GraphModel, id: string): number {
	return (model.premisesOf.get(id)?.length ?? 0) + (model.conclusionsOf.get(id)?.length ?? 0);
}

/** Link counts from one group's claims to other groups (same depth). */
export function groupLinks(model: GraphModel, group: GroupNode): { buildsOn: [GroupNode, number][]; usedBy: [GroupNode, number][] } {
	const members = new Set(group.members);
	const at = (claimId: string) => {
		const path = model.byId.get(claimId)!.group.slice(0, group.depth);
		return model.groups.find((g) => g.key === groupKey(path));
	};
	const tally = (pairs: string[]) => {
		const counts = new Map<string, [GroupNode, number]>();
		for (const id of pairs) {
			const g = at(id);
			if (!g || g.key === group.key) continue;
			const prev = counts.get(g.key);
			counts.set(g.key, [g, (prev?.[1] ?? 0) + 1]);
		}
		return [...counts.values()].sort((a, b) => b[1] - a[1] || a[0].name.localeCompare(b[0].name));
	};
	const buildsOn: string[] = [];
	const usedBy: string[] = [];
	for (const a of model.args) {
		if (members.has(a.conclusion)) buildsOn.push(...a.premises.filter((p) => !members.has(p)));
		if (a.premises.some((p) => members.has(p)) && !members.has(a.conclusion)) usedBy.push(a.conclusion);
	}
	return { buildsOn: tally(buildsOn), usedBy: tally(usedBy) };
}
