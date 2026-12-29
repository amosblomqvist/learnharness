import type { PluginFrontendContext, PluginI18n } from "learnharness-plugin-api";
import { mountDisclosure } from "./disclosure.ts";
import { createTranslator } from "./i18n.ts";

/** Historical questions without a model solution are never backfilled. */
export function mountModelSolution(
  container: HTMLElement,
  ui: Pick<PluginFrontendContext["ui"], "mountMarkdown">,
  value: unknown,
  signal: AbortSignal,
  i18n?: Partial<PluginI18n> | null,
): () => void {
  if (typeof value !== "string" || !/\S/.test(value)) return () => {};
  const tr = createTranslator(i18n);
  return mountDisclosure(
    container,
    "model-solution",
    tr.t("solution.title"),
    signal,
    body => {
      const markdown = ui.mountMarkdown(body, { text: value }, { signal });
      return () => markdown.dispose();
    },
    {
      getLabels: () => ({ show: tr.t("solution.title"), hide: tr.t("solution.hide") }),
      subscribeLocale: listener => tr.onChange(() => listener()),
    },
  );
}
