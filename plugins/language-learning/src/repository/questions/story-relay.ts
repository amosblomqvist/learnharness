/** Story relay, its own practice problem type. The tutor and the learner write one short story
 * together, one sentence each, and each of the learner's sentences carries one word. One problem is one turn: it
 * carries the whole story so far, the tutor's new line, the cue the learner writes from and a hidden start. */
import { problemSnapshot } from "./practice-records.ts";
import type { Store } from "../store/store.ts";
import { PRACTICE_TARGET_DESCRIPTION, PRACTICE_TARGET_WITH_PRONUNCIATION_SCHEMA, TARGET_PRONUNCIATION_ASK } from "./practice-target.ts";
import { spacedScript, squash } from "../words/normalize.ts";
import { FORM_TESTS } from "./drill.ts";
import { formRunSpans, holdsForm, holdsWord, isWord, itemOf, namedForm, wordKeys, wordRunSpans, wordsProblem, type Entry } from "../words/word-match.ts";
import { object, text } from "./json.ts";

export const STORY_TYPE_ID = "story_relay";
export const STORY_TOOL = "story_relay";
/** The card's name. */
export const STORY_LABEL = "Story";

/** The two forms a story turn tests; the cue follows the word's next test. */
export const STORY_FORMS = ["own_sentence", "write_cued"] as const;
export type StoryForm = typeof STORY_FORMS[number];

/** `words`, optional, is the line split into its words and punctuation marks, as a new turn in a
 * script written without spaces gives it. */
export type StoryLine = { by: "tutor" | "learner"; text: string; words?: string[] };
/** A target entry: a saved item by id, or a word by its form, with a short meaning when the learner brings it. */
type StoryTargetEntry = { id?: number; form?: string; meaning?: string; pronunciation?: string; appears_as?: string };
/** `lineWords` and `startWords`, optional, are the line and the start split into their words. */
export type StoryPayload = { target: StoryTargetEntry[]; form: StoryForm; cue: string; story: StoryLine[]; line: string; start: string; lineWords?: string[]; startWords?: string[] };

/** The refusals. */
export const STORY_PRACTICE_ONLY = "Story relay is only available in language practice sessions.";
export const STORY_ONE_WORD = "A story turn tests exactly one word.";
export const storyFormRefusal = (next: string) => `form must be the word's next_test, ${next}.`;
export const storyOutRefusal = (form: string) => `A word whose next test is ${form} stays out of stories. Story relay tests own_sentence or write_cued.`;
export const STORY_CUE_IS_WORD = "For own_sentence, cue must be the word itself.";
export const STORY_CUE_NOT_WORD = "For write_cued, cue gives the meaning and must not contain the word or the form in appears_as.";
export const STORY_LINE_HAS_WORD = "line must not contain the word or the form in appears_as.";
export const STORY_START_HAS_WORD = "start must not contain the word or the form in appears_as.";
export const STORY_BROKEN = 'story must keep the last turn\'s story and line as they were, then add one line: the learner\'s sentence, your fix after a miss, or your sentence after "I don\'t know". After a turn with no answer, add nothing.';
/** The added line carries the wrong mark. */
export const storyByRefusal = (by: string, expected: string) =>
  `The line you added is marked ${by}, but it must be marked ${expected}: learner only for the learner's sentence as they wrote it, tutor for a fix or for your sentence after "I don't know".`;

/** The field descriptions. */
export const STORY_TARGET_DESCRIPTION = `REQUIRED. Exactly one entry: the word this turn's sentence must carry. ${PRACTICE_TARGET_DESCRIPTION} ${TARGET_PRONUNCIATION_ASK} Name in "appears_as" the form the word takes in payload.modelSolution when it is not its saved form.`;
/** The story's named form is the form the word takes in payload.modelSolution. */
export const STORY_APPEARS_AS_DESCRIPTION = 'The form the word takes in payload.modelSolution, when that is not its saved form ("aime" for aimer). The cue, your line and the start must not hold it.';
export const STORY_FORM_DESCRIPTION = "The word's next_test: own_sentence (the cue is the word itself) or write_cued (the cue is its meaning).";
export const STORY_CUE_DESCRIPTION = "What the learner sees above the box: the word itself for own_sentence, its meaning for write_cued, with no form of the word.";
export const STORY_STORY_DESCRIPTION = 'The story so far, oldest line first. Empty for a new story. Keep every earlier line as it was, then add the last turn\'s sentence: the learner\'s sentence as theirs; after a miss, your fix as yours; after "I don\'t know", your sentence as yours. After a turn with no answer, add nothing.';
export const STORY_BY_DESCRIPTION = "Who wrote the line: learner only for the learner's own sentence as they wrote it; tutor for every other line, your fixes included.";
export const STORY_TEXT_DESCRIPTION = "The line, in the language being learned.";
export const STORY_LINE_DESCRIPTION = "Your next sentence, in the language being learned. It must not contain the word in any form.";
export const STORY_START_DESCRIPTION = 'The first few words of a sentence that would carry the word, without the word in any form. Shown only after "Give me a start".';
/** The word lists of a turn in a script written without spaces, and their refusals.
 * A story line is named story[i], its list story[i].words. */
