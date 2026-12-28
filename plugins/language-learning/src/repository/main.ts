import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountLanguagePicker, type LanguagePickerHandle } from "./language-picker.ts";
import type { Settings } from "./sessions/settings.ts";

import { RECORD_KIND } from "./sessions/kinds.ts";
import type { WordSound } from "./page/word-sound.ts";
import { mountWordsView } from "./page/words-view.ts";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function activate(ctx: PluginFrontendContext, sound?: WordSound): Promise<void> {
  // The repository, as the record's body on Home: the word page.
  ctx.cleanup(ctx.registerRecordView({ recordKind: RECORD_KIND, mount: (container, signal) => mountWordsView(container, signal, {
    call: (method, input) => ctx.call(method, input), ui: ctx.ui, app: ctx.app,
    onNotification: listener => ctx.onNotification(listener), onResync: listener => ctx.onResync(listener),
    ...(sound ? { sound } : {}),
  }) }));
}

/** The repository's setting on the plugin's settings page: the languages list. The weights and limits have no controls;
 * settings.json keeps them. */
export function mountSettings(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): void {
  const root = el("div", "lr-settings");
  container.append(root);
  let picker: LanguagePickerHandle | undefined;
  const apply = (value: { settings: Settings }) => {
    if (signal.aborted) return;
    if (picker) picker.update(value.settings.languages, value.settings.regions ?? {});
    else picker = mountLanguagePicker(root, ctx, {
      picked: value.settings.languages, signal, regions: value.settings.regions ?? {},
      save: async languages => { apply(await ctx.call<{ settings: Settings }>("save-repository-settings", { languages })); },
      // A chip's region select saves the whole regions map.
      saveRegions: async regions => { apply(await ctx.call<{ settings: Settings }>("save-repository-settings", { regions })); },
    });
  };
  const load = () => ctx.call<{ settings: Settings }>("get-settings").then(apply);
  // Another window, or the setup dialog, can change the list.
  const unsubscribe = ctx.onNotification(event => { if (event.topic === "changed") void load().catch(() => {}); });
  signal.addEventListener("abort", unsubscribe, { once: true });
  void load().catch(error => { if (!signal.aborted) root.append(el("p", "lr-error", errorText(error))); });
}
