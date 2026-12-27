/** Dictogloss, its own practice problem type. The learner hears a short passage twice, with no
 * text, then writes it down from memory. The tutor names the words it judges in payload.target; the other words of the
 * passage carry it and are never judged. */
import type { JsonValue } from "learnharness-plugin-api";
import type { Store } from "../store/store.ts";
import { APPEARS_AS_ASK, PRACTICE_TARGET_DESCRIPTION, PRACTICE_TARGET_WITH_PRONUNCIATION_SCHEMA, TARGET_PRONUNCIATION_ASK } from "./practice-target.ts";
import { codePointLength, LANGUAGE_TAG_PATTERN, MAX_DIALOGUE_CHARACTERS, spokenTextProblem } from "../../speech/engine/limits.ts";
import { formRunSpans, holdsForm, holdsWord, itemOf, namedForm, wordKeys, wordRunSpans, wordsProblem } from "../words/word-match.ts";
import { passageSentences, spacedScript, squash } from "../words/normalize.ts";
import { languageName } from "../sessions/languages.ts";
import { entryWord } from "./hinge-reading.ts";

export const DICTOGLOSS_TYPE_ID = "dictogloss";
export const DICTOGLOSS_TOOL = "dictogloss";
/** The card's name. */
export const DICTOGLOSS_LABEL = "Listen and write it down";
/** The most characters a passage may speak, the lesson dialogue's ceiling. The speech part also refuses more
 * than the voice model allows. */
export const DICTOGLOSS_MAX = MAX_DIALOGUE_CHARACTERS;
/** Exactly two listens. */
export const DICTOGLOSS_LISTENS = 2;

/** `words`, optional, is the passage split into its words and punctuation marks, as a new pose in a
 * script written without spaces gives it. Any other pose carries none. */
type DictoglossPassage = { text: string; language: string; words?: string[] };
/** A target entry: a saved item by id, or a word by its form, with a short meaning when the learner brings it. */
type DictoglossTargetEntry = { id?: number; form?: string; meaning?: string; pronunciation?: string; appears_as?: string; new?: boolean };
export type DictoglossPayload = { target: DictoglossTargetEntry[]; passage: DictoglossPassage };

/** The refusals. */
export const DICTOGLOSS_PRACTICE_ONLY = "Dictogloss is only available in language practice sessions.";
export const DICTOGLOSS_UNAVAILABLE = "Text-to-speech isn't set up, so dictogloss is unavailable. Use a drill in writing.";
export const passageTooLong = (n: number) => `The passage has ${n.toLocaleString("en-US")} characters; a dictogloss speaks at most 2,000.`;
export const notInPassageRefusal = (word: string) => `${word} is judged but is not in the passage. If it stands there in another form, name that form in appears_as.`;
/** A named form that is not in the passage. */
export const notInPassageAsRefusal = (word: string, form: string) => `${word} is judged as "${form}", but "${form}" is not in the passage. Split parts must stand in one sentence.`;
export const statementHoldsRefusal = (sentence: string) => `statement must not hold the passage: "${sentence}" is in it.`;
export const DICTOGLOSS_SOLUTION = "payload.modelSolution must quote the passage exactly; the learner sees it only when the dictogloss concludes.";
/** A passage in a script written without spaces with no words, or with words that do
 * not give it. */
export const dictoglossWordsNeeded = (language: string) => `${language} is written without spaces, so give passage.words: the passage split into its words and punctuation marks, in order.`;
export const PASSAGE_WORDS_REFUSAL = "passage.words must give the passage's text in order, with nothing left out or added.";

/** The field descriptions. */
export const DICTOGLOSS_TARGET_DESCRIPTION = `REQUIRED. Every word you judge in the passage, any number. ${PRACTICE_TARGET_DESCRIPTION} ${TARGET_PRONUNCIATION_ASK} ${APPEARS_AS_ASK}`;
export const DICTOGLOSS_PASSAGE_DESCRIPTION = "The hidden spoken passage, one voice. Never shown before the dictogloss concludes.";
export const DICTOGLOSS_PASSAGE_TEXT_DESCRIPTION = "Exactly what the voice should say, in the language being learned.";
export const DICTOGLOSS_PASSAGE_LANGUAGE_DESCRIPTION = "ISO 639-1 code of the passage, such as es or zh.";
export const PASSAGE_WORDS_DESCRIPTION = "For a language written without spaces (zh, ja): the passage split into its words and punctuation marks, in order, as in a hinge text. Leave it out for a language written with spaces.";

