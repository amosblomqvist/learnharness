/** The backend side of the plugin's own questions: the lesson question types (multiple choice, typed task, correction
 * scene), the practice problem types (drill, story relay, hinge reading, dictogloss), and the handlers their cards
 * call. A practice type is registered for the practice kinds of the listed languages only, and again when that list
 * changes. */
import type { JsonValue, PluginBackendContext } from "learnharness-plugin-api";
import type { Store } from "./db/store.ts";
import { languageKind, practiceKindId, type LanguageKind } from "./sessions/kinds.ts";
import { lessonTargetProblems, newEntryProblems } from "./questions/declare.ts";
import { CHOICE_LESSON_ONLY, CHOICE_PREDICT_LABEL, CHOICE_PREDICT_TOOL, choiceDefinition, gradeLessonChoice, lessonChoiceAnswerProblems, lessonChoiceProblems, type LessonChoiceAnswer, type LessonChoicePayload } from "./questions/lesson-choice.ts";
import { checkAndPredict } from "./questions/variants.ts";
import { DRILL_PRACTICE_ONLY, HEAR_DRILL_UNAVAILABLE, drillDefinition, drillProblems, drillSubmissionProblems, processDrill, type DrillAudio, type DrillDialogue, type DrillPayload, type DrillSubmission } from "./questions/drill.ts";
import { declaredOnce, practiceTargetProblems } from "./questions/practice-target.ts";
import { STORY_PRACTICE_ONLY, processStory, storyDefinition, storyProblems, storySubmissionProblems, type StoryPayload, type StorySubmission } from "./questions/story-relay.ts";
import { HINGE_ANSWERED, HINGE_PRACTICE_ONLY, HINGE_TYPE_ID, hingeDefinition, hingeSpans, hingeProblems, hingeSubmissionProblems, processHinge, type HingePayload, type HingeSubmission } from "./questions/hinge-reading.ts";
import { DICTOGLOSS_LISTENS, DICTOGLOSS_NO_LISTEN_LEFT, DICTOGLOSS_PRACTICE_ONLY, DICTOGLOSS_UNAVAILABLE, dictoglossDefinition, dictoglossProblems, createListenCounter, dictoglossSubmissionProblems, processDictogloss, textWasShown, type DictoglossPayload, type DictoglossSubmission } from "./questions/dictogloss.ts";
import { TYPED_LESSON_ONLY, TYPED_PREDICT_TOOL, typedDefinition, typedProblems, type TypedPayload } from "./questions/typed-task.ts";
import { SCENE_LESSON_ONLY, sceneCastProblems, sceneDefinition, sceneProblems, type ScenePayload } from "./questions/correction-scene.ts";
import { lastAnswer, lastQuestionWasScene, posedProblems } from "./extraction/transcript.ts";
import { firstAnswers, nextTest } from "./tools.ts";
import { practiceResults, type PracticeResults } from "./results/practice-results.ts";
import { storyLines, type StoryLineMark } from "./results/story-lines.ts";
import { MEANINGS_JOIN, fitsOf } from "./words/word-identity.ts";

/** What the question types and card handlers read: the host, the store, and the listed-language kind of a chat. */
export interface QuestionsContext {
  readonly ctx: PluginBackendContext;
  readonly store: Store;
  /** The kind of a chat whose language is listed now, or null. */
  languageChat(chatId: string): LanguageKind | null;
}

/** The speech part's checks a question's audio needs (see the repository backend's options). */
export interface SpeechChecks {
  drillAudio?: { audioProblems(audio: DrillAudio, as?: { field: string; unavailable: string }): string[]; dialogueProblems(dialogue: DrillDialogue): string[]; ready(language: string): boolean };
  sceneAudio?: { problems(payload: ScenePayload): string[] };
}

/** A registration that follows the languages list. */
export interface LanguagesFollower { sync(languages: readonly string[]): void; dispose(): void }

/** A typed task's or a scene's target: declaredOnce, then its meanings and "new". */
function questionTargetProblems(store: Store, language: string, target: unknown): string[] {
  const problems = declaredOnce(store, language, target);
  return problems.length ? problems : newEntryProblems(store, language, target);
}

/** The lesson question types are registered once and offered only where a kind lists them in quizTypes (see
 * sessions/kinds.ts). */
type QuestionTypeDefinition = Parameters<PluginBackendContext["registerQuestionType"]>[0];
type QuestionValidator = NonNullable<QuestionTypeDefinition["validateQuestion"]>;

