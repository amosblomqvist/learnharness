import type { PluginFrontendContext, PluginSettingsSchema, PluginWidgetHandle } from "learnharness-plugin-api";
import type { ListeningStatus } from "./backend.ts";
import { element } from "./dom.ts";
import { keyFieldState, mountKeyField } from "./key-field.ts";
import { LINE_PAUSE, MAX_DIALOGUE_VOICES, type ShowQuestions } from "./settings-shape.ts";
import type { ModelInfo, VoiceRef } from "./engine/provider.ts";
import { mountVoiceRow, voiceLines, voiceName, type VoiceOption, type VoiceRow, type VoiceRowHandle } from "./voice-picker.ts";
import { languageName } from "../repository/sessions/languages.ts";

type Ctx = Pick<PluginFrontendContext, "call" | "ui" | "onNotification" | "signal">;

/** The "Voice per language" section's texts. */
const LANGUAGE_VOICE_TEXT = {
  title: "Voice per language",
  hint: "A language with no voice of its own uses the listening voice.",
  row: (name: string) => `${name} voice`,
  same: "Same as the listening voice",
  none: (name: string) => `No ${name} voice yet: the listening voice speaks ${name}.`,
} as const;

/** Which voice speaks the learner's line in a correction scene. */
export const SCENE_VOICE_HINT = "The agent picks who plays each role. With three voices, the last one is kept for your own line in correction scenes.";

const message = (error: unknown) => error instanceof Error && error.message ? error.message : "Something went wrong. Try again.";

/**
 * Provider · API key (masked, never read back) · Listening questions (model, voice, voice per language) ·
 * Dialogue questions (model, voices, show questions).
 * The host stores nothing; every change goes through the backend and is published after it saves.
 */
