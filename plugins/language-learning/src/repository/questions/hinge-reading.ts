/** Hinge reading, its own practice problem type. One card with a short text that stays on screen
 * and three to five questions below it, each about a different word whose answer turns on that word. The learner
 * answers one question per submission. */
import type { AskedQuestion, Store } from "../store/store.ts";
import { APPEARS_AS_ASK, PRACTICE_TARGET_DESCRIPTION, PRACTICE_TARGET_WITH_FORM_SCHEMA } from "./practice-target.ts";
import { GAP, formKey, markFold, spacedScript } from "../words/normalize.ts";
import { WRITTEN, abilityStates } from "../ladder/abilities.ts";
import { LANGUAGE_TAG_PATTERN } from "../../speech/engine/limits.ts";
import { fitIds, fitsOf } from "../words/word-identity.ts";
import { MAX_RUN, firstWordRun, holdsWord, isWordText, itemOf, joinWords, namedForm, wordKeys } from "../words/word-match.ts";
import { text } from "./json.ts";
import { hingeOptionSeed, optionLetterDescription, optionResult } from "../../option-order.ts";

export const HINGE_TYPE_ID = "hinge_reading";
export const HINGE_TOOL = "hinge_reading";
/** The card's name. */
export const HINGE_LABEL = "Read and answer";
/** Three to five questions per text. */
const HINGE_MIN_QUESTIONS = 3;
const HINGE_MAX_QUESTIONS = 5;

/** One word of the text as written, or one punctuation mark, with the word's pronunciation and its meaning here. */
export type HingeToken = { w: string; pronunciation?: string; meaning?: string; new?: boolean };
type HingeOption = { label: string; stands_for?: string };
type HingeQuestion = { sentence: number; question: string; options: HingeOption[]; correctAnswer: string };
/** A target entry: a saved item by id, or a word by its form, with a short meaning when the learner brings it. */
export type HingeTargetEntry = { id?: number; form?: string; meaning?: string; appears_as?: string };
export type HingePayload = { target: HingeTargetEntry[]; language: string; text: HingeToken[][]; questions: HingeQuestion[] };

/** The refusals. */
export const HINGE_PRACTICE_ONLY = "Hinge reading is only available in language practice sessions.";
export const HINGE_COUNT = "A hinge reading has 3 to 5 questions.";
export const HINGE_TARGET_ORDER = "payload.target needs one entry per question, in question order.";
export const hingeReliableRefusal = (n: number, word: string) => `Question ${n}: ${word}'s read_pick is already reliable, so it gets no hinge question.`;
export const hingeOnceRefusal = (n: number, word: string, s: number, k: number) => `Question ${n}: ${word} must appear exactly once in the text, in sentence ${s}. It appears ${k} times.`;
export const hingeNotInSentenceRefusal = (n: number, word: string, s: number) => `Question ${n}: ${word} is not in sentence ${s}. If it stands there in another form, name that form in appears_as.`;
/** A named form that is not in the question's sentence. */
export const hingeAsNotInSentenceRefusal = (n: number, word: string, form: string, s: number) => `Question ${n}: ${word} appears as "${form}", but "${form}" is not in sentence ${s}.`;
export const hingeNoSentenceRefusal = (n: number, s: number) => `Question ${n}: sentence ${s} does not exist.`;
export const hingeStandsForRefusal = (n: number, label: string, word: string) => `Question ${n}: option "${label}" stands for ${word}, which is in the text. Take it out of the text, or change the option.`;
export const hingeRepeatRefusal = (n: number, label: string, phrase: string) => `Question ${n}: option "${label}" repeats "${phrase}" from the text.`;
export const hingeSameLabelRefusal = (n: number, i: number, label: string) => `Question ${n}: options[${i}] has the same label "${label}" as an earlier option; options must be distinct.`;
export const hingeNoAnswerRefusal = (n: number, answer: string) => `Question ${n}: correctAnswer "${answer}" does not match any option label.`;
export const hingeMeaningRefusal = (w: string, s: number) => `"${w}" in sentence ${s} needs a meaning, so the learner can tap it.`;
/** A token that is not one word or only punctuation. */
export const hingeManyWordsRefusal = (s: number, w: string) => `Sentence ${s}: "${w}" holds more than one word. Give each word its own token.`;
export const hingeMixedRefusal = (s: number, w: string) => `Sentence ${s}: "${w}" mixes a word and punctuation. Give the punctuation its own token.`;
export const hingeNeitherRefusal = (s: number, w: string) => `Sentence ${s}: "${w}" is neither a word nor a punctuation mark.`;
/** "new" on a token whose letters no saved word has. */
export const hingeNotSavedNewRefusal = (s: number, w: string) => `Sentence ${s}: no saved item has the letters of "${w}". Leave "new" out.`;