/** Any number of judged words, at least one. */
const dictoglossProblemSchema = {
  type: "object",
  properties: {
    target: { ...PRACTICE_TARGET_WITH_PRONUNCIATION_SCHEMA, description: DICTOGLOSS_TARGET_DESCRIPTION, minItems: 1 },
    passage: {
      type: "object",
      description: DICTOGLOSS_PASSAGE_DESCRIPTION,
      properties: {
        text: { type: "string", pattern: "\\S", description: DICTOGLOSS_PASSAGE_TEXT_DESCRIPTION },
        language: { type: "string", pattern: LANGUAGE_TAG_PATTERN, description: DICTOGLOSS_PASSAGE_LANGUAGE_DESCRIPTION },
        words: { type: "array", items: { type: "string", pattern: "\\S" }, description: PASSAGE_WORDS_DESCRIPTION },
      },
      required: ["text", "language"],
      additionalProperties: false,
    },
  },
  required: ["target", "passage"],
  additionalProperties: false,
} as const;

/** What a dictogloss's checks need: the repository for the judged words, the target check every practice type shares,
 * and the speech part's check of the passage (it refuses with DICTOGLOSS_UNAVAILABLE while speech isn't set up). */
export interface DictoglossContext {
  store: Store;
  language: string;
  target(target: unknown): string[];
  audio(passage: DictoglossPassage): string[];
}

/** The word list a passage is matched by: its words in a script written without spaces, when it
 * carries them; else none, and the passage is searched by its text (a pose without words, or a script written with spaces). */
export function passageWords(passage: { text?: unknown; words?: unknown } | null | undefined, language: string): string[] | null {
  if (spacedScript(language) || !passage || typeof passage.text !== "string") return null;
  return wordsProblem(passage.text, passage.words) === null ? passage.words as string[] : null;
}

/** Speech set up first, then the target's shared checks, the passage's length and the voice
 * model's checks, each judged word in the passage by its named form or else the declared-word rule (key, known
 * spelling, markFold), no
 * sentence of the passage in the statement, and the passage quoted in modelSolution. */
export function dictoglossProblems(input: { statement: string; payload: DictoglossPayload; modelSolution: string }, context: DictoglossContext): string[] {
  const { store, language } = context;
  const { passage, target } = input.payload;
  const audio = context.audio({ text: passage.text, language: passage.language });
  if (audio.includes(DICTOGLOSS_UNAVAILABLE)) return [DICTOGLOSS_UNAVAILABLE];
  const targetProblems = context.target(target);
  if (targetProblems.length) return targetProblems;
  const problems: string[] = [];
  const spoken = spokenTextProblem(passage.text);
  if (spoken) problems.push(spoken);
  const length = codePointLength(passage.text);
  if (length > DICTOGLOSS_MAX) problems.push(passageTooLong(length));
  problems.push(...audio);
  // In a script written without spaces the passage gives its words, and the judged words are
  // found there as whole words; a list that does not give the passage is refused before the words are looked for.
  const listed = spacedScript(language) ? null : wordsProblem(passage.text, passage.words);
  if (listed === "missing") problems.push(dictoglossWordsNeeded(languageName(language)));
  else if (listed === "mismatch") problems.push(PASSAGE_WORDS_REFUSAL);
  else {
    const words = passageWords(passage, language);
    const holdsNamed = (form: string) => (words ? formRunSpans(passage.text, words, form, language).length > 0 : holdsForm(passage.text, form, language));
    const holdsKeys = (keys: string[]) => (words ? wordRunSpans(passage.text, words, keys, language).length > 0 : holdsWord(passage.text, keys, language));
    for (const entry of target) {
      // A named form must stand in the passage; without one, the word by its keys.
      const form = namedForm(entry);
      if (form !== null) { if (!holdsNamed(form)) problems.push(notInPassageAsRefusal(entryWord(store, entry), form)); }
      else if (!holdsKeys(wordKeys(store, language, entry, itemOf(store, language, entry)))) problems.push(notInPassageRefusal(entryWord(store, entry)));
    }
  }
  const statement = squash(input.statement);
  for (const sentence of passageSentences(passage.text)) {
    const body = squash(sentence.replace(/[。！？.!?]+$/u, ""));
    if (body && statement.includes(body)) problems.push(statementHoldsRefusal(sentence));
  }
  if (!squash(input.modelSolution).includes(squash(passage.text))) problems.push(DICTOGLOSS_SOLUTION);
  return problems;
}

