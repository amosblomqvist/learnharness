"use client";

import type { Phase3 } from "@/src/core";
import { TranscriptCut } from "@/components/transcript-entry";
import { useI18n } from "@/components/i18n-provider";

/**
 * The transcript boundary: a monochrome dotted rule at the message where
 * the session enters `phase` (owner, minimal-color round — the label
 * carries the transition; the phase color never did). The plan seam
 * carries its node count ("Plan · 4 nodes"); teaching is just the label.
 * Null for probe (defensive — the fold never emits a probe transition
 * after the start).
 */
export function PhaseDivider({ phase, nodeCount }: { phase: Phase3; nodeCount?: number }) {
	const { t, plural } = useI18n();
	if (phase === "probe") return null;
	const label =
		phase === "plan" && nodeCount
			? t("phase.planNodes", { count: nodeCount, unit: plural(nodeCount, { one: t("phase.nodeOne"), few: t("phase.nodeFew"), many: t("phase.nodeOther"), other: t("phase.nodeOther") }) })
			: phase === "plan" ? t("phase.plan") : t("phase.teach");
	return <TranscriptCut testId={`phase-divider-${phase}`}>{label}</TranscriptCut>;
}

/**
 * The node count for a plan seam: the first plan-op tree output in the
 * message that carries the seam (the plan_init that made the phase flip).
 * Structural slice of a UI message, same shape-of-shapes as core/phases.ts.
 */
export function planNodeCount(
	message: { parts: ReadonlyArray<{ type: string; state?: string; output?: unknown; [k: string]: unknown }> },
): number | undefined {
	for (const part of message.parts) {
		if (!part.type.startsWith("tool-plan_") || part.state !== "output-available") continue;
		const tree = (part.output as { tree?: { nodes?: unknown[] } } | undefined)?.tree;
		if (tree && Array.isArray(tree.nodes) && tree.nodes.length > 0) return tree.nodes.length;
	}
	return undefined;
}
