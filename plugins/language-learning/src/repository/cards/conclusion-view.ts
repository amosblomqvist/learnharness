/** A concluded practice question: the outcome as its badge, and the solution committed at the pose under its own heading,
 * as on the host's own conclusion. The host shows the tutor's comment above it. */
import type { PluginConcludeRenderer, PluginFrontendContext } from "learnharness-plugin-api";
import { element } from "../../speech/dom.ts";
import { combine, markdown } from "../../speech/views.ts";
import { sameValue } from "./result-view.ts";
import { DICTOGLOSS_TYPE_ID } from "../questions/dictogloss.ts";
import { squash } from "../words/normalize.ts";
import { CONCLUDE_TYPE_ID, type ConcludePayload, type Outcome } from "../questions/conclude.ts";

/** The labels and colors of the host's own practice conclusion. */
const BADGES: Record<Outcome, { text: string; color?: string }> = {
  solved: { text: "Solved", color: "var(--lh-success)" },
  solvedWithHints: { text: "Solved with hints", color: "var(--lh-warning)" },
  movedOn: { text: "Moved on" },
  surrendered: { text: "Surrendered", color: "var(--lh-error)" },
};

type ConcludeDeps = { ui: Pick<PluginFrontendContext["ui"], "mountMarkdown">; call(operation: string, input?: unknown): Promise<unknown> };
type ConcludedPayload = { modelSolution?: unknown; passage?: { text?: unknown } };

export function concludeRenderer({ ui, call }: ConcludeDeps): PluginConcludeRenderer<ConcludedPayload, ConcludePayload> {
  return {
    id: CONCLUDE_TYPE_ID,
    supportedContractVersions: [1],
    formatConclusionBadge: input => BADGES[input.payload.outcome],
    mountConcluded(container, context) {
      const { modelSolution: solution, passage } = context.problem.input.payload;
      if (typeof solution !== "string" || !solution.trim()) return;
      const show = () => {
        if (context.signal.aborted) return;
        const section = element(container.ownerDocument, "div", "lh-conclusion");
        section.append(element(container.ownerDocument, "div", "lh-conclusion__heading", "Model solution"));
        container.append(section);
        return combine([() => section.remove(), markdown(section, ui, "lh-conclusion__solution lh-prose", solution, context.signal)]);
      };
      // An answered dictogloss already shows its passage on the answer's own card. When this conclusion counts
      // no such answer among those the app accepted, the passage is shown here. A solution that says more is shown whole.
      if (context.problem.typeId !== DICTOGLOSS_TYPE_ID || typeof passage?.text !== "string" || squash(passage.text) !== squash(solution)) return show();
      return call("practice-results", { chatId: context.chatId, problemId: context.problemId }).then(reply => {
        const answers = (reply as { answers?: unknown } | null)?.answers;
        return Array.isArray(answers) && answers.some(answer => sameValue((answer as { concludedBy?: unknown } | null)?.concludedBy, context.conclusion.occurrence)) ? undefined : show();
      }, show);
    },
  };
}