function register(ctx: PluginBackendContext, definitions: readonly unknown[]): () => void {
  const offs = definitions.map(definition => ctx.registerQuestionType(definition as QuestionTypeDefinition));
  return () => { for (const off of offs.reverse()) off(); };
}

/** The multiple-choice question and its prediction. */
export function choiceQuizType({ ctx, store, languageChat }: QuestionsContext): () => void {
  const validateQuestion: QuestionValidator = context => {
    const payload = context.input.payload as LessonChoicePayload;
    const kind = languageChat(context.chatId);
    if (kind?.shape !== "lesson") return [CHOICE_LESSON_ONLY];
    return [...lessonTargetProblems(store, kind.language, payload.target), ...lessonChoiceProblems(payload)];
  };
  return register(ctx, checkAndPredict(choiceDefinition, { toolName: CHOICE_PREDICT_TOOL, label: CHOICE_PREDICT_LABEL }).map(definition => ({
    ...definition,
    validateQuestion,
    validateAnswer: (context: { input: { payload: unknown }; answer: unknown }) => lessonChoiceAnswerProblems(context.input.payload as LessonChoicePayload, context.answer as LessonChoiceAnswer),
    gradeAnswer: (context: { input: { payload: unknown }; answer: unknown }) => gradeLessonChoice(context.input.payload as LessonChoicePayload, context.answer as LessonChoiceAnswer),
  })));
}

/** The typed task and its prediction. */
export function typedTaskType({ ctx, store, languageChat }: QuestionsContext): () => void {
  const validateQuestion: QuestionValidator = context => {
    const payload = context.input.payload as TypedPayload;
    const kind = languageChat(context.chatId);
    if (kind?.shape !== "lesson") return [TYPED_LESSON_ONLY];
    return [...questionTargetProblems(store, kind.language, payload.target), ...typedProblems(payload)];
  };
  return register(ctx, checkAndPredict(typedDefinition, { toolName: TYPED_PREDICT_TOOL }).map(definition => ({ ...definition, validateQuestion })));
}

/** The correction scene, always a check. It reads the learner's last answer and the last question from the saved chat:
 * the learner's answer is saved before the next turn. */
export function correctionSceneType({ ctx, store, languageChat }: QuestionsContext, speech: SpeechChecks): () => void {
  const validateQuestion: QuestionValidator = context => {
    const kind = languageChat(context.chatId);
    if (kind?.shape !== "lesson") return [SCENE_LESSON_ONLY];
    const payload = context.input.payload as ScenePayload;
    const messages = ctx.learning.getSession(context.chatId)?.messages ?? [];
    return [
      ...sceneProblems(payload, { lastAnswer: lastAnswer(messages), previousWasScene: lastQuestionWasScene(messages) }),
      ...questionTargetProblems(store, kind.language, payload.target),
      ...(speech.sceneAudio?.problems(payload) ?? sceneCastProblems(payload, null)),
    ];
  };
  return register(ctx, [{ ...sceneDefinition, availability: "selected", teachPresentation: "reveal", validateQuestion }]);
}

/** The host-facing parts of a practice problem type: its id, label, contract version, tool and schemas. */
type PracticeProblemDefinition = Pick<Parameters<PluginBackendContext["registerProblemType"]>[0], "id" | "label" | "contractVersion" | "tool" | "problemSchema" | "submissionSchema">;
/** A practice problem type's own checks and processing. */
interface PracticeProblemChecks<Payload, Submission> {
  /** The refusal of a pose outside a language practice session. */
  practiceOnly: string;
  /** Authoring problems of a pose in a practice chat of `language`; `target` checks a declared target like target, each
   * entry at most once. */
  problems(input: { statement: string; mode: string; payload: Payload; modelSolution: string }, context: { chatId: string; language: string; target(target: unknown): string[] }): string[];
  /** Problems of a submission against its pose. */
  submissionProblems(payload: Payload, submission: Submission, context: { chatId: string; problemId: string }): string[];
  /** The observations a submission returns to the practice agent. `language` is the chat's practice language, or null
   * when it is no longer listed. */
  process(payload: Payload, submission: Submission, context: { chatId: string; problemId: string; language: string | null }): JsonValue;
}

/** One registration for every practice problem type: offered to the practice agent of the listed languages'
 * practice kinds only, refused in any other chat, its target checked like target, and registered again when the
 * languages change. `practiceLanguage` gives a chat's language when it is a practice chat of a listed language. */
