/** First-time setup. While no language is listed, the sidebar has a "Language Learning" button beside Teaching and
 * Practice. It asks for the languages, then for the ElevenLabs API key and a voice, which can be left for later. Listing a language
 * adds its session buttons and takes this one away. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { mountLanguagePicker } from "./repository/language-picker.ts";
import { LANGUAGE_ICON } from "./repository/sessions/icons.ts";
import type { Settings } from "./repository/sessions/settings.ts";
import type { ListeningStatus } from "./speech/backend.ts";
import type { VoiceRef } from "./speech/engine/provider.ts";
import { keyFieldState, mountKeyField } from "./speech/key-field.ts";
import { mountVoiceRow, type VoiceRow } from "./speech/voice-picker.ts";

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

  /** The second step, unless speech already has its key and voice: the API key, then the voice that reads. */
  const setUpSpeech = async () => {
    let status = await ctx.call<ListeningStatus>("get-status");
    if (ended || (status.hasKey && status.voiceId)) return;
    open(TITLE, (container, signal) => {
      const document = container.ownerDocument;
      const part = (tag: "div" | "p", className: string) => {
        const node = document.createElement(tag);
        node.className = className;
        return node;
      };
      const root = part("div", "lh-setup"), keySlot = part("div", ""), voiceSlot = part("div", ""), actions = part("div", "lr-buttons");
      const hint = part("p", "lh-setup__hint"), error = part("p", "lr-error");
      hint.textContent = "Listening and dialogue questions are voiced with your ElevenLabs key.";
      error.setAttribute("role", "alert");
      root.append(hint, keySlot, voiceSlot, error, actions);
      container.append(root);

      let voices: VoiceRef[] | undefined;
      let loading = false;
      let asked = 0;
      const voiceRow = (): VoiceRow => ({
        key: "voice", label: "Voice", value: status.voiceId, placeholder: "Choose a voice…", disabled: !voices,
        options: (voices ?? []).map(voice => ({ value: voice.voiceId, voice })),
        hint: !status.hasKey ? "Save the key to list your voices." : loading ? "Loading your voices…" : "Reads listening questions.",
        onChange: async voiceId => { status = await ctx.call<ListeningStatus>("choose-voice", { target: "listening", voiceId }); render(); },
      });
      const finish = () => {
        const done = status.hasKey && !!status.voiceId;
        return { label: done ? "Done" : "Later", variant: done ? "default" as const : "outline" as const, onClick: () => close?.() };
      };
      const field = mountKeyField(keySlot, {
        ...keyFieldState(status), setup: true, signal,
        save: async apiKey => { status = await ctx.call<ListeningStatus>("save-key", { apiKey }); render(); void load(); },
      });
      const voice = mountVoiceRow(document, ctx.ui, signal, voiceRow());
      voiceSlot.append(voice.node);
      const button = ctx.ui.mountButton(actions, finish(), { signal });
      function render() {
        field.update(keyFieldState(status));
        voice.update(voiceRow());
        button.update(finish());
      }
      /** The models and voices of the saved key. Listing the models also picks the default one, and is where a wrong
       * key first shows. */
      async function load() {
        const request = ++asked;
        voices = undefined;
        loading = true;
        error.textContent = "";
        render();
        try {
          await ctx.call("list-models");
          const result = await ctx.call<{ voices: VoiceRef[]; status: ListeningStatus }>("list-voices");
          if (signal.aborted || request !== asked) return;
          voices = result.voices;
          status = result.status;
        } catch (cause) {
          if (signal.aborted || request !== asked) return;
          error.textContent = errorText(cause);
        }
        loading = false;
        render();
        if (voices) voice.focus();
      }
      if (status.hasKey) void load();
      else queueMicrotask(() => { if (!signal.aborted) field.focus(); });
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
        await setUpSpeech();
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
