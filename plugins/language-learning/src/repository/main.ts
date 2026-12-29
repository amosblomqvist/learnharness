import type { PluginFrontendContext, PluginSettingsSchema, PluginWidgetHandle } from "learnharness-plugin-api";
import { createWordSpeech } from "./page/word-speech.ts";
import { mountLanguagePicker, type LanguagePickerHandle } from "./language-picker.ts";
import { SETTING_SPECS, type Settings } from "./sessions/settings.ts";

import { RECORD_KIND } from "./sessions/kinds.ts";
import type { WordSound } from "./page/word-sound.ts";
import { mountWordsView } from "./page/words-view.ts";
import { mountWordsToolbar, wordsControlsForVisit } from "./page/words-toolbar.ts";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function activate(ctx: PluginFrontendContext, sound?: WordSound): Promise<void> {
  const speech = sound && createWordSpeech(sound, ctx);
  if (speech) ctx.cleanup(speech.dispose);
  // Home mounts the bar and record body separately, in either order.
  const controlsFor = wordsControlsForVisit();
  ctx.cleanup(ctx.registerRecordView({
    recordKind: RECORD_KIND,
    mount: (container, signal) => mountWordsView(container, signal, {
      call: (method, input) => ctx.call(method, input), ui: ctx.ui, app: ctx.app,
      onNotification: listener => ctx.onNotification(listener), onResync: listener => ctx.onResync(listener),
      ...(sound && speech ? { sound: { ...sound, speech } } : {}),
    }, controlsFor(signal)),
    mountTopBar: (container, signal) => mountWordsToolbar(container, ctx.ui, signal, controlsFor(signal)),
  }));
}

/** The languages list and automatic pronunciations on the plugin's settings page. */
export function mountSettings(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): void {
  const root = el("div", "lr-settings");
  container.append(root);
  let picker: LanguagePickerHandle | undefined;
  let rows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let shown: boolean | undefined;
  let reads = 0;
  const applyLanguages = (value: { settings: Settings }) => {
    if (signal.aborted) return;
    if (picker) picker.update(value.settings.languages, value.settings.regions ?? {});
    else picker = mountLanguagePicker(root, ctx, {
      picked: value.settings.languages, signal, regions: value.settings.regions ?? {},
      save: async languages => { applyLanguages(await ctx.call<{ settings: Settings }>("save-repository-settings", { languages })); },
      // A chip's region select saves the whole regions map.
      saveRegions: async regions => { applyLanguages(await ctx.call<{ settings: Settings }>("save-repository-settings", { regions })); },
    });
  };
  const load = async () => {
    const read = ++reads;
    const value = await ctx.call<{ settings: Settings }>("get-settings");
    if (signal.aborted || read !== reads) return;
    applyLanguages(value);
    const enabled = value.settings.autoPronunciations === true;
    if (shown === enabled) return;
    shown = enabled;
    const schema: PluginSettingsSchema = { rows: [{
      key: "autoPronunciations", type: "toggle", label: "Generate pronunciations automatically", value: enabled,
      description: "Uses your Cheap model after each lesson is processed.",
      onChange: async autoPronunciations => {
        await ctx.call("save-repository-settings", { autoPronunciations });
        if (!signal.aborted) await load();
      },
    }] };
    if (rows) rows.update(schema);
    else {
      const slot = el("div");
      root.append(slot);
      rows = ctx.ui.mountSettingsRows(slot, schema, { signal });
    }
  };
  const refresh = () => { void load().catch(() => {}); };
  // Another window, or the setup dialog, can change the saved settings.
  const unsubscribe = ctx.onNotification(event => { if (event.topic === "changed") refresh(); });
  const offSync = ctx.onResync(refresh);
  signal.addEventListener("abort", () => { unsubscribe(); offSync(); }, { once: true });
  void load().catch(error => { if (!signal.aborted) root.append(el("p", "lr-error", errorText(error))); });
}

/** "Share of reviews you aim to remember", the one weight with a control: a slider in percent. */
export function mountReviewSetting(ctx: PluginFrontendContext, container: HTMLElement, signal: AbortSignal): void {
  const spec = SETTING_SPECS.find(entry => entry.key === "retention")!;
  let percent: number | undefined;
  let rows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const error = el("p", "lr-error");
  error.setAttribute("role", "alert");
  const slot = el("div");
  container.append(slot, error);
  const draw = () => {
    if (signal.aborted || percent === undefined) return;
    const schema: PluginSettingsSchema = { rows: [{
      key: "retention", type: "slider", label: spec.label, value: percent, min: Math.round(spec.min * 100), max: Math.round(spec.max * 100), step: 1,
      description: `${percent}%. Higher brings words back more often.`,
      // Synchronous on purpose, as the pause slider is: an async save disables the slider and cancels the drag.
      onChange: value => { percent = value; draw(); clearTimeout(timer); timer = setTimeout(() => { void save(); }, 400); },
    }] };
    if (rows) rows.update(schema);
    else rows = ctx.ui.mountSettingsRows(slot, schema, { signal });
  };
  const load = async () => {
    const { settings } = await ctx.call<{ settings: Settings }>("get-settings");
    // A value still waiting to be saved is newer than the file's.
    if (timer === undefined) { percent = Math.round(settings.retention * 100); draw(); }
  };
  const save = async () => {
    timer = undefined;
    try { await ctx.call("save-repository-settings", { retention: percent! / 100 }); error.textContent = ""; }
    catch (cause) { error.textContent = errorText(cause); void load().catch(() => {}); }
  };
  const unsubscribe = ctx.onNotification(event => { if (event.topic === "changed") void load().catch(() => {}); });
  signal.addEventListener("abort", () => {
    unsubscribe();
    // Closing the page inside the wait still saves what the slider shows.
    if (timer !== undefined) { clearTimeout(timer); void save(); }
  }, { once: true });
  void load().catch(cause => { if (!signal.aborted) error.textContent = errorText(cause); });
}