export function createPracticeProblems(ctx: Pick<PluginBackendContext, "manifest" | "registerProblemType">,
  check: { practiceLanguage(chatId: string): string | null; declaredOnce(language: string, target: unknown): string[] }) {
  type Entry = { make(sessionKinds: `${string}:${string}`[]): Parameters<PluginBackendContext["registerProblemType"]>[0]; off?: () => void };
  const entries: Entry[] = [];
  let kinds: `${string}:${string}`[] = [];
  let key = JSON.stringify(kinds);
  const place = (entry: Entry) => { entry.off?.(); entry.off = undefined; if (kinds.length) entry.off = ctx.registerProblemType(entry.make(kinds)); };
  return {
    registerPracticeProblem<Payload, Submission>(definition: PracticeProblemDefinition, checks: PracticeProblemChecks<Payload, Submission>): void {
      const entry: Entry = { make: sessionKinds => ({
        ...definition,
        sessionKinds,
        validateProblem: context => {
          const language = check.practiceLanguage(context.chatId);
          if (language === null) return [checks.practiceOnly];
          const input = context.input as { statement: string; mode: string; payload: Payload; modelSolution: string };
          return checks.problems(input, { chatId: context.chatId, language, target: target => check.declaredOnce(language, target) });
        },
        validateSubmission: context => checks.submissionProblems(context.input.payload as Payload, context.submission as Submission, { chatId: context.chatId, problemId: context.problemId }),
        processSubmission: context => {
          context.signal.throwIfAborted();
          return checks.process(context.input.payload as Payload, context.submission as Submission, { chatId: context.chatId, problemId: context.problemId, language: check.practiceLanguage(context.chatId) });
        },
      } as Parameters<PluginBackendContext["registerProblemType"]>[0]) };
      entries.push(entry);
      place(entry);
    },
    /** Registers every practice problem type for the practice kinds of these languages, when they changed. */
    sync(languages: readonly string[]): void {
      const next = languages.map(code => `${ctx.manifest.id}:${practiceKindId(code)}` as const);
      if (JSON.stringify(next) === key) return;
      kinds = next;
      key = JSON.stringify(next);
      for (const entry of entries) place(entry);
    },
    dispose(): void { for (const entry of entries) { entry.off?.(); entry.off = undefined; } kinds = []; key = JSON.stringify(kinds); },
  };
}

/** What the practice cards' presses leave in the backend's memory, so a page reload cannot undo them: each dictogloss's
 * listens and its "Show text", and the story turns whose "Give me a start" was pressed. */
export function practiceMemory() {
  return { listens: createListenCounter(), storyStarts: new Set<string>() };
}
export type PracticeMemory = ReturnType<typeof practiceMemory>;

