import type { JsonValue, PluginQuestionTypeDefinition, PluginConfidenceValue } from "learnharness-plugin-api";
import { formatProblems, optionKey, type DeclaredTarget, type ListeningOption } from "./contract.ts";
import { TARGET_SCHEMA } from "../repository/questions/declare.ts";
import { confidenceSchema } from "./confidence.ts";
import { dialogueOptionSeed, optionLetterDescription, optionResult } from "../option-order.ts";

export const DIALOGUE_OPTION_LETTERS = optionLetterDescription("grading.result.questions[]", "payload.questions[].options");
import { dialogueLength, dialogueLimit, LANGUAGE_TAG_PATTERN, MAX_DIALOGUE_LINES, PLAYBACK_RATES, spokenTextProblem, type PlaybackRate } from "./engine/limits.ts";
import { baseLanguage, type ModelInfo, type VoiceRef } from "./engine/provider.ts";

export const DIALOGUE_TYPE_ID = "listening-dialogue";
export const DIALOGUE_PROBE_TOOL = "dialogue_probe";
export const DIALOGUE_TEACH_TOOL = "dialogue_question";
export const DIALOGUE_PREDICT_TOOL = "dialogue_prediction";
export const MIN_SPEAKERS = 2;
export const MAX_SPEAKERS = 3;
export const MAX_DIALOGUE_QUESTIONS = 4;
const MAX_ROLE_LENGTH = 40;

export type DialogueSpeaker = { role: string; voiceId: string };
export type DialogueLine = { speaker: string; text: string };
export type DialogueQuestion =
  | { format: "choice"; prompt: string; options: ListeningOption[]; explanation?: string; correctAnswer: string }
  | { format: "recall"; prompt: string; correctAnswer: string };
export type DialoguePayload = {
  /** Required on new poses; checked with the repository's validateDeclared. */
  target?: DeclaredTarget;
  language: string;
  speakers: DialogueSpeaker[];
  lines: DialogueLine[];
  questions: DialogueQuestion[];
};
/** A recall answer saved when it had an "I don't know" button can be { dontKnow: true }. */
export type DialogueQuestionAnswer = { choice: string; confidence: PluginConfidenceValue } | { text: string } | { dontKnow: true };
export type LineReplay = { line: number; count: number; playbackRates: PlaybackRate[] };
export type DialoguePlayback = { playbackRates: PlaybackRate[]; lineReplays: LineReplay[] };
export type DialogueAnswer =
  | { status: "answered"; answers: DialogueQuestionAnswer[]; playback: DialoguePlayback }
  | { status: "audio_unavailable" };

const playbackRatesSchema = (description: string) => ({
  type: "array",
  items: { enum: [...PLAYBACK_RATES] },
  uniqueItems: true,
  description,
});

const optionSchema = {
  type: "object",
  properties: {
    label: { type: "string", pattern: "\\S", description: "Learner-visible option text." },
    value: { type: "string", description: "Optional stable value; defaults to the label." },
  },
  required: ["label"],
  additionalProperties: false,
} as const;