/** The field descriptions. */
export const HINGE_TARGET_DESCRIPTION = `REQUIRED. One entry per question, in question order: the word the question turns on. ${PRACTICE_TARGET_DESCRIPTION} ${APPEARS_AS_ASK}`;
export const HINGE_LANGUAGE_DESCRIPTION = "ISO 639-1 code of the text, such as zh or de.";
export const HINGE_TEXT_DESCRIPTION = "The text, sentence by sentence. Each sentence is a list of its words and punctuation marks, in order.";
export const HINGE_W_DESCRIPTION = "One word as written in the text, or one punctuation mark.";
export const HINGE_PRONUNCIATION_DESCRIPTION = "How the word is said, in the notation the section on the language names. Leave it out for punctuation.";
export const HINGE_MEANING_DESCRIPTION = "Its meaning in this sentence, short. Leave it out for punctuation.";
/** A token's "new". */
export const HINGE_NEW_DESCRIPTION = "true when this word has the letters of a saved item but an unrelated meaning here.";
export const HINGE_QUESTIONS_DESCRIPTION = "Three to five questions, in the order of payload.target.";
export const HINGE_SENTENCE_DESCRIPTION = "The number of the sentence the question's word is in, from 1.";
export const HINGE_QUESTION_DESCRIPTION = "The question, in the language you explain in.";
export const HINGE_OPTIONS_DESCRIPTION = "The options (2 or more), each a distinct label.";
export const HINGE_LABEL_DESCRIPTION = "Learner-visible option text.";
export const HINGE_STANDS_FOR_DESCRIPTION = "The word of the language being learned that a reader who picks this option has read in place of the question's word. Leave it out when there is none.";
export const HINGE_CORRECT_DESCRIPTION = "The label of the one correct option.";


/** The number of questions and the target's order are checked in code, with the wording's messages. */
const hingeProblemSchema = {
  type: "object",
  properties: {
    target: { ...PRACTICE_TARGET_WITH_FORM_SCHEMA, description: HINGE_TARGET_DESCRIPTION },
    language: { type: "string", pattern: LANGUAGE_TAG_PATTERN, description: HINGE_LANGUAGE_DESCRIPTION },
    text: {
      type: "array",
      minItems: 1,
      description: HINGE_TEXT_DESCRIPTION,
      items: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          properties: { w: text(HINGE_W_DESCRIPTION), pronunciation: { type: "string", description: HINGE_PRONUNCIATION_DESCRIPTION }, meaning: { type: "string", description: HINGE_MEANING_DESCRIPTION }, new: { type: "boolean", description: HINGE_NEW_DESCRIPTION } },
          required: ["w"],
          additionalProperties: false,
        },
      },
    },
    questions: {
      type: "array",
      description: HINGE_QUESTIONS_DESCRIPTION,
      items: {
        type: "object",
        properties: {
          sentence: { type: "integer", description: HINGE_SENTENCE_DESCRIPTION },
          question: text(HINGE_QUESTION_DESCRIPTION),
          options: {
            type: "array",
            minItems: 2,
            description: HINGE_OPTIONS_DESCRIPTION,
            items: {
              type: "object",
              properties: { label: text(HINGE_LABEL_DESCRIPTION), stands_for: { type: "string", description: HINGE_STANDS_FOR_DESCRIPTION } },
              required: ["label"],
              additionalProperties: false,
            },
          },
          correctAnswer: text(HINGE_CORRECT_DESCRIPTION),
        },
        required: ["sentence", "question", "options", "correctAnswer"],
        additionalProperties: false,
      },
    },
  },
  required: ["target", "language", "text", "questions"],
  additionalProperties: false,
} as const;