/** The tool description. */
const DESCRIPTION = 'Pose one dictogloss: the learner hears a short passage twice, with no text, then writes it down from memory. It tests writing down what they heard (hear_type) for each word in payload.target. Name there every word you judge, any number, particles and grammar words included; the other words of the passage are never judged. Each judged word must appear in the passage, in any form; when it is not in its saved form, name that form in its target entry\'s appears_as, with … between split parts. payload.passage.text is the hidden spoken passage, one voice, and payload.passage.language its ISO 639-1 code. In a language written without spaces, add passage.words. Never print the passage, a sentence of it or its translation in statement or chat. Quote it exactly in payload.modelSolution, which is shown when the dictogloss concludes. It is refused while speech isn\'t set up. The learner can take notes in their thinking while it plays; notes are never judged. Each submission returns the rebuild and the listens used, or dontKnow, or textShown (the learner chose to see the text: nothing is saved), or outcome "audio_unavailable". It is not a verdict. The card lists each judged word with its result once the app has checked the rebuild: do not list the words or say which were right. Comment on one or two things worth fixing, then conclude.';

/** The submission's field descriptions. */
export const DICTOGLOSS_SUBMISSION_REBUILD = "What the learner wrote from memory.";
export const DICTOGLOSS_SUBMISSION_LISTENS = "How many listens the learner used.";
export const DICTOGLOSS_SUBMISSION_DONT_KNOW = 'The learner pressed "I don\'t know".';

const listensSchema = { type: "integer", minimum: 0, maximum: DICTOGLOSS_LISTENS, description: DICTOGLOSS_SUBMISSION_LISTENS } as const;

