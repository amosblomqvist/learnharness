import type { PluginAnswerDisclosureProps, PluginUi } from "learnharness-plugin-api";
import { inOwnScript } from "../repository/page/words-nodes.ts";
import { DONT_KNOW_LABEL } from "./dont-know.ts";
import { element } from "./dom.ts";

export type DisclosureUi = Pick<PluginUi, "mountAnswerDisclosure">;
export type LearnerAnswerUi = Pick<PluginUi, "mountLearnerAnswer">;
export type ContextDisclosureUi = Pick<PluginUi, "mountDisclosure">;

/** A card's original context at its bottom, in the look of the app's Why line but without its shortcut. Keep one mount so later results cannot
 * close the disclosure or replace its focused control. */
export function mountContextDisclosure(container: HTMLElement, ui: ContextDisclosureUi, label: string, content: HTMLElement, signal: AbortSignal): () => void {
  const slot = container.ownerDocument.createElement("div");
  container.append(slot);
  try {
    const handle = ui.mountDisclosure(slot, { label, content, expanded: false, appearance: "text", onChange: expanded => handle.update({ expanded }) }, { signal });
    return () => { try { handle.dispose(); } finally { slot.remove(); } };
  } catch (error) { slot.remove(); throw error; }
}

/** A recall answer can be a meaning in a different language from the clip. */
export const answerLanguage = (text: string, language?: string) => ({
  dir: "auto" as const,
  ...(language && inOwnScript(text, language) ? { lang: language } : {}),
});

export function mountAnswerSection(container: HTMLElement, ui: DisclosureUi, label: PluginAnswerDisclosureProps["label"], parts: PluginAnswerDisclosureProps["parts"], signal: AbortSignal): () => void {
  const slot = container.ownerDocument.createElement("div");
  container.append(slot);
  try {
    const handle = ui.mountAnswerDisclosure(slot, { label, parts }, { signal });
    return () => { try { handle.dispose(); } finally { slot.remove(); } };
  } catch (error) { slot.remove(); throw error; }
}

export function mountWhySection(container: HTMLElement, ui: DisclosureUi, explanation: string | undefined, signal: AbortSignal): () => void {
  return explanation?.trim() ? mountAnswerSection(container, ui, "Why", [{ markdown: explanation, dir: "auto" }], signal) : () => {};
}

/** Keep authored answer parts together in a single host disclosure. */
export function mountCommittedAnswer(container: HTMLElement, ui: DisclosureUi, payload: { correctAnswer: string; alsoAccepted?: string[]; explanation: string }, signal: AbortSignal): () => void {
  const parts: PluginAnswerDisclosureProps["parts"][number][] = [{ markdown: payload.correctAnswer, dir: "auto" }];
  const others = (payload.alsoAccepted ?? []).map(text => text.trim()).filter(Boolean);
  if (others.length) parts.push({ label: "Also accepted", markdown: others.join("; "), dir: "auto" });
  parts.push({ label: "Why", markdown: payload.explanation, dir: "auto" });
  return mountAnswerSection(container, ui, "Answer", parts, signal);
}

export function mountLearnerText(container: HTMLElement, ui: LearnerAnswerUi, text: string, signal: AbortSignal, language?: string): () => void {
  const slot = container.ownerDocument.createElement("div");
  container.append(slot);
  try {
    const handle = ui.mountLearnerAnswer(slot, { text, ...answerLanguage(text, language) }, { signal });
    return () => { try { handle.dispose(); } finally { slot.remove(); } };
  } catch (error) { slot.remove(); throw error; }
}

/** Match the app's muted line on a skipped quiz, not a selected option. */
export function mountSkippedAnswer(container: HTMLElement): () => void {
  const line = element(container.ownerDocument, "div", "lh-skipped-answer", `Answered “${DONT_KNOW_LABEL}”.`);
  container.append(line);
  return () => line.remove();
}
