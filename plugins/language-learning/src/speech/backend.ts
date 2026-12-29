import { randomUUID } from "node:crypto";
import path from "node:path";
import type { PluginBackendContext, PluginInstructions } from "learnharness-plugin-api";
import { PREDICT_TOOL, answerProblems, definition, gradeListening, listeningInstructions, questionProblems, type ListeningAnswer, type ListeningPayload } from "./contract.ts";
import { DIALOGUE_OPTION_LETTERS, DIALOGUE_PREDICT_TOOL, describeVoice, dialogueAnswerProblems, dialogueDefinition, dialogueInstructions, dialogueProblems, gradeDialogue, type DialogueAnswer, type DialoguePayload } from "./dialogue-contract.ts";
import { checkAndPredict } from "../repository/questions/variants.ts";
import { GRADED_OPTION_LETTERS } from "../option-order.ts";
import { DRILL_AUDIO_MAX, DRILL_DIALOGUE_UNAVAILABLE, DRILL_TOOL, HEAR_DRILL_UNAVAILABLE, type DrillAudio, type DrillDialogue } from "../repository/questions/drill.ts";
import { LINE_PAUSE, MAX_DIALOGUE_VOICES, readLinePause, SHOW_QUESTIONS, voiceIdProblem, type ShowQuestions } from "./settings-shape.ts";
import { createPlaybackFiles } from "./playback-files.ts";
import { createSettingsStore, DEFAULT_SETTINGS, isBaseCode, isRecord, readVoiceRef, type ListeningSettings } from "./settings-store.ts";
import { createSpeechCache, type SpeechCache } from "./engine/cache.ts";
import { createElevenLabsProvider } from "./engine/elevenlabs.ts";
import { codePointLength, dialogueLimit, SpeechError } from "./engine/limits.ts";
import { baseLanguage, chooseModel, type ModelInfo, type TtsProvider, type VoiceRef } from "./engine/provider.ts";
import { createDialogueService, createGenerationRunner, createSpeechService } from "./engine/service.ts";
import { learnerVoice, maxSceneSpeakers, noLearnerVoiceRefusal, sceneCastProblems, sceneInstructions, speakerVoices, type ScenePayload } from "../repository/questions/correction-scene.ts";
import { languageKind } from "../repository/sessions/kinds.ts";
import { engineProblems } from "./dialogue-contract.ts";

export interface DialogueStatus {
  modelId: string;
  model?: ModelInfo;
  voices: VoiceRef[];
  showQuestions: ShowQuestions;
  pauseSeconds: number;
  showSpeaker: boolean;
  /** Ready for dialogue questions: a key, an Eleven v3/v4 model and at least 2 voices. */
  ready: boolean;
}

/** What the settings page may see. The API key itself is never included. */
export interface ListeningStatus {
  providers: { id: string; label: string }[];
  provider: string;
  hasKey: boolean;
  /** The saved key as the app shows its own keys: "…ab12 · 64". */
  keyMasked?: string;
  voiceId: string;
  voice?: VoiceRef;
  modelId: string;
  model?: ModelInfo;
  /** Ready for listening questions. */
  ready: boolean;
  dialogue: DialogueStatus;
  /** The voice per base language code, while one is set; a language without one is spoken by the listening
   * voice. */
  languageVoices?: Record<string, VoiceRef>;
  /** False after the key turned out to lack "Voices: Read"; names then can't be shown. */
  voicesReadable: boolean;
  /** Rises with each change of the saved keys: it tells an open settings page that its lists are the old key's, and
   * which of two replies is the newer. It counts from the backend's start, which `keyEpoch` names. */
  keyRevision: number;
  keyEpoch: string;
  /** Shown on the settings page while a saved settings or credentials file can't be read; names it. */
  notice?: string;
}

function record(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) throw new Error("Expected an object.");
  return input;
}

/** "teach", "practice" or "<pluginId>:<kindId>". */
export type SessionKindId = NonNullable<PluginInstructions["sessionKinds"]>[number];

/** The session kinds the questions and instructions are limited to, and how to hear that they changed. */
export interface SessionKindScope {
  current(): SessionKindId[];
  subscribe(listener: () => void): () => void;
}

export interface ListeningBackendOptions {
  providers?: TtsProvider[];
  cache?: SpeechCache;
  /** The kinds the instructions apply in: without a scope every session kind, with one only its kinds, and none while
   * it lists none. The question types are offered wherever a kind lists them. */
  sessionKinds?: SessionKindScope;
  /** The problems with a pose's declared `target`, for the chat it is posed in. Without it, only the schema checks it. */
  targetProblems?(chatId: string, target: unknown): string[];
  /** Whether a session's traces are to be removed, so its playback is not saved. */
  removing?(chatId: string): boolean;
  /** Receives what the speech part offers the plugin's other part. */
  connect?(speech: SpeechConnection): void;
}

