import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { Translate } from "learnharness-plugin-api";
import { mountDisclosure } from "./disclosure.ts";
import { enDefault } from "./i18n-defaults.ts";

/** Historical questions without a model solution are never backfilled. */
export function mountModelSolution(container: HTMLElement, ui: Pick<PluginFrontendContext["ui"], "mountMarkdown">, value: unknown, signal: AbortSignal, t: Translate = enDefault): () => void {
  if (typeof value !== "string" || !/\S/.test(value)) return () => {};
  return mountDisclosure(container, "model-solution", t("disclosures.modelSolution"), signal, body => {
    const markdown = ui.mountMarkdown(body, { text: value }, { signal });
    return () => markdown.dispose();
  }, t("disclosures.hideModelSolution"));
}