export const dialogueQuestionSchema = {
  type: "object",
  properties: {
    target: TARGET_SCHEMA,
    language: { type: "string", pattern: LANGUAGE_TAG_PATTERN, description: "ISO 639-1 code of every line, such as en, es or zh, with an optional region such as pt-BR. One language for the whole dialogue. Must be a language the dialogue model supports." },
    speakers: {
      type: "array",
      minItems: MIN_SPEAKERS,
      maxItems: MAX_SPEAKERS,
      description: `The ${MIN_SPEAKERS}–${MAX_SPEAKERS} people talking. Their roles are shown to the learner before playback; their lines are not. The learner overhears them and is never one of them.`,
      items: {
        type: "object",
        properties: {
          role: { type: "string", pattern: "\\S", maxLength: MAX_ROLE_LENGTH, description: "The speaker's role in the scene, such as \"Friend\" or \"Waiter\". Never an invented personal name. Unique within the dialogue: use labels like \"Friend 1\" and \"Friend 2\"." },
          voiceId: { type: "string", pattern: "\\S", description: "One of the dialogue voices listed in your instructions. Each speaker needs a different voice." },
        },
        required: ["role", "voiceId"],
        additionalProperties: false,
      },
    },
    lines: {
      type: "array",
      minItems: 2,
      maxItems: MAX_DIALOGUE_LINES,
      description: "The conversation in order. Hidden from the learner until they answer, then shown as the transcript.",
      items: {
        type: "object",
        properties: {
          speaker: { type: "string", pattern: "\\S", description: "The role of the speaker saying this line, exactly as in speakers." },
          text: { type: "string", pattern: "\\S", description: "Exactly what the speaker says, in the dialogue's language. May include audio tags in square brackets, such as [sarcastic], [hesitant] or [laughs]." },
        },
        required: ["speaker", "text"],
        additionalProperties: false,
      },
    },
    questions: {
      type: "array",
      minItems: 1,
      maxItems: MAX_DIALOGUE_QUESTIONS,
      description: `1–${MAX_DIALOGUE_QUESTIONS} questions about what the speakers mean to each other, answered together after listening.`,
      items: {
        type: "object",
        properties: {
          format: { enum: ["choice", "recall"], description: "choice: single-answer multiple choice. recall: the learner answers in their own words." },
          prompt: { type: "string", pattern: "\\S", description: "The question the learner reads. It must not quote or give away the lines." },
          options: { type: "array", minItems: 2, items: optionSchema, description: "choice only. 2 or more options; give each a stable value and reference the correct one in correctAnswer." },
          explanation: { type: "string", description: "choice only, optional. Shown after the learner answers. Write it before correctAnswer: reason first, then commit." },
          correctAnswer: { type: "string", pattern: "\\S", description: "Committed before posing. choice: the value (or label) of the one correct option. recall: your full correct answer in your own words." },
        },
        required: ["format", "prompt", "correctAnswer"],
        additionalProperties: false,
      },
    },
  },
  required: ["target", "language", "speakers", "lines", "questions"],
  additionalProperties: false,
} as const;

const answersSchema = {
  type: "array",
  minItems: 1,
  maxItems: MAX_DIALOGUE_QUESTIONS,
  description: "One answer per question, in question order.",
  items: {
    anyOf: [
      { type: "object", properties: { choice: { type: "string", minLength: 1 }, confidence: confidenceSchema }, required: ["choice", "confidence"], additionalProperties: false },
      { type: "object", properties: { text: { type: "string", pattern: "\\S" } }, required: ["text"], additionalProperties: false },
      { type: "object", properties: { dontKnow: { const: true } }, required: ["dontKnow"], additionalProperties: false },
    ],
  },
} as const;

export const dialogueAnswerSchema = {
  anyOf: [
    {
      type: "object",
      properties: {
        status: { const: "answered" },
        answers: answersSchema,
        playback: {
          type: "object",
          properties: {
            playbackRates: { ...playbackRatesSchema("Speeds at which a whole-dialogue playback started, in order of first use."), minItems: 1 },
            lineReplays: {
              type: "array",
              description: "Lines the learner replayed on their own, by 1-based line number.",
              items: {
                type: "object",
                properties: {
                  line: { type: "integer", minimum: 1 },
                  count: { type: "integer", minimum: 1 },
                  playbackRates: { ...playbackRatesSchema("Speeds used for this line, in order of first use."), minItems: 1 },
                },
                required: ["line", "count", "playbackRates"],
                additionalProperties: false,
              },
            },
          },
          required: ["playbackRates", "lineReplays"],
          additionalProperties: false,
        },
      },
      required: ["status", "answers", "playback"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { status: { const: "audio_unavailable" } },
      required: ["status"],
      additionalProperties: false,
    },
  ],
} as const;

/** An audio tag such as "[sarcastic]": short, on one line. Shared with the transcript view. */
export const AUDIO_TAG = /\[[^\]\n]{1,40}\]/g;

