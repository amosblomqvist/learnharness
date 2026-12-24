import {
	normalizeQuizType, posedPluginQuestionOfPart, QUESTION_TOOLS, type LhViewMessage, type LhViewPart,
	type Phase3, type PlanNode, type PlanTree,
} from "@/src/core";
import { isSubagentSteer, transcriptTeachingCut } from "./transcript-rows";

/** A prediction opens its node's passage. A check can identify the prose
 * immediately before it, but not prose across another question or learner
 * turn. Don't infer a node from words in the lesson or from an answer. */
export function teachingPlanNodes(rows: readonly LhViewMessage[], phases: readonly Phase3[]) {
	const owner = new Map<LhViewMessage | LhViewPart, string>();
	let active: string | undefined;
	let preceding: (LhViewMessage | LhViewPart)[] = [];
	for (const [index, row] of rows.entries()) {
		if (phases[index] !== "teach") continue;
		if (row.role !== "assistant") {
			if (active) owner.set(row, active);
			if (isSubagentSteer(row)) {
				// A delivered demo doesn't start a new learner turn. Keep a
				// demo between prose and its check in the same stretch.
				if (preceding.length) preceding.push(row);
			} else if (row.parts.some(part => part.type === "text" || part.type === "image")) preceding = [];
			continue;
		}
		const cut = transcriptTeachingCut(row, index, phases) ?? -1;
		for (let i = Math.max(0, cut); i < row.parts.length; i++) {
			const part = row.parts[i]!;
			if (part.type === "text" && part.text?.trim()) preceding.push(part);
			if (part.state !== "input-streaming" && part.state !== "output-error") {
				const plugin = posedPluginQuestionOfPart(part);
				const host = !part.pluginQuestion && QUESTION_TOOLS.some(tool => part.type === `tool-${tool}`);
				if (plugin || host) {
					const input = plugin?.variant === "teach" ? plugin.input
						: host && (part.type === "tool-quiz" || part.type === "tool-explain") ? part.input : undefined;
					const tag = input as { nodeId?: unknown; type?: unknown } | undefined;
					if (typeof tag?.nodeId === "string" && tag.nodeId) {
						active = tag.nodeId;
						if (normalizeQuizType(tag.type) === "check") for (const source of preceding) owner.set(source, active);
					}
					preceding = [];
				}
			}
			if (active) owner.set(part, active);
		}
	}
	return owner;
}

export interface OverviewPlanRun<Entry> {
	node?: PlanNode;
	entries: Entry[];
	arrowToNext: boolean;
}

/** Keep separate visits to the same node, in transcript order. Render only
 * real, forward edges to the next run; unseen nodes belong in Plan itself. */
export function overviewPlanRuns<Entry extends { planNodeId?: string }>(entries: readonly Entry[], tree: PlanTree | null): OverviewPlanRun<Entry>[] {
	const nodes = new Map(tree?.nodes.map(node => [node.id, node]));
	const nextByNode = new Map<string, Set<string>>();
	for (const edge of tree?.edges ?? []) {
		let next = nextByNode.get(edge.from);
		if (!next) nextByNode.set(edge.from, next = new Set());
		next.add(edge.to);
	}
	const runs: OverviewPlanRun<Entry>[] = [];
	for (const entry of entries) {
		const node = entry.planNodeId ? nodes.get(entry.planNodeId) : undefined;
		const previous = runs.at(-1);
		if (previous && previous.node === node) previous.entries.push(entry);
		else {
			if (node && previous?.node) previous.arrowToNext = nextByNode.get(previous.node.id)?.has(node.id) ?? false;
			runs.push({ node, entries: [entry], arrowToNext: false });
		}
	}
	return runs;
}
