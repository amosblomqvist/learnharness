/** Every practice question type is described once, here, by a descriptor. The readers
 * of saved chats (first answer, retest, declared words, labels, the first-answer rule) look a problem's type up by its
 * type id and read the descriptor; none of them tests for one type id. */
import { HINGE_TAP_QUOTE, type QuestionType } from "../store/records.ts";
import type { Claim } from "../sessions/settings.ts";
import { DRILL_FORMS, DRILL_TYPE_ID, type DrillForm, type DrillPayload, type DrillSubmission } from "./drill.ts";
import { STORY_FORMS, STORY_TYPE_ID, type StoryForm, type StoryPayload, type StorySubmission } from "./story-relay.ts";
import { HINGE_TYPE_ID, isWordToken, namedSpan, type HingePayload, type HingeTargetEntry, type HingeSubmission } from "./hinge-reading.ts";
import { joinWords } from "../words/word-match.ts";
import { formKey } from "../words/normalize.ts";
import { DICTOGLOSS_LEFT_OUT_QUOTE, DICTOGLOSS_TYPE_ID, type DictoglossPayload, type DictoglossSubmission } from "./dictogloss.ts";
import { object } from "./json.ts";

/** One group of the words a submission judges, all at one form: the whole drill, one hinge question, the whole rebuild,
 * one story turn. `key` names the group inside its problem; the first answer counts per key. `target` holds the
 * group's declared entries, in the declared `target` shape. */
export type JudgedEntry = { key: string; form: DrillForm; target: unknown };

/** An observation the code writes on a submission that judges words, where the extractor gives none (a word left
 * out of a rebuild, a tapped meaning). The pipeline saves it with the submission's form and question type, only when no
 * observation on that word from that message exists. `entry` is a declared entry; a form that is not saved is saved
 * with `meaning` when it has one, and skipped when it has none. Without `claim` it is an answer: unaided unless `help`
 * says otherwise, with the modality and task of its form unless given, and its quote as the form used unless
 * `usedForm` is given (an answer row needs one). */
export type CodeObservation = {
  /** `new` when the declared entry or the tapped token is marked as a second word with saved letters. */
  entry: { id: number } | { form: string; meaning?: string; new?: boolean };
  quote: string;
  outcome?: "right" | "partial" | "wrong";
  claim?: Claim;
  help?: string;
  modality?: string;
  task?: string;
  usedForm?: string;
  /** A declared target: the observation is skipped when its word is one of these words, by the declared-word rule (a
   * hinge tap on a word a question is about). */
  unless?: unknown;
};

/** The answer the code decided when the submission was accepted, which the saved row of the judged
 * word takes whatever the extractor says: right or wrong with its help, or the dont_know claim. `quote` is the learner's
 * pick (the press marker for "I don't know"), saved as the quote and the form used when the code writes the row. */
export type CodeAnswer = { outcome: "right" | "wrong"; help: "none" | "hinted"; quote: string } | { claim: "dont_know"; quote: string };

/** One practice question type, read from saved chats. Methods are given the payload `read` accepted. */
export interface PracticeType<Payload = unknown, Submission = unknown> {
  /** The problem type id the plugin registers, as saved with each pose and submission. */
  typeId: string;
  /** The payload of a saved pose, or null when it is not one of this type's (an edited record). */
  read(payload: unknown): Payload | null;
  /** The question type saved with each answer to it. */
  questionType(payload: Payload): QuestionType;
  /** Every word the problem tests, as posed (its declared `target`). Undefined when the pose declares none. Read from
   * the saved pose as it is, whether or not `read` accepts it. */
  declared(payload: unknown): unknown;
  /** The words this submission judges, at one form; null when it answers nothing (no audio, the text was shown). Such a
   * submission is no evidence at all, its thinking included, and it is never a key's first answer. */
  judged(payload: Payload, submission: Submission): JudgedEntry | null;
  /** The learner's answer as the evidence the extractor may quote. Asked only of a submission that judges words. Null
   * when the submission is its key's first answer but no evidence ("I don't know" on several words): nothing of it
   * is quoted, its thinking included, and it carries no test, so nothing is saved from it. */
  answerText(payload: Payload, submission: Submission): string | null;
  /** "evidence": the learner's thinking is quotable, like the answer. "context": it is shown, never quoted. */
  thinking: "evidence" | "context";
  /** The learner pressed "I don't know": the first answer of its key owes a retest. */
  dontKnow(submission: Submission): boolean;
  /** Help the code sets on the submission (slow playback, a start shown, a tapped meaning): its observations are saved
   * as hinted where the extractor says none. `processing` is the result the type's processing saved with the
   * submission, when it has one. */
  codeHelp(payload: Payload, submission: Submission, processing?: unknown): boolean;
  /** The observations the code writes on this submission (asked only of one that judges words). `earlier` holds the
   * submissions to the same problem saved before it, in chat order. */
  codeObservations?(payload: Payload, submission: Submission, earlier: readonly unknown[]): CodeObservation[];
  /** The answer the code decided for the judged word (asked only of one that judges words), from the
   * processing saved with the submission. Undefined or null when the code decided none (a processing error). */
  codeAnswer?(payload: Payload, submission: Submission, processing?: unknown): CodeAnswer | null;
  /** Only the code scores the judged word: where `codeAnswer` decides none, the extractor's score is not saved either.
   * Otherwise the extractor's row stands. */
  codeGraded?: true;
  /** Whether this submission's answer is the text of a picked option, which the tutor wrote. */
  optionAnswer?(submission: Submission): boolean;
  /** Each answer that is not "I don't know" rebuilds a hidden passage. The extractor may list a judged word
   * of it as said another way (the code then writes nothing on it), and a right answer on a judged word whose form is not
   * in the answer is saved wrong, unless the answer holds it typed in a romanization (then saved as heard). */
  rebuild?: true;
}