/** The line's words with its audio tags removed. */
export function spokenWords(text: string): string {
  return text.replace(AUDIO_TAG, " ").trim();
}

/** What validation needs from the current dialogue settings. */
export interface DialogueSetup { model: ModelInfo; voices: VoiceRef[] }

/** Authoring problems the schema cannot express. Voices and limits come from the current setup. */
export function dialogueProblems(payload: DialoguePayload, setup: DialogueSetup): string[] {
  const problems = [...castProblems(payload.speakers, payload.lines, setup.voices.map(voice => voice.voiceId)), ...engineProblems(payload.lines, payload.language, setup.model)];
  payload.questions.forEach((question, index) => problems.push(...formatProblems(question, `questions[${index}].`)));
  return problems;
}

/** What the refusals call the conversation: a dialogue question's, or a correction scene's. */
export type ConversationNoun = "dialogue" | "scene";

/** The speech engine's limits on the lines voiced in one request: their number, their length and the language. Shared
 * with the correction scene. */
export function engineProblems(lines: readonly { text: string }[], language: string, model: ModelInfo, noun: ConversationNoun = "dialogue"): string[] {
  const problems: string[] = [];
  if (lines.length > MAX_DIALOGUE_LINES) problems.push(`The ${noun} has ${lines.length} lines; at most ${MAX_DIALOGUE_LINES} are allowed.`);
  const length = dialogueLength(lines);
  const limit = dialogueLimit(model);
  if (length > limit) problems.push(`The ${noun} has ${length.toLocaleString("en-US")} characters; at most ${limit.toLocaleString("en-US")} are allowed in one ${noun}.`);
  if (!model.languages.includes(baseLanguage(language))) {
    problems.push(`language "${language}" is not supported by ${model.id}. Supported codes: ${model.languages.join(", ") || "none listed"}.`);
  }
  return problems;
}

/** The speakers and their lines: unique roles, known speakers, spoken words on every line, every speaker speaking.
 * With `voiceIds`, each speaker also needs a different one of them. Shared with the correction scene. */
export function castProblems(speakers: readonly { role: string; voiceId?: string }[], lines: readonly DialogueLine[], voiceIds: readonly string[] | null, noun: ConversationNoun = "dialogue"): string[] {
  const problems: string[] = [];
  const roles = new Map<string, number>();
  const usedVoices = new Set<string>();
  speakers.forEach((speaker, index) => {
    const role = speaker.role.trim();
    const folded = roleKey(role);
    if (roles.has(folded)) problems.push(`speakers[${index}].role "${role}" is already used; role labels must be unique within a ${noun}, such as "Friend 1" and "Friend 2".`);
    else roles.set(folded, 0);
    if (!voiceIds) return;
    // A scene speaker may leave voiceId out; it then has no voice to share with another speaker.
    const voiceId = speaker.voiceId ?? "";
    if (speaker.voiceId !== undefined && usedVoices.has(voiceId)) problems.push(`speakers[${index}].voiceId is already used by another speaker; each speaker needs a different voice.`);
    usedVoices.add(voiceId);
    if (!voiceIds.includes(voiceId)) problems.push(`speakers[${index}].voiceId "${voiceId}" is not one of the ${noun} voices. Valid IDs: ${voiceIds.map(id => `"${id}"`).join(", ")}.`);
  });
  lines.forEach((line, index) => {
    const folded = roleKey(line.speaker);
    const count = roles.get(folded);
    if (count === undefined) problems.push(`lines[${index}].speaker "${line.speaker}" is not one of the speakers' roles.`);
    else roles.set(folded, count + 1);
    const textProblem = spokenTextProblem(line.text);
    if (textProblem) problems.push(`lines[${index}]: ${textProblem}`);
    // A tag-only line has nothing to hear and the provider may give it no timing.
    else if (!/[\p{L}\p{N}]/u.test(spokenWords(line.text))) problems.push(`lines[${index}] has only audio tags; every line needs spoken words. Put a tag such as [laughs] inside a line with words.`);
  });
  for (const speaker of speakers) {
    if (roles.get(roleKey(speaker.role)) === 0) problems.push(`The speaker "${speaker.role.trim()}" has no lines; every speaker must speak at least once.`);
  }
  return problems;
}

