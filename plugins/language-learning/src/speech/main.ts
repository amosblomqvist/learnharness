import type { PluginFrontendContext, PluginSelectedQuestionRenderer, PluginSelectedProblemRenderer } from "learnharness-plugin-api";
import { concludeRenderer } from "../repository/cards/conclusion-view.ts";
import { decodeAudio } from "./bridge-audio.ts";
import type { LoadedAudio, LoadOptions } from "./player.ts";
import { QUESTION_TYPE_ID, type ListeningAnswer, type ListeningPayload } from "./contract.ts";
import { spaceDialogue } from "./dialogue-audio.ts";
import { DIALOGUE_TYPE_ID, type DialogueAnswer, type DialoguePayload } from "./dialogue-contract.ts";
import { mountDialogueEditor, type DisplaySettings } from "./dialogue-editor.ts";
import { mountDialogueAnswered, mountDialogueQuestion, type LoadCachedDialogue, type LoadDialogue } from "./dialogue-views.ts";
import { storyRenderer } from "../repository/cards/story-card.ts";
import { hingeRenderer } from "../repository/cards/hinge-card.ts";
import type { ResultEvents } from "../repository/cards/result-view.ts";
import { drillRenderer } from "./drill-editor.ts";
import { dictoglossRenderer } from "./dictogloss-card.ts";
import { mountAnswerEditor } from "./editor.ts";
import { createPlaybackStore, DIALOGUE_CLIPS, speedMemory, type SavedPlayback } from "./playback-state.ts";
import { createReadAloud } from "./read-aloud.ts";
import { LINE_PAUSE, readLinePause, SHOW_QUESTIONS, SHOW_SPEAKER_DEFAULT, type ShowQuestions } from "./settings-shape.ts";
import type { LineTimings } from "./engine/provider.ts";
import type { ExpectedSpeechSettings } from "./engine/identity.ts";
import { mountAnswered, mountQuestion } from "./views.ts";
import { TYPED_TYPE_ID, type TypedAnswer, type TypedPayload } from "../repository/questions/typed-task.ts";
import { CHOICE_TYPE_ID, type LessonChoiceAnswer, type LessonChoicePayload } from "../repository/questions/lesson-choice.ts";
import { lessonChoiceGradeBadge, mountLessonChoiceAnswered, mountLessonChoiceEditor } from "../repository/cards/lesson-choice-view.ts";
import { predictTypeId } from "../repository/questions/variants.ts";
import { mountTypedAnswered, mountTypedEditor, mountTypedQuestion } from "../repository/cards/typed-views.ts";
import { SCENE_TYPE_ID, type SceneAnswer, type ScenePayload } from "../repository/questions/correction-scene.ts";
import { mountSceneAnswered, mountSceneEditor, mountSceneQuestion } from "../repository/cards/scene-views.ts";
import { SUMMARY_TOOL } from "../repository/questions/lesson-summary.ts";
import { mountSummary } from "../repository/cards/summary-view.ts";
import { baseLanguage } from "./engine/provider.ts";

/** Line timings from the bridge, one per line in order. An unusable entry only disables that
 * line's replay; if the count doesn't match the lines, none are used, so a line button never
 * plays another line. */
export function decodeSegments(result: unknown, lineCount: number): LineTimings {
  const segments = result && typeof result === "object" ? (result as Record<string, unknown>).segments : undefined;
  if (!Array.isArray(segments) || segments.length !== lineCount) return [];
  return segments.map(item => {
    const { start, end } = item && typeof item === "object" ? item as Record<string, unknown> : {};
    return typeof start === "number" && typeof end === "number" && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start ? { start, end } : null;
  });
}

/** "Show questions", "Show who's speaking" and the pause between lines as last published by the backend. Pending cards
 * follow changes live. Until "Show questions" is known, questions stay hidden so "after
 * playback" is never broken by a slow start; if it can't be read, the default ("start")
 * applies. "Show who's speaking" is visual only, so its default (on) applies until known. */