/** The checks of a drill's audio against the current speech settings. */
export interface SpeechConnection {
  /** `as` names the spoken text's field and the refusal while speech isn't set up for a question type other than the
   * drill (a dictogloss passage); the drill's own by default. */
  audioProblems(audio: DrillAudio, as?: AudioField): string[];
  dialogueProblems(dialogue: DrillDialogue): string[];
  /** Whether a hear drill with one voice can be posed now in this language: Text-to-speech is set up with a voice model that speaks it. */
  ready(language: string): boolean;
  /** A correction scene's speakers and lines against the dialogue voices. While they are not set up, the scene is
   * text only and its voices are not checked. */
  sceneProblems(payload: ScenePayload): string[];
}

/** How a spoken text other than a drill's audio is named in the speech checks. */
export type AudioField = { field: string; unavailable: string };

/** Whether a voice model speaks a language, by its base code. */
const speaks = (model: ModelInfo, language: string) => model.languages.includes(baseLanguage(language));

/** The practice agent's note on drill audio, while Text-to-speech is Ready. With dialogue voices, it also lists them, with the
 * limit of their model (`dialogueModel`), the one a drill dialogue is checked against. */
export function drillAudioInstructions(model: ModelInfo, dialogueVoices?: VoiceRef[], dialogueModel: ModelInfo = model): string {
  const limit = Math.min(DRILL_AUDIO_MAX, model.maxTextLength);
  const lines = [`Hear drills (hear_pick and hear_type in the \`${DRILL_TOOL}\` tool) use the voice model ${model.id}; it supports these language codes: ${model.languages.join(", ") || "none listed"}. Keep the spoken text of one drill to at most ${limit.toLocaleString("en-US")} characters.`];
  // A dictogloss passage speaks up to the lesson dialogue's ceiling, never more than the voice model allows.
  lines.push(`A dictogloss passage (the \`dictogloss\` tool) uses the same voice model. Keep a passage to at most ${dialogueLimit(model).toLocaleString("en-US")} characters.`);
  // A drill dialogue speaks up to the lesson dialogue's ceiling, never more than the model allows.
  if (dialogueVoices) lines.push(`- For a short dialogue in a hear drill, use payload.dialogue with two or three speakers known by their role in the scene, each with a different one of these voices. Keep a drill dialogue to at most ${dialogueLimit(dialogueModel).toLocaleString("en-US")} characters:\n${dialogueVoices.map(voice => `  - ${describeVoice(voice)}`).join("\n")}`);
  return lines.join("\n");
}

type SettingsStore = ReturnType<typeof createSettingsStore>;
/** Where one registration applies: in the scope's session kinds, or everywhere without a `sessionKinds`. */
type KindFilter = { sessionKinds?: SessionKindId[] };

const filterKey = (filter: KindFilter) => JSON.stringify(filter.sessionKinds ?? null);

/** Whether the saved settings are Ready for listening questions, and for dialogues. */
function readiness(providers: Map<string, TtsProvider>, store: SettingsStore) {
  return {
    providerFor(settings: ListeningSettings) {
      const provider = providers.get(settings.provider);
      if (!provider) throw new Error(`Unknown speech provider "${settings.provider}".`);
      return provider;
    },
    isReady(settings: ListeningSettings) {
      const provider = providers.get(settings.provider);
      return provider !== undefined && provider.isReady(settings, store.hasKey(provider.id));
    },
    isDialogueReady(settings: ListeningSettings) {
      const provider = providers.get(settings.provider);
      const { model, modelId, voices } = settings.dialogue;
      return provider !== undefined && store.hasKey(provider.id) && model?.id === modelId && provider.isDialogueModel(model) && voices.length >= 2;
    },
  };
}
type Readiness = ReturnType<typeof readiness>;