/** How a line's speaker matches a speaker's role: trimmed, in any case. */
export function roleKey(role: string): string {
  return role.trim().toLocaleLowerCase();
}

/** The speaker's voice for each line, in order: what the speech service voices. */
export function voicedLines(payload: DialoguePayload): { text: string; voiceId: string }[] {
  const voices = new Map(payload.speakers.map(speaker => [roleKey(speaker.role), speaker.voiceId]));
  return payload.lines.map(line => ({ text: line.text, voiceId: voices.get(roleKey(line.speaker)) ?? "" }));
}

/** The speaker's role as written in speakers, for display. */
export function speakerRole(payload: DialoguePayload, line: DialogueLine): string {
  const folded = roleKey(line.speaker);
  return payload.speakers.find(speaker => roleKey(speaker.role) === folded)?.role.trim() ?? line.speaker.trim();
}

export function dialogueAnswerProblems(payload: DialoguePayload, answer: DialogueAnswer): string[] {
  if (answer.status === "audio_unavailable") return [];
  if (answer.answers.length !== payload.questions.length) return ["Answer every question."];
  const problems: string[] = [];
  payload.questions.forEach((question, index) => {
    const given = answer.answers[index]!;
    if (question.format === "choice") {
      if (!("choice" in given)) problems.push(`Question ${index + 1}: choose one of the options.`);
      else if (!question.options.some(option => optionKey(option) === given.choice)) problems.push(`Question ${index + 1}: that option is not part of this question.`);
    } else if (!("text" in given) && !("dontKnow" in given)) problems.push(`Question ${index + 1}: write your answer.`);
  });
  for (const replay of answer.playback.lineReplays) {
    if (replay.line > payload.lines.length) problems.push(`Line ${replay.line} is not part of this dialogue.`);
  }
  return problems;
}

/** Observations for the teacher. Choice questions are checked here; recall is judged by the teacher. */
export function gradeDialogue(payload: DialoguePayload, answer: DialogueAnswer, questionId?: string): JsonValue {
  if (answer.status === "audio_unavailable") return { modality: "listening", kind: "dialogue", outcome: "audio_unavailable", assessment: "unassessed" };
  const questions = payload.questions.map((question, index): JsonValue => {
    const given = answer.answers[index];
    if (question.format === "choice") {
      const picked = given && "choice" in given ? given.choice : undefined;
      return { index: index + 1, format: "choice", correct: picked === question.correctAnswer.trim(),
        ...optionResult(question.options, questionId === undefined ? undefined : dialogueOptionSeed(questionId, index)) };
    }
    return { index: index + 1, format: "recall", ...(given !== undefined && "dontKnow" in given ? { dontKnow: true } : {}) };
  });
  const { playbackRates, lineReplays } = answer.playback;
  return {
    modality: "listening",
    kind: "dialogue",
    questions,
    playbackRates,
    slowPlaybackUsed: playbackRates.includes(0.75) || lineReplays.some(replay => replay.playbackRates.includes(0.75)),
    lineReplays: lineReplays.map(replay => ({ line: replay.line, count: replay.count, playbackRates: replay.playbackRates })),
  };
}

export type DialogueGrading = { outcome?: "audio_unavailable"; questions: { index: number; correct?: boolean; optionOrder?: unknown }[] };

export function readDialogueGrading(value: unknown): DialogueGrading {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { questions: [] };
  const record = value as Record<string, unknown>;
  const questions = Array.isArray(record.questions)
    ? record.questions.flatMap(item => {
      if (!item || typeof item !== "object") return [];
      const { index, correct, optionOrder } = item as Record<string, unknown>;
      return typeof index === "number" ? [{ index, ...(typeof correct === "boolean" ? { correct } : {}), ...(Object.hasOwn(item, "optionOrder") ? { optionOrder } : {}) }] : [];
    })
    : [];
  return { questions, ...(record.outcome === "audio_unavailable" ? { outcome: "audio_unavailable" as const } : {}) };
}

