import type { PluginFrontendContext, PluginSessionViewInput, PluginSubmissionOccurrence, PluginSubmissionTarget, Translate } from "learnharness-plugin-api";
import { enDefault } from "./i18n-defaults.ts";

export interface Reference {
  label: string;
  question: string;
  context?: string;
  options: readonly { label: string; description?: string }[];
  multiple: boolean;
  extra?: string;
}
/** The exact question or problem that a view input or submission is about. */
export function questionOccurrence(input: PluginSessionViewInput | PluginSubmissionTarget): PluginSubmissionOccurrence | undefined {
  if (input.type === "answer" || input.type === "plugin-question-answer") return input.question.occurrence;
  if (input.type === "thinking" || input.type === "plugin-problem-submission") return input.problem.occurrence;
  return undefined;
}
/** Only the host-selected, learner-facing projection is consumed here. */
export function referenceFor(input: PluginSessionViewInput, t: Translate = enDefault): Reference | undefined {
  if (input.type === "thinking") return { label: t("reference.problem"), question: input.problem.statement, options: [], multiple: false };
  if (input.type !== "answer" || !input.revealed || !input.available) return undefined;
  const question = input.question;
  const tool = question.occurrence.toolName;
  const label = tool === "probe" ? t("reference.probe") : tool === "recall" ? t("reference.recall") : question.kind === "quiz"
    ? question.questionType === "predict" ? t("reference.prediction") : t("reference.check") : question.kind === "explain" ? t("reference.explain") : t("reference.question");
  return {
    label, question: question.question, context: question.context, multiple: question.mode === "multi-select",
    options: question.mode === "text" ? [] : question.options.map(option => ({ label: option.label,
      ...(question.kind !== "quiz" && option.description ? { description: option.description } : {}) })),
    ...(question.mode !== "text" && question.kind === "quiz" ? { extra: t("reference.extraUnknown") } :
      question.mode !== "text" && question.kind === "ask" ? { extra: t("reference.extraOther") } : {}),
  };
}
export function mountReference(root: HTMLElement, ctx: PluginFrontendContext, reference: Reference, signal: AbortSignal): {
  slots: HTMLElement[]; dispose(): void;
} {
  // i18n seam: scope host-provided translations under this plugin's namespace prefix.
  const hostT = typeof ctx?.t === 'function' ? ctx.t : undefined;
  const tr = hostT ? (key: string, values?: Record<string, unknown>) => hostT('pluginDrawingPad.' + key, values) : enDefault;
  const handles: { dispose(): void }[] = [];
  const slots: HTMLElement[] = [];
  const label = document.createElement("div");
  label.className = "drawing-pad-reference-label";
  label.textContent = reference.label + (reference.multiple ? tr("reference.multiSelectSuffix") : "");
  root.append(label);
  const markdown = (parent: HTMLElement, text: string, className: string) => {
    if (!text) return;
    const target = document.createElement("div"); target.className = className;
    parent.append(target); slots.push(target);
    handles.push(ctx.ui.mountMarkdown(target, { text }, { signal }));
  };
  markdown(root, reference.question, "drawing-pad-reference-question");
  if (reference.context) markdown(root, reference.context, "drawing-pad-reference-context");
  for (const option of reference.options) {
    const row = document.createElement("div"); row.className = "drawing-pad-reference-option";
    const mark = document.createElement("span"); mark.className = "drawing-pad-reference-mark";
    mark.dataset.multiple = String(reference.multiple);
    const body = document.createElement("div"); body.className = "drawing-pad-reference-option-body";
    row.append(mark, body); root.append(row);
    markdown(body, option.label, "drawing-pad-reference-option-label");
    if (option.description) markdown(body, option.description, "drawing-pad-reference-description");
  }
  if (reference.extra) {
    const extra = document.createElement("div");
    extra.className = "drawing-pad-reference-option drawing-pad-reference-extra";
    extra.textContent = reference.extra; root.append(extra);
  }
  return { slots, dispose() { for (const handle of handles) handle.dispose(); root.replaceChildren(); } };
}