/** The rebuild, "I don't know", the text shown, each with the listens used, or the audio unavailable. */
const dictoglossSubmissionSchema = {
  anyOf: [
    {
      type: "object",
      properties: { status: { const: "answered" }, rebuild: { type: "string", description: DICTOGLOSS_SUBMISSION_REBUILD }, listens: listensSchema },
      required: ["status", "rebuild", "listens"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { status: { const: "answered" }, dontKnow: { const: true, description: DICTOGLOSS_SUBMISSION_DONT_KNOW }, listens: listensSchema },
      required: ["status", "dontKnow", "listens"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { status: { const: "text_shown" }, listens: listensSchema },
      required: ["status", "listens"],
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

export type DictoglossSubmission =
  | { status: "answered"; rebuild: string; listens: number }
  | { status: "answered"; dontKnow: true; listens: number }
  | { status: "text_shown"; listens: number }
  | { status: "audio_unavailable" };

/** What the backend answers when a third listen is asked for; the card shows it. */
export const DICTOGLOSS_NO_LISTEN_LEFT = "Both listens are used.";

/** A listen asked for that has not started within this time is released: nothing was heard. A card gives up on one
 * that has not started `DICTOGLOSS_LISTEN_PLAY_BY_MS` after asking, so a released listen is not played. */
export const DICTOGLOSS_LISTEN_START_MS = 30_000;
export const DICTOGLOSS_LISTEN_PLAY_BY_MS = 20_000;

/** The listens of each passage, counted where the learner cannot reset them by reloading the
 * page: in the backend's memory, per problem. An app restart starts the count again. A listen is taken when it is
 * asked for and opens no rebuild until it has started, since it can still come back. The press of "Show
 * text" is kept there too, so a reload cannot hide it. */
export function createListenCounter(now: () => number = Date.now) {
  /** Each passage's listens by their ID. */
  const listens = new Map<string, Map<number, { asked: number; started: boolean }>>();
  const shown = new Set<string>();
  let last = 0;
  /** Those that started, and those that still may. */
  const live = (problemId: string) => [...listens.get(problemId)?.values() ?? []].filter(listen => listen.started || now() - listen.asked < DICTOGLOSS_LISTEN_START_MS);
  return {
    /** Whether "Show text" was pressed on this passage. */
    textShown: (problemId: string): boolean => shown.has(problemId),
    /** Remembers the press of "Show text". */
    showText(problemId: string): void { shown.add(problemId); },
    /** The listens used so far, one still starting included. */
    used: (problemId: string): number => live(problemId).length,
    /** The listens that have played or are playing: what a rebuild needs. */
    heard: (problemId: string): number => live(problemId).filter(listen => listen.started).length,
    /** Whether a listen was asked for and may still come back unheard. */
    pending: (problemId: string): boolean => live(problemId).some(listen => !listen.started),
    /** Takes one listen and returns its ID; refused once both are used. */
    spend(problemId: string): number {
      if (live(problemId).length >= DICTOGLOSS_LISTENS) throw new Error(DICTOGLOSS_NO_LISTEN_LEFT);
      const taken = listens.get(problemId) ?? new Map<number, { asked: number; started: boolean }>();
      listens.set(problemId, taken.set(++last, { asked: now(), started: false }));
      return last;
    },
    /** A listen started playing. False for one that was given back or released: it stays out of the count. */
    start(problemId: string, listen: number): boolean {
      const taken = listens.get(problemId)?.get(listen);
      if (!taken || !live(problemId).includes(taken)) return false;
      return taken.started = true;
    },
    /** Returns a listen that never played, or broke off with an audio error. */
    giveBack(problemId: string, listen: number): void { listens.get(problemId)?.delete(listen); },
  };
}

/** The quote saved with the miss the code writes on a judged word left out of the rebuild. */
export const DICTOGLOSS_LEFT_OUT_QUOTE = "(left out of the rebuild)";

/** The submission refusals the learner sees. */
export const DICTOGLOSS_AFTER_SECOND = "Write your rebuild after the second listen.";
export const DICTOGLOSS_TEXT_SHOWN = "The text of this passage was shown, so it takes no rebuild.";
export const DICTOGLOSS_WRITE = "Write your rebuild.";

/** Whether the chat holds a submission to this problem after which its passage is on screen: "Show text", or an
 * answer, which the card sets beside the passage. */
export function textWasShown(messages: readonly unknown[], problemId: string): boolean {
  return messages.some(m => {
    const { role, customType, details } = (m ?? {}) as { role?: unknown; customType?: unknown; details?: { kind?: unknown; problemId?: unknown; typeId?: unknown; submission?: { status?: unknown } } };
    return role === "custom" && customType === "plugin-problem-submission" && details?.kind === "plugin-problem-submission" && details.problemId === problemId
      && details.typeId === DICTOGLOSS_TYPE_ID && (details.submission?.status === "text_shown" || details.submission?.status === "answered");
  });
}

/** A rebuild needs both listens and some text, "I don't know" both listens; once the text was shown (`textShown`, read from the chat)
 * the passage takes no rebuild and no "I don't know". */
export function dictoglossSubmissionProblems(submission: DictoglossSubmission, textShown = false): string[] {
  if (submission.status !== "answered") return [];
  if (textShown) return [DICTOGLOSS_TEXT_SHOWN];
  if (submission.listens < DICTOGLOSS_LISTENS) return [DICTOGLOSS_AFTER_SECOND];
  if (!("rebuild" in submission)) return [];
  return /\S/.test(submission.rebuild) ? [] : [DICTOGLOSS_WRITE];
}

/** Observations for the practice agent, never a verdict: the rebuild and the listens used, "I don't know", the text
 * shown, or the audio unavailable. */
export function processDictogloss(submission: DictoglossSubmission): JsonValue {
  if (submission.status === "audio_unavailable") return { outcome: "audio_unavailable" };
  if (submission.status === "text_shown") return { textShown: true, listens: submission.listens };
  if ("dontKnow" in submission) return { dontKnow: true, listens: submission.listens };
  return { rebuild: submission.rebuild, listens: submission.listens };
}

/** The registration without the hooks that need the plugin's state (see the repository backend). */
export const dictoglossDefinition = {
  id: DICTOGLOSS_TYPE_ID,
  label: DICTOGLOSS_LABEL,
  contractVersion: 1,
  tool: { toolName: DICTOGLOSS_TOOL, description: DESCRIPTION },
  problemSchema: dictoglossProblemSchema,
  submissionSchema: dictoglossSubmissionSchema,
};