const SLOW = 0.75;
const usedSlow = (rates: unknown) => Array.isArray(rates) && rates.includes(SLOW);
/** Whether an answer was given after slow playback, read from the speeds the card saved with it: a Listening
 * answer's or a drill submission's playbackRates, a dialogue answer's whole-dialogue and line replays. */
export function slowPlaybackUsed(answer: unknown): boolean {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return false;
  if ((answer as { slowPlaybackUsed?: unknown }).slowPlaybackUsed === true) return true;
  const { playbackRates, playback } = answer as { playbackRates?: unknown; playback?: { playbackRates?: unknown; lineReplays?: unknown } };
  if (usedSlow(playbackRates)) return true;
  if (!playback || typeof playback !== "object") return false;
  return usedSlow(playback.playbackRates) || (Array.isArray(playback.lineReplays) && playback.lineReplays.some(replay => usedSlow((replay as { playbackRates?: unknown } | null)?.playbackRates)));
}

/** Stands in for the learner's words when they pressed "I don't know" on a question, so the press can be quoted. */
export const DONT_KNOW_MARKER = '(pressed "I don\'t know")';

/** A submission that picked an option instead of typing. */
const pickedOption = (submission: unknown) => typeof object(submission)?.choice === "string";

/** "I don't know" on a question that tests one word: the word's claim, written by the code so it is never scored. */
const dontKnowClaim = (submission: unknown): CodeAnswer | null =>
  (object(submission)?.dontKnow === true ? { claim: "dont_know", quote: DONT_KNOW_MARKER } : null);


/** The drill's one key: a drill judges all its words at once. */
const DRILL_KEY = "all";

/** The drill. One judged key per drill at its form; the picked label or the typed text is the
 * answer; thinking is evidence; slow playback is the help the code sets. A submission with no audio judges nothing.
 * "I don't know" is the drill's answer and owes a retest; on one word the code writes that word's dont_know claim; on several
 * words it is no evidence, so nothing is saved. */
const drillPracticeType: PracticeType<DrillPayload, DrillSubmission> = {
  typeId: DRILL_TYPE_ID,
  read: payload => { const p = object(payload); return p && DRILL_FORMS.includes(p.form as DrillForm) ? p as unknown as DrillPayload : null; },
  // A drill that plays a dialogue is saved as a dialogue; a retest is posed as a plain drill.
  questionType: payload => (payload.dialogue !== undefined ? "dialogue" : "drill"),
  declared: payload => { const p = object(payload); return p && "target" in p ? p.target : undefined; },
  judged: (payload, submission) => (object(submission)?.status === "answered" ? { key: DRILL_KEY, form: payload.form, target: payload.target } : null),
  answerText: (payload, submission) => {
    const given = (object(submission) ?? {}) as { choice?: unknown; text?: unknown; dontKnow?: unknown };
    if (given.dontKnow === true) return Array.isArray(payload.target) && payload.target.length === 1 ? DONT_KNOW_MARKER : null;
    return typeof given.choice === "string" ? given.choice : typeof given.text === "string" ? given.text : "";
  },
  thinking: "evidence",
  dontKnow: submission => object(submission)?.dontKnow === true,
  optionAnswer: pickedOption,
  codeHelp: (_payload, submission, processed) => slowPlaybackUsed(submission) || slowPlaybackUsed(processed),
  codeAnswer: (_payload, submission) => dontKnowClaim(submission),
};

