/** The backend side of the plugin's own questions: the lesson question types (multiple choice, typed task, correction
 * scene), the practice problem types (drill, story relay, hinge reading, dictogloss) with their conclusion, and the
 * handlers their cards call. Each kind lists the ones it offers (see sessions/kinds.ts). */
import type { JsonValue, PluginBackendContext } from "learnharness-plugin-api";
import type { Store } from "./store/store.ts";
import { languageKind, type LanguageKind } from "./sessions/kinds.ts";
import { concludeDefinition } from "./questions/conclude.ts";
import { lessonTargetProblems, newEntryProblems } from "./questions/declare.ts";
import { CHOICE_LESSON_ONLY, CHOICE_PREDICT_LABEL, CHOICE_PREDICT_TOOL, choiceDefinition, gradeLessonChoice, lessonChoiceAnswerProblems, lessonChoiceProblems, type LessonChoiceAnswer, type LessonChoicePayload } from "./questions/lesson-choice.ts";
import { checkAndPredict } from "./questions/variants.ts";
import { GRADED_OPTION_LETTERS } from "../option-order.ts";
import { DRILL_PRACTICE_ONLY, HEAR_DRILL_UNAVAILABLE, drillDefinition, drillProblems, drillSubmissionProblems, processDrill, type DrillAudio, type DrillDialogue, type DrillPayload, type DrillSubmission } from "./questions/drill.ts";
import { declaredOnce, practiceTargetProblems } from "./questions/practice-target.ts";
import { STORY_PRACTICE_ONLY, processStory, storyDefinition, storyProblems, storySubmissionProblems, type StoryPayload, type StorySubmission } from "./questions/story-relay.ts";
import { HINGE_ANSWERED, HINGE_PRACTICE_ONLY, HINGE_TYPE_ID, hingeDefinition, hingeSpans, hingeProblems, hingeSubmissionProblems, processHinge, type HingePayload, type HingeSubmission } from "./questions/hinge-reading.ts";
import { DICTOGLOSS_LISTENS, DICTOGLOSS_NO_LISTEN_LEFT, DICTOGLOSS_PRACTICE_ONLY, DICTOGLOSS_TEXT_SHOWN, DICTOGLOSS_UNAVAILABLE, dictoglossDefinition, dictoglossProblems, createListenCounter, dictoglossSubmissionProblems, processDictogloss, textWasShown, type DictoglossPayload, type DictoglossSubmission } from "./questions/dictogloss.ts";
import { TYPED_LESSON_ONLY, TYPED_PREDICT_TOOL, typedDefinition, typedProblems, type TypedPayload } from "./questions/typed-task.ts";
import { SCENE_LESSON_ONLY, sceneCastProblems, sceneDefinition, sceneProblems, type ScenePayload } from "./questions/correction-scene.ts";
import { lastAnswer, lastQuestionWasScene, posedProblems, type LhMessage } from "./extraction/transcript.ts";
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
  /** Whether the saved playback of a problem holds a slow listen. Asked when a drill is submitted. */
  heardSlow?(chatId: string, questionId: string): boolean;
}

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
  return register(ctx, checkAndPredict(choiceDefinition, { toolName: CHOICE_PREDICT_TOOL, label: CHOICE_PREDICT_LABEL, resultDescription: GRADED_OPTION_LETTERS }).map(definition => ({
    ...definition,
    validateQuestion,
    validateAnswer: (context: { input: { payload: unknown }; answer: unknown }) => lessonChoiceAnswerProblems(context.input.payload as LessonChoicePayload, context.answer as LessonChoiceAnswer),
    gradeAnswer: (context: { input: { payload: unknown }; answer: unknown; questionId: string }) => gradeLessonChoice(context.input.payload as LessonChoicePayload, context.answer as LessonChoiceAnswer, context.questionId),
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
  /** Authoring problems of a pose in a practice chat of `language`; `modelSolution` is the payload's, and `target`
   * checks a declared target like target, each entry at most once. */
  problems(input: { statement: string; payload: Payload; modelSolution: string }, context: { chatId: string; language: string; target(target: unknown): string[] }): string[];
  /** Problems of a submission against its pose. */
  submissionProblems(payload: Payload, submission: Submission, context: { chatId: string; problemId: string }): string[];
  /** The observations a submission returns to the practice agent. `language` is the chat's practice language, or null
   * when it is no longer listed. */
  process(payload: Payload, submission: Submission, context: { chatId: string; problemId: string; language: string | null }): JsonValue;
}

export const MODEL_SOLUTION_DESCRIPTION = "REQUIRED: the full solution, committed BEFORE the learner sees the question. This IS the reveal: the learner sees it verbatim when the question is concluded; never re-author it.";

/** A practice payload with the solution the tutor commits before posing. */
function withSolution(schema: unknown): unknown {
  const object = schema as { properties: Record<string, unknown>; required?: readonly string[] };
  return { ...object, properties: { ...object.properties, modelSolution: { type: "string", pattern: "\\S", description: MODEL_SOLUTION_DESCRIPTION } },
    required: [...(object.required ?? []), "modelSolution"] };
}

/** One registration for every practice problem type: selected by the practice kinds that list it, refused in any
 * other chat, its payload carrying the committed solution and its target checked like target. `practiceLanguage`
 * gives a chat's language when it is a practice chat of a listed language. */
export function createPracticeProblems(ctx: Pick<PluginBackendContext, "registerProblemType">,
  check: { practiceLanguage(chatId: string): string | null; declaredOnce(language: string, target: unknown): string[] }) {
  const offs: (() => void)[] = [];
  return {
    registerPracticeProblem<Payload, Submission>(definition: PracticeProblemDefinition, checks: PracticeProblemChecks<Payload, Submission>): void {
      offs.push(ctx.registerProblemType({
        ...definition,
        problemSchema: withSolution(definition.problemSchema),
        availability: "selected",
        validateProblem: (context: { chatId: string; input: unknown }) => {
          const language = check.practiceLanguage(context.chatId);
          if (language === null) return [checks.practiceOnly];
          const { statement, payload } = context.input as { statement: string; payload: Payload & { modelSolution: string } };
          return checks.problems({ statement, payload, modelSolution: payload.modelSolution }, { chatId: context.chatId, language, target: target => check.declaredOnce(language, target) });
        },
        validateSubmission: (context: { input: { payload: unknown }; submission: unknown; chatId: string; problemId: string }) =>
          checks.submissionProblems(context.input.payload as Payload, context.submission as Submission, { chatId: context.chatId, problemId: context.problemId }),
        processSubmission: (context: { input: { payload: unknown }; submission: unknown; chatId: string; problemId: string; signal: AbortSignal }) => {
          context.signal.throwIfAborted();
          return checks.process(context.input.payload as Payload, context.submission as Submission, { chatId: context.chatId, problemId: context.problemId, language: check.practiceLanguage(context.chatId) });
        },
      } as unknown as Parameters<PluginBackendContext["registerProblemType"]>[0]));
    },
    dispose(): void { for (const off of offs.splice(0).reverse()) off(); },
  };
}

/** What the practice cards' presses leave in the backend's memory, so a page reload cannot undo them: each dictogloss's
 * listens and its "Show text", the story turns whose "Give me a start" was pressed, and the words tapped on each hinge
 * reading. */
export function practiceMemory() {
  return { listens: createListenCounter(), storyStarts: new Set<string>(), hingeTaps: new Map<string, Set<string>>() };
}
export type PracticeMemory = ReturnType<typeof practiceMemory>;

/** The key a chat's problem has among the taps. */
const tapKey = (chatId: string, problemId: string) => `${chatId}\n${problemId}`;

/** The words looked up on one hinge reading: those its saved answers carry and those tapped since. The card's own list can
 * be short of them (a second window on the chat, progress that did not load), so it is never the only record. */
function tappedWords(messages: readonly LhMessage[], hingeTaps: PracticeMemory["hingeTaps"], chatId: string, problemId: string): string[] {
  const sent = messages.flatMap(m => {
    if (m.role !== "custom" || m.customType !== "plugin-problem-submission") return [];
    const envelope = m.details as { problemId?: unknown; submission?: { tapped?: unknown } } | null;
    const list = envelope?.problemId === problemId ? envelope.submission?.tapped : undefined;
    return Array.isArray(list) ? list.filter((w): w is string => typeof w === "string") : [];
  });
  return [...new Set([...sent, ...hingeTaps.get(tapKey(chatId, problemId)) ?? []])];
}

/** The four practice problem types and the tool that concludes them, for the practice kinds. */
export function registerPracticeTypes({ ctx, store, languageChat }: QuestionsContext, speech: SpeechChecks, { listens, storyStarts, hingeTaps }: PracticeMemory) {
  /** A dictogloss submission with the listens the backend counted as heard in place of the ones it claims. */
  const counted = (submission: DictoglossSubmission, problemId: string): DictoglossSubmission =>
    (submission.status === "audio_unavailable" ? submission : { ...submission, listens: listens.heard(problemId) });
  const practice = createPracticeProblems(ctx, {
    practiceLanguage: chatId => { const kind = languageChat(chatId); return kind?.shape === "practice" ? kind.language : null; },
    // A practice question's target is checked like target, each entry once, and a word that isn't saved needs a meaning.
    declaredOnce: (language, target) => practiceTargetProblems(store, language, target),
  });
  const offConclude = ctx.registerConcludeType(concludeDefinition);
  practice.registerPracticeProblem<DrillPayload, DrillSubmission>(drillDefinition, {
    practiceOnly: DRILL_PRACTICE_ONLY,
    problems: (input, { target }) => drillProblems(input.payload, input.modelSolution, {
      target,
      audio: audio => speech.drillAudio?.audioProblems(audio) ?? [HEAR_DRILL_UNAVAILABLE],
      dialogue: dialogue => speech.drillAudio?.dialogueProblems(dialogue) ?? [HEAR_DRILL_UNAVAILABLE],
    }),
    submissionProblems: (payload, submission) => drillSubmissionProblems(payload, submission),
    process: (payload, submission, { chatId, problemId }) => processDrill(payload, submission, speech.heardSlow?.(chatId, problemId) ?? false, problemId),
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
    process: (payload, submission, { chatId, problemId, language }) => {
      const messages = ctx.learning.getSession(chatId)?.messages ?? [];
      const question = posedProblems(messages).get(problemId)?.question;
      const tapped = [...new Set([...submission.tapped ?? [], ...tappedWords(messages, hingeTaps, chatId, problemId)])];
      return processHinge(payload, { ...submission, tapped }, { store, language: language ?? payload.language, problemId, ...(question ? { posed: { chatId, question } } : {}) });
    },
  });
  // Dictogloss, one passage heard twice and written down from memory, its passage checked by the speech part.
  practice.registerPracticeProblem<DictoglossPayload, DictoglossSubmission>(dictoglossDefinition, {
    practiceOnly: DICTOGLOSS_PRACTICE_ONLY,
    problems: (input, { language, target }) => dictoglossProblems(input, {
      store, language, target,
      audio: passage => speech.drillAudio?.audioProblems(passage, { field: "passage", unavailable: DICTOGLOSS_UNAVAILABLE }) ?? [DICTOGLOSS_UNAVAILABLE],
    }),
    // A passage whose text was shown takes no rebuild, and the card shows it once an answer is sent; the chat holds
    // the submissions already accepted, and the backend the press of "Show text". The listens are the backend's count, never the card's claim.
    submissionProblems: (_payload, submission, { chatId, problemId }) =>
      dictoglossSubmissionProblems(counted(submission, problemId), submission.status === "answered" && (listens.textShown(problemId) || textWasShown(ctx.learning.getSession(chatId)?.messages ?? [], problemId))),
    process: (_payload, submission, { problemId }) => processDictogloss(counted(submission, problemId)),
  });
  return () => { practice.dispose(); offConclude(); };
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
export function registerCardHandlers(q: QuestionsContext, { listens, storyStarts, hingeTaps }: PracticeMemory, skipped: (chatId: string, messageId: string) => boolean): (() => void)[] {
  const { ctx } = q;
  /** Tells every open card that a passage's listens changed. */
  const listensChanged = (problemId: string) => ctx.events.emit("dictogloss-listens", { problemId });
  const listenOf = (input: unknown) => (input as { listen?: unknown } | null)?.listen as number;
  return [
    ctx.handle("practice-progress", input => practiceProgress(q, input, hingeTaps)),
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
    // The saved form of each asked word, for a card whose question names its words only by id.
    ctx.handle("word-forms", (input): { forms: Record<string, string> } => {
      const { itemIds } = (input ?? {}) as { itemIds?: unknown };
      if (!Array.isArray(itemIds) || !itemIds.every(Number.isInteger)) throw new Error("Expected itemIds.");
      return { forms: Object.fromEntries((itemIds as number[]).flatMap(id => { const item = q.store.item(id); return item ? [[String(id), item.form]] : []; })) };
    }),
    // A dictogloss card spends each listen here, so a page reload gives no extra listen. A third listen is refused with
    // an answer the card reads, not a thrown error, which the host answers with a 500. So is any listen once the text
    // is on screen: a second window may not know.
    ctx.handle("dictogloss-listen", input => {
      const { chatId, problemId } = chatProblemOf(input);
      if (listens.textShown(problemId) || textWasShown(ctx.learning.getSession(chatId)?.messages ?? [], problemId)) {
        return { listens: listens.used(problemId), shown: true, refused: DICTOGLOSS_TEXT_SHOWN };
      }
      // While the other listen is still starting it may come back, so the card refused now asks again.
      if (listens.used(problemId) >= DICTOGLOSS_LISTENS) {
        return { listens: listens.used(problemId), refused: DICTOGLOSS_NO_LISTEN_LEFT, ...(listens.pending(problemId) ? { pending: true } : {}) };
      }
      const listen = listens.spend(problemId);
      listensChanged(problemId);
      return { listens: listens.used(problemId), listen };
    }),
    ctx.handle("dictogloss-started", input => {
      const problemId = problemIdOf(input);
      const started = listens.start(problemId, listenOf(input));
      listensChanged(problemId);
      return { started, listens: listens.used(problemId) };
    }),
    ctx.handle("dictogloss-unlisten", input => {
      const problemId = problemIdOf(input);
      listens.giveBack(problemId, listenOf(input));
      listensChanged(problemId);
      return { listens: listens.used(problemId) };
    }),
    ctx.handle("dictogloss-listens", input => {
      const problemId = problemIdOf(input);
      return { listens: listens.used(problemId), ...(listens.pending(problemId) ? { pending: true } : {}), ...(listens.textShown(problemId) ? { shown: true } : {}) };
    }),
    ctx.handle("story-start", input => { storyStarts.add(problemIdOf(input)); return { startShown: true }; }),
    ctx.handle("story-start-shown", input => ({ startShown: storyStarts.has(problemIdOf(input)) })),
    // A tap on a hinge reading's word, so a page reload before the next answer keeps the look-up.
    ctx.handle("hinge-tap", input => {
      const { chatId, problemId } = chatProblemOf(input);
      const { word } = input as { word?: unknown };
      if (typeof word !== "string") throw new Error("Expected word.");
      const key = tapKey(chatId, problemId);
      hingeTaps.set(key, (hingeTaps.get(key) ?? new Set()).add(word));
      return { tapped: true };
    }),
    // The card records "Show text" here, so a reload that loses its draft still refuses a rebuild.
    ctx.handle("dictogloss-show", input => { listens.showText(problemIdOf(input)); return { shown: true }; }),
  ];
}

/** Which of a practice problem's judged keys the chat has already answered (a hinge reading's question numbers, "I don't
 * know" included), so a reload or a new turn shows the next open question; and where each question's word sits in a
 * hinge reading's text; and the words already tapped there, from the saved answers and the taps since. */
function practiceProgress({ ctx, store }: QuestionsContext, input: unknown, hingeTaps: PracticeMemory["hingeTaps"]) {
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
  const spans = hinge ? hingeSpans(hinge, store, languageKind(ctx.manifest.id, session?.kind)?.language ?? hinge.language, savedWord, { chatId, question: posed!.question }) : [];
  const tapped = tappedWords(messages, hingeTaps, chatId, problemId);
  return { answered: answered ? [...answered.keys()] : [], spans, ...(tapped.length ? { tapped } : {}) };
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