export const LINE_WORDS_DESCRIPTION = "For a language written without spaces: your line split into its words and punctuation marks, in order.";
export const START_WORDS_DESCRIPTION = "For a language written without spaces: the start split into its words, in order.";
export const STORY_WORDS_DESCRIPTION = "For a language written without spaces: this line split into its words and punctuation marks, in order. Keep the words an earlier turn gave.";
export const storyWordsNeeded = (field: string, words = `${field}Words`) => `${field} is written without spaces here, so give ${words}: its words and punctuation marks, in order.`;
export const storyWordsRefusal = (field: string, words = `${field}Words`) => `${words} must give ${field} in order, with nothing left out or added.`;
const wordList = (description: string) => ({ type: "array", items: { type: "string", pattern: "\\S" }, description }) as const;


/** Target has no item limits here, so a turn with another number of words gets the refusal. */
const storyProblemSchema = {
  type: "object",
  properties: {
    target: {
      ...PRACTICE_TARGET_WITH_PRONUNCIATION_SCHEMA,
      description: STORY_TARGET_DESCRIPTION,
      items: {
        ...PRACTICE_TARGET_WITH_PRONUNCIATION_SCHEMA.items,
        properties: { ...PRACTICE_TARGET_WITH_PRONUNCIATION_SCHEMA.items.properties, appears_as: { type: "string", description: STORY_APPEARS_AS_DESCRIPTION } },
      },
    },
    form: { enum: [...STORY_FORMS], description: STORY_FORM_DESCRIPTION },
    cue: text(STORY_CUE_DESCRIPTION),
    story: {
      type: "array",
      description: STORY_STORY_DESCRIPTION,
      items: {
        type: "object",
        properties: { by: { enum: ["tutor", "learner"], description: STORY_BY_DESCRIPTION }, text: text(STORY_TEXT_DESCRIPTION), words: wordList(STORY_WORDS_DESCRIPTION) },
        required: ["by", "text"],
        additionalProperties: false,
      },
    },
    line: text(STORY_LINE_DESCRIPTION),
    start: text(STORY_START_DESCRIPTION),
    lineWords: wordList(LINE_WORDS_DESCRIPTION),
    startWords: wordList(START_WORDS_DESCRIPTION),
  },
  required: ["target", "form", "cue", "story", "line", "start"],
  additionalProperties: false,
} as const;

/** What a story turn's checks need: the repository for the word, the target check every practice type shares, the
 * word's next written test (as due_items gives it), and the chat for the last story turn. */
export interface StoryContext {
  store: Store;
  language: string;
  target(target: unknown): string[];
  nextTest(itemId: number): string;
  messages: readonly unknown[];
}


/** The last story turn posed in the chat (a pose the host refused is none), with its problem id, or null. */
function lastStoryPose(messages: readonly unknown[]): { payload: StoryPayload; problemId: string | null } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = object(messages[i]);
    if (m?.role !== "toolResult" || m.isError) continue;
    const snapshot = object(problemSnapshot(messages[i] as Parameters<typeof problemSnapshot>[0]));
    if (snapshot?.typeId !== STORY_TYPE_ID) continue;
    const payload = object(object(snapshot.input)?.payload);
    if (payload && Array.isArray(payload.story) && typeof payload.line === "string")
      return { payload: payload as unknown as StoryPayload, problemId: typeof snapshot.problemId === "string" ? snapshot.problemId : null };
  }
  return null;
}

/** The payload of the last story turn posed in the chat, or null. */
export function lastStoryTurn(messages: readonly unknown[]): StoryPayload | null {
  return lastStoryPose(messages)?.payload ?? null;
}

/** The learner's first answer to a story turn, as the chat saved it: their sentence, or "I don't know";
 * null when the turn has none (it was dismissed, or is still open). */