/** A story turn's one key: a turn judges its one word. */
const STORY_KEY = "turn";

/** A story turn. One judged key, its one word at the turn's form; the learner's sentence is the answer;
 * thinking is evidence, as on the drill; "Give me a start" is the help the code sets. On "I don't know" the code writes
 * the word's dont_know claim. */
const storyPracticeType: PracticeType<StoryPayload, StorySubmission> = {
  typeId: STORY_TYPE_ID,
  read: payload => { const p = object(payload); return p && STORY_FORMS.includes(p.form as StoryForm) && Array.isArray(p.target) ? p as unknown as StoryPayload : null; },
  questionType: () => "story_relay",
  declared: payload => { const p = object(payload); return p && "target" in p ? p.target : undefined; },
  judged: (payload, submission) => (object(submission)?.status === "answered" ? { key: STORY_KEY, form: payload.form, target: payload.target } : null),
  answerText: (_payload, submission) => {
    const given = (object(submission) ?? {}) as { text?: unknown; dontKnow?: unknown };
    return given.dontKnow === true ? DONT_KNOW_MARKER : typeof given.text === "string" ? given.text : "";
  },
  thinking: "evidence",
  dontKnow: submission => object(submission)?.dontKnow === true,
  // The processing saved with the submission says the start was shown when the backend saw the press.
  codeHelp: (_payload, submission, processing) => object(submission)?.startShown === true || object(processing)?.startShown === true,
  codeAnswer: (_payload, submission) => dontKnowClaim(submission),
};

/** A hinge reading. One judged key per question, its number: each answer judges that question's one word
 * at read_pick, so each question has its own first answer. The picked label is the answer; thinking is evidence, as on
 * the drill. Looking up the question's own word is the help the code sets, read from the saved processing (`lookedUp`,
 * decided by the declared-word rule when the answer was accepted); a tap on any other word costs the question nothing.
 * "I don't know" reads as the press marker, the word's dont_know claim. A submission whose question is not one of
 * the text's judges nothing. */
const hingePracticeType: PracticeType<HingePayload, HingeSubmission> = {
  typeId: HINGE_TYPE_ID,
  codeGraded: true,
  optionAnswer: pickedOption,
  read: payload => {
    const p = object(payload);
    return p && Array.isArray(p.target) && Array.isArray(p.text) && Array.isArray(p.questions) ? p as unknown as HingePayload : null;
  },
  questionType: () => "hinge_reading",
  declared: payload => { const p = object(payload); return p && "target" in p ? p.target : undefined; },
  judged: (payload, submission) => {
    const given = object(submission);
    const n = given?.question;
    if (given?.status !== "answered" || typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > payload.questions.length || payload.target[n - 1] === undefined) return null;
    return { key: String(n), form: "read_pick", target: [payload.target[n - 1]] };
  },
  answerText: (_payload, submission) => {
    const given = (object(submission) ?? {}) as { choice?: unknown; dontKnow?: unknown };
    return given.dontKnow === true ? DONT_KNOW_MARKER : typeof given.choice === "string" ? given.choice : "";
  },
  thinking: "evidence",
  dontKnow: submission => object(submission)?.dontKnow === true,
  codeHelp: (_payload, _submission, processing) => object(processing)?.lookedUp === true,
  // The check at Submit is what is saved: the pick against the committed answer and the help of a
  // looked-up word, read from the saved processing; "I don't know" is the dont_know claim. A processing that is not a
  // result for this question (an error, an edited record) decides nothing, and no one else scores the word.
  codeAnswer: (_payload, submission, processing) => {
    const result = object(processing);
    const given = object(submission);
    if (!result || !given || result.question !== given.question || typeof result.lookedUp !== "boolean") return null;
    if (result.dontKnow === true) return given.dontKnow === true ? { claim: "dont_know", quote: DONT_KNOW_MARKER } : null;
    if (typeof result.correct !== "boolean" || typeof given.choice !== "string") return null;
    return { outcome: result.correct ? "right" : "wrong", help: result.lookedUp ? "hinted" : "none", quote: given.choice };
  },
  // A tap on a word of the text saves "asked the meaning" on it once, with the submission that
  // first carries it (`tapped` lists every tap on the card so far), with the tutor's meaning for a word that isn't saved.
  // None on a word a question of this card is about: a tap on it is that question's help. That includes a
  // question's word as the text writes it in its named form (appears_as), such as بِالكِتَابِ for a saved كتاب, which the
  // declared-word rule of `unless` does not tie to the saved word.
  codeObservations: (payload, submission, earlier) => {
    const tapped = (value: unknown) => { const list = object(value)?.tapped; return Array.isArray(list) ? list.filter((w): w is string => typeof w === "string") : []; };
    const before = new Set(earlier.flatMap(tapped));
    const tokens = new Map(payload.text.flat().filter(isWordToken).map(token => [token.w, token] as const));
    const named = new Set((Array.isArray(payload.questions) ? payload.questions : []).flatMap((question, i) => {
      const sentence = typeof question?.sentence === "number" ? payload.text[question.sentence - 1] : undefined;
      const entry = object(payload.target[i]);
      const span = Array.isArray(sentence) && entry ? namedSpan(sentence, entry as HingeTargetEntry, payload.language) : null;
      return span ? [formKey(joinWords(span.map(t => sentence![t]!.w), payload.language), payload.language)] : [];
    }));
    return [...new Set(tapped(submission))].flatMap(w => {
      const token = tokens.get(w);
      if (!token || before.has(w) || named.has(formKey(w, payload.language))) return [];
      return [{ entry: { form: w, ...(token.meaning ? { meaning: token.meaning } : {}), ...(token.new === true ? { new: true } : {}) }, quote: HINGE_TAP_QUOTE, claim: "asked_meaning" as const, unless: payload.target }];
    });
  },
};

