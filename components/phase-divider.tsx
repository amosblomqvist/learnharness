"use client";

import type { MessageKey, Phase3 } from "@/src/core";
import { useI18n } from "@/components/i18n";

/** Header-chip labels: the phases as the learner thinks of them. */
const CHIP_LABEL_KEY: Record<Phase3, MessageKey> = {
	probe: "chat.phaseProbing",
	plan: "chat.phasePlanning",
	teach: "chat.phaseTeaching",
};

export function PhaseChip({ phase }: { phase: Phase3 }) {
	const { t } = useI18n();
	return (
		<span
			data-testid="phase-chip"
			data-phase={phase}
			aria-hidden="true"
			className="pointer-events-none flex shrink-0 select-none items-center text-xs font-medium uppercase tracking-wide text-muted-foreground"
		>
			{t(CHIP_LABEL_KEY[phase])}
		</span>
	);
}

export function PhaseDivider({ phase, nodeCount }: { phase: Phase3; nodeCount?: number }) {
	const { t } = useI18n();
	if (phase === "probe") return null;
	const label =
		phase === "plan" && nodeCount
			? t(nodeCount === 1 ? "chat.planDividerOne" : "chat.planDividerMany", { count: nodeCount })
			: t(CHIP_LABEL_KEY[phase]);
	return (
		<div className="my-4 flex w-full items-center gap-3" data-testid={`phase-divider-${phase}`}>
			<span className="h-0 flex-1 border-t-2 border-dotted border-border/50" aria-hidden />
			<span className="rounded-full border border-border/80 px-2.5 py-0.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
				{label}
			</span>
			<span className="h-0 flex-1 border-t-2 border-dotted border-border/50" aria-hidden />
		</div>
	);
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