/** The checks the repository part runs on its own spoken texts, against the current speech settings. */
function speechConnection(store: SettingsStore, { isReady, isDialogueReady }: Readiness): SpeechConnection {
  return {
    ready(language) {
      const settings = store.settings();
      return isReady(settings) && !!settings.model && speaks(settings.model, language);
    },
    audioProblems(audio, as = { field: "audio", unavailable: HEAR_DRILL_UNAVAILABLE }) {
      const settings = store.settings();
      const model = settings.model;
      if (!isReady(settings) || !model) return [as.unavailable];
      const problems: string[] = [];
      const length = codePointLength(audio.text);
      if (length > model.maxTextLength) problems.push(`${as.field}.text has ${length.toLocaleString("en-US")} characters; ${model.id} accepts at most ${model.maxTextLength.toLocaleString("en-US")}.`);
      if (!speaks(model, audio.language))
        problems.push(`${as.field}.language "${audio.language}" is not supported by ${model.id}. Supported codes: ${model.languages.join(", ") || "none listed"}.`);
      return problems;
    },
    dialogueProblems(dialogue) {
      const settings = store.settings();
      const model = settings.dialogue.model;
      if (!isDialogueReady(settings) || !model) return [DRILL_DIALOGUE_UNAVAILABLE];
      return dialogueProblems({ ...dialogue, target: [], questions: [] }, { model, voices: settings.dialogue.voices });
    },
    sceneProblems(payload) {
      const settings = store.settings();
      const model = settings.dialogue.model;
      if (!isDialogueReady(settings) || !model) return sceneCastProblems(payload, null);
      // The speakers take the scene voices. A voice stays free for the learner's line, which is then
      // voiced with the scene's lines.
      const setup = { voices: settings.dialogue.voices, mainVoiceId: settings.voiceId };
      const cast = sceneCastProblems(payload, speakerVoices(settings.dialogue.voices).map(voice => voice.voiceId));
      const learner = learnerVoice(payload.speakers.flatMap(speaker => speaker.voiceId ? [speaker.voiceId] : []), setup);
      return [...cast, ...(learner || cast.length ? [] : [noLearnerVoiceRefusal(maxSceneSpeakers(setup))]),
        ...engineProblems(learner ? [...payload.lines, payload.learnerLine] : payload.lines, payload.language, model, "scene")];
    },
  };
}

/** One instruction registration for one kind of question, swapped only when its text or its session kinds change. */
function instructionSlot(ctx: PluginBackendContext, agents: ("prober" | "teacher" | "practice")[], filterOf: () => KindFilter | null) {
  let unregister: (() => void) | undefined;
  let current: string | undefined;
  return {
    sync(text: string | undefined) {
      const filter = text === undefined ? null : filterOf();
      const key = filter ? `${filterKey(filter)}\n${text}` : undefined;
      if (key === current) return;
      unregister?.();
      unregister = undefined;
      current = undefined;
      if (key === undefined || !filter) return;
      unregister = ctx.registerInstructions({ agents: [...agents], ...filter, text: text! });
      current = key;
    },
    dispose() { unregister?.(); unregister = undefined; current = undefined; },
  };
}

/** A base language code, or the error the settings page shows. */
function languageOf(value: unknown) {
  if (!isBaseCode(value)) throw new Error("Expected a base language code, like de.");
  return value;
}

/** Why a voice can't join the dialogue voices: already one of them, or the list is full. */
const dialogueVoiceProblem = (voices: VoiceRef[], voiceId: string) =>
  voices.some(voice => voice.voiceId === voiceId) ? "This voice is already one of your dialogue voices."
    : voices.length >= MAX_DIALOGUE_VOICES ? `Dialogues use at most ${MAX_DIALOGUE_VOICES} voices. Remove one first.` : undefined;

/** What the provider lists for the settings page, and the voices chosen from it. A missing "Voices: Read" permission
 * is remembered until the key changes. */