/** A dictogloss's one key: the rebuild judges every judged word at once. */
const DICTOGLOSS_KEY = "rebuild";

/** A dictogloss. One judged key, every judged word at hear_type; the rebuild is the answer; the notes
 * in the learner's thinking are context, never evidence; nothing on the card is help. The text shown or
 * no audio judges nothing. "I don't know" is the rebuild's first answer; on one word it reads as the press marker, on
 * several it is no evidence. */
const dictoglossPracticeType: PracticeType<DictoglossPayload, DictoglossSubmission> = {
  typeId: DICTOGLOSS_TYPE_ID,
  read: payload => { const p = object(payload); return p && Array.isArray(p.target) && object(p.passage) ? p as unknown as DictoglossPayload : null; },
  questionType: () => "dictogloss",
  declared: payload => { const p = object(payload); return p && "target" in p ? p.target : undefined; },
  judged: (payload, submission) => (object(submission)?.status === "answered" ? { key: DICTOGLOSS_KEY, form: "hear_type", target: payload.target } : null),
  answerText: (payload, submission) => {
    const given = (object(submission) ?? {}) as { rebuild?: unknown; dontKnow?: unknown };
    if (given.dontKnow === true) return payload.target.length === 1 ? DONT_KNOW_MARKER : null;
    return typeof given.rebuild === "string" ? given.rebuild : "";
  },
  thinking: "context",
  dontKnow: submission => object(submission)?.dontKnow === true,
  codeHelp: () => false,
  rebuild: true,
  // Every judged word is a miss the code saves where the extractor recorded nothing from the rebuild (its
  // sentence is missing) and did not list it as said another way. "I don't know" is no rebuild: nothing is left out of it.
  codeObservations: (payload, submission) => (object(submission)?.dontKnow === true ? [] : payload.target.flatMap((entry): CodeObservation[] => {
    const code = { quote: DICTOGLOSS_LEFT_OUT_QUOTE, outcome: "wrong" as const };
    if (typeof entry.id === "number") return [{ entry: { id: entry.id }, ...code }];
    if (typeof entry.form !== "string") return [];
    return [{ entry: { form: entry.form, ...(typeof entry.meaning === "string" ? { meaning: entry.meaning } : {}), ...(entry.new === true ? { new: true } : {}) }, ...code }];
  })),
};

const types = new Map<string, PracticeType>([[DRILL_TYPE_ID, drillPracticeType as PracticeType], [STORY_TYPE_ID, storyPracticeType as PracticeType],
  [HINGE_TYPE_ID, hingePracticeType as PracticeType], [DICTOGLOSS_TYPE_ID, dictoglossPracticeType as PracticeType]]);

/** The practice question type with this id, or undefined (another plugin's problem, or no id). */
export function practiceType(typeId: unknown): PracticeType | undefined {
  return typeof typeId === "string" ? types.get(typeId) : undefined;
}

/** Adds a practice question type; returns its removal. An id already in use is refused. */
export function registerPracticeType(type: PracticeType): () => void {
  if (types.has(type.typeId)) throw new Error(`A practice question type "${type.typeId}" is already registered.`);
  types.set(type.typeId, type);
  return () => { if (types.get(type.typeId) === type) types.delete(type.typeId); };
}
