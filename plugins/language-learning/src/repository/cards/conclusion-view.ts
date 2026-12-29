/** A concluded practice question: the outcome as its badge, and the solution committed at the pose. The host shows the
 * verdict above it. */
import type { PluginConcludeRenderer, PluginFrontendContext } from "learnharness-plugin-api";
import { markdown } from "../../speech/views.ts";
import { CONCLUDE_TYPE_ID, type ConcludePayload, type Outcome } from "../questions/conclude.ts";

/** The labels and colors of the host's own practice conclusion. */
const BADGES: Record<Outcome, { text: string; color?: string }> = {
  solved: { text: "Solved", color: "var(--lh-success)" },
  solvedWithHints: { text: "Solved with hints", color: "var(--lh-warning)" },
  movedOn: { text: "Moved on" },
  surrendered: { text: "Surrendered", color: "var(--lh-error)" },
};

export function concludeRenderer({ ui }: { ui: Pick<PluginFrontendContext["ui"], "mountMarkdown"> }): PluginConcludeRenderer<{ modelSolution?: unknown }, ConcludePayload> {
  return {
    id: CONCLUDE_TYPE_ID,
    supportedContractVersions: [1],
    formatConclusionBadge: input => BADGES[input.payload.outcome],
    mountConcluded(container, context) {
      const solution = context.problem.input.payload.modelSolution;
      if (typeof solution !== "string") return;
      return markdown(container, ui, "lh-conclusion__solution", solution, context.signal);
    },
  };
}
