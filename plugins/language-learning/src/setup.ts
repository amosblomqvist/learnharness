/** First-time setup. While no language is listed, the sidebar has a "Language Learning" button beside Teaching and
 * Practice. It asks for the languages, then for the ElevenLabs API key, which can be left for later. Listing a language
 * adds its session buttons and takes this one away. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountLanguagePicker } from "./repository/language-picker.ts";
import { LANGUAGE_ICON } from "./repository/sessions/icons.ts";
import type { Settings } from "./repository/sessions/settings.ts";
import type { ListeningStatus } from "./speech/backend.ts";
import { keyFieldState, mountKeyField } from "./speech/key-field.ts";

const TITLE = "Language Learning";
const errorText = (error: unknown) => error instanceof Error && error.message ? error.message : "Couldn't save. Try again.";

export function activateSetup(ctx: PluginFrontendContext): () => void {
  let button: (() => void) | undefined;
  let close: (() => void) | undefined;
  let asked = 0;
  let ended = false;

  const open = (title: string, content: (container: HTMLElement, signal: AbortSignal) => void) => {
    const handle = ctx.ui.openDialog({ title, content, onClose: () => { close = undefined; } }, { signal: ctx.signal });
    close = () => { close = undefined; handle.dispose(); };
  };

  /** The second step, unless a key is already saved. */
  const askForKey = async () => {
    const status = await ctx.call<ListeningStatus>("get-status");
    if (ended || status.hasKey) return;
    open(TITLE, (container, signal) => {
      const root = container.ownerDocument.createElement("div");
      root.className = "lh-setup";
      const hint = container.ownerDocument.createElement("p");
      hint.className = "lh-setup__hint";
      hint.textContent = "Listening and dialogue questions are voiced with your ElevenLabs key.";
      const slot = container.ownerDocument.createElement("div");
      root.append(slot, hint);
      container.append(root);
      const field = mountKeyField(slot, {
        ...keyFieldState(status), signal,
        save: async apiKey => { await ctx.call("save-key", { apiKey }); close?.(); },
        later: () => close?.(),
      });
      queueMicrotask(() => { if (!signal.aborted) field.focus(); });
    });
  };

  /** The first step: the same language box as in the settings, saved by its Save button. */
  const askForLanguages = async () => {
    const { settings } = await ctx.call<{ settings: Settings }>("get-settings");
    if (ended || close) return;
    open(TITLE, (container, signal) => {
      const document = container.ownerDocument;
      const root = document.createElement("div");
      root.className = "lh-setup lh-setup--languages";
      const pickerSlot = document.createElement("div");
      const error = document.createElement("p");
      error.className = "lr-error";
      error.setAttribute("role", "alert");
      const actions = document.createElement("div");
      actions.className = "lr-buttons";
      root.append(pickerSlot, error, actions);
      container.append(root);

      let languages = [...settings.languages];
      let regions = { ...settings.regions };
      const confirm = async () => {
        try { await ctx.call("save-repository-settings", { languages, regions }); }
        catch (cause) { error.textContent = errorText(cause); return; }
        close?.();
        void refresh();
        await askForKey();
      };
      const button = () => ({ label: "Save", disabled: !languages.length, onClick: confirm });
      const saveButton = ctx.ui.mountButton(actions, button(), { signal });
      mountLanguagePicker(pickerSlot, ctx, {
        picked: languages, regions, signal,
        save: async codes => { languages = codes; saveButton.update(button()); },
        saveRegions: async next => { regions = { ...next }; },
      });
      queueMicrotask(() => { if (!signal.aborted) pickerSlot.querySelector("input")?.focus(); });
    });
  };

  const show = (wanted: boolean) => {
    if (!wanted) { button?.(); button = undefined; return; }
    if (button) return;
    const action = ctx.registerAction({ id: "setup", name: TITLE, icon: LANGUAGE_ICON, run: () => askForLanguages() });
    const placement = ctx.placeAction({ id: "setup-sidebar", actionId: "setup", location: "sidebar" });
    button = () => { placement(); action(); };
  };
  /** The button follows the saved list. Only the newest answer counts. */
  const refresh = async () => {
    const request = ++asked;
    try {
      const { settings } = await ctx.call<{ settings: Settings }>("get-settings");
      if (!ended && request === asked) show(settings.languages.length === 0);
    } catch { /* The next change or resync asks again. */ }
  };
  const unsubscribe = ctx.onNotification(event => { if (event.topic === "changed") void refresh(); });
  const resync = ctx.onResync(() => { void refresh(); });
  void refresh();

  return () => {
    ended = true;
    unsubscribe();
    resync();
    close?.();
    show(false);
  };
}
