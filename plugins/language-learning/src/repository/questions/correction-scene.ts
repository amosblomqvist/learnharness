/** The correction scene, a lesson question that puts the learner inside a short conversation after an
 * unnatural answer or a word they did not know. Their line is a bubble in it, a native speaker says the natural form
 * back, and the learner replies to the last line, the cue, by typing. One question type with two moments. The
 * reply is committed before posing and shown after answering, like a typed task's; the card marks nothing right or
 * wrong. Teach only, lesson kinds only, always a `check`. */
import type { PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { TARGET_SCHEMA } from "./declare.ts";
import { MAX_TYPED_TARGET, typedAnswerSchema, typedProblems, type TypedAnswer } from "./typed-task.ts";
import { castProblems, describeVoice } from "../../speech/dialogue-contract.ts";
import { dialogueLimit, LANGUAGE_TAG_PATTERN } from "../../speech/engine/limits.ts";
import type { ModelInfo, VoiceRef } from "../../speech/engine/provider.ts";
import type { DeclaredTarget } from "../../speech/contract.ts";
import { text } from "./json.ts";

export const SCENE_TYPE_ID = "correction-scene";
/** The card's header. */
export const SCENE_LABEL = "Scene";
export const SCENE_TEACH_TOOL = "correction_scene";

const SCENE_MOMENTS = ["unnatural", "unknown_word"] as const;
type SceneMoment = typeof SCENE_MOMENTS[number];
const LEARNER_LINE_KINDS = ["wrote", "written_for"] as const;
type LearnerLineKind = typeof LEARNER_LINE_KINDS[number];
/** In the unknown-word moment, whether the learner met the word (a line before their bubble then uses it) or
 * could not recall it. */
const UNKNOWN_WORD_CASES = ["met", "not_recalled"] as const;
type UnknownWordCase = typeof UNKNOWN_WORD_CASES[number];
/** The fewest lines before the learner's bubble. */
const MIN_LINES_BEFORE = 2;
const MAX_ROLE_LENGTH = 40;

type SceneSpeaker = { role: string; voiceId?: string };
type SceneLine = { speaker: string; text: string; naturalPart?: string; why?: string };
export type ScenePayload = {
  moment: SceneMoment;
  /** The situation, in the language the tutor explains in; shown above the bubbles, never spoken. */
  setting: string;
  unknownWord?: UnknownWordCase;
  target: DeclaredTarget;
  language: string;
  learnerLine: { kind: LearnerLineKind; text: string; awkwardPart?: string };
  /** How many of `lines` come before the learner's bubble. */
  learnerLineAt: number;
  speakers: SceneSpeaker[];
  lines: SceneLine[];
  naturalForms: string[];
  turn: string;
  correctAnswer: string;
  alsoAccepted?: string[];
  explanation: string;
};
/** The reply: typed text or the "I don't know" press, as on a typed task. No playback is saved. */
export type SceneAnswer = TypedAnswer;


export const SETTING_DESCRIPTION = "REQUIRED. The situation, in one or two sentences in the language you explain in: who the learner is in the scene, where they are and what is going on. Shown above the conversation, not spoken.";
export const UNKNOWN_WORD_DESCRIPTION = "unknown_word only. met: the learner met the word in a question and did not understand it. A line before the learner's bubble then uses the word, so their question reacts to it. not_recalled: the learner could not recall the word when they needed it.";
export const LEARNER_LINE_AT_DESCRIPTION = "How many of the lines come before the learner's bubble: at least 2, and never after the line with naturalPart. These lines are the conversation that leads to the learner's line.";
export const SPEAKERS_DESCRIPTION = "The other people in the scene, as many as the scene needs, with one voice left free for the learner's line. The learner is not one of them: the app adds the learner's bubble.";
export const LINES_DESCRIPTION = "What the other speakers say, in order: the lead-in before the learner's bubble, the line with the natural form, a line or two more, then the cue for the learner's turn.";

export const sceneQuestionSchema = {
  type: "object",
  properties: {
    moment: { enum: [...SCENE_MOMENTS], description: "unnatural: the learner's last answer was understood but natives would word it differently. unknown_word: the learner did not know a word, when they met it or when they needed it." },
    target: {
      ...TARGET_SCHEMA,
      description: "REQUIRED. The one to 3 words or fixed phrases of the language being learned that this scene is about: the taught word the natural form turns on, or the word the learner did not know. One entry each: {\"id\": 12} for a saved item (ids come from lookup_items), or {\"form\": \"Vorfall\"} for a word that isn't saved yet, in its dictionary form. For a word with the letters of a saved item and an unrelated meaning, add its meaning and \"new\": true. To work on a pattern, declare the fixed word it depends on.",
      minItems: 1,
      maxItems: MAX_TYPED_TARGET,
    },
    language: { type: "string", pattern: LANGUAGE_TAG_PATTERN, description: "ISO 639-1 code of every line, such as de or zh, with an optional region. One language for the whole scene." },
    setting: text(SETTING_DESCRIPTION),
    unknownWord: { enum: [...UNKNOWN_WORD_CASES], description: UNKNOWN_WORD_DESCRIPTION },
    learnerLine: {
      type: "object",
      description: "The learner's bubble in the scene.",
      properties: {
        kind: { enum: [...LEARNER_LINE_KINDS], description: "wrote: a sentence the learner really wrote, shown as \"You wrote\". written_for: a line you write for the learner, shown as \"Written for you\". Use wrote in the unnatural moment and written_for in the unknown-word moment." },
        text: text("wrote: the learner's sentence, copied word for word from one text they typed in their last answer: the typed answer, their thinking or a message. A picked option is not their sentence. One sentence of several is fine. Do not fix anything in it. written_for: a short question in the language being learned, the way a person in the scene would ask. About the word, when the learner met it and did not understand it: „Vorfall? Was bedeutet das?\". Describing the thing, when the learner could not recall the word: „Wie sagt man, wenn etwas Unangenehmes passiert ist, aber niemand verletzt wurde?\"."),
        awkwardPart: text("unnatural only. The part of the learner's sentence that natives would word differently, copied exactly from learnerLine.text, such as „hatte eine Reparatur eine Verzögerung\". It is marked on the card."),
      },
      required: ["kind", "text"],
      additionalProperties: false,
    },
    learnerLineAt: { type: "integer", minimum: 0, description: LEARNER_LINE_AT_DESCRIPTION },
    speakers: {
      type: "array",
      minItems: 1,
      description: SPEAKERS_DESCRIPTION,
      items: {
        type: "object",
        properties: {
          role: { type: "string", pattern: "\\S", maxLength: MAX_ROLE_LENGTH, description: "The speaker's role in the scene, such as \"Chefin\" or \"Kellner\". Never an invented personal name. Unique within the scene." },
          voiceId: text("One of the scene voices listed in your instructions. Each speaker needs a different voice. Leave it out when no scene voices are listed."),
        },
        required: ["role"],
        additionalProperties: false,
      },
    },
    lines: {
      type: "array",
      minItems: 1,
      description: LINES_DESCRIPTION,
      items: {
        type: "object",
        properties: {
          speaker: text("The role of the speaker saying this line, exactly as in speakers."),
          text: text("Exactly what the speaker says, in the scene's language."),
          naturalPart: text("On the one line that says the natural form. The natural form, copied exactly from this line's text, such as „es kommt zu einer Verzögerung\". In the unknown-word moment, the word as this line says it. It is marked on the card, as a pair with the learner's awkward part."),
          why: text("With naturalPart only. One line on why natives say it this way, in the language you explain in. In the unknown-word moment: the word, its pronunciation and its meaning, as when you show a new word. Shown under the line."),
        },
        required: ["speaker", "text"],
        additionalProperties: false,
      },
    },
    naturalForms: {
      type: "array",
      minItems: 1,
      description: "The natural wordings of the awkward part, each in full, the one the scene uses first. In the unknown-word moment, the word in its dictionary form.",
      items: { type: "string", pattern: "\\S" },
    },
    turn: text("What the learner's reply should do, in one short line: „Antworte der Chefin: Auch beim Kombi dauert es länger.\" Never the reply itself."),
    correctAnswer: text("Committed before posing: the reply you expect, in full. Shown after the learner answers, as \"The answer\"."),
    alsoAccepted: {
      type: "array",
      description: "Optional. Other replies you would accept, each in full. Shown after the learner answers, as \"Also accepted\".",
      items: { type: "string", pattern: "\\S" },
    },
    explanation: text("Why the reply is right: the form it turns on. Shown after the learner answers, as \"Why\"."),
  },
  required: ["moment", "target", "language", "setting", "learnerLine", "learnerLineAt", "speakers", "lines", "naturalForms", "turn", "correctAnswer", "explanation"],
  additionalProperties: false,
} as const;

export const sceneAnswerSchema = typedAnswerSchema;

const SCENE_DESCRIPTION = "Pose one correction scene while teaching: a real conversation the learner is part of. Use it right after an unnatural answer (payload.moment \"unnatural\": a sentence a native understands, with no error of grammar or word meaning, that natives would word differently) or after a word the learner did not know (payload.moment \"unknown_word\", with payload.unknownWord \"met\" when they met it in a question and did not understand it, or \"not_recalled\" when they could not recall it). Set type to \"check\". Write the scene's place in question, in one short line, and the situation in payload.setting, in one or two sentences in the language you explain in. payload.learnerLine is the learner's bubble: in \"unnatural\", their own sentence, quoted word for word from one text they typed in their last answer, with the awkward part in learnerLine.awkwardPart; in \"unknown_word\", a short question you write for them, in the language being learned. payload.lines are the other speakers' lines, in order, and payload.learnerLineAt says how many of them come before the learner's bubble: at least two lines of lead-in, so the learner's line comes up naturally. One line after the learner's bubble says the natural form: mark it in that line's naturalPart, and give the reason in one line in its why. Then the conversation goes on for a line or two. The last line is the cue: a new situation in the same scene that needs the same form. It has no mark and does not hold the answer. payload.turn tells the learner what to reply. Decide the reply first and commit it in payload.correctAnswer; put other replies you would accept in payload.alsoAccepted and the reason in payload.explanation. They stay hidden until the learner has answered. The tested words go in payload.target. This tool has no top-level target field. Never give the learner's line a voice: the app does, in a voice no speaker uses. The scene is refused when the learner's line is not found word for word in one text they typed in their last answer, or that question was dismissed or its audio failed; when fewer than two lines come before the learner's bubble, or the bubble comes after the natural line; in the \"met\" case, when no line before the bubble uses the word; when a marked part is not in its line; when the cue holds correctAnswer; when the speakers leave no voice for the learner's line; and right after another correction scene. The learner can press \"I don't know\" instead of typing. You receive the typed text, or dontKnow. The reply is saved as helped. The card marks nothing right or wrong: grade the reply in your next message. The call ends your turn.";

/** `texts` are the parts of the last answer the learner typed, each quoted on its own. */
export const misquoteRefusal = (line: string, texts: readonly string[]) => `Your last answer does not contain "${line}". Copy the learner's sentence word for word from one of the texts they typed: ${texts.map(text => `"${text}"`).join(", ")}.`;
export const NO_TYPED_TEXT = "Your last answer has no text the learner typed, and a picked option is not their sentence. An unnatural-answer scene needs a sentence the learner wrote.";
export const NO_LAST_ANSWER = "The question before this scene was dismissed or its audio failed, so it has no answer to quote. An unnatural-answer scene quotes the answer to the question right before it.";
export const awkwardRefusal = (part: string) => `learnerLine.awkwardPart "${part}" is not in learnerLine.text.`;
export const naturalRefusal = (index: number, part: string) => `lines[${index}].naturalPart "${part}" is not in that line's text.`;
export const ONE_NATURAL_LINE = "A correction scene needs one line with naturalPart and why.";
export const MOMENT_KIND = "The unnatural moment needs learnerLine.kind \"wrote\" and an awkwardPart. The unknown-word moment needs learnerLine.kind \"written_for\".";
export const UNKNOWN_WORD_CASE = "The unknown-word moment needs unknownWord: \"met\" or \"not_recalled\".";
export const MARKED_CUE = "The last line is the cue and has no naturalPart.";
export const fewLinesRefusal = (at: number) => `At least ${MIN_LINES_BEFORE} lines come before the learner's bubble; learnerLineAt is ${at}. Open with the conversation that leads to the learner's line.`;
export const lateBubbleRefusal = (at: number, natural: number) => `The learner's bubble comes before the line with naturalPart, so a native speaker answers it. learnerLineAt is ${at}; the line with naturalPart is lines[${natural}].`;
export const unusedWordRefusal = (word: string) => `In the "met" case, a line before the learner's bubble uses the word, so the learner asks about something just said. No line before the bubble contains "${word}".`;
export const cueAnswerRefusal = (index: number) => `The cue holds the answer: lines[${index}] contains correctAnswer. The cue sets up the learner's reply and never says it.`;
export const SECOND_SCENE = "The last question was a correction scene. Use another kind of question now.";
export const SCENE_LESSON_ONLY = "Correction scenes are only available in language lessons.";
/** The refusal of any type other than check. */
export const SCENE_CHECK_ONLY = "A correction scene is always a `check`.";

/** Whitespace differences do not count; every other character does. */
function normalizeQuote(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/** For the checks on the scene's own lines: whitespace and letter case do not count, nor punctuation at
 * the ends, so a word that starts a sentence or an answer with another final mark is still found. Case is folded by the scene's language ("İyi" holds "iyi" in Turkish). */
function fold(value: string, language: string | undefined): string {
  let lower: string;
  try { lower = normalizeQuote(value).toLocaleLowerCase(language); } catch { lower = normalizeQuote(value).toLocaleLowerCase(); }
  return lower.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
}

/** The learner's last answer as the quote check reads it. `status` is how the question right before the
 * scene ended ("none": no question, or no answer saved for it); `texts` are what the learner typed since that question:
 * its typed answer parts, its thinking notes and their plain messages, each on its own. A picked option is never one. */
export type LastAnswer = { status: "answered" | "dismissed" | "failed" | "none"; texts: string[] };
export type SceneContext = { lastAnswer: LastAnswer; previousWasScene: boolean };

/** Authoring problems the schema cannot express, besides the target (checked by the repository) and the voices (checked
 * against the speech settings). `previousWasScene` says whether the last question posed in the chat was a scene. */
export function sceneProblems(input: { type?: unknown; payload: ScenePayload }, context: SceneContext): string[] {
  const payload = input.payload;
  if (input.type !== "check") return [SCENE_CHECK_ONLY];
  if (context.previousWasScene) return [SECOND_SCENE];
  const problems: string[] = [];
  const { learnerLine } = payload;
  const unnatural = payload.moment === "unnatural";
  if (unnatural ? learnerLine.kind !== "wrote" || learnerLine.awkwardPart === undefined : learnerLine.kind !== "written_for") problems.push(MOMENT_KIND);
  else if (unnatural) {
    const { status, texts } = context.lastAnswer;
    const quote = normalizeQuote(learnerLine.text);
    if (status === "dismissed" || status === "failed") problems.push(NO_LAST_ANSWER);
    else if (!texts.length) problems.push(NO_TYPED_TEXT);
    else if (!texts.some(text => normalizeQuote(text).includes(quote))) problems.push(misquoteRefusal(learnerLine.text, texts));
    if (!learnerLine.text.includes(learnerLine.awkwardPart!)) problems.push(awkwardRefusal(learnerLine.awkwardPart!));
  } else if (payload.unknownWord === undefined) problems.push(UNKNOWN_WORD_CASE);
  payload.lines.forEach((line, index) => {
    if (line.naturalPart !== undefined && !line.text.includes(line.naturalPart)) problems.push(naturalRefusal(index, line.naturalPart));
  });
  const marked = payload.lines.filter(line => line.naturalPart !== undefined);
  const cue = payload.lines.at(-1);
  if (cue?.naturalPart !== undefined) problems.push(MARKED_CUE);
  else if (marked.length !== 1 || marked[0]!.why === undefined || payload.lines.some(line => line.why !== undefined && line.naturalPart === undefined)) problems.push(ONE_NATURAL_LINE);
  // A lead-in of at least two lines, and the learner's bubble before the native's natural line.
  const at = payload.learnerLineAt;
  const natural = marked.length === 1 ? payload.lines.indexOf(marked[0]!) : -1;
  if (at < MIN_LINES_BEFORE) problems.push(fewLinesRefusal(at));
  else if (natural >= 0 && at > natural) problems.push(lateBubbleRefusal(at, natural));
  const language = typeof payload.language === "string" ? payload.language : undefined;
  // The learner met the word, so a line before their bubble says it.
  if (!unnatural && payload.unknownWord === "met") {
    const words = [marked[0]?.naturalPart, ...payload.naturalForms, ...targetForms(payload.target)].filter((word): word is string => !!word && !!fold(word, language));
    const before = payload.lines.slice(0, at).map(line => fold(line.text, language));
    if (words.length && !words.some(word => before.some(line => line.includes(fold(word, language))))) problems.push(unusedWordRefusal(words[0]!));
  }
  // The cue never says the committed reply.
  const answer = fold(payload.correctAnswer, language);
  if (cue && answer && fold(cue.text, language).includes(answer)) problems.push(cueAnswerRefusal(payload.lines.length - 1));
  problems.push(...typedProblems(payload as never));
  return problems;
}

/** The forms a target names; ids name a saved item, whose form is not known here. */
function targetForms(target: DeclaredTarget): string[] {
  return (Array.isArray(target) ? target : []).flatMap(entry => (entry && typeof entry === "object" && typeof (entry as { form?: unknown }).form === "string" ? [(entry as { form: string }).form] : []));
}

/** The speakers and lines, checked like a dialogue's, in words about a scene. `voiceIds` are the scene voices
 * while speech is set up, else null: the scene is then text only and its voices are not checked. */
export function sceneCastProblems(payload: Pick<ScenePayload, "speakers" | "lines">, voiceIds: readonly string[] | null): string[] {
  return castProblems(payload.speakers, payload.lines, voiceIds, "scene");
}

/** Where the learner's bubble sits among the lines: after learnerLineAt of them, never past the last. */
export function learnerPlace(payload: Pick<ScenePayload, "learnerLineAt" | "lines">): number {
  return Math.max(0, Math.min(payload.learnerLineAt, payload.lines.length));
}

/** With three or more dialogue voices, the last one is kept for the learner's line, inside scenes only. */
const LEARNER_VOICE_FROM = 3;
/** The voices the tutor may give the scene's speakers. */
export function speakerVoices<V extends { voiceId: string }>(voices: readonly V[]): V[] {
  return voices.length >= LEARNER_VOICE_FROM ? voices.slice(0, -1) : [...voices];
}
/** What picks the learner's voice: the dialogue voices, and the main listening voice when one is chosen. */
type LearnerVoiceSetup = { voices: readonly { voiceId: string }[]; mainVoiceId?: string };
/** The learner's voice in one scene: the kept last voice with three or more dialogue voices; else any dialogue
 * voice no speaker of this scene uses; else the main listening voice; null when every one is taken. */
export function learnerVoice(used: readonly string[], setup: LearnerVoiceSetup): string | null {
  const taken = new Set(used);
  const main = setup.mainVoiceId?.trim();
  const kept = setup.voices.length >= LEARNER_VOICE_FROM ? [setup.voices.at(-1)!.voiceId] : [];
  return [...kept, ...setup.voices.map(voice => voice.voiceId), ...(main ? [main] : [])].find(id => !taken.has(id)) ?? null;
}
/** The most speakers a scene can cast with one voice still free for the learner's line. */
export function maxSceneSpeakers(setup: LearnerVoiceSetup): number {
  const main = setup.mainVoiceId?.trim();
  const all = new Set([...setup.voices.map(voice => voice.voiceId), ...(main ? [main] : [])]);
  return Math.max(0, Math.min(speakerVoices(setup.voices).length, all.size - 1));
}
const speakerCount = (count: number) => `${count} speaker${count === 1 ? "" : "s"}`;
export const noLearnerVoiceRefusal = (max: number) => `The speakers use every voice, so none is left for the learner's line. Cast at most ${speakerCount(max)}.`;

/** The teacher's note on the scene voices, while dialogue voices are set up, with the
 * most speakers that leave a voice for the learner's line. */
export function sceneInstructions(model: ModelInfo, voices: readonly VoiceRef[], mainVoiceId?: string): string {
  return [
    `Correction scenes (${SCENE_TEACH_TOOL}) use the dialogue voices. Give each speaker a different one of these voices, by fit for the role:`,
    ...speakerVoices(voices).map(voice => `  - ${describeVoice(voice)}`),
    `The app speaks the learner's line in a voice no speaker uses, so cast at most ${speakerCount(maxSceneSpeakers({ voices, ...(mainVoiceId ? { mainVoiceId } : {}) }))}. Keep all lines together, the learner's line included, to at most ${dialogueLimit(model).toLocaleString("en-US")} characters.`,
  ].join("\n");
}

/** The registration without the hooks that need the plugin's state (see the repository backend). No grading. */
export const sceneDefinition = {
  id: SCENE_TYPE_ID,
  label: SCENE_LABEL,
  contractVersion: 1,
  showThinking: false,
  questionSchema: sceneQuestionSchema,
  answerSchema: sceneAnswerSchema,
  teach: { toolName: SCENE_TEACH_TOOL, description: SCENE_DESCRIPTION },
} satisfies PluginQuestionTypeDefinition;