/** The four practice problem types, for the practice agent of the practice kinds. */
export function registerPracticeTypes({ ctx, store, languageChat }: QuestionsContext, speech: SpeechChecks, { listens, storyStarts }: PracticeMemory) {
  /** A dictogloss submission with the listens the backend counted in place of the ones it claims. */
  const counted = (submission: DictoglossSubmission, problemId: string): DictoglossSubmission =>
    (submission.status === "audio_unavailable" ? submission : { ...submission, listens: listens.used(problemId) });
  const practice = createPracticeProblems(ctx, {
    practiceLanguage: chatId => { const kind = languageChat(chatId); return kind?.shape === "practice" ? kind.language : null; },
    // A practice question's target is checked like target, each entry once, and a word that isn't saved needs a meaning.
    declaredOnce: (language, target) => practiceTargetProblems(store, language, target),
  });
  practice.registerPracticeProblem<DrillPayload, DrillSubmission>(drillDefinition, {
    practiceOnly: DRILL_PRACTICE_ONLY,
    problems: (input, { target }) => drillProblems(input.payload, input.modelSolution, {
      target,
      audio: audio => speech.drillAudio?.audioProblems(audio) ?? [HEAR_DRILL_UNAVAILABLE],
      dialogue: dialogue => speech.drillAudio?.dialogueProblems(dialogue) ?? [HEAR_DRILL_UNAVAILABLE],
    }),
    submissionProblems: (payload, submission) => drillSubmissionProblems(payload, submission),
    process: (payload, submission) => processDrill(payload, submission),
  });
  // Story relay, one turn per problem, checked against the word's next test and the chat's last story turn.
  practice.registerPracticeProblem<StoryPayload, StorySubmission>(storyDefinition, {
    practiceOnly: STORY_PRACTICE_ONLY,
    problems: (input, { chatId, language, target }) => storyProblems(input.payload, {
      store, language, target, nextTest: itemId => nextTest(store.datedAttempts(itemId)).form, messages: ctx.learning.getSession(chatId)?.messages ?? [],
    }),
    submissionProblems: (_payload, submission) => storySubmissionProblems(submission),
    process: (payload, submission, { problemId }) => processStory(payload, submission, storyStarts.has(problemId)),
  });
  // Hinge reading, one card with all its questions, checked against the repository's words and abilities.
  // The submission's word is looked up in the chat's language, or the text's when the chat's is no longer listed.
  practice.registerPracticeProblem<HingePayload, HingeSubmission>(hingeDefinition, {
    practiceOnly: HINGE_PRACTICE_ONLY,
    problems: (input, { language, target }) => hingeProblems(input.payload, { store, language, target }),
    // Each question takes one answer. The chat holds the answers already accepted ("I don't know" included).
    submissionProblems: (payload, submission, { chatId, problemId }) => {
      const problems = hingeSubmissionProblems(payload, submission);
      if (problems.length) return problems;
      const answered = firstAnswers(ctx.learning.getSession(chatId)?.messages ?? []).get(problemId);
      return answered?.has(String(submission.question)) ? [HINGE_ANSWERED] : [];
    },
    process: (payload, submission, { language }) => processHinge(payload, submission, { store, language: language ?? payload.language }),
  });
  // Dictogloss, one passage heard twice and written down from memory, its passage checked by the speech part.
  practice.registerPracticeProblem<DictoglossPayload, DictoglossSubmission>(dictoglossDefinition, {
    practiceOnly: DICTOGLOSS_PRACTICE_ONLY,
    problems: (input, { language, target }) => dictoglossProblems(input, {
      store, language, target,
      audio: passage => speech.drillAudio?.audioProblems(passage, { field: "passage", unavailable: DICTOGLOSS_UNAVAILABLE }) ?? [DICTOGLOSS_UNAVAILABLE],
    }),
    // A passage whose text was shown takes no rebuild; the chat holds the submissions already accepted, and the
    // backend the press of "Show text". The listens are the backend's count, never the card's claim.
    submissionProblems: (_payload, submission, { chatId, problemId }) =>
      dictoglossSubmissionProblems(counted(submission, problemId), submission.status === "answered" && (listens.textShown(problemId) || textWasShown(ctx.learning.getSession(chatId)?.messages ?? [], problemId))),
    process: (_payload, submission, { problemId }) => processDictogloss(counted(submission, problemId)),
  });
  return practice;
}

/** A card's chat and problem, from its handler input. */
function chatProblemOf(input: unknown): { chatId: string; problemId: string } {
  const { chatId, problemId } = (input ?? {}) as { chatId?: unknown; problemId?: unknown };
  if (typeof chatId !== "string" || typeof problemId !== "string") throw new Error("Expected chatId and problemId.");
  return { chatId, problemId };
}

function problemIdOf(input: unknown): string {
  const problemId = (input as { problemId?: unknown } | null)?.problemId;
  if (typeof problemId !== "string") throw new Error("Expected problemId.");
  return problemId;
}