function voiceCatalog(deps: { store: SettingsStore; providerFor: Readiness["providerFor"]; lifetime: AbortSignal; assertActive(): void; changed(): ListeningStatus }) {
  const { store, providerFor, lifetime, assertActive, changed } = deps;
  /** The last live model list per provider; model choices must come from it. */
  const listed = new Map<string, ModelInfo[]>();
  /** The last live voice list per provider; choosing a listed voice needs no extra lookup. */
  const listedVoices = new Map<string, VoiceRef[]>();
  let voicesReadable = true;
  let seen = store.keyRevision();
  /** The lists and the missing permission belong to the key they were seen with; a changed key forgets them. Call
   * before reading or setting any of them. */
  const revision = () => {
    const now = store.keyRevision();
    if (now !== seen) { seen = now; voicesReadable = true; listed.clear(); listedVoices.clear(); }
    return now;
  };
  const noteVoicesError = (error: unknown) => {
    if (error instanceof SpeechError && error.missingPermission === "Voices: Read" && voicesReadable) { voicesReadable = false; changed(); }
  };

  /** Asks the provider with the saved key, and takes the answer or failure only while the keys are unchanged; else it
   * asks again with the key saved now. `answer` and `failure` run in the same step as that check, so what they publish
   * or save is that key's. */
  const withKey = async <T, R>(provider: { id: string; label: string }, request: (apiKey: string) => Promise<T>,
    take: { answer(value: T): R; failure?(error: unknown): R; keyGone?(): R }): Promise<R> => {
    for (;;) {
      const asked = revision();
      const apiKey = store.key(provider.id);
      if (!apiKey) {
        if (take.keyGone) return take.keyGone();
        throw new SpeechError("key_missing", `Add your ${provider.label} API key first.`);
      }
      let settle: () => R;
      try {
        const value = await request(apiKey);
        settle = () => take.answer(value);
      } catch (error) {
        settle = () => { if (take.failure) return take.failure(error); throw error; };
      }
      const taken = store.atOneRead(() => (revision() === asked ? { value: settle() } : undefined));
      if (taken) return taken.value;
      assertActive();
    }
  };

  /** A listed voice is used as listed; a pasted one is checked with the provider. Without the
   * "Voices: Read" permission (or without a key) the bare ID is used, so nothing that worked
   * before stops working. `use` saves it in the same step as the key check. */
  const withVoice = async <R>(voiceId: string, use: (voice: VoiceRef) => R): Promise<R> => {
    const settings = store.settings();
    const provider = providerFor(settings);
    const listedUse = store.atOneRead(() => {
      revision();
      const known = listedVoices.get(provider.id)?.find(voice => voice.voiceId === voiceId);
      return known ? { value: use(known) } : undefined;
    });
    if (listedUse) return listedUse.value;
    const bare = () => use({ voiceId });
    if (!store.key(provider.id)) return bare();
    return withKey(provider, apiKey => provider.getVoice(apiKey, voiceId, lifetime), {
      answer: voice => {
        // The key can read voices after all (for example, the permission was turned on since).
        voicesReadable = true;
        return use(voice);
      },
      failure: error => {
        noteVoicesError(error);
        if (error instanceof SpeechError && error.missingPermission === "Voices: Read") return bare();
        if (error instanceof SpeechError) throw new Error(error.message);
        if (lifetime.aborted && error === lifetime.reason) throw error;
        throw new Error("Couldn't check this voice. Try again.");
      },
      keyGone: bare,
    });
  };

  /** `current` with the snapshots of its models from the provider's list: the saved choice as listed, or the default for
   * a first choice. A choice that is no longer listed is kept. */
  const withModels = (current: ListeningSettings, provider: TtsProvider, models: ModelInfo[]): ListeningSettings => {
    const dialogueModels = models.filter(model => provider.isDialogueModel(model));
    // Only a first choice uses the default rule; an existing choice is never replaced silently.
    const selected = models.find(model => model.id === current.modelId) ?? (current.model ? undefined : chooseModel(models, current.modelId, provider.preferredDefaultModel));
    const selectedDialogue = dialogueModels.find(model => model.id === current.dialogue.modelId)
      ?? (current.dialogue.model ? undefined : chooseModel(dialogueModels, current.dialogue.modelId, provider.preferredDialogueModel));
    const next = structuredClone(current);
    if (selected) { next.modelId = selected.id; next.model = selected; }
    if (selectedDialogue) { next.dialogue.modelId = selectedDialogue.id; next.dialogue.model = selectedDialogue; }
    return next;
  };

  return {
    voicesReadable: () => { revision(); return voicesReadable; },
    keyRevision: revision,
    listedModels: (providerId: string) => { revision(); return listed.get(providerId); },

    /** Refresh the selected model's snapshot from the live list. A saved model that is
     * missing from the list is kept as it is; the settings page warns about it. */
    async listModels() {
      const settings = store.settings();
      const provider = providerFor(settings);
      return withKey(provider, apiKey => provider.listModels(apiKey, lifetime), { answer: models => {
        assertActive();
        listed.set(provider.id, models);
        const dialogueModels = models.filter(model => provider.isDialogueModel(model));
        const current = store.settings();
        if (current.provider === settings.provider) {
          const next = withModels(current, provider, models);
          if (JSON.stringify(next) !== JSON.stringify(current)) store.saveModelSnapshot(next);
        }
        return { models, dialogueModels, status: changed() };
      } });
    },

    /** Default settings ready to save: with the models already listed, so a reset needs no new list. */
    withListedModels(settings: ListeningSettings): ListeningSettings {
      revision();
      const provider = providerFor(settings);
      const models = listed.get(provider.id);
      return models ? withModels(settings, provider, models) : settings;
    },

    async listVoices() {
      const settings = store.settings();
      const provider = providerFor(settings);
      return withKey(provider, apiKey => provider.listVoices(apiKey, lifetime), {
        answer: voices => {
          assertActive();
          listedVoices.set(provider.id, voices);
          voicesReadable = true;
          return { voices, status: changed() };
        },
        failure: error => { noteVoicesError(error); throw error; },
      });
    },

    /** The listening voice, or one more dialogue voice. */
    async chooseVoice(input: unknown) {
      const { target, voiceId } = record(input);
      if (target !== "listening" && target !== "dialogue") throw new Error("Unknown voice target.");
      const problem = voiceIdProblem(voiceId);
      if (problem) throw new Error(problem);
      const id = (voiceId as string).trim();
      const early = target === "dialogue" ? dialogueVoiceProblem(store.settings().dialogue.voices, id) : undefined;
      if (early) throw new Error(early);
      return withVoice(id, found => {
        const voice = readVoiceRef(found) ?? { voiceId: id };
        assertActive();
        const next = store.settings();
        if (target === "listening") {
          next.voiceId = voice.voiceId;
          if (voice.name || voice.labels) next.voice = voice;
          else delete next.voice;
        } else {
          // Re-check: another window may have changed the list while the lookup ran.
          const late = dialogueVoiceProblem(next.dialogue.voices, voice.voiceId);
          if (late) throw new Error(late);
          next.dialogue.voices.push(voice);
        }
        store.saveSettings(next);
        return changed();
      });
    },

    /** A language's own voice, chosen from the list or pasted as the listening voice is. */
    async setLanguageVoice(input: unknown) {
      const { language, voiceId } = record(input);
      const code = languageOf(language);
      const problem = voiceIdProblem(voiceId);
      if (problem) throw new Error(problem);
      const id = (voiceId as string).trim();
      return withVoice(id, found => {
        assertActive();
        const next = store.settings();
        next.languageVoices = { ...next.languageVoices, [code]: readVoiceRef(found) ?? { voiceId: id } };
        store.saveSettings(next);
        return changed();
      });
    },
  };
}

