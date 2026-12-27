import type { PluginFrontendContext, PluginSettingsSchema, PluginWidgetHandle } from "learnharness-plugin-api";
import type { ListeningStatus } from "./backend.ts";
import { element } from "./dom.ts";
import { SPEECH_CACHE_MAX_BYTES } from "./engine/limits.ts";
import { LINE_PAUSE, MAX_DIALOGUE_VOICES, type ShowQuestions } from "./settings-shape.ts";
import type { ModelInfo, VoiceRef } from "./engine/provider.ts";
import { languageName } from "../repository/sessions/languages.ts";

type Ctx = Pick<PluginFrontendContext, "call" | "ui" | "onNotification" | "signal">;

/** The "Voice per language" section's texts. */
const LANGUAGE_VOICE_TEXT = {
  title: "Voice per language",
  hint: "Add a voice for each language you study. A voice made for a language sounds natural in it. A language with no voice of its own uses the listening voice.",
  row: (name: string) => `${name} voice`,
  same: "Same as the listening voice",
  none: (name: string) => `No ${name} voice yet: the listening voice speaks ${name}.`,
} as const;

/** Which voice speaks the learner's line in a correction scene. */
export const SCENE_VOICE_HINT = "Correction scenes speak your own line in a voice no speaker in the scene uses. With three or more voices, the last one in this list is kept for your line in correction scenes. With two, your line takes the one the scene leaves free, or your listening voice.";

const message = (error: unknown) => error instanceof Error && error.message ? error.message : "Something went wrong. Try again.";