export function createDisplaySettings(ctx: Pick<PluginFrontendContext, "call" | "onNotification">, onPauseChanged?: () => void): DisplaySettings & { pauseSeconds(): Promise<number>; dispose(): void } {
  /** The saved settings are known (or couldn't be read). Loads wait for that, so a change before it changes no clip. */
  let settled = false;
  let showQuestions: ShowQuestions | undefined;
  let pauseSeconds: number = LINE_PAUSE.default;
  let showSpeaker: boolean = SHOW_SPEAKER_DEFAULT;
  const listeners = new Set<() => void>();
  const dialogueOf = (status: unknown): Record<string, unknown> => {
    const dialogue = status && typeof status === "object" ? (status as Record<string, unknown>).dialogue : undefined;
    return dialogue && typeof dialogue === "object" ? dialogue as Record<string, unknown> : {};
  };
  const adopt = (record: Record<string, unknown>) => {
    // The pause applies the next time a dialogue's audio loads; no card needs to re-render. Clips spaced with the old
    // pause are let go (`onPauseChanged`), so that next load happens.
    const pause = readLinePause(record.pauseSeconds);
    if (pause !== undefined && pause !== pauseSeconds) { pauseSeconds = pause; if (settled) onPauseChanged?.(); }
    let changed = false;
    if (typeof record.showSpeaker === "boolean" && record.showSpeaker !== showSpeaker) { showSpeaker = record.showSpeaker; changed = true; }
    const next = record.showQuestions;
    if (SHOW_QUESTIONS.includes(next as ShowQuestions) && next !== showQuestions) { showQuestions = next as ShowQuestions; changed = true; }
    if (!changed) return;
    for (const listener of [...listeners]) listener();
  };
  /** What was published while the first read was on its way. That read can be older, so these values win over it. */
  let published: Record<string, unknown> = {};
  const unsubscribe = ctx.onNotification(event => {
    if (event.topic !== "status-changed") return;
    const record = dialogueOf(event.data);
    if (!settled) published = { ...published, ...record };
    adopt(record);
  });
  // Settles once the saved settings are known (or couldn't be read: then the defaults apply).
  const loaded = ctx.call("get-status").then(dialogueOf, () => ({ showQuestions: "start" }))
    .then(read => adopt({ ...read, ...published })).finally(() => { settled = true; });
  return {
    showQuestions: () => showQuestions,
    showSpeaker: () => showSpeaker,
    /** The saved pause, waiting for the saved settings first so an early load never uses the default by mistake. */
    pauseSeconds: async () => { await loaded; return pauseSeconds; },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { unsubscribe(); listeners.clear(); },
  };
}

/** What the speech part shares with the repository part's word page: the same loader, the one playback slot and
 * the "can speak this language" check the lesson summary card uses. */
export interface SharedSound {
  load(text: string, language: string, options?: LoadOptions, expectedSettings?: ExpectedSpeechSettings): Promise<LoadedAudio>;
  loadCached(text: string, language: string, expectedSettings?: ExpectedSpeechSettings): Promise<LoadedAudio | undefined>;
  store: ReturnType<typeof createPlaybackStore>;
}