/** What a hinge reading's checks need: the repository for the words and their abilities, and the target check every
 * practice type shares. */
export interface HingeContext {
  store: Store;
  language: string;
  target(target: unknown): string[];
}

/** A word token: it holds a letter or a digit. Anything else is punctuation, which needs no meaning and breaks a phrase. */
export const isWordToken = (token: HingeToken): boolean => isWordText(token.w);

/** A word token holds letters, marks and digits, with an apostrophe or a hyphen only between
 * them ("l'eau", "Levanto-me"); invisible format characters (a joiner) may stand anywhere in it. A punctuation token
 * holds only punctuation and symbols. */
const ONE_WORD = /^[\p{Cf}]*[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}\p{Cf}]|['’\-‐‑](?=[\p{L}\p{M}\p{N}]))*$/u;
const PUNCTUATION = /^[\p{P}\p{S}]+$/u;

/** The refusal for a token that is neither one word nor only punctuation, or null. */
function tokenProblem(w: string, s: number): string | null {
  if (!isWordText(w)) return PUNCTUATION.test(w) ? null : hingeNeitherRefusal(s, w);
  if (ONE_WORD.test(w.trim())) return null;
  return /\s/u.test(w.trim()) && w.trim().split(/\s+/u).every(part => ONE_WORD.test(part)) ? hingeManyWordsRefusal(s, w) : hingeMixedRefusal(s, w);
}

/** A word by the declared-word rule, ready to be found in the text: its keys compared by markFold (the declared form, the
 * item's key, its known spellings) and its saved item, which a run also stands for when it ties to that item.
 * A run written as the entry's named form (appears_as) is the word too, and a named form split with
 * "…" is kept apart in `splitForms`, as its parts compared by markFold. */
interface WordMatcher { matches(written: string): boolean; gapKeys: string[]; splitForms: string[][] }

/** A named form's parts, each as its key compared by markFold. */
const namedParts = (form: string, language: string) => formKey(form, language).split(GAP).map(part => markFold(part.trim())).filter(Boolean);

/** A question already asked in a chat: its form stands for the words it recorded (itemOf). */
type Posed = { chatId: string; question: AskedQuestion };

export function wordMatcher(store: Store, language: string, entry: { id?: number; form?: string; appears_as?: string }, posed?: Posed): WordMatcher {
  const itemId = itemOf(store, language, entry, posed?.chatId, posed?.question);
  const keys = wordKeys(store, language, entry, itemId);
  const plain = new Set(keys.filter(key => !key.includes(GAP)).map(markFold));
  const form = namedForm(entry);
  const named = form === null ? [] : namedParts(form, language);
  if (named.length === 1) plain.add(named[0]!);
  // A text fits when its letters fit any of the saved words, the word named included.
  const resolved = new Map<string, number[]>();
  return {
    matches(written) {
      const key = formKey(written, language);
      if (!key) return false;
      if (plain.has(markFold(key))) return true;
      if (itemId === null) return false;
      if (!resolved.has(key)) resolved.set(key, fitIds(store, language, written));
      return resolved.get(key)!.includes(itemId);
    },
    gapKeys: keys.filter(key => key.includes(GAP)),
    splitForms: named.length > 1 ? [named] : [],
  };
}

/** The tokens of a split named form in a sentence: for each part, in either order, the first
 * run of up to MAX_RUN word tokens written as it that no earlier part took; null when a part is not there. */
function splitRuns(sentence: readonly HingeToken[], parts: readonly string[], language: string): number[] | null {
  const taken: number[] = [];
  for (const part of parts) {
    let from = 0, run: number[] | null;
    for (;;) {
      run = firstRun(sentence, from, written => markFold(formKey(written, language)) === part, language);
      if (!run || !run.some(t => taken.includes(t))) break;
      from = run[0]! + 1;
    }
    if (!run) return null;
    taken.push(...run);
  }
  return taken.sort((a, b) => a - b);
}

/** How many times a word appears in each sentence: as a run of up to MAX_RUN word tokens, each token counted once; a
 * paired phrase ("一…就") once per sentence that holds its fixed parts in order. */
export function appearances(text: readonly HingeToken[][], matcher: WordMatcher, language: string): number[] {
  return text.map(sentence => {
    let count = 0;
    for (let i = 0; i < sentence.length; i++) {
      for (let length = 1; length <= MAX_RUN && i + length <= sentence.length; length++) {
        const run = sentence.slice(i, i + length);
        if (!run.every(isWordToken)) break;
        if (matcher.matches(joinWords(run.map(token => token.w), language))) { count++; i += length - 1; break; }
      }
    }
    const paired = matcher.gapKeys.length > 0 && holdsWord(joinWords(sentence.map(token => token.w), language), matcher.gapKeys, language);
    // A split named form counts once per sentence, with a paired key as one appearance.
    if (paired || matcher.splitForms.some(parts => splitRuns(sentence, parts, language) !== null)) count++;
    return count;
  });
}

/** The first run of up to MAX_RUN word tokens of a sentence, from token `from` on, that `matches`: its token indices, or
 * null when none (the shared run logic of repository/words/word-match.ts). */
function firstRun(sentence: readonly HingeToken[], from: number, matches: (written: string) => boolean, language: string): number[] | null {
  return firstWordRun(sentence.map(token => token.w), from, matches, language);
}

/** The tokens of an entry's named form (appears_as) in a sentence, as hingeSpans places it: a run for an
 * unbroken form, each part's run for a split one. Null when the entry names no form or the form is not there. It needs
 * no store, so a saved chat's taps can be read against it. */
export function namedSpan(sentence: readonly HingeToken[], entry: HingeTargetEntry, language: string): number[] | null {
  const form = namedForm(entry);
  if (form === null) return null;
  const parts = namedParts(form, language);
  return parts.length === 1 ? firstRun(sentence, 0, written => markFold(formKey(written, language)) === parts[0], language) : parts.length ? splitRuns(sentence, parts, language) : null;
}

/** Where each question's word sits in the text, in question order: its sentence (from 1, as the question
 * names it) and the indices of the word's tokens there, by the matching `appearances` counts with: a run of up to
 * MAX_RUN word tokens (羊肉 + 面 for 羊肉面), or a paired phrase's fixed parts in order. No tokens when the word is not
 * in its sentence. When the saved item a question names is gone, its word is the one `savedWord` gives for the question
 * (the word its saved answer's processing names), found as a run of tokens written as it. */
export function hingeSpans(payload: HingePayload, store: Store, language: string, savedWord: (question: number) => string | undefined = () => undefined, posed?: Posed): { sentence: number; tokens: number[] }[] {
  return payload.questions.map((question, index) => {
    const sentence = payload.text[question.sentence - 1];
    const entry = payload.target[index];
    if (!sentence || !entry) return { sentence: question.sentence, tokens: [] };
    // The named form first, as it stands.
    const tokens = namedSpan(sentence, entry, language);
    if (tokens) return { sentence: question.sentence, tokens };
    const word = entry.id !== undefined && !store.item(entry.id) ? savedWord(index + 1) : undefined;
    if (word !== undefined) {
      const key = markFold(formKey(word, language));
      return { sentence: question.sentence, tokens: (key && firstRun(sentence, 0, written => markFold(formKey(written, language)) === key, language)) || [] };
    }
    const matcher = wordMatcher(store, language, entry, posed);
    const single = firstRun(sentence, 0, written => matcher.matches(written), language);
    if (single) return { sentence: question.sentence, tokens: single };
    for (const key of matcher.gapKeys) {
      const tokens: number[] = [];
      let from = 0;
      for (const part of key.split(GAP).map(p => markFold(p.trim())).filter(Boolean)) {
        const run = firstRun(sentence, from, written => markFold(formKey(written, language)) === part, language);
        if (!run) { tokens.length = 0; break; }
        tokens.push(...run);
        from = run.at(-1)! + 1;
      }
      if (tokens.length) return { sentence: question.sentence, tokens };
    }
    return { sentence: question.sentence, tokens: [] };
  });
}

/** The first phrase of the text, two or more word tokens in a row as written, that an option repeats, ignoring
 * case; the longest run from where it starts. In a script written with spaces only whole words count. Null when none. */
function repeatedPhrase(label: string, text: readonly HingeToken[][], language: string): string | null {
  const spaced = spacedScript(language);
  const fold = (value: string) => {
    const lower = value.normalize("NFKC").toLocaleLowerCase(language);
    return spaced ? ` ${lower.replace(/[^\p{L}\p{M}\p{N}'…]+/gu, " ").trim()} ` : lower.replace(/\s+/gu, "");
  };
  const haystack = fold(label);
  const holds = (run: readonly HingeToken[]) => {
    const phrase = fold(joinWords(run.map(token => token.w), language));
    return haystack.includes(spaced ? phrase : phrase.trim());
  };
  for (const sentence of text) {
    for (let i = 0; i + 1 < sentence.length; i++) {
      let end = i + 2;
      if (!sentence.slice(i, end).every(isWordToken) || !holds(sentence.slice(i, end))) continue;
      while (end < sentence.length && isWordToken(sentence[end]!) && holds(sentence.slice(i, end + 1))) end++;
      return joinWords(sentence.slice(i, end).map(token => token.w), language);
    }
  }
  return null;
}

/** Whether a saved word's read_pick is reliable. */
export function readPickReliable(store: Store, itemId: number): boolean {
  return abilityStates(WRITTEN, store.datedAttempts(itemId), { reliableSince: store.reliableSince(), twoTypesSince: store.twoTypesSince() }).find(a => a.form === "read_pick")?.state === "reliable";
}

/** The words a hinge text brings: its word tokens marked "new" with a meaning, saved like a target
 * entry marked "new" when the turn that posed the text settles. Tolerates bad shapes. */
export function broughtTokens(payload: unknown): { form: string; meaning: string; new: true }[] {
  const text = (payload as { text?: unknown } | null)?.text;
  if (!Array.isArray(text)) return [];
  return text.flatMap(line => (Array.isArray(line) ? line : [])).flatMap((token: unknown) => {
    const { w, meaning, new: isNew } = (token && typeof token === "object" ? token : {}) as { w?: unknown; meaning?: unknown; new?: unknown };
    return isNew === true && typeof w === "string" && isWordText(w) && typeof meaning === "string" && hasText(meaning) ? [{ form: w.trim(), meaning: meaning.trim(), new: true as const }] : [];
  });
}

/** The word of a target entry as the messages name it: a saved item's form, or the declared form. */
export function entryWord(store: Store, entry: { id?: number; form?: string }): string {
  return entry.id !== undefined ? store.item(entry.id)?.form ?? String(entry.id) : entry.form ?? "";
}

const hasText = (value: unknown) => typeof value === "string" && /[\p{L}\p{N}]/u.test(value);

/** The number of questions, the target in question order and its shared checks first; then
 * every word token's meaning and, per question, eligibility, the word once in its sentence, the wrong options' words
 * kept out of the text, no option repeating a phrase of the text, distinct options and the correct answer. */
export function hingeProblems(payload: HingePayload, context: HingeContext): string[] {
  const { store, language } = context;
  const questions = Array.isArray(payload.questions) ? payload.questions : [];
  if (questions.length < HINGE_MIN_QUESTIONS || questions.length > HINGE_MAX_QUESTIONS) return [HINGE_COUNT];
  if (!Array.isArray(payload.target) || payload.target.length !== questions.length) return [HINGE_TARGET_ORDER];
  const targetProblems = context.target(payload.target);
  if (targetProblems.length) return targetProblems;
  const problems: string[] = [];
  // Where each question's word stands, so a wrong option's word is not looked for inside it.
  const spans = hingeSpans(payload, store, language);
  payload.text.forEach((sentence, s) => {
    for (const token of sentence) {
      const shape = tokenProblem(token.w, s + 1);
      if (shape) problems.push(shape);
      else if (isWordToken(token) && !hasText(token.meaning)) problems.push(hingeMeaningRefusal(token.w, s + 1));
      // A token marked "new" stands beside a saved word with its letters.
      else if (token.new === true && isWordToken(token) && fitsOf(store, language, token.w).length === 0) problems.push(hingeNotSavedNewRefusal(s + 1, token.w));
    }
  });
  questions.forEach((question, index) => {
    const n = index + 1;
    const entry = payload.target[index]!;
    const word = entryWord(store, entry);
    const itemId = itemOf(store, language, entry);
    if (itemId !== null && readPickReliable(store, itemId)) problems.push(hingeReliableRefusal(n, word));
    const counts = appearances(payload.text, wordMatcher(store, language, entry), language);
    const total = counts.reduce((sum, k) => sum + k, 0);
    if (question.sentence < 1 || question.sentence > payload.text.length) problems.push(hingeNoSentenceRefusal(n, question.sentence));
    else if (total > 1) problems.push(hingeOnceRefusal(n, word, question.sentence, total));
    else if (counts[question.sentence - 1] !== 1) {
      const form = namedForm(entry);
      problems.push(form !== null ? hingeAsNotInSentenceRefusal(n, word, form, question.sentence) : hingeNotInSentenceRefusal(n, word, question.sentence));
    }
    const own = spans[index]!;
    const others = payload.text.map((line, s) => (s === own.sentence - 1 ? line.map((token, t) => (own.tokens.includes(t) ? { w: "·" } : token)) : line));
    const labels: string[] = [];
    question.options.forEach((option, i) => {
      const label = option.label.trim();
      if (labels.includes(label)) problems.push(hingeSameLabelRefusal(n, i, label));
      else labels.push(label);
      const wrong = label !== question.correctAnswer.trim();
      if (wrong && option.stands_for !== undefined && hasText(option.stands_for)) {
        const standsFor = option.stands_for.trim();
        if (appearances(others, wordMatcher(store, language, { form: standsFor }), language).some(k => k > 0)) problems.push(hingeStandsForRefusal(n, option.label, standsFor));
      }
      const phrase = repeatedPhrase(option.label, payload.text, language);
      if (phrase !== null) problems.push(hingeRepeatRefusal(n, option.label, phrase));
    });
    if (!labels.includes(question.correctAnswer.trim())) problems.push(hingeNoAnswerRefusal(n, question.correctAnswer));
  });
  return problems;
}

/** The tool description. */
const DESCRIPTION = "Pose one hinge reading: a short text that stays on screen, with three to five questions below it. Each question is about a different word, and its answer turns on that word: a reader who misreads it picks a wrong option. Put the question words in payload.target, one per question, in question order. Only a word whose read_pick is not reliable can have a question. payload.text is the text, sentence by sentence, each a list of its words with their pronunciation and their meaning, so the learner can tap a word to see its meaning. Mark a word with \"new\": true when lookup_items finds its letters only with an unrelated meaning. Each question names the sentence its word is in, its options and the correctAnswer label. When a wrong option stands for a word of the language being learned, name it in stands_for; that word must not be in the text. The question's word appears exactly once in the text, in its sentence, in any form; when it is not in its saved form, name that form in its target entry's appears_as, with … between split parts. No option repeats two or more words of the text in a row. Commit payload.modelSolution: each question's answer and the word it turns on. The learner answers one question per submission. Each submission returns the question's number, its word, correct, and lookedUp (whether the learner tapped that word first), or dontKnow. The card shows the learner at once whether the answer was right, the right answer, and the word lit in the text. Reply after each answer with one or two sentences on why its word decides it, without saying whether it was right, and conclude after the last question.";

/** The submission's field descriptions. */
export const HINGE_SUBMISSION_QUESTION = "The number of the question answered, from 1.";
export const HINGE_SUBMISSION_CHOICE = "The label of the picked option.";
export const HINGE_SUBMISSION_TAPPED = "Every word the learner tapped for its meaning on this card so far.";
export const HINGE_SUBMISSION_DONT_KNOW = 'The learner pressed "I don\'t know".';

const tappedSchema = { type: "array", items: { type: "string" }, description: HINGE_SUBMISSION_TAPPED } as const;

/** One question's pick, or "I don't know" on it, each with every word tapped on the card so far. */
const hingeSubmissionSchema = {
  anyOf: [
    {
      type: "object",
      properties: { status: { const: "answered" }, question: { type: "integer", description: HINGE_SUBMISSION_QUESTION }, choice: { type: "string", description: HINGE_SUBMISSION_CHOICE }, tapped: tappedSchema },
      required: ["status", "question", "choice", "tapped"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { status: { const: "answered" }, question: { type: "integer", description: HINGE_SUBMISSION_QUESTION }, dontKnow: { const: true, description: HINGE_SUBMISSION_DONT_KNOW }, tapped: tappedSchema },
      required: ["status", "question", "dontKnow", "tapped"],
      additionalProperties: false,
    },
  ],
} as const;

export type HingeSubmission =
  | { status: "answered"; question: number; choice: string; tapped: string[] }
  | { status: "answered"; question: number; dontKnow: true; tapped: string[] };

/** The submission refusals the learner sees. */
export const HINGE_ANSWERED = "That question is already answered.";
export const HINGE_NOT_QUESTION = "That question is not part of this text.";
export const HINGE_NOT_OPTION = "That option is not part of this question.";

/** The posed question a submission answers, or undefined when its number is not one of the text's. */
const questionOf = (payload: HingePayload, n: unknown): HingeQuestion | undefined =>
  typeof n === "number" && Number.isInteger(n) && n >= 1 ? payload.questions?.[n - 1] : undefined;

/** The question must be one of the text's, and a pick one of its options. */
export function hingeSubmissionProblems(payload: HingePayload, submission: HingeSubmission): string[] {
  const question = questionOf(payload, submission.question);
  if (!question) return [HINGE_NOT_QUESTION];
  if ("choice" in submission && !question.options.some(option => option.label.trim() === submission.choice.trim())) return [HINGE_NOT_OPTION];
  return [];
}

/** Observations for the practice agent, never a verdict: the question's number and word, whether the pick is the
 * committed answer (or "I don't know"), and whether the learner looked that word up: by the declared-word rule, or
 * as the text writes it where `hingeSpans` places it, which the card sends for a tap on any part of it. The same letters
 * standing outside that place are another word. */
export function processHinge(payload: HingePayload, submission: HingeSubmission, context: { store: Store; language: string; posed?: Posed; problemId?: string }) {
  const n = submission.question;
  const entry = payload.target[n - 1] ?? {};
  const matcher = wordMatcher(context.store, context.language, entry, context.posed);
  const span = Array.isArray(payload.questions) && Array.isArray(payload.text) && payload.target?.[n - 1] ? hingeSpans(payload, context.store, context.language, undefined, context.posed)[n - 1] : undefined;
  const written = span?.tokens.length ? formKey(joinWords(span.tokens.map(t => payload.text[span.sentence - 1]?.[t]?.w ?? ""), context.language), context.language) : "";
  // A word the declared-word rule ties to the question's word counts only when no token outside the word's
  // span is written so, as the card counts a tap only inside the span.
  const elsewhere = (w: string) => payload.text.some((line, s) => Array.isArray(line) && line.some((token, t) => token?.w === w && !(span && s === span.sentence - 1 && span.tokens.includes(t))));
  const lookedUp = (submission.tapped ?? []).some(w => (written !== "" && formKey(w, context.language) === written) || (matcher.matches(w) && !elsewhere(w)));
  const question = questionOf(payload, n);
  const display = optionResult(question?.options ?? [], context.problemId === undefined ? undefined : hingeOptionSeed(context.problemId, n), option => option.label.trim(), "choice" in submission ? submission.choice.trim() : undefined);
  const base = { question: n, word: entryWord(context.store, entry) };
  if ("dontKnow" in submission) return { ...base, dontKnow: true, lookedUp, ...display };
  return { ...base, correct: submission.choice.trim() === question?.correctAnswer.trim(), lookedUp, ...display };
}

/** The registration without the hooks that need the plugin's state (see the repository backend). */
export const hingeDefinition = {
  id: HINGE_TYPE_ID,
  label: HINGE_LABEL,
  contractVersion: 1,
  tool: { toolName: HINGE_TOOL, description: `${DESCRIPTION} ${optionLetterDescription("processing.result", "payload.questions[processing.result.question - 1].options")}` },
  problemSchema: hingeProblemSchema,
  submissionSchema: hingeSubmissionSchema,
};