/** A voice's name, description and labels are free text written by whoever made the voice. The agent sees only the
 * gender, age and accent labels, and only as the words listed here; anything else is left out. */
const GENDERS: Record<string, string> = { male: "male", female: "female", neutral: "neutral", nonbinary: "non-binary" };
const AGES: Record<string, string> = { young: "young", middleaged: "middle_aged", old: "old" };
/** An accent is one to three of these words, such as "latin american" or "beijing mandarin". */
const ACCENT_WORDS = new Set(("african american arabian argentine argentinian asian atlantic australian austrian bavarian beijing belgian bogota bostonian " +
  "brazilian british caribbean castilian catalan central chilean chinese colombian cuban czech danish dutch eastern egyptian english essex european " +
  "filipino finnish flemish french gulf german greek hindi hungarian indian indonesian iraqi irish israeli italian jamaican japanese jordanian kansai kenyan " +
  "korean latin lebanese levantine london madrid maghrebi malaysian mandarin mexican midwestern milanese moroccan moscow neapolitan new nigerian northern " +
  "norwegian pakistani parisian peninsular persian peruvian polish portuguese puerto quebec quebecois rican rioplatense roman romanian russian saudi " +
  "scandinavian scottish seoul singaporean sicilian south southern spanish standard swedish swiss syrian taiwanese thai tokyo transatlantic turkish " +
  "tuscan ukrainian uk us venezuelan vietnamese viennese welsh western york zealand north east west").split(" "));
const words = (value: string | undefined) => value?.trim().toLowerCase().split(/[\s_-]+/).filter(Boolean) ?? [];
const oneOf = (names: Record<string, string>, value: string | undefined) => {
  const key = words(value).join("");
  return Object.hasOwn(names, key) ? names[key] : undefined;
};
const accentOf = (value: string | undefined) => {
  const parts = words(value);
  return parts.length >= 1 && parts.length <= 3 && parts.every(part => ACCENT_WORDS.has(part)) ? parts.join(" ") : undefined;
};

/** "voice-id (male, middle_aged, spanish)": what the agent sees to pick a voice per role. */
export function describeVoice(voice: VoiceRef): string {
  const labels = [oneOf(GENDERS, voice.labels?.gender), oneOf(AGES, voice.labels?.age), accentOf(voice.labels?.accent)]
    .filter(label => label !== undefined);
  return `${voice.voiceId}${labels.length ? ` (${labels.join(", ")})` : ""}`;
}

const toolDescription = (phase: string) => `Pose a dialogue question ${phase}: ${MIN_SPEAKERS}–${MAX_SPEAKERS} speakers talk to each other, the learner overhears them and answers 1–${MAX_DIALOGUE_QUESTIONS} questions about what they mean to each other. payload.speakers gives each speaker a scene role and one of the dialogue voices; payload.lines is the hidden conversation; payload.questions are choice or recall questions, each with a committed correctAnswer. question is the visible scene setup only. The tested words go in payload.target. This tool has no top-level target field. The learner must finish one full playback of the whole dialogue before submitting. On a recall question the learner may type that they don't know, or only a placeholder such as "?" that clearly isn't an attempt: that is a gap, not a wrong answer. You receive the answers, a result per choice question, playbackRates/slowPlaybackUsed and which lines were replayed, or outcome "audio_unavailable". ${DIALOGUE_OPTION_LETTERS}`;