export function storyAnswer(messages: readonly unknown[], problemId: string): { text: string } | { dontKnow: true } | null {
  for (const message of messages) {
    const m = object(message);
    if (m?.role !== "custom" || m.customType !== "plugin-problem-submission") continue;
    const envelope = object(m.details);
    if (envelope?.problemId !== problemId || envelope.typeId !== STORY_TYPE_ID) continue;
    const submission = object(envelope.submission);
    if (submission?.dontKnow === true) return { dontKnow: true };
    if (typeof submission?.text === "string") return { text: submission.text };
  }
  return null;
}

/** Locale-aware lower case (Turkish İ, German ß kept as ß); a language tag the runtime refuses falls back to plain lower case. */
const lowerCase = (value: string, language: string) => {
  try { return value.toLocaleLowerCase(language); } catch { return value.toLowerCase(); }
};

/** A line is the learner's sentence when it equals it ignoring Unicode punctuation in any
 * script (。，「」 „“ ¿¡ alike; accented letters stay letters) and the case of the sentence's first letter only (after
 * any leading punctuation or spaces): a capital inside the sentence counts ("das essen" is not "das Essen"). Spaces are
 * squashed in a script written with spaces; in one written without them every space is ignored, as the word check
 * ignores it (我 去 机场 is 我去机场). */
export const sameSentence = (a: string, b: string, language: string) => {
  const spaced = spacedScript(language);
  const key = (value: string) => {
    const bare = value.replace(/\p{P}+/gu, "").trim();
    const head = bare.match(/^\p{L}/u)?.[0] ?? "";
    const opened = lowerCase(head, language) + bare.slice(head.length);
    return spaced ? squash(opened) : opened.replace(/\s+/gu, "");
  };
  return key(a) === key(b);
};

/** An empty story starts a new one; any other story keeps the last turn's story and line unchanged.
 * After a turn with an answer it adds one line, marked learner when it is the learner's
 * sentence and tutor otherwise (their fix, or the tutor's sentence after "I don't know"); after a turn with no answer it
 * adds none. Gives the refusal, or null when the story is kept. */
function storyKept(story: readonly StoryLine[], last: { payload: StoryPayload; problemId: string | null } | null, messages: readonly unknown[], language: string): string | null {
  if (story.length === 0) return null;
  if (!last) return STORY_BROKEN;
  const kept: StoryLine[] = [...last.payload.story, { by: "tutor", text: last.payload.line }];
  const answer = last.problemId === null ? null : storyAnswer(messages, last.problemId);
  if (story.length !== kept.length + (answer ? 1 : 0)) return STORY_BROKEN;
  const same = (a: StoryLine, b: StoryLine) => a.by === b.by && squash(a.text) === squash(b.text);
  if (!kept.every((line, i) => same(line, story[i]!))) return STORY_BROKEN;
  if (!answer) return null;
  const added = story.at(-1)!;
  const expected = "text" in answer && sameSentence(added.text, answer.text, language) ? "learner" : "tutor";
  return added.by === expected ? null : storyByRefusal(added.by, expected);
}

/** The authoring problems of a story turn. The target is checked first; the next test then
 * decides whether the word may enter a story and at which form. */
export function storyProblems(payload: StoryPayload, context: StoryContext): string[] {
  const { store, language } = context;
  if (!Array.isArray(payload.target) || payload.target.length !== 1) return [STORY_ONE_WORD];
  const targetProblems = context.target(payload.target);
  if (targetProblems.length) return targetProblems;
  const entry = payload.target[0] as Entry;
  const itemId = itemOf(store, language, entry);
  // A word that isn't saved has the next test write_cued.
  const next = itemId === null ? "write_cued" : context.nextTest(itemId);
  if (!(STORY_FORMS as readonly string[]).includes(next)) return [storyOutRefusal(next)];
  if (payload.form !== next) return [storyFormRefusal(next)];
  const keys = wordKeys(store, language, entry, itemId);
  // A text gives the word away when it holds one of its keys or the form appears_as names.
  const form = namedForm(entry);
  const holds = (text: string) => holdsWord(text, keys, language) || (form !== null && holdsForm(text, form, language));
  const problems: string[] = [];
  if (payload.form === "own_sentence" ? !isWord(store, language, payload.cue, keys, itemId) : holds(payload.cue))
    problems.push(payload.form === "own_sentence" ? STORY_CUE_IS_WORD : STORY_CUE_NOT_WORD);
  // In a script written without spaces the line and the start give their words, and the word
  // is looked for there as whole words; a missing or wrong list is refused in place of that check.
  const spaced = spacedScript(language);
  const checked = (text: string, words: unknown, field: string, refusal: string) => {
    const listed = spaced ? null : wordsProblem(text, words);
    if (listed === "missing") problems.push(storyWordsNeeded(field));
    else if (listed === "mismatch") problems.push(storyWordsRefusal(field));
    else if (spaced ? holds(text) : wordRunSpans(text, words as string[], keys, language).length > 0 || (form !== null && formRunSpans(text, words as string[], form, language).length > 0))
      problems.push(refusal);
  };
  checked(payload.line, payload.lineWords, "line", STORY_LINE_HAS_WORD);
  checked(payload.start, payload.startWords, "start", STORY_START_HAS_WORD);
  const last = lastStoryPose(context.messages);
  const broken = storyKept(payload.story, last, context.messages, language);
  if (broken) problems.push(broken);
  // The lines this turn adds to the last turn's story (its line and the line for its answer) give their words too.
  else if (!spaced && last && payload.story.length) payload.story.forEach((line, i) => {
    if (i < last.payload.story.length) return;
    const listed = wordsProblem(line.text, line.words);
    if (listed === "missing") problems.push(storyWordsNeeded(`story[${i}]`, `story[${i}].words`));
    else if (listed === "mismatch") problems.push(storyWordsRefusal(`story[${i}]`, `story[${i}].words`));
  });
  return problems;
}