export function activate(ctx: PluginFrontendContext, share?: (sound: SharedSound) => void): () => void {
  const store = createPlaybackStore({
    load: (questionId, chatId) => ctx.call<SavedPlayback | null>("get-playback", { questionId, chatId }),
    save: (questionId, chatId, saved) => ctx.call("save-playback", { questionId, chatId, ...saved }),
  });
  const offPlayback = ctx.onNotification(event => {
    if (event.topic === "playback-saved") store.refresh((event.data as { questionId: string }).questionId);
  });
  const display = createDisplaySettings(ctx, () => store.forgetClips(DIALOGUE_CLIPS));
  // The key stays in the backend; audio comes back as base64 over the JSON bridge.
  const flag = (options?: LoadOptions) => options?.regenerate ? { regenerate: true } : {};
  const load = async (text: string, language: string, options?: LoadOptions, expectedSettings?: ExpectedSpeechSettings) =>
    decodeAudio(await ctx.call("synthesize", { text, language, ...flag(options), ...(expectedSettings ? { expectedSettings } : {}) }));
  const loadCached = async (text: string, language: string, expectedSettings?: ExpectedSpeechSettings) => {
    const result = await ctx.call("get-saved-speech", { text, language, ...(expectedSettings ? { expectedSettings } : {}) });
    return result == null ? undefined : decodeAudio(result);
  };
  const decodeDialogue = async (result: unknown, lineCount: number) => {
    const audio = decodeAudio(result);
    // Pauses between turns, and line ranges that end inside silence (see dialogue-audio.ts).
    const spaced = await spaceDialogue(audio.blob, decodeSegments(result, lineCount), await display.pauseSeconds());
    return { ...audio, ...spaced };
  };
  const loadDialogue: LoadDialogue = async (lines, language, options) =>
    decodeDialogue(await ctx.call("synthesize-dialogue", { lines, language, ...flag(options) }), lines.length);
  const loadCachedDialogue: LoadCachedDialogue = async (lines, language) => {
    const result = await ctx.call("get-saved-dialogue", { lines, language });
    return result == null ? undefined : decodeDialogue(result, lines.length);
  };
  // A lesson type and its prediction share one card. The multiple-choice and typed cards play nothing; they live here
  // with the other question cards.
  const registerBoth = <Payload, Answer>(renderer: Omit<PluginSelectedQuestionRenderer<Payload, Answer>, "availability">) => {
    const offs = [renderer.id, predictTypeId(renderer.id)].map(id => ctx.registerQuestionRenderer({ ...renderer, id, availability: "selected" } as PluginSelectedQuestionRenderer));
    return () => { for (const off of offs.reverse()) off(); };
  };
  const unregisterChoice = registerBoth<LessonChoicePayload, LessonChoiceAnswer>({
    id: CHOICE_TYPE_ID,
    supportedContractVersions: [1],
    mountAnswerEditor: (container, props) => mountLessonChoiceEditor(container, props, ctx.ui),
    formatGradingBadge: lessonChoiceGradeBadge,
    mountAnswered: (container, props) => mountLessonChoiceAnswered(container, props, ctx.ui),
  });
  const unregisterQuestion = registerBoth<ListeningPayload, ListeningAnswer>({
    id: QUESTION_TYPE_ID,
    supportedContractVersions: [1],
    // The editor shows the question itself; this keeps the host from showing its own copy of the text.
    mountQuestion: () => {},
    mountAnswerEditor: (container, props) => mountAnswerEditor(container, props, store, ctx.ui, (root, whenOpen) => mountQuestion(root, props, { ui: ctx.ui, load, store, whenOpen })),
    mountAnswered: (container, props) => mountAnswered(container, props, { ui: ctx.ui, load, loadCached, store }),
  });
  const unregisterDialogue = registerBoth<DialoguePayload, DialogueAnswer>({
    id: DIALOGUE_TYPE_ID,
    supportedContractVersions: [1],
    mountQuestion: () => {},
    mountAnswerEditor: (container, props) => mountDialogueEditor(container, props, store, display, ctx.ui, (root, whenOpen) => mountDialogueQuestion(root, props, { ui: ctx.ui, load: loadDialogue, store, display, whenOpen })),
    mountAnswered: (container, props) => mountDialogueAnswered(container, props, { ui: ctx.ui, load: loadDialogue, loadCached: loadCachedDialogue, store, display }),
  });
  const unregisterTyped = registerBoth<TypedPayload, TypedAnswer>({
    id: TYPED_TYPE_ID,
    supportedContractVersions: [1],
    mountQuestion: (container, props) => mountTypedQuestion(container, props, ctx.ui),
    mountAnswerEditor: (container, props) => mountTypedEditor(container, props),
    mountAnswered: (container, props) => mountTypedAnswered(container, props, ctx.ui),
  });
  // The correction scene's card, with the dialogue audio and the speech settings as they are when it mounts.
  const sceneAudio = {
    setup: async () => {
      const status = await ctx.call<{ ready?: unknown; voiceId?: unknown; model?: { languages?: unknown }; dialogue?: { ready?: unknown; voices?: unknown } }>("get-status");
      const voices = Array.isArray(status?.dialogue?.voices) ? (status.dialogue.voices as { voiceId?: unknown }[]).filter((voice): voice is { voiceId: string } => typeof voice?.voiceId === "string") : [];
      const languages = Array.isArray(status?.model?.languages) ? status.model.languages.filter((code): code is string => typeof code === "string") : [];
      // The main listening voice may speak the learner's line when every dialogue voice is a speaker's. The
      // reply is spoken through the single-clip path, which needs Text-to-speech set up.
      return { ready: status?.dialogue?.ready === true, voices, ...(typeof status?.voiceId === "string" && status.voiceId.trim() ? { mainVoiceId: status.voiceId } : {}),
        single: { ready: status?.ready === true, languages } };
    },
    load: loadDialogue, slot: store,
    speedFor: (questionId: string, chatId: string) => speedMemory(store, questionId, chatId),
    loadReply: async (text: string, language: string, voiceId: string) => decodeAudio(await ctx.call("synthesize", { text, language, voiceId })),
  };
  const unregisterScene = ctx.registerQuestionRenderer({
    id: SCENE_TYPE_ID,
    availability: "selected",
    supportedContractVersions: [1],
    mountQuestion: (container, props) => mountSceneQuestion(container, props, { ui: ctx.ui, audio: sceneAudio }),
    mountAnswerEditor: (container, props) => mountSceneEditor(container, props),
    mountAnswered: (container, props) => mountSceneAnswered(container, props, { ui: ctx.ui, audio: sceneAudio }),
  } satisfies PluginSelectedQuestionRenderer<ScenePayload, SceneAnswer>);
  // The lesson summary card, with a play button per word and example while speech speaks the language.
  const speaks = async (language: string) => {
    const status = await ctx.call<{ ready?: unknown; model?: { languages?: unknown } }>("get-status");
    const languages = Array.isArray(status?.model?.languages) ? status.model.languages : [];
    return status?.ready === true && languages.includes(baseLanguage(language));
  };
  share?.({ load, loadCached, store });
  const unregisterSummary = ctx.registerToolRenderer({ toolName: SUMMARY_TOOL, mount: (container, tool) => mountSummary(container, tool, { load, store, speaks }) });
  // Every practice problem's editor and submitted card: the drill, story relay, hinge reading (which asks the backend
  // for its answered questions and the repository's meanings) and dictogloss (which spends each listen in the
  // backend). The story, hinge and dictogloss cards also get the host's live events, so a card that waits for the
  // background check knows when to look at its results again. Each card subscribes only while it is mounted.
  const events: ResultEvents = {
    onNotification: listener => ctx.onNotification(listener),
    onAppEvent: listener => ctx.onAppEvent(listener),
    onResync: listener => ctx.onResync(listener),
  };
  const problemRenderers = [drillRenderer({ ui: ctx.ui, call: (operation, input) => ctx.call(operation, input), load, loadDialogue, loadCached, loadCachedDialogue, store }), storyRenderer({ ui: ctx.ui, call: (operation, input) => ctx.call(operation, input), ...events }),
    hingeRenderer({ ui: ctx.ui, call: (operation, input) => ctx.call(operation, input), ...events }),
    dictoglossRenderer({ ui: ctx.ui, load, store, call: (operation, input) => ctx.call(operation, input), ...events })];
  const unregisterProblems = problemRenderers.map(renderer => ctx.registerProblemRenderer(renderer as PluginSelectedProblemRenderer));
  unregisterProblems.push(ctx.registerConcludeRenderer(concludeRenderer({ ui: ctx.ui, call: (operation, input) => ctx.call(operation, input) })));
  const unregisterAllProblems = () => { for (const off of [...unregisterProblems].reverse()) off(); };
  const readAloud = createReadAloud({
    call: (method, input) => ctx.call(method, input),
    onNotification: listener => ctx.onNotification(listener),
    openSettings: () => ctx.app.openSettings(),
    placeAction: placement => ctx.placeAction(placement),
    slot: store,
    audio: () => new Audio(),
    createURL: blob => URL.createObjectURL(blob),
    revokeURL: url => URL.revokeObjectURL(url),
  });
  const unregisterReadAloud = ctx.registerSelectionAction(readAloud.selectionAction);
  const unregisterStop = ctx.registerAction(readAloud.stopAction);
  return () => {
    try { readAloud.dispose(); }
    finally {
      try { unregisterStop(); }
      finally {
        try { unregisterReadAloud(); }
        finally {
          try { try { try { try { unregisterSummary(); } finally { unregisterScene(); } } finally { unregisterTyped(); } } finally { unregisterDialogue(); } }
          finally { try { unregisterAllProblems(); } finally { try { try { unregisterQuestion(); } finally { unregisterChoice(); } } finally { offPlayback(); display.dispose(); store.clear(); } } }
        }
      }
    }
  };
}