const SETTING_FIELDS = ["provider", "voiceId", "modelId", "dialogueModelId", "showQuestions", "pauseSeconds", "showSpeaker"];

/** The settings after a save from the settings page. Each field is checked; a model must come from the provider's last
 * live list (`listedModels`). */
function patchedSettings(current: ListeningSettings, input: unknown, deps: { providers: Map<string, TtsProvider>; providerFor: Readiness["providerFor"]; listedModels(providerId: string): ModelInfo[] | undefined }): ListeningSettings {
  const patch = record(input);
  const next = { ...current };
  for (const key of Object.keys(patch)) if (!SETTING_FIELDS.includes(key)) throw new Error(`Unknown setting "${key}".`);
  if (patch.provider !== undefined) {
    if (typeof patch.provider !== "string" || !deps.providers.has(patch.provider)) throw new Error("Unknown speech provider.");
    if (patch.provider !== current.provider) { next.provider = patch.provider; delete next.model; delete next.dialogue.model; }
  }
  if (patch.voiceId !== undefined) {
    // An empty ID clears the listening voice; anything else follows the shared Voice ID rule.
    if (typeof patch.voiceId !== "string" || (patch.voiceId.trim() !== "" && voiceIdProblem(patch.voiceId))) throw new Error("Enter a valid Voice ID.");
    next.voiceId = patch.voiceId.trim();
    // A bare ID carries no display details; choose-voice saves them.
    if (next.voice?.voiceId !== next.voiceId) delete next.voice;
  }
  if (patch.modelId !== undefined) {
    if (typeof patch.modelId !== "string" || !patch.modelId) throw new Error("Choose a model.");
    const model = deps.listedModels(next.provider)?.find(candidate => candidate.id === patch.modelId);
    if (!model) throw new Error("Reload the model list and choose a model again.");
    next.modelId = model.id;
    next.model = model;
  }
  if (patch.dialogueModelId !== undefined) {
    if (typeof patch.dialogueModelId !== "string" || !patch.dialogueModelId) throw new Error("Choose a dialogue model.");
    const model = deps.listedModels(next.provider)?.find(candidate => candidate.id === patch.dialogueModelId);
    if (!model) throw new Error("Reload the model list and choose a model again.");
    if (!deps.providerFor(next).isDialogueModel(model)) throw new Error("Dialogues need an Eleven v3 or v4 model.");
    next.dialogue.modelId = model.id;
    next.dialogue.model = model;
  }
  if (patch.showQuestions !== undefined) {
    if (!SHOW_QUESTIONS.includes(patch.showQuestions as ShowQuestions)) throw new Error("Unknown \"Show questions\" choice.");
    next.dialogue.showQuestions = patch.showQuestions as ShowQuestions;
  }
  if (patch.pauseSeconds !== undefined) {
    const pause = readLinePause(patch.pauseSeconds);
    if (pause === undefined) throw new Error(`The pause between lines must be ${LINE_PAUSE.min}–${LINE_PAUSE.max} seconds.`);
    next.dialogue.pauseSeconds = pause;
  }
  if (patch.showSpeaker !== undefined) {
    if (typeof patch.showSpeaker !== "boolean") throw new Error("Unknown \"Show who's speaking\" value.");
    next.dialogue.showSpeaker = patch.showSpeaker;
  }
  return next;
}