/** The tool description. */
const DESCRIPTION = 'Pose one turn of a story relay: you and the learner write one short story together, one sentence each, and the learner\'s sentence must carry one word. Put that word in payload.target. payload.form is the word\'s next_test: own_sentence or write_cued. payload.cue is what the learner sees above the box: for own_sentence, the word itself; for write_cued, its meaning. The cue, payload.line and payload.start hold no form of the word. Name in appears_as the form the word takes in payload.modelSolution when it is not its saved form. payload.story is the whole story so far, oldest line first, each line with who wrote it: the learner\'s own sentences as learner, every other line as tutor, your fixes included; it is empty for a new story. payload.line is your next sentence, which the learner continues. payload.start is the first few words of a sentence that would carry the word, without the word; the learner sees them only after pressing "Give me a start", and the turn is then helped. Commit payload.modelSolution: a sentence that carries the word and follows the story. Each submission returns startShown, or dontKnow when the learner pressed "I don\'t know", not a verdict. The card shows the learner whether the word was right once the app has checked it: do not say it. Conclude each turn after the learner\'s sentence, with the fix after a miss; the next turn is a new call.';

/** The submission's field descriptions. */
export const STORY_SUBMISSION_TEXT = "The learner's sentence.";
export const STORY_SUBMISSION_START = 'Whether the learner pressed "Give me a start".';
export const STORY_SUBMISSION_DONT_KNOW = 'The learner pressed "I don\'t know".';

/** The learner's sentence, or "I don't know", each saying whether the start was shown. A blank sentence is refused by
 * storySubmissionProblems with the wording's message. */
const storySubmissionSchema = {
  anyOf: [
    {
      type: "object",
      properties: { status: { const: "answered" }, text: { type: "string", description: STORY_SUBMISSION_TEXT }, startShown: { type: "boolean", description: STORY_SUBMISSION_START } },
      required: ["status", "text", "startShown"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { status: { const: "answered" }, dontKnow: { const: true, description: STORY_SUBMISSION_DONT_KNOW }, startShown: { type: "boolean", description: STORY_SUBMISSION_START } },
      required: ["status", "dontKnow", "startShown"],
      additionalProperties: false,
    },
  ],
} as const;

export type StorySubmission =
  | { status: "answered"; text: string; startShown: boolean }
  | { status: "answered"; dontKnow: true; startShown: boolean };

/** The submission refusal the learner sees. */
export const STORY_WRITE_SENTENCE = "Write your sentence.";

export function storySubmissionProblems(submission: StorySubmission): string[] {
  return "text" in submission && !/\S/.test(submission.text) ? [STORY_WRITE_SENTENCE] : [];
}

/** Observations for the practice agent, never a verdict: the form's modality and task, whether the start was
 * shown, and "I don't know". The start was shown when the submission says so or the backend saw the press
 * (`startGiven`), which a page reload cannot lose. */
export function processStory(payload: StoryPayload, submission: StorySubmission, startGiven = false) {
  const { modality, task } = FORM_TESTS[payload.form];
  return { form: payload.form, modality, task, startShown: submission.startShown || startGiven, ...("dontKnow" in submission ? { dontKnow: true } : {}) };
}

/** The registration without the hooks that need the plugin's state (see the repository backend). */
export const storyDefinition = {
  id: STORY_TYPE_ID,
  label: STORY_LABEL,
  contractVersion: 1,
  tool: { toolName: STORY_TOOL, description: DESCRIPTION },
  problemSchema: storyProblemSchema,
  submissionSchema: storySubmissionSchema,
};