/** The handlers the question and practice cards call. `skipped` tells a message of a batch skipped after three failures. */
export function registerCardHandlers(q: QuestionsContext, { listens, storyStarts }: PracticeMemory, skipped: (chatId: string, messageId: string) => boolean): (() => void)[] {
  const { ctx } = q;
  return [
    ctx.handle("practice-progress", input => practiceProgress(q, input)),
    // The saved result of every answer to one practice problem, for its cards, in the
    // chat's language as its session kind names it (also once the language is off the list).
    ctx.handle("practice-results", (input): PracticeResults => {
      const { chatId, problemId } = chatProblemOf(input);
      const session = ctx.learning.getSession(chatId);
      const language = languageKind(ctx.manifest.id, session?.kind)?.language;
      if (!session || language === undefined) return { answers: [] };
      return practiceResults(q.store, { chatId, problemId, language, messages: session.messages, skipped: messageId => skipped(chatId, messageId) });
    }),
    // Per line of a story turn, who wrote it as the chat shows, the learner's
    // sentence a tutor's fix replaced, and where the turn's word stands, in the chat's language.
    ctx.handle("story-lines", (input): { lines: StoryLineMark[] } => {
      const { chatId, problemId } = chatProblemOf(input);
      const session = ctx.learning.getSession(chatId);
      const language = languageKind(ctx.manifest.id, session?.kind)?.language;
      if (!session || language === undefined) return { lines: [] };
      return storyLines(q.store, { problemId, language, messages: session.messages, chatId });
    }),
    // The language of a language chat, so a card the host does not tell can mark its text with
    // it; null for any other chat or one that is gone.
    ctx.handle("chat-language", (input): { language: string | null } => {
      const { chatId } = (input ?? {}) as { chatId?: unknown };
      if (typeof chatId !== "string") throw new Error("Expected chatId.");
      return { language: languageKind(ctx.manifest.id, ctx.learning.getSession(chatId)?.kind)?.language ?? null };
    }),
    ctx.handle("word-meanings", input => wordMeanings(q.store, input)),
    // A dictogloss card spends each listen here, so a page reload gives no extra listen. A third listen is refused with
    // an answer the card reads, not a thrown error, which the host answers with a 500.
    ctx.handle("dictogloss-listen", input => {
      const problemId = problemIdOf(input);
      if (listens.used(problemId) >= DICTOGLOSS_LISTENS) return { listens: listens.used(problemId), refused: DICTOGLOSS_NO_LISTEN_LEFT };
      return { listens: listens.spend(problemId) };
    }),
    ctx.handle("dictogloss-listens", input => {
      const problemId = problemIdOf(input);
      return { listens: listens.used(problemId), ...(listens.textShown(problemId) ? { shown: true } : {}) };
    }),
    ctx.handle("story-start", input => { storyStarts.add(problemIdOf(input)); return { startShown: true }; }),
    ctx.handle("story-start-shown", input => ({ startShown: storyStarts.has(problemIdOf(input)) })),
    // The card records "Show text" here, so a reload that loses its draft still refuses a rebuild.
    ctx.handle("dictogloss-show", input => { listens.showText(problemIdOf(input)); return { shown: true }; }),
  ];
}

/** Which of a practice problem's judged keys the chat has already answered (a hinge reading's question numbers, "I don't
 * know" included), so a reload or a new turn shows the next open question; and where each question's word sits in a
 * hinge reading's text. */
function practiceProgress({ ctx, store }: QuestionsContext, input: unknown) {
  const { chatId, problemId } = chatProblemOf(input);
  const session = ctx.learning.getSession(chatId);
  const messages = session?.messages ?? [];
  const answered = firstAnswers(messages).get(problemId);
  // For a hinge reading, where each question's word sits in the text, in the chat's language (the
  // text's once the chat's is no longer known).
  const posed = posedProblems(messages).get(problemId);
  const hinge = posed?.type.typeId === HINGE_TYPE_ID ? posed.payload as HingePayload : null;
  // A question whose saved item is gone is placed by the word its answer's processing names.
  const savedWord = (question: number) => {
    const messageId = answered?.get(String(question))?.messageId;
    const message = messages.find(m => m.id === messageId);
    const details = message && "details" in message ? message.details as { processing?: { result?: { question?: unknown; word?: unknown } } } | null | undefined : undefined;
    const result = details?.processing?.result;
    return result?.question === question && typeof result.word === "string" && result.word.trim() ? result.word : undefined;
  };
  const spans = hinge ? hingeSpans(hinge, store, languageKind(ctx.manifest.id, session?.kind)?.language ?? hinge.language, savedWord) : [];
  return { answered: answered ? [...answered.keys()] : [], spans };
}

/** The repository's meaning of each saved word among these forms, by the declared-word rule (key, mark variant, known
 * spelling), with its items; nothing for a word that isn't saved, whose meaning the tutor gives. A form that fits several
 * words gives every saved meaning, first by id, joined by MEANINGS_JOIN; and each id asked in `itemIds`, of this
 * language, gives its own meaning in `items`. */
function wordMeanings(store: Store, input: unknown) {
  const { language, forms, itemIds } = (input ?? {}) as { language?: unknown; forms?: unknown; itemIds?: unknown };
  if (typeof language !== "string" || !Array.isArray(forms) || !forms.every(form => typeof form === "string")) throw new Error("Expected language and forms.");
  const words: Record<string, { itemIds: number[]; meaning: string }> = {};
  for (const form of new Set(forms as string[])) {
    const fits = fitsOf(store, language, form);
    if (fits.length) words[form] = { itemIds: fits.map(item => item.id), meaning: fits.map(item => item.meaning).join(MEANINGS_JOIN) };
  }
  if (!Array.isArray(itemIds)) return { words };
  const items: Record<string, string> = {};
  for (const item of store.itemsByIds(language, itemIds.filter((id): id is number => Number.isInteger(id)))) items[String(item.id)] = item.meaning;
  return { words, items };
}