export function mountSettings(container: HTMLElement, hostSignal: AbortSignal, ctx: Ctx): () => void {
  const document = container.ownerDocument;
  const scope = new AbortController();
  const signal = scope.signal;
  const abort = () => scope.abort();
  hostSignal.addEventListener("abort", abort, { once: true });
  ctx.signal.addEventListener("abort", abort, { once: true });

  const root = element(document, "div", "lh-listening-settings");
  const notice = element(document, "p", "lh-listening-settings__error");
  notice.setAttribute("role", "status");
  const providerSlot = element(document, "div", "");
  const keySlot = element(document, "div", "");
  const listeningSection = element(document, "section", "lh-listening-section");
  listeningSection.dataset.testid = "listening-settings-listening";
  const modelSlot = element(document, "div", "");
  const voiceSlot = element(document, "div", "");
  const pasteSlot = element(document, "div", "");
  // One voice per language of the repository's list, under the listening voice it falls back to.
  const languageGroup = element(document, "div", "lh-listening-group");
  languageGroup.dataset.testid = "listening-settings-languages";
  const languageRowsSlot = element(document, "div", "");
  languageGroup.append(
    element(document, "h4", "lh-listening-group__title", LANGUAGE_VOICE_TEXT.title),
    element(document, "p", "lh-listening-settings__hint", LANGUAGE_VOICE_TEXT.hint),
    languageRowsSlot);
  languageGroup.hidden = true;
  listeningSection.append(
    element(document, "h3", "lh-listening-section__title", "Listening questions"),
    element(document, "p", "lh-listening-settings__hint", "One voice reads a sentence; you answer."),
    modelSlot, voiceSlot, pasteSlot, languageGroup);
  const dialogueSection = element(document, "section", "lh-listening-section");
  dialogueSection.dataset.testid = "listening-settings-dialogue";
  const dialogueModelSlot = element(document, "div", "");
  const voicesLabel = element(document, "div", "");
  voicesLabel.append(
    element(document, "p", "lh-listening-voices__label", `Voices (2–${MAX_DIALOGUE_VOICES})`),
    element(document, "p", "lh-listening-settings__hint", SCENE_VOICE_HINT));
  const voicesList = element(document, "ul", "lh-listening-voices");
  const addVoiceSlot = element(document, "div", "");
  const addPasteSlot = element(document, "div", "");
  const showQuestionsSlot = element(document, "div", "");
  dialogueSection.append(
    element(document, "h3", "lh-listening-section__title", "Dialogue questions"),
    element(document, "p", "lh-listening-settings__hint", "Two or three people talk; you work out what they mean to each other."),
    dialogueModelSlot, voicesLabel, voicesList, addVoiceSlot, addPasteSlot, showQuestionsSlot);
  const error = element(document, "p", "lh-listening-settings__error");
  error.setAttribute("role", "alert");
  root.append(notice, providerSlot, keySlot, listeningSection, dialogueSection, error);
  container.append(root);

  let status: ListeningStatus | undefined;
  let models: ModelInfo[] | undefined;
  let dialogueModels: ModelInfo[] | undefined;
  let modelsError: string | undefined;
  let voices: VoiceRef[] | undefined;
  let voicesError: string | undefined;
  let providerRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let modelRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let pasteRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let voiceRow: VoiceRowHandle | undefined;
  let dialogueModelRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let addVoicePaste: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let addVoiceRow: VoiceRowHandle | undefined;
  let showQuestionsRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  const languageRows = new Map<string, VoiceRowHandle>();
  /** The repository's languages list, read from its settings; undefined until read. */
  let languages: string[] | undefined;
  let busy = false;
  let keyField: ReturnType<typeof mountKeyField> | undefined;

  const showError = (cause: unknown) => { if (!signal.aborted) error.textContent = message(cause); };
  const providerSchema = (current: ListeningStatus): PluginSettingsSchema => ({
    rows: [{
      key: "provider", type: "dropdown", label: "Provider", value: current.provider,
      options: current.providers.map(({ id, label }) => ({ value: id, label })),
      description: "Voices listening and dialogue questions.",
      onChange: async provider => { await save({ provider }); },
    }],
  });
  const modelRow = (key: string, current: { modelId: string; model?: ModelInfo }, list: ModelInfo[] | undefined, hasKey: boolean, described: string, onChange: (modelId: string) => Promise<void>) => {
    const savedLabel = current.model?.label ?? current.modelId;
    const listed = list?.some(model => model.id === current.modelId) ?? false;
    // Only a saved choice can go missing from the list; without a snapshot nothing was chosen yet.
    const unlisted = list !== undefined && !listed && current.model !== undefined;
    const options = list
      ? [
        ...(!listed && !unlisted ? [{ value: current.modelId, label: list.length ? "Choose a model…" : "No model available" }] : []),
        ...list.map(model => ({ value: model.id, label: model.label })),
        ...(unlisted ? [{ value: current.modelId, label: `${savedLabel} (not in your account's list)` }] : []),
      ]
      : [{ value: current.modelId, label: savedLabel }];
    return {
      key, type: "dropdown" as const, label: "Model", value: current.modelId, options,
      disabled: !list || list.length === 0,
      description: modelsError ? `Couldn't load models: ${modelsError}`
        : unlisted ? `${savedLabel} is no longer in your account's model list. It stays selected, but generating new audio may fail; choose another model.`
          : list ? described
            : hasKey ? "Loading models…" : "Save an API key to load the models available to you.",
      onChange,
    };
  };
  const voicesDescription = (current: ListeningStatus, fallback: string) =>
    !current.voicesReadable ? "Your API key lacks \"Voices: Read\", so your voices can't be listed. Turn it on in ElevenLabs, or paste a Voice ID below."
      : voicesError ? `Couldn't load your voices: ${voicesError}`
        : voices ? fallback
          : current.hasKey ? "Loading your voices…" : "Save an API key to list your voices, or paste a Voice ID below.";
  const pasteRow = (key: string, target: "listening" | "dialogue", disabled: boolean, description: string) => ({
    key, type: "text" as const, label: "Or paste a Voice ID", value: "", disabled, description,
    validate: (value: string) => value.length > 200 ? "Voice IDs are shorter than 200 characters." : undefined,
    onChange: async (value: string) => { if (value.trim()) await choose(target, value.trim()); },
  });
  const option = (voice: VoiceRef): VoiceOption => ({ value: voice.voiceId, voice });
  const listeningVoice = (current: ListeningStatus): VoiceRow => {
    const listed = voices ?? [];
    const savedListed = listed.some(voice => voice.voiceId === current.voiceId);
    return {
      key: "voice", label: "Voice", value: current.voiceId, placeholder: "Choose a voice…",
      options: [...listed.map(option), ...(current.voiceId && !savedListed ? [option(current.voice ?? { voiceId: current.voiceId })] : [])],
      disabled: !voices,
      hint: voicesDescription(current, "Speaks every language that has no voice of its own below."),
      onChange: async voiceId => { await choose("listening", voiceId); },
    };
  };
  /** The repository's languages in their order, then any other language that has a saved voice. */
  const voicedLanguages = (current: ListeningStatus) => {
    const saved = Object.keys(current.languageVoices ?? {}).sort();
    const listedCodes = languages ?? [];
    return [...listedCodes, ...saved.filter(code => !listedCodes.includes(code))];
  };
  const languageVoice = (current: ListeningStatus, code: string): VoiceRow => {
    const name = languageName(code);
    const saved = current.languageVoices?.[code];
    const listed = voices ?? [];
    return {
      key: `languageVoice-${code}`, label: LANGUAGE_VOICE_TEXT.row(name), value: saved?.voiceId ?? "",
      options: [{ value: "", text: LANGUAGE_VOICE_TEXT.same }, ...listed.map(option), ...(saved && !listed.some(voice => voice.voiceId === saved.voiceId) ? [option(saved)] : [])],
      disabled: !voices,
      ...(saved ? {} : { hint: LANGUAGE_VOICE_TEXT.none(name) }),
      onChange: async voiceId => { await chooseLanguage(code, voiceId); },
    };
  };
  /** One row per language, in the list's order. A row is kept across draws, so its button keeps focus. */
  const renderLanguages = (current: ListeningStatus) => {
    const codes = voicedLanguages(current);
    languageGroup.hidden = codes.length === 0;
    for (const [code, handle] of languageRows) if (!codes.includes(code)) { handle.node.remove(); languageRows.delete(code); }
    codes.forEach((code, index) => {
      let handle = languageRows.get(code);
      if (handle) handle.update(languageVoice(current, code));
      else languageRows.set(code, handle = mountVoiceRow(document, ctx.ui, signal, languageVoice(current, code)));
      if (languageRowsSlot.children[index] !== handle.node) languageRowsSlot.insertBefore(handle.node, languageRowsSlot.children[index] ?? null);
    });
  };
  const dialogueModelSchema = (current: ListeningStatus): PluginSettingsSchema => ({
    rows: [modelRow("dialogueModel", current.dialogue, dialogueModels, current.hasKey,
      dialogueModels && dialogueModels.length === 0 ? "Your account lists no Eleven v3 or v4 model. Dialogues need one of them." : "Dialogues need Eleven v3 or v4.",
      async dialogueModelId => { await save({ dialogueModelId }); })],
  });
  const addVoice = (current: ListeningStatus): VoiceRow => {
    const full = current.dialogue.voices.length >= MAX_DIALOGUE_VOICES;
    const available = (voices ?? []).filter(voice => !current.dialogue.voices.some(chosen => chosen.voiceId === voice.voiceId));
    return {
      key: "dialogueVoiceAdd", label: "Add from my voices", value: "",
      placeholder: full ? `${MAX_DIALOGUE_VOICES} voices chosen` : "Choose a voice…",
      options: available.map(option),
      disabled: !voices || full,
      hint: full ? `Remove a voice to add another.` : voicesDescription(current, "Your ElevenLabs voices."),
      onChange: async voiceId => { await choose("dialogue", voiceId); },
    };
  };
  const showQuestionsSchema = (current: ListeningStatus): PluginSettingsSchema => ({
    rows: [{
      key: "showQuestions", type: "dropdown", label: "Show questions", value: current.dialogue.showQuestions,
      options: [{ value: "start", label: "From the start" }, { value: "after_playback", label: "After the first full playback" }],
      description: "Either way, you can submit only after hearing the whole dialogue once.",
      onChange: async value => { await save({ showQuestions: value as ShowQuestions }); },
    }, {
      key: "pauseSeconds", type: "slider", label: "Pause between lines", value: current.dialogue.pauseSeconds,
      min: LINE_PAUSE.min, max: LINE_PAUSE.max, step: LINE_PAUSE.step,
      description: `${current.dialogue.pauseSeconds.toFixed(1)} s of silence added between lines.`,
      // Synchronous on purpose: an async save makes the host disable the slider, which cancels
      // the drag. The value is shown at once and saved shortly after the learner stops moving it.
      onChange: value => { previewPause(value); },
    }, {
      key: "showSpeaker", type: "toggle", label: "Show who's speaking", value: current.dialogue.showSpeaker,
      description: "Marks the speaker who is talking while a dialogue plays.",
      onChange: async value => { await save({ showSpeaker: value }); },
    }],
  });
  const renderVoices = (current: ListeningStatus) => {
    voicesList.replaceChildren();
    if (current.dialogue.voices.length === 0) voicesList.append(element(document, "li", "lh-listening-voices__empty", "No voices yet."));
    for (const voice of current.dialogue.voices) {
      const item = element(document, "li", "lh-listening-voices__item");
      const remove = element(document, "button", "lh-listening-button", "Remove");
      remove.type = "button";
      remove.disabled = busy;
      remove.setAttribute("aria-label", `Remove ${voiceName(voice)}`);
      remove.addEventListener("click", () => { void run(() => ctx.call<ListeningStatus>("remove-dialogue-voice", { voiceId: voice.voiceId })); }, { signal });
      item.append(voiceLines(document, voice), remove);
      voicesList.append(item);
    }
  };
  const render = () => {
    if (!status || signal.aborted) return;
    notice.textContent = status.notice ?? "";
    const keyState = keyFieldState(status);
    if (keyField) keyField.update(keyState);
    else keyField = mountKeyField(keySlot, {
      ...keyState, signal,
      save: async apiKey => { apply(await ctx.call<ListeningStatus>("save-key", { apiKey })); error.textContent = ""; },
      remove: async () => { apply(await ctx.call<ListeningStatus>("remove-key")); error.textContent = ""; },
    });
    const mount = (handle: PluginWidgetHandle<PluginSettingsSchema> | undefined, slot: HTMLElement, schema: PluginSettingsSchema) => {
      if (handle) { handle.update(schema); return handle; }
      return ctx.ui.mountSettingsRows(slot, schema, { signal });
    };
    providerRows = mount(providerRows, providerSlot, providerSchema(status));
    modelRows = mount(modelRows, modelSlot, { rows: [modelRow("model", status, models, status.hasKey, "The model decides which languages work and how long the spoken text may be.", async modelId => { await save({ modelId }); })] });
    if (voiceRow) voiceRow.update(listeningVoice(status));
    else voiceSlot.append((voiceRow = mountVoiceRow(document, ctx.ui, signal, listeningVoice(status))).node);
    pasteRows = mount(pasteRows, pasteSlot, { rows: [pasteRow("voicePaste", "listening", false, "For a voice that isn't listed, such as one from the Voice Library (not on free ElevenLabs plans).")] });
    renderLanguages(status);
    dialogueModelRows = mount(dialogueModelRows, dialogueModelSlot, dialogueModelSchema(status));
    renderVoices(status);
    if (addVoiceRow) addVoiceRow.update(addVoice(status));
    else addVoiceSlot.append((addVoiceRow = mountVoiceRow(document, ctx.ui, signal, addVoice(status))).node);
    addVoicePaste = mount(addVoicePaste, addPasteSlot, { rows: [pasteRow("dialogueVoicePaste", "dialogue", status.dialogue.voices.length >= MAX_DIALOGUE_VOICES, "For a voice that isn't listed, such as one from the Voice Library (not on free ElevenLabs plans).")] });
    showQuestionsRows = mount(showQuestionsRows, showQuestionsSlot, showQuestionsSchema(status));
  };
  /** Counts the times the lists were forgotten, so a list asked for before is dropped when it arrives. */
  let lists = 0;
  let loadingModels = false, loadingVoices = false;
  /** The backends this page has seen restarted: a reply still on its way from one is old, whatever its revision. */
  const retired = new Set<string>();
  /** Takes a status, unless it is from before the last key change seen here. A new provider or key forgets the lists. */
  const adopt = (next: ListeningStatus): boolean => {
    if (signal.aborted || retired.has(next.keyEpoch) || (status?.keyEpoch === next.keyEpoch && next.keyRevision < status.keyRevision)) return false;
    const restarted = status !== undefined && status.keyEpoch !== next.keyEpoch;
    if (restarted) retired.add(status!.keyEpoch);
    if (status && (restarted || status.provider !== next.provider || status.hasKey !== next.hasKey || status.keyRevision !== next.keyRevision)) {
      lists++;
      models = undefined; dialogueModels = undefined; modelsError = undefined; voices = undefined; voicesError = undefined;
      loadingModels = false; loadingVoices = false;
    }
    status = next;
    return true;
  };
  const draw = () => {
    render();
    if (!status?.hasKey) return;
    if (!models && !modelsError && !loadingModels) void loadModels();
    // Try once per page even after a permission failure: the permission may have been turned on since.
    if (!voices && !voicesError && !loadingVoices) void loadVoices();
  };
  const apply = (next: ListeningStatus) => { if (adopt(next)) draw(); };
  const loadModels = async () => {
    const asked = lists;
    loadingModels = true;
    try {
      const result = await ctx.call<{ models: ModelInfo[]; dialogueModels: ModelInfo[]; status: ListeningStatus }>("list-models");
      if (asked !== lists || !adopt(result.status)) return;
      models = result.models;
      dialogueModels = result.dialogueModels;
      modelsError = undefined;
      loadingModels = false;
      draw();
    } catch (cause) {
      if (signal.aborted || asked !== lists) return;
      modelsError = message(cause);
      render();
    } finally { if (asked === lists) loadingModels = false; }
  };
  const loadVoices = async () => {
    const asked = lists;
    loadingVoices = true;
    try {
      const result = await ctx.call<{ voices: VoiceRef[]; status: ListeningStatus }>("list-voices");
      if (asked !== lists || !adopt(result.status)) return;
      voices = result.voices;
      voicesError = undefined;
      loadingVoices = false;
      draw();
    } catch (cause) {
      if (signal.aborted || asked !== lists) return;
      // A missing permission is shown through status.voicesReadable, which the backend publishes.
      voicesError = message(cause);
      render();
    } finally { if (asked === lists) loadingVoices = false; }
  };
  const save = async (patch: Record<string, string | boolean>) => {
    try { apply(await ctx.call<ListeningStatus>("save-speech-settings", patch)); error.textContent = ""; }
    catch (cause) { showError(cause); throw cause; }
  };
  const choose = async (target: "listening" | "dialogue", voiceId: string) => {
    try { apply(await ctx.call<ListeningStatus>("choose-voice", { target, voiceId })); error.textContent = ""; }
    catch (cause) { showError(cause); throw cause; }
  };
  const chooseLanguage = async (language: string, voiceId: string) => {
    try {
      apply(await ctx.call<ListeningStatus>(voiceId ? "set-language-voice" : "remove-language-voice", voiceId ? { language, voiceId } : { language }));
      error.textContent = "";
    } catch (cause) { showError(cause); throw cause; }
  };
  /** The repository's languages list; when it can't be read, only languages with a saved voice are listed. */
  const loadLanguages = async () => {
    try {
      const result = await ctx.call<{ settings?: { languages?: unknown } }>("get-settings");
      const list = result?.settings?.languages;
      languages = Array.isArray(list) ? list.filter((code): code is string => typeof code === "string") : [];
    } catch { languages = []; }
    if (!signal.aborted) render();
  };
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;
  const previewPause = (value: number) => {
    if (!status) return;
    status = { ...status, dialogue: { ...status.dialogue, pauseSeconds: value } };
    render();
    clearTimeout(pauseTimer);
    pauseTimer = setTimeout(() => {
      void ctx.call<ListeningStatus>("save-speech-settings", { pauseSeconds: value })
        .then(next => { apply(next); error.textContent = ""; })
        .catch(cause => {
          showError(cause);
          // Show the saved value again.
          void ctx.call<ListeningStatus>("get-status").then(apply, () => {});
        });
    }, 400);
  };
  signal.addEventListener("abort", () => clearTimeout(pauseTimer), { once: true });
  const run = async (operation: () => Promise<ListeningStatus>) => {
    if (busy) return;
    busy = true; render();
    try { apply(await operation()); error.textContent = ""; }
    catch (cause) { showError(cause); }
    finally { busy = false; render(); }
  };
  const unsubscribe = ctx.onNotification(event => {
    if (event.topic === "status-changed" && event.data && typeof event.data === "object") {
      const next = event.data as ListeningStatus;
      // Another window changed settings: adopt it without discarding loaded model and voice lists.
      if (status && JSON.stringify(next) !== JSON.stringify(status)) apply(next);
    }
    // The repository part announces a change of its settings, which may change the languages list.
    if (event.topic === "changed") void loadLanguages();
  });
  void loadLanguages();
  void ctx.call<ListeningStatus>("get-status").then(apply, showError);

  return () => {
    hostSignal.removeEventListener("abort", abort);
    ctx.signal.removeEventListener("abort", abort);
    scope.abort();
    unsubscribe();
    root.remove();
  };
}
