/** The drill, one practice problem type for the six forms of the ladder. Each drill declares the items it
 * tests in payload.target, checked like the host question tools' target. The host's own top-level `target` holds
 * knowledge-map ids, so it is not used here. */
import type { JsonValue } from "learnharness-plugin-api";
import { squash } from "../words/normalize.ts";
import { optionLetterDescription, optionResult } from "../../option-order.ts";
import { PRACTICE_TARGET_SCHEMA } from "./practice-target.ts";
import type { DeclaredTarget } from "../../speech/contract.ts";
import { dialogueQuestionSchema, spokenWords, type DialogueLine, type DialogueSpeaker } from "../../speech/dialogue-contract.ts";
import { codePointLength, dialogueLength, LANGUAGE_TAG_PATTERN, MAX_DIALOGUE_CHARACTERS, PLAYBACK_RATES, spokenTextProblem, type PlaybackRate } from "../../speech/engine/limits.ts";

export const DRILL_TYPE_ID = "drill";
export const DRILL_TOOL = "drill";
const DRILL_LABEL = "Drill";
/** One drill tests one to three items. */
const MAX_DRILL_TARGET = 3;
/** The most characters one drill may speak with one voice. No budget setting. */
export const DRILL_AUDIO_MAX = 200;
/** The most characters a drill dialogue may speak, the lesson dialogue's ceiling. The speech part also
 * refuses more than the dialogue model allows. */
export const DRILL_DIALOGUE_MAX = MAX_DIALOGUE_CHARACTERS;

/** The refusals of a hear drill while its audio isn't set up. */
export const HEAR_DRILL_UNAVAILABLE = "Text-to-speech isn't set up, so hear drills are unavailable. Use a read or write form.";
/** The refusal of a drill outside a language practice session. */
export const DRILL_PRACTICE_ONLY = "Drills are only available in language practice sessions.";
export const DRILL_DIALOGUE_UNAVAILABLE = "Dialogue voices aren't set up, so drill dialogues are unavailable. Use payload.audio with one voice.";

/** The six forms. The ladder orders them in two tracks (see repository/tools.ts). */
export const DRILL_FORMS = ["read_pick", "hear_pick", "write_cued", "hear_type", "write_free", "own_sentence"] as const;
export type DrillForm = typeof DRILL_FORMS[number];

/** What each form tests, in the repository's terms, and how the learner answers. hear_type counts as cued recall. */
export const FORM_TESTS: Record<DrillForm, { modality: "read" | "heard" | "wrote"; task: "options" | "cued_recall" | "free_recall"; answer: "pick" | "type"; audio: boolean }> = {
  read_pick: { modality: "read", task: "options", answer: "pick", audio: false },
  hear_pick: { modality: "heard", task: "options", answer: "pick", audio: true },
  write_cued: { modality: "wrote", task: "cued_recall", answer: "type", audio: false },
  hear_type: { modality: "heard", task: "cued_recall", answer: "type", audio: true },
  write_free: { modality: "wrote", task: "free_recall", answer: "type", audio: false },
  own_sentence: { modality: "wrote", task: "free_recall", answer: "type", audio: false },
};

type DrillOption = { label: string };
export type DrillAudio = { text: string; language: string };
export type DrillDialogue = { language: string; speakers: DialogueSpeaker[]; lines: DialogueLine[] };
export type DrillPayload = {
  form: DrillForm;
  target: DeclaredTarget;
  options?: DrillOption[];
  correctAnswer?: string;
  audio?: DrillAudio;
  dialogue?: DrillDialogue;
};
export type DrillSubmission =
  | { status: "answered"; choice: string; playbackRates?: PlaybackRate[] }
  | { status: "answered"; text: string; playbackRates?: PlaybackRate[] }
  | { status: "answered"; dontKnow: true; playbackRates?: PlaybackRate[] }
  | { status: "audio_unavailable" };

/** The checks that need the plugin's state: the repository for target, the speech part for audio. */
export interface DrillChecks {
  target(target: unknown): string[];
  audio(audio: DrillAudio): string[];
  dialogue(dialogue: DrillDialogue): string[];
}

/** A word the learner brings carries its meaning; a pattern is tested on its closest fixed word. */
export const DRILL_TARGET_DESCRIPTION = `REQUIRED. The one to ${MAX_DRILL_TARGET} words or fixed phrases of the language being learned that this drill tests. One entry each: {"id": 12} for a saved item (ids come from due_items and lookup_items), or {"form": "当地", "meaning": "local"} for a word the learner brings that isn't saved yet, with its dictionary form and a short meaning; the app saves it. For a word with the letters of a saved item and an unrelated meaning, add "new": true, such as {"form": "ذهب", "meaning": "gold", "new": true}. To test a pattern, put its closest fixed word.`;
const { speakers, lines } = dialogueQuestionSchema.properties;

