import { pluralForm, type Phase3 } from "@/src/core";
import { TranscriptCut } from "@/components/transcript-entry";
import { useAppLocale, useT } from "@/components/i18n";

/** Transcript-seam labels as catalog keys under `phaseDivider` (the EN
 *  values are verbatim mirrors of the pre-i18n labels, pinned by the
 *  phase guards). */
const DIVIDER_LABEL: Record<"plan" | "teach", string> = {
	plan: "planning",
	teach: "teaching",
};

/**
 * The transcript boundary: a monochrome dotted rule at the message where
 * the session enters `phase` (owner, minimal-color round — the label
 * carries the transition; the phase color never did). The plan seam
 * carries its node count ("Plan · 4 nodes"); teaching is just the label.
 * Null for probe (defensive — the fold never emits a probe transition
 * after the start).
 */
export function PhaseDivider({ phase, nodeCount }: { phase: Phase3; nodeCount?: number }) {
	const t = useT();
	const locale = useAppLocale();
	if (phase === "probe") return null;
	const label =
		phase === "plan" && nodeCount
			? t(`phaseDivider.planSeam.${pluralForm(locale, nodeCount)}`, { count: nodeCount })
			: t(`phaseDivider.${DIVIDER_LABEL[phase]}`);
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