/** Runs every cleanup, even after one throws, and rethrows the last error (as nested `finally` blocks would). */
function runAll(cleanups: (() => void)[]): void {
  let failed = false;
  let failure: unknown;
  for (const cleanup of cleanups) {
    try { cleanup(); } catch (error) { failed = true; failure = error; }
  }
  if (failed) throw failure;
}

export function activate(ctx: PluginBackendContext, options: ListeningBackendOptions = {}): () => void {
  const providers = new Map((options.providers ?? [createElevenLabsProvider()]).map(provider => [provider.id, provider]));
  const store = createSettingsStore(ctx.dataDirectory);
  const playback = createPlaybackFiles(ctx.dataDirectory, chatId => !!ctx.learning.getSession(chatId), options.removing);
  const cache = options.cache ?? createSpeechCache({ directory: path.join(ctx.dataDirectory, "cache", "speech") });
  let disposed = false;
  // Ends when the host disables the plugin or the returned cleanup runs, always with the same
  // readable reason. It cancels speech requests still running.
  const ended = new AbortController();
  const end = () => { if (!ended.signal.aborted) ended.abort(new Error("Text-to-speech is disabled.")); };
  if (ctx.signal.aborted) end();
  else ctx.signal.addEventListener("abort", end, { once: true });
  const lifetime = ended.signal;
  const assertActive = () => { if (lifetime.aborted) throw lifetime.reason; };
  const keyEpoch = randomUUID();
  /** As the app masks its own keys: the last four characters and the length. */
  const maskedKey = (key: string | undefined) => key ? { keyMasked: `…${key.slice(-4)} · ${key.length}` } : {};
  const ready = readiness(providers, store);
  const { providerFor, isReady, isDialogueReady } = ready;
  const status = (): ListeningStatus => store.atOneRead(() => {
    const settings = store.settings();
    return {
      providers: [...providers.values()].map(({ id, label }) => ({ id, label })),
      provider: settings.provider,
      hasKey: store.hasKey(settings.provider),
      ...maskedKey(store.key(settings.provider)),
      voiceId: settings.voiceId,
      ...(settings.voice ? { voice: settings.voice } : {}),
      modelId: settings.modelId,
      ...(settings.model ? { model: settings.model } : {}),
      ready: isReady(settings),
      dialogue: {
        modelId: settings.dialogue.modelId,
        ...(settings.dialogue.model ? { model: settings.dialogue.model } : {}),
        voices: settings.dialogue.voices,
        showQuestions: settings.dialogue.showQuestions,
        pauseSeconds: settings.dialogue.pauseSeconds,
        showSpeaker: settings.dialogue.showSpeaker,
        ready: isDialogueReady(settings),
      },
      ...(settings.languageVoices ? { languageVoices: settings.languageVoices } : {}),
      voicesReadable: catalog.voicesReadable(),
      keyRevision: catalog.keyRevision(),
      keyEpoch,
      ...(store.notice ? { notice: store.notice } : {}),
    };
  });

  const scope = options.sessionKinds;
  /** The filter for one registration: undefined applies everywhere; null means register nothing. */
  const kindFilter = (): KindFilter | null => {
    if (!scope) return {};
    const kinds = scope.current();
    return kinds.length ? { sessionKinds: [...kinds] } : null;
  };
  const targetProblems = (chatId: string, payload: unknown) =>
    options.targetProblems?.(chatId, (payload as { target?: unknown } | null)?.target) ?? [];

  // The question type stays registered for the whole activation, so a pending question can
  // always be answered, even after Text-to-speech stops being Ready or the app restarts. New poses
  // are refused while not Ready, and the instructions only reach the agent while Ready.
  // The types are offered only where a session kind lists them (quizTypes), each with its prediction.
  const registerQuestions = () => {
    const unregisterQuestions = checkAndPredict(definition, { toolName: PREDICT_TOOL, resultDescription: GRADED_OPTION_LETTERS }).map(type => ctx.registerQuestionType({
      ...type,
      validateQuestion: context => {
        const settings = store.settings();
        if (!isReady(settings) || !settings.model) return ["Text-to-speech isn't set up, so listening questions are unavailable. Assess this another way."];
        return [...questionProblems(context.input.payload as ListeningPayload, settings.model), ...targetProblems(context.chatId, context.input.payload)];
      },
      validateAnswer: context => answerProblems(context.input.payload as ListeningPayload, context.answer as ListeningAnswer),
      gradeAnswer: context => {
        const answer = context.answer as ListeningAnswer;
        // Another window may have saved a slow listen that this answer doesn't know of yet.
        const slow = answer.status === "answered" && playback.heardSlow(context.chatId, context.questionId) && !answer.playbackRates.includes(0.75);
        return gradeListening(context.input.payload as ListeningPayload, slow ? { ...answer, playbackRates: [...answer.playbackRates, 0.75] } : answer, context.questionId);
      },
    }));
    // Dialogue questions follow the same rule, with their own readiness.
    const unregisterDialogues = checkAndPredict(dialogueDefinition, { toolName: DIALOGUE_PREDICT_TOOL, resultDescription: DIALOGUE_OPTION_LETTERS }).map(type => ctx.registerQuestionType({
      ...type,
      validateQuestion: context => {
        const settings = store.settings();
        const model = settings.dialogue.model;
        if (!isDialogueReady(settings) || !model) return ["Dialogue questions aren't set up, so they are unavailable. Assess this another way."];
        return [...dialogueProblems(context.input.payload as DialoguePayload, { model, voices: settings.dialogue.voices }), ...targetProblems(context.chatId, context.input.payload)];
      },
      validateAnswer: context => dialogueAnswerProblems(context.input.payload as DialoguePayload, context.answer as DialogueAnswer),
      gradeAnswer: context => {
        const answer = context.answer as DialogueAnswer;
        const slow = answer.status === "answered" && playback.heardSlow(context.chatId, context.questionId) && !answer.playback.playbackRates.includes(0.75);
        return gradeDialogue(context.input.payload as DialoguePayload, slow ? { ...answer, playback: { ...answer.playback, playbackRates: [...answer.playback.playbackRates, 0.75] } } : answer, context.questionId);
      },
    }));
    return () => { runAll([...unregisterQuestions, ...unregisterDialogues].reverse()); };
  };
  const unregisterQuestionTypes = registerQuestions();

  options.connect?.(speechConnection(store, ready));

  /** The correction scene is the teacher's in the lesson kinds only. */
  const lessonFilter = (): KindFilter | null => {
    const kinds = scope?.current().filter(kind => languageKind(ctx.manifest.id, kind)?.shape === "lesson") ?? [];
    return kinds.length ? { sessionKinds: kinds } : null;
  };
  const listeningSlot = instructionSlot(ctx, ["prober", "teacher"], kindFilter);
  const dialogueSlot = instructionSlot(ctx, ["prober", "teacher"], kindFilter);
  // The practice agent of the language kinds poses hear drills; it learns the voice model and dialogue voices here.
  const drillSlot = instructionSlot(ctx, ["practice"], kindFilter);
  // The scene voices, for the teacher of the lesson kinds, while dialogue voices are set up.
  const sceneSlot = instructionSlot(ctx, ["teacher"], lessonFilter);
  /** Changes apply from the next turn. */
  const syncInstructions = () => {
    if (disposed) return;
    const settings = store.settings();
    const dialogues = isDialogueReady(settings) && settings.dialogue.model ? settings.dialogue : undefined;
    listeningSlot.sync(isReady(settings) && settings.model ? listeningInstructions(settings.model, { dialogues: dialogues !== undefined }) : undefined);
    dialogueSlot.sync(dialogues ? dialogueInstructions(dialogues.model!, dialogues.voices) : undefined);
    drillSlot.sync(scope && isReady(settings) && settings.model ? drillAudioInstructions(settings.model, dialogues?.voices, dialogues?.model ?? settings.model) : undefined);
    sceneSlot.sync(dialogues ? sceneInstructions(dialogues.model!, dialogues.voices, settings.voiceId) : undefined);
  };

  // One generation limit covers listening and dialogue audio together.
  const generations = createGenerationRunner();
  const speech = createSpeechService({
    cache,
    runner: generations,
    selection: () => { const settings = store.settings(); return { ...settings, provider: providerFor(settings) }; },
    key: provider => store.key(provider),
    lifetime,
  });

  const dialogueSpeech = createDialogueService({
    cache,
    runner: generations,
    lifetime,
    selection: () => { const settings = store.settings(); return { provider: providerFor(settings), modelId: settings.dialogue.modelId, ...(settings.dialogue.model ? { model: settings.dialogue.model } : {}) }; },
    key: provider => store.key(provider),
  });

  const changed = () => { syncInstructions(); const next = status(); ctx.events.emit("status-changed", next); return next; };
  const catalog = voiceCatalog({ store, providerFor, lifetime, assertActive, changed });

  /** Only readable speech errors reach the learner; everything else stays generic. */
  const speechFailure = (error: unknown): never => {
    if (error instanceof SpeechError) throw new Error(error.message);
    if (lifetime.aborted && error === lifetime.reason) throw error;
    throw new Error("Text-to-speech is unavailable. Try again.");
  };
  // Preview requests only look up existing cache entries. Unavailable settings or disk access leave an empty wave;
  // Play still uses the normal handler, with its usual retries and readable errors.
  const savedSpeech = async (input: unknown, dialogue: boolean) => {
    assertActive();
    const result = await (dialogue ? dialogueSpeech(input, true) : speech(input, true)).catch(() => null);
    assertActive();
    return result ? { mimeType: result.mimeType, audioBase64: Buffer.from(result.audio).toString("base64"), ...("segments" in result ? { segments: result.segments } : {}) } : null;
  };
  const handlers = [
    ctx.handle("get-saved-speech", input => savedSpeech(input, false)),
    ctx.handle("get-saved-dialogue", input => savedSpeech(input, true)),
    ctx.handle("get-status", () => { assertActive(); return status(); }),
    ctx.handle("get-playback", input => { assertActive(); return playback.read(input); }),
    ctx.handle("save-playback", input => {
      assertActive();
      playback.save(input);
      ctx.events.emit("playback-saved", { questionId: (input as { questionId: string }).questionId });
      return null;
    }),
    ctx.handle("save-key", input => {
      assertActive();
      const { apiKey } = record(input);
      if (typeof apiKey !== "string") throw new Error("Expected an API key.");
      const provider = providerFor(store.settings());
      const problem = provider.validateKeyShape(apiKey);
      if (problem) throw new Error(problem);
      store.saveKey(provider.id, apiKey);
      return changed();
    }),
    ctx.handle("remove-key", () => {
      assertActive();
      const provider = providerFor(store.settings());
      store.removeKey(provider.id);
      return changed();
    }),
    ctx.handle("save-speech-settings", input => {
      assertActive();
      return store.atOneRead(() => {
        store.saveSettings(patchedSettings(store.settings(), input, { providers, providerFor, listedModels: catalog.listedModels }));
        return changed();
      });
    }),
    // Everything the settings page shows goes back to its default. The key is not a setting and stays.
    ctx.handle("reset-speech-settings", () => {
      assertActive();
      return store.atOneRead(() => {
        store.saveSettings(catalog.withListedModels(structuredClone(DEFAULT_SETTINGS)));
        return changed();
      });
    }),
    ctx.handle("list-models", () => { assertActive(); return catalog.listModels(); }),
    ctx.handle("synthesize-dialogue", async input => {
      assertActive();
      try {
        const result = await dialogueSpeech(input);
        return { mimeType: result.mimeType, audioBase64: Buffer.from(result.audio).toString("base64"), segments: result.segments, cache: result.cache, ...(result.warning ? { warning: result.warning } : {}) };
      } catch (error) { return speechFailure(error); }
    }),
    ctx.handle("list-voices", () => { assertActive(); return catalog.listVoices(); }),
    ctx.handle("choose-voice", input => { assertActive(); return catalog.chooseVoice(input); }),
    ctx.handle("set-language-voice", input => { assertActive(); return catalog.setLanguageVoice(input); }),
    ctx.handle("remove-language-voice", input => {
      assertActive();
      const code = languageOf(record(input).language);
      const next = store.settings();
      if (next.languageVoices && Object.hasOwn(next.languageVoices, code)) {
        const { [code]: _, ...rest } = next.languageVoices;
        if (Object.keys(rest).length) next.languageVoices = rest;
        else delete next.languageVoices;
      }
      store.saveSettings(next);
      return changed();
    }),
    ctx.handle("remove-dialogue-voice", input => {
      assertActive();
      const { voiceId } = record(input);
      if (typeof voiceId !== "string") throw new Error("Expected a Voice ID.");
      const next = store.settings();
      next.dialogue.voices = next.dialogue.voices.filter(voice => voice.voiceId !== voiceId);
      store.saveSettings(next);
      return changed();
    }),
    ctx.handle("synthesize", async input => {
      assertActive();
      try {
        const result = await speech(input);
        return { mimeType: result.mimeType, audioBase64: Buffer.from(result.audio).toString("base64"), cache: result.cache, ...(result.warning ? { warning: result.warning } : {}) };
      } catch (error) { return speechFailure(error); }
    }),
  ];

  syncInstructions();
  const unsubscribeScope = scope?.subscribe(() => { if (!disposed) syncInstructions(); });
  return () => {
    if (disposed) return;
    disposed = true;
    ctx.signal.removeEventListener("abort", end);
    end();
    unsubscribeScope?.();
    for (const unregister of handlers) unregister();
    runAll([
      listeningSlot.dispose, dialogueSlot.dispose, drillSlot.dispose, sceneSlot.dispose,
      unregisterQuestionTypes,
    ]);
  };
}