const drillProblemSchema = {
  type: "object",
  properties: {
    form: { enum: [...DRILL_FORMS], description: "The kind of drill. Use the form in the item's next_test or next_heard." },
    target: { ...PRACTICE_TARGET_SCHEMA, description: DRILL_TARGET_DESCRIPTION, minItems: 1, maxItems: MAX_DRILL_TARGET },
    options: {
      type: "array",
      minItems: 2,
      description: "read_pick and hear_pick only. The options the learner picks from (2 or more), each a distinct label.",
      items: {
        type: "object",
        properties: { label: { type: "string", pattern: "\\S", description: "Learner-visible option text." } },
        required: ["label"],
        additionalProperties: false,
      },
    },
    correctAnswer: { type: "string", pattern: "\\S", description: "read_pick and hear_pick only. Committed before posing: the label of the one correct option." },
    audio: {
      type: "object",
      description: "hear_pick and hear_type only: one voice. The hidden spoken text; never shown before the drill concludes.",
      properties: {
        text: { type: "string", pattern: "\\S", description: "Exactly what the voice should say, in the language being learned." },
        language: { type: "string", pattern: LANGUAGE_TAG_PATTERN, description: "ISO 639-1 code of the spoken text, such as es or zh." },
      },
      required: ["text", "language"],
      additionalProperties: false,
    },
    dialogue: {
      type: "object",
      description: "hear_pick and hear_type only, instead of audio: a short dialogue between two or three speakers, when dialogue voices are listed in your instructions. The lines stay hidden until the drill concludes.",
      properties: {
        language: { type: "string", pattern: LANGUAGE_TAG_PATTERN, description: "ISO 639-1 code of every line." },
        speakers,
        lines,
      },
      required: ["language", "speakers", "lines"],
      additionalProperties: false,
    },
  },
  required: ["form", "target"],
  additionalProperties: false,
} as const;

const playbackRatesSchema = {
  type: "array",
  items: { enum: [...PLAYBACK_RATES] },
  minItems: 1,
  uniqueItems: true,
  description: "Hear drills only. Speeds at which playback started, in order of first use.",
};