/**
 * Provider · API key (masked, never read back) · Listening questions (model, voice) · Voice per language ·
 * Dialogue questions (model, voices, show questions), plus notes.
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
  const keyBlock = element(document, "div", "lh-listening-key");
  // Two sections share the key; each is ready on its own.
  const listeningSection = element(document, "section", "lh-listening-section");
  listeningSection.dataset.testid = "listening-settings-listening";
  const listeningReadiness = element(document, "p", "lh-listening-settings__readiness");
  listeningReadiness.setAttribute("role", "status");
  const rowsSlot = element(document, "div", "");
  listeningSection.append(
    element(document, "h3", "lh-listening-section__title", "Listening questions"),
    element(document, "p", "lh-listening-settings__hint", "One voice reads a sentence; you answer."),
    rowsSlot, listeningReadiness);
  // One voice per language of the repository's list, right after the listening voice it falls back to.
  const languageSection = element(document, "section", "lh-listening-section");
  languageSection.dataset.testid = "listening-settings-languages";
  const languageRowsSlot = element(document, "div", "");
  languageSection.append(
    element(document, "h3", "lh-listening-section__title", LANGUAGE_VOICE_TEXT.title),
    element(document, "p", "lh-listening-settings__hint", LANGUAGE_VOICE_TEXT.hint),
    languageRowsSlot);
  languageSection.hidden = true;
  const dialogueSection = element(document, "section", "lh-listening-section");
  dialogueSection.dataset.testid = "listening-settings-dialogue";
  const dialogueReadiness = element(document, "p", "lh-listening-settings__readiness");
  dialogueReadiness.setAttribute("role", "status");
  const dialogueModelSlot = element(document, "div", "");
  const voicesLabel = element(document, "p", "lh-listening-voices__label", `Voices (2–${MAX_DIALOGUE_VOICES})`);
  const voicesList = element(document, "ul", "lh-listening-voices");
  const addVoiceSlot = element(document, "div", "");
  const showQuestionsSlot = element(document, "div", "");
  dialogueSection.append(
    element(document, "h3", "lh-listening-section__title", "Dialogue questions"),
    element(document, "p", "lh-listening-settings__hint", "Two or three people talk; you work out what they mean to each other."),
    dialogueModelSlot, voicesLabel, voicesList, addVoiceSlot,
    element(document, "p", "lh-listening-settings__hint", SCENE_VOICE_HINT),
    element(document, "p", "lh-listening-settings__hint", `Dialogues use up to ${MAX_DIALOGUE_VOICES} voices. ElevenLabs allows up to 10, but more than ${MAX_DIALOGUE_VOICES} voices is hard to follow.`),
    element(document, "p", "lh-listening-settings__hint", "To use a voice from the ElevenLabs Voice Library, paste its Voice ID. Free ElevenLabs plans can't use Voice Library voices through the API."),
    showQuestionsSlot, dialogueReadiness);
  const error = element(document, "p", "lh-listening-settings__error");
  error.setAttribute("role", "alert");
  const cacheNote = element(document, "p", "lh-listening-settings__note",
    `Generated audio is cached on this computer, up to ${SPEECH_CACHE_MAX_BYTES / (1024 * 1024)} MiB; the oldest clips are removed first. Spoken text, which can include your own words, is sent to the provider when its audio is not cached yet. Regenerate audio skips the cache and can use quota. Audio generation and replay limits are described in the plugin README.`);
  root.append(notice, providerSlot, keyBlock, listeningSection, languageSection, dialogueSection, error, cacheNote);
  container.append(root);

  // API key: a password field that is only ever written, never filled from the backend.
  const keyLabel = element(document, "label", "lh-listening-key__label");
  const keyName = element(document, "span", "lh-listening-key__name");
  const keyState = element(document, "span", "lh-listening-key__state");
  keyLabel.append(keyName, keyState);
  const keyRow = element(document, "div", "lh-listening-key__row");
  const keyInput = element(document, "input", "lh-listening-key__input");
  keyInput.type = "password";
  keyInput.autocomplete = "off";
  keyInput.spellcheck = false;
  keyInput.id = `lh-listening-key-${crypto.randomUUID()}`;
  keyLabel.htmlFor = keyInput.id;
  const saveKey = element(document, "button", "lh-listening-button", "Save key");
  saveKey.type = "button";
  const removeKey = element(document, "button", "lh-listening-button", "Remove");
  removeKey.type = "button";
  keyRow.append(keyInput, saveKey, removeKey);
  const keyHint = element(document, "p", "lh-listening-settings__hint", "Stored only on this computer, in the Language Learning plugin's data folder. It is never shown again; to change it, save a new one.");
  // Restricted ElevenLabs keys need one permission per kind of call the plugin makes.
  const keyPermissions = element(document, "p", "lh-listening-settings__hint", "When you create the key in ElevenLabs, allow \"Text to Speech\", \"Models: Read\" and \"Voices: Read\". The voice lists need \"Voices: Read\"; everything else works without it.");
  keyBlock.append(keyLabel, keyRow, keyPermissions, keyHint);

  let status: ListeningStatus | undefined;
  let models: ModelInfo[] | undefined;
  let dialogueModels: ModelInfo[] | undefined;
  let modelsError: string | undefined;
  let voices: VoiceRef[] | undefined;
  let voicesError: string | undefined;
  let providerRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let rows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let dialogueModelRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let addVoiceRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let showQuestionsRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let languageRows: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  /** The repository's languages list, read from its settings; undefined until read. */
  let languages: string[] | undefined;
  let busy = false;

  const providerLabel = () => status?.providers.find(provider => provider.id === status?.provider)?.label ?? "Provider";
  const showError = (cause: unknown) => { if (!signal.aborted) error.textContent = message(cause); };
  const providerSchema = (current: ListeningStatus): PluginSettingsSchema => ({
    rows: [{
      key: "provider", type: "dropdown", label: "Provider", value: current.provider,
      options: current.providers.map(({ id, label }) => ({ value: id, label })),
      description: current.providers.length === 1
        ? `The text-to-speech service that voices listening and dialogue questions. ${current.providers[0]!.label} is the only one for now; more providers may be added later.`
        : "The text-to-speech service that voices listening and dialogue questions.",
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
  /** "Name · gender · age · accent", or the bare ID when the name couldn't be read. */
  const voiceLabel = (voice: VoiceRef) => {
    const labels = ["gender", "age", "accent"].map(key => voice.labels?.[key]).filter((value): value is string => Boolean(value));
    return [voice.name ?? `Voice ID ${voice.voiceId}`, ...labels].join(" · ");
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
  const rowsSchema = (current: ListeningStatus): PluginSettingsSchema => {
    const listed = voices ?? [];
    const savedListed = listed.some(voice => voice.voiceId === current.voiceId);
    const voiceOptions = [
      ...(current.voiceId ? [] : [{ value: "", label: "Choose a voice…" }]),
      ...listed.map(voice => ({ value: voice.voiceId, label: voiceLabel(voice) })),
      ...(current.voiceId && !savedListed ? [{ value: current.voiceId, label: voiceLabel(current.voice ?? { voiceId: current.voiceId }) }] : []),
    ];
    return {
      rows: [
        modelRow("model", current, models, current.hasKey, "Loaded from your account. The model decides which languages work and how long the spoken text may be.", async modelId => { await save({ modelId }); }),
        {
          key: "voice", type: "dropdown", label: "Voice", value: current.voiceId, options: voiceOptions,
          disabled: !voices,
          description: voicesDescription(current, "Your ElevenLabs voices, including the default ones. This voice speaks every language that has no voice of its own below."),
          onChange: async voiceId => { if (voiceId) await choose("listening", voiceId); },
        },
        pasteRow("voicePaste", "listening", false, "For a voice that isn't in the list above. The ID is checked with ElevenLabs before it's saved."),
      ],
    };
  };
  /** The repository's languages in their order, then any other language that has a saved voice. */
  const voicedLanguages = (current: ListeningStatus) => {
    const saved = Object.keys(current.languageVoices ?? {}).sort();
    const listedCodes = languages ?? [];
    return [...listedCodes, ...saved.filter(code => !listedCodes.includes(code))];
  };
  const languageSchema = (current: ListeningStatus): PluginSettingsSchema => ({
    rows: voicedLanguages(current).map(code => {
      const name = languageName(code);
      const saved = current.languageVoices?.[code];
      const listedVoices = voices ?? [];
      const options = [
        { value: "", label: LANGUAGE_VOICE_TEXT.same },
        ...listedVoices.map(voice => ({ value: voice.voiceId, label: voiceLabel(voice) })),
        ...(saved && !listedVoices.some(voice => voice.voiceId === saved.voiceId) ? [{ value: saved.voiceId, label: voiceLabel(saved) }] : []),
      ];
      return {
        key: `languageVoice-${code}`, type: "dropdown" as const, label: LANGUAGE_VOICE_TEXT.row(name), value: saved?.voiceId ?? "", options,
        disabled: !voices,
        ...(saved ? {} : { description: LANGUAGE_VOICE_TEXT.none(name) }),
        onChange: async (voiceId: string) => {
          if (voiceId === (saved?.voiceId ?? "")) return;
          await chooseLanguage(code, voiceId);
        },
      };
    }),
  });
  const dialogueModelSchema = (current: ListeningStatus): PluginSettingsSchema => ({
    rows: [modelRow("dialogueModel", current.dialogue, dialogueModels, current.hasKey,
      dialogueModels && dialogueModels.length === 0 ? "Your account lists no Eleven v3 or v4 model. Dialogues need one of them." : "Dialogues need Eleven v3 or v4.",
      async dialogueModelId => { await save({ dialogueModelId }); })],
  });
  const addVoiceSchema = (current: ListeningStatus): PluginSettingsSchema => {
    const full = current.dialogue.voices.length >= MAX_DIALOGUE_VOICES;
    const available = (voices ?? []).filter(voice => !current.dialogue.voices.some(chosen => chosen.voiceId === voice.voiceId));
    return {
      rows: [
        {
          key: "dialogueVoiceAdd", type: "dropdown", label: "Add from my voices", value: "",
          options: [{ value: "", label: full ? `${MAX_DIALOGUE_VOICES} voices chosen` : "Choose a voice…" }, ...available.map(voice => ({ value: voice.voiceId, label: voiceLabel(voice) }))],
          disabled: !voices || full,
          description: full ? `Remove a voice to add another.` : voicesDescription(current, "The agent picks which voice plays each role, using the voices' labels."),
          onChange: async voiceId => { if (voiceId) await choose("dialogue", voiceId); },
        },
        pasteRow("dialogueVoicePaste", "dialogue", full, "The ID is checked with ElevenLabs before it's added."),
      ],
    };
  };
  const showQuestionsSchema = (current: ListeningStatus): PluginSettingsSchema => ({
    rows: [{
      key: "showQuestions", type: "dropdown", label: "Show questions", value: current.dialogue.showQuestions,
      options: [{ value: "start", label: "From the start" }, { value: "after_playback", label: "After the first full playback" }],
      description: "When a dialogue's questions appear. Either way, you can submit only after listening to the whole dialogue once.",
      onChange: async value => { await save({ showQuestions: value as ShowQuestions }); },
    }, {
      key: "pauseSeconds", type: "slider", label: "Pause between lines", value: current.dialogue.pauseSeconds,
      min: LINE_PAUSE.min, max: LINE_PAUSE.max, step: LINE_PAUSE.step,
      description: `${current.dialogue.pauseSeconds.toFixed(1)} s of silence added between lines, on top of the speakers' own short pause. 0 keeps ElevenLabs' timing. Applies the next time a dialogue's audio loads.`,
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
      remove.setAttribute("aria-label", `Remove ${voice.name ?? voice.voiceId}`);
      remove.addEventListener("click", () => { void run(() => ctx.call<ListeningStatus>("remove-dialogue-voice", { voiceId: voice.voiceId })); }, { signal });
      item.append(element(document, "span", "lh-listening-voices__name", voiceLabel(voice)), remove);
      voicesList.append(item);
    }
  };
  const missing = (parts: (string | false)[]) => parts.filter(Boolean).join(", ");
  const render = () => {
    if (!status || signal.aborted) return;
    listeningReadiness.textContent = status.ready
      ? `Ready: the agent can pose listening questions with ${status.model?.label ?? status.modelId}.`
      : `Not ready: ${missing([!status.hasKey && "an API key", !status.voiceId && "a voice", status.model?.id !== status.modelId && "a model"])} still needed. The agent won't pose listening questions until then.`;
    listeningReadiness.dataset.ready = String(status.ready);
    const dialogue = status.dialogue;
    // The backend snapshots only dialogue-capable models, so a matching snapshot means a usable model.
    const voicesNeeded = 2 - dialogue.voices.length;
    dialogueReadiness.textContent = dialogue.ready
      ? `Ready: the agent can pose dialogue questions with ${dialogue.model?.label ?? dialogue.modelId} and ${dialogue.voices.length} voices.`
      : `Not ready: ${missing([!status.hasKey && "an API key", dialogue.model?.id !== dialogue.modelId && "an Eleven v3 or v4 model", voicesNeeded === 2 && "two voices", voicesNeeded === 1 && "one more voice"])} still needed. The agent won't pose dialogue questions until then.`;
    dialogueReadiness.dataset.ready = String(dialogue.ready);
    notice.textContent = status.notice ?? "";
    keyName.textContent = `${providerLabel()} API key`;
    keyPermissions.hidden = status.provider !== "elevenlabs";
    keyState.textContent = status.hasKey ? "Saved" : "Not set";
    keyInput.placeholder = status.hasKey ? "Enter a new key to replace the saved one" : "Paste your API key";
    removeKey.hidden = !status.hasKey;
    saveKey.disabled = busy;
    removeKey.disabled = busy;
    const mount = (handle: PluginWidgetHandle<PluginSettingsSchema> | undefined, slot: HTMLElement, schema: PluginSettingsSchema) => {
      if (handle) { handle.update(schema); return handle; }
      return ctx.ui.mountSettingsRows(slot, schema, { signal });
    };
    providerRows = mount(providerRows, providerSlot, providerSchema(status));
    rows = mount(rows, rowsSlot, rowsSchema(status));
    const languageSchemaNow = languageSchema(status);
    languageSection.hidden = languageSchemaNow.rows.length === 0;
    languageRows = mount(languageRows, languageRowsSlot, languageSchemaNow);
    dialogueModelRows = mount(dialogueModelRows, dialogueModelSlot, dialogueModelSchema(status));
    renderVoices(status);
    addVoiceRows = mount(addVoiceRows, addVoiceSlot, addVoiceSchema(status));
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
  saveKey.addEventListener("click", () => {
    const apiKey = keyInput.value.trim();
    void run(async () => {
      const next = await ctx.call<ListeningStatus>("save-key", { apiKey });
      keyInput.value = "";
      return next;
    });
  }, { signal });
  keyInput.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); saveKey.click(); } }, { signal });
  removeKey.addEventListener("click", () => { void run(() => ctx.call<ListeningStatus>("remove-key")); }, { signal });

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