export function dialogueInstructions(model: ModelInfo, voices: VoiceRef[]): string {
  return [
    `Dialogue questions (${DIALOGUE_PROBE_TOOL} while probing, ${DIALOGUE_TEACH_TOOL} while teaching, ${DIALOGUE_PREDICT_TOOL} for a prediction) play a short conversation between ${MIN_SPEAKERS} or ${MAX_SPEAKERS} people. The learner overhears it and answers 1–${MAX_DIALOGUE_QUESTIONS} questions about meaning between the speakers: what someone really wants or means, how they feel, what they imply, and how the conversation turns. Literal single-word or single-sentence checks belong in listening questions. While probing a goal about conversation, ask at least one: follow the probe rules. While teaching, decide when a dialogue fits from the learning plan, the learner's interactions and what they know at each step; it is an available capability, not a quota or a separate lesson mode.`,
    `- Dialogue voices (choose one per speaker by fit for the role; each speaker needs a different voice):\n${voices.map(voice => `  - ${describeVoice(voice)}`).join("\n")}`,
    "- Speakers are known by their role in the scene, such as \"Friend\", \"Waiter\" or \"Shop assistant\", never by invented personal names. Role labels must be unique: use labels like \"Friend 1\" and \"Friend 2\". The learner is never one of the speakers; write a conversation between other people that the learner could plausibly overhear.",
    `- Use one language for every line, in payload.language. The dialogue model is ${model.id}; it supports these language codes: ${model.languages.join(", ") || "none listed"}. Keep all lines together to at most ${dialogueLimit(model).toLocaleString("en-US")} characters.`,
    [
      "- Write one conversation in one scene, the way people would really have it:",
      "  - It has a beginning, a middle and an end. People greet or open, deal with one matter, and close the way they would in that place.",
      "  - Every line answers the line before it. Nobody states a wish and leaves.",
      "  - One place and one stretch of time. Do not jump to a later moment (ordering, then suddenly paying). If the scene needs both, write what happens in between, or choose one.",
      "  - People say more than the single word the lesson needs when a real person would: a waiter asks a follow-up question, repeats the order, names the price.",
      "  - The last line ends the conversation. It is not cut off after a bare \"ok\".",
      "  - A natural conversation matters more than using every word of the set. Length and richness follow the learner's level and the topic: a confident learner gets a fuller conversation.",
    ].join("\n"),
    "- Lines may include audio tags in square brackets, such as [sarcastic], [hesitant], [whispering] or [laughs], to shape delivery. The meaning must also come through in the words and the situation, never only through a tag; tag results vary. The transcript shows tags after the learner answers.",
    "- The visible question sets the scene only, such as \"You're at a café; listen to your two friends and the waiter.\" Never print the lines, their translation or a summary of them in preceding prose, the visible question, the questions, the options or your thinking. Questions must depend on hearing the dialogue.",
    "- Commit every correct answer before posing. Questions may mix \"choice\" (options plus correctAnswer as the correct option's value, optional explanation shown after answering) and \"recall\" (correctAnswer is your full committed answer). Questions are answered together in one submission. On a recall question the learner may type that they don't know, or only a placeholder such as \"?\" that clearly isn't an attempt: that is a gap, not a wrong answer.",
    "- The learner may replay the whole dialogue at 1× or 0.75× and, after one full playback, single lines. playbackRates lists the speeds at which whole-dialogue playback started; lineReplays lists the lines the learner went back to, how often and at which speeds. Use them to target your explanation. Replays and slow playback are valid support: do not reduce correctness for them, and do not claim they prove first-hearing comprehension.",
    "- If the result has outcome \"audio_unavailable\", the learner chose Continue another way after audio failed. Acknowledge the technical issue briefly, do not grade it or treat it as a knowledge gap, and assess the learning goal another way. Do not immediately pose another dialogue question that depends on the same broken playback.",
    "- A picked answer carries `confidence`, how sure the learner said they were: in `answer` for a listening question, and in each picked entry of `answer.answers` for a dialogue question. Read each number like a quiz's confidence.",
  ].join("\n");
}

export const dialogueDefinition = {
  id: DIALOGUE_TYPE_ID,
  label: "Dialogue question",
  contractVersion: 1,
  showThinking: true,
  questionSchema: dialogueQuestionSchema,
  answerSchema: dialogueAnswerSchema,
  probe: { toolName: DIALOGUE_PROBE_TOOL, description: toolDescription("while probing the learner") },
  teach: { toolName: DIALOGUE_TEACH_TOOL, description: toolDescription("while teaching") },
} satisfies PluginQuestionTypeDefinition;