const drillSubmissionSchema = {
  anyOf: [
    {
      type: "object",
      properties: { status: { const: "answered" }, choice: { type: "string", minLength: 1, description: "The label of the picked option." }, playbackRates: playbackRatesSchema },
      required: ["status", "choice"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { status: { const: "answered" }, text: { type: "string", pattern: "\\S", description: "What the learner typed." }, playbackRates: playbackRatesSchema },
      required: ["status", "text"],
      additionalProperties: false,
    },
    {
      // "I don't know" instead of an answer; on a hear drill after one full playback.
      type: "object",
      properties: { status: { const: "answered" }, dontKnow: { const: true, description: "The learner pressed \"I don't know\"." }, playbackRates: playbackRatesSchema },
      required: ["status", "dontKnow"],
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

/** The words one drill speaks, line by line. Audio tags are not spoken. */
function spokenLines(payload: Pick<DrillPayload, "audio" | "dialogue">): string[] {
  if (payload.audio) return [payload.audio.text.trim()];
  if (payload.dialogue) return payload.dialogue.lines.map(line => spokenWords(line.text));
  return [];
}

/** The refusal of a drill dialogue over DRILL_DIALOGUE_MAX characters. */
export const dialogueTooLong = (length: number) => `The dialogue has ${length.toLocaleString("en-US")} characters; a drill dialogue speaks at most 2,000.`;

/** Authoring problems the schema cannot express. */
export function drillProblems(payload: DrillPayload, modelSolution: string, checks: DrillChecks): string[] {
  const problems: string[] = [...checks.target(payload.target)];
  const test = FORM_TESTS[payload.form];
  if (test.answer === "pick") {
    if (!payload.options || payload.correctAnswer === undefined) problems.push(`${payload.form} drills need options (2 or more) and a correctAnswer.`);
    else {
      const labels: string[] = [];
      payload.options.forEach((option, index) => {
        const label = option.label.trim();
        if (labels.includes(label)) problems.push(`options[${index}] has the same label "${label}" as an earlier option; options must be distinct.`);
        else labels.push(label);
      });
      if (!labels.includes(payload.correctAnswer.trim()))
        problems.push(`correctAnswer "${payload.correctAnswer}" does not match any option label. Valid labels: ${labels.map(label => `"${label}"`).join(", ")}.`);
    }
  } else if (payload.options !== undefined || payload.correctAnswer !== undefined) {
    problems.push(`${payload.form} drills take no options or correctAnswer; payload.modelSolution is the committed answer.`);
  }
  if (!test.audio) {
    if (payload.audio !== undefined || payload.dialogue !== undefined) problems.push(`${payload.form} drills take no audio or dialogue.`);
    return problems;
  }
  if (payload.audio === undefined && payload.dialogue === undefined) {
    problems.push(`${payload.form} drills need payload.audio (one voice) or payload.dialogue (two voices).`);
    return problems;
  }
  if (payload.audio !== undefined && payload.dialogue !== undefined) {
    problems.push("Give payload.audio or payload.dialogue, not both.");
    return problems;
  }
  if (payload.audio) {
    const textProblem = spokenTextProblem(payload.audio.text);
    if (textProblem) problems.push(textProblem);
  }
  if (payload.audio) {
    const length = codePointLength(payload.audio.text);
    if (length > DRILL_AUDIO_MAX) problems.push(`The spoken text has ${length} characters; a drill speaks at most ${DRILL_AUDIO_MAX}.`);
  } else {
    const length = dialogueLength(payload.dialogue!.lines);
    if (length > DRILL_DIALOGUE_MAX) problems.push(dialogueTooLong(length));
  }
  problems.push(...(payload.audio ? checks.audio(payload.audio) : checks.dialogue(payload.dialogue!)));
  // The learner sees the transcript only when the drill concludes, and the host's conclusion shows modelSolution.
  const solution = squash(modelSolution);
  for (const line of spokenLines(payload)) {
    if (line && !solution.includes(squash(line)))
      problems.push(`payload.modelSolution must quote the spoken text exactly; the learner sees it only when the drill concludes. Missing: "${line}".`);
  }
  return problems;
}

/** A submission must fit the drill's form. */
export function drillSubmissionProblems(payload: DrillPayload, submission: DrillSubmission): string[] {
  const test = FORM_TESTS[payload.form];
  if (submission.status === "audio_unavailable") return test.audio ? [] : ["This drill has no audio."];
  if (!test.audio && submission.playbackRates !== undefined) return ["This drill has no audio."];
  if ("dontKnow" in submission) return test.audio && !submission.playbackRates?.length ? ["Listen all the way through once before submitting."] : [];
  if (test.answer === "pick") {
    if (!("choice" in submission)) return ["Choose one of the options."];
    if (!payload.options?.some(option => option.label.trim() === submission.choice.trim())) return ["That option is not part of this drill."];
  } else if (!("text" in submission)) return ["Write your answer."];
  if (test.audio && !submission.playbackRates?.length) return ["Listen all the way through once before submitting."];
  return [];
}

/** Observations for the practice agent, never a verdict: the form's modality and task, `correct` for pick forms,
 * `dontKnow` for a press of "I don't know", and how the learner listened. Named like the Listening question's grading. */
export function processDrill(payload: DrillPayload, submission: DrillSubmission,
  /** The saved playback of this problem holds a slow listen, which this window's submission may not know of yet. */
  heardSlow = false, problemId?: string): JsonValue {
  const { modality, task, answer } = FORM_TESTS[payload.form];
  const base = { form: payload.form, modality, task };
  if (submission.status === "audio_unavailable") return { ...base, outcome: "audio_unavailable", assessment: "unassessed" };
  const out: Record<string, JsonValue> = { ...base };
  if ("choice" in submission) out.correct = submission.choice.trim() === payload.correctAnswer?.trim();
  if ("dontKnow" in submission) out.dontKnow = true;
  const given = submission.playbackRates;
  const rates = given && heardSlow && !given.includes(0.75) ? [...given, 0.75 as const] : given;
  if (rates) { out.playbackRates = [...rates]; out.slowPlaybackUsed = rates.includes(0.75); }
  return answer === "pick" ? { ...out, ...optionResult(payload.options ?? [], problemId, option => option.label.trim(), "choice" in submission ? submission.choice.trim() : undefined) } : out;
}

const DESCRIPTION = `Pose one drill: a practice problem that tests one to ${MAX_DRILL_TARGET} items of the language being learned. Put the items in payload.target. Choose payload.form from the item's next_test or next_heard: read_pick (the learner reads a word or sentence in statement and picks its meaning), hear_pick (hears it and picks its meaning), write_cued (writes it from a cue in statement), hear_type (hears a sentence and types what they heard, or its meaning, as statement asks), write_free (writes it from a plain prompt), own_sentence (uses it in a sentence of their own). read_pick and hear_pick need options and correctAnswer, the label of the correct option. hear_pick and hear_type need payload.audio (one voice) or payload.dialogue (two or three voices, a practice dialogue); they are refused while speech isn't set up. The spoken text stays hidden: never print it, its translation or a giveaway in statement, options or chat, and quote it exactly in payload.modelSolution, which is shown when the drill concludes. Commit payload.modelSolution before posing. The learner can press "I don't know" instead of answering; on a hear drill, after one full playback. Each submission returns observations (the form's modality and task, correct for pick forms, playbackRates, dontKnow, or outcome "audio_unavailable"), not a verdict; use conclude_question to assess and close the drill. ${optionLetterDescription("processing.result", "payload.options")}`;

/** The registration without the hooks that need the plugin's state (see the repository backend). */
export const drillDefinition = {
  id: DRILL_TYPE_ID,
  label: DRILL_LABEL,
  contractVersion: 1,
  tool: { toolName: DRILL_TOOL, description: DESCRIPTION },
  problemSchema: drillProblemSchema,
  submissionSchema: drillSubmissionSchema,
};
