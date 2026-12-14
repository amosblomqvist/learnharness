import type { Phase3 } from "@/src/core";

/** Header-chip labels: the phases as the learner thinks of them. */
const CHIP_LABEL: Record<Phase3, string> = {
	probe: "Probing",
	plan: "Planning",
	teach: "Teaching",
};

/** The header label: the phase as a quiet flat tag (owner,
 *  extraction-UX redesign 2026-09-24 — the UN-PILL round): no border, no
 *  pill chrome, no padding — the Plan chip is the only button-shaped thing
 *  in the top bar now. Still pure decoration (owner ask, 2026-09-17): no
 *  tooltip, not selectable, not interactive in any way — no pointer events
 *  at all, so it is part of the drag surface instead of a carved-out
 *  target. */
export function PhaseChip({ phase }: { phase: Phase3 }) {
	return (
		<span
			data-testid="phase-chip"
			data-phase={phase}
			aria-hidden="true"
			className="pointer-events-none flex shrink-0 select-none items-center text-xs font-medium text-muted-foreground"
		>
			{CHIP_LABEL[phase]}
		</span>
	);
}

/** Center the phase label between sections. Planning can include the
 *  node count. Probing starts the session and needs no transition. */
export function PhaseDivider({ phase, nodeCount }: { phase: Phase3; nodeCount?: number }) {
	if (phase === "probe") return null;
	const label = phase === "plan" && nodeCount ? `Plan · ${nodeCount} node${nodeCount === 1 ? "" : "s"}` : CHIP_LABEL[phase];
	return (
		<div className="lh-phase-label my-4 flex w-full justify-center" data-testid={`phase-divider-${phase}`}>
			<span className="rounded-full border border-border/80 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">{label}</span>
		</div>
	);
}

/**
 * The node count for a plan seam: the first plan-op tree output in the
 * message that carries the seam (the plan_init that made the phase flip).
 * Structural slice of a UI message, same shape-of-shapes as core/phases.ts.
 */
export function planNodeCount(message: {
	parts: ReadonlyArray<{ type: string; state?: string; output?: unknown; [k: string]: unknown }>;
}): number | undefined {
	for (const part of message.parts) {
		if (!part.type.startsWith("tool-plan_") || part.state !== "output-available") continue;
		const tree = (part.output as { tree?: { nodes?: unknown[] } } | undefined)?.tree;
		if (tree && Array.isArray(tree.nodes) && tree.nodes.length > 0) return tree.nodes.length;
	}
	return undefined;
}
