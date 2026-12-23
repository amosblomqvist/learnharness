import type { PluginFrontendContext, PluginSettingsRow, PluginWidgetHandle, PluginSettingsSchema } from "learnharness-plugin-api";
import { mountLanguagePicker, type LanguagePickerHandle } from "./language-picker.ts";
import { SETTING_SPECS, readFlat, settingError, type Settings } from "./sessions/settings.ts";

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

/** The repository's settings: the languages list and the weights. The plugin's settings page mounts it as one of its sections. */
export function mountSettings(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): void {
  const root = el("div", "lr-settings");
  container.append(root);
  root.append(el("p", "lr-muted", "These weights decide when an item gets a new assessment: task × help × outcome for each observation, or the self-report weight. Changes apply only to evidence that hasn't been assessed yet. Language Learning uses the extractor model to read chats and the auditor model to match and assess items. Set both (the Cheap model) in Settings → Agent."));
  const languageSlot = el("div"), rowSlot = el("div"), resetSlot = el("div", "lr-buttons");
  root.append(languageSlot, rowSlot, resetSlot);
  let rows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let picker: LanguagePickerHandle | undefined;
  const schema = (settings: Settings): PluginSettingsRow[] => [...SETTING_SPECS.map(spec => ({
    key: spec.key, type: "number" as const, label: spec.label, value: readFlat(settings, spec.key), min: spec.min, max: spec.max, step: spec.step,
    validate: (value: number) => settingError(spec.key, value),
    onChange: async (value: number) => { apply(await ctx.call<{ settings: Settings }>("save-repository-settings", { [spec.key]: value })); },
  }))];
  const apply = (value: { settings: Settings }) => {
    if (signal.aborted) return;
    if (picker) picker.update(value.settings.languages, value.settings.regions ?? {});
    else picker = mountLanguagePicker(languageSlot, ctx, {
      picked: value.settings.languages, signal, regions: value.settings.regions ?? {},
      save: async languages => { apply(await ctx.call<{ settings: Settings }>("save-repository-settings", { languages })); },
      // A chip's region select saves the whole regions map.
      saveRegions: async regions => { apply(await ctx.call<{ settings: Settings }>("save-repository-settings", { regions })); },
    });
    if (rows) rows.update({ rows: schema(value.settings) });
    else rows = ctx.ui.mountSettingsRows(rowSlot, { rows: schema(value.settings) }, { signal });
  };
  ctx.ui.mountButton(resetSlot, { label: "Reset to defaults", variant: "outline", onClick: async () => apply(await ctx.call("reset-settings")) }, { signal });
  void ctx.call<{ settings: Settings }>("get-settings").then(apply).catch(error => { if (!signal.aborted) root.append(el("p", "lr-error", errorText(error))); });
}
