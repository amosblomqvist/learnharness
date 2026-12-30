/** The saved result of each answer to one practice problem, for its cards. An answer is one
 * submission that judges words. Read-only: it reads the chat and the saved rows, and saves nothing. */
import type { ObservationRow, Store } from "../store/store.ts";
import { declaredIds } from "../extraction/pipeline.ts";
import { posedProblems, type LhMessage } from "../extraction/transcript.ts";
import { formRunSpans, formSpans, itemOf, namedForm, wordKeys, wordRunSpans, wordSpans, type TextSpan } from "../words/word-match.ts";
import { DICTOGLOSS_TYPE_ID, passageWords } from "../questions/dictogloss.ts";
import { formKey } from "../words/normalize.ts";
import { owes, resultOf, type Result } from "./results.ts";

/** An answer's state: not read by the background check yet (it reads a question's answers once the question is
 * closed or dismissed), read, or never to be read (a batch skipped after three failures). */
type AnswerState = "checking" | "checked" | "not_checked";
/** One judged word's result, or the state its answer is in when it has none. */
export type WordOutcome = Result | "checking" | "not_checked";
type AnswerWord = {
  form: string;
  /** The repository's meaning for a saved word, the target entry's for a word the learner brought ("" when neither). */
  meaning: string;
  /** The entry's own pronunciation, else the repository's first saved one; left out when there is none. */
  pronunciation?: string;
  /** The saved item: the row's, else the one the entry names by the declared-word rule. Left out for a word not saved. */
  itemId?: number;
  result: WordOutcome;
  /** The word comes back later. */
  owes: boolean;
};
export type AnswerResult = {
  /** The tutor's conclusion that counts this answer among those the app accepted, by where it stands in the chat; left out
   * when the question is open, or was closed without this answer. */
  concludedBy?: unknown;
  submission: unknown; state: AnswerState; words: AnswerWord[];
  /** For a dictogloss answer only: per judged word (in the order of `words`), where it stands in the
   * passage, read or not. */
  passageSpans?: TextSpan[][];
  /** The same, for a rebuild: where a judged word with a right or missed row stands in the rebuild, by the form the
   * learner wrote; none for a word left out, said another way, or not checked yet. */
  rebuildSpans?: TextSpan[][];
};
export type PracticeResults = { answers: AnswerResult[] };

type Entry = { id?: number; form?: string; meaning?: string; pronunciation?: string; appears_as?: string };

/** Every answer to the problem, in chat order, each with its submission value (a card finds its own entry by
 * that value), its state and each judged word's result. `skipped` tells a message the background check skipped. */
export function practiceResults(store: Store, input: { chatId: string; problemId: string; language: string; messages: readonly LhMessage[]; skipped(messageId: string): boolean }): PracticeResults {
  const { chatId, problemId, language, messages } = input;
  const posed = posedProblems(messages).get(problemId);
  if (!posed) return { answers: [] };
  // The app saves with a conclusion every answer it had accepted by then. Two conclusions of one question say nothing.
  const closes = messages.flatMap(m => { const close = (m as { lhPracticeClose?: { problemId?: unknown; occurrence?: unknown; attemptIds?: unknown } }).lhPracticeClose; return close?.problemId === problemId ? [close] : []; });
  const close = closes.length === 1 ? closes[0] : undefined;
  const answers: AnswerResult[] = [];
  for (const m of messages) {
    if (m.role !== "custom" || m.customType !== "plugin-problem-submission") continue;
    const envelope = m.details as { kind?: unknown; problemId?: unknown; typeId?: unknown; submission?: unknown } | null;
    if (envelope?.kind !== "plugin-problem-submission" || envelope.problemId !== problemId || envelope.typeId !== posed.type.typeId) continue;
    const judged = posed.type.judged(posed.payload, envelope.submission);
    if (!judged) continue;
    const entries = (Array.isArray(judged.target) ? judged.target : []) as Entry[];
    // "I don't know" is its own result, at once.
    const dontKnow = posed.type.dontKnow(envelope.submission);
    const state: AnswerState = dontKnow ? "checked" : store.processedMessage(chatId, m.id) ? "checked" : input.skipped(m.id) ? "not_checked" : "checking";
    const rows = state === "checked" && !dontKnow ? store.observationsFor(chatId, m.id) : [];
    const posedPassage = posed.type.typeId === DICTOGLOSS_TYPE_ID ? (posed.payload as { passage?: { text?: unknown; words?: unknown } } | null)?.passage : undefined;
    const passage = posedPassage?.text;
    // A passage with its words (a script written without spaces) is coloured on whole words.
    const passageList = passageWords(posedPassage, language);
    const rebuild = (envelope.submission as { rebuild?: unknown } | null)?.rebuild;
    const passageSpans: TextSpan[][] = [], rebuildSpans: TextSpan[][] = [];
    const words = entries.map(entry => {
      const declared = declaredIds(store, language, [entry], chatId, posed.question);
      const row: ObservationRow | undefined = rows.find(r => declared.ids.has(r.item_id) && resultOf(r) !== null);
      const result: WordOutcome = dontKnow ? "didntKnow" : state !== "checked" ? state
        // A judged word of a checked rebuild with no row was said another way; on any other type it is not checked.
        : row ? resultOf(row)! : posed.type.rebuild ? "saidAnotherWay" : "not_checked";
      const word = describe(store, language, entry, row?.item_id ?? itemOf(store, language, entry, chatId, posed.question) ?? undefined, result);
      // The named form where the tutor gave one, else the word's keys.
      const form = namedForm(entry);
      if (typeof passage === "string") {
        const keys = () => wordKeys(store, language, entry, word.itemId ?? null);
        passageSpans.push(passageList
          ? (form !== null ? formRunSpans(passage, passageList, form, language) : wordRunSpans(passage, passageList, keys(), language))
          : (form !== null ? formSpans(passage, form, language) : wordSpans(passage, keys(), language)));
      }
      const used = row && row.outcome !== null && typeof row.used_form === "string" ? formKey(row.used_form, language) : "";
      if (typeof rebuild === "string") rebuildSpans.push(used ? wordSpans(rebuild, [used], language) : []);
      return word;
    });
    const accepted = !!close?.occurrence && Array.isArray(close.attemptIds) && close.attemptIds.includes(m.id);
    answers.push({ ...(accepted ? { concludedBy: close.occurrence } : {}), submission: envelope.submission, state, words,
      ...(typeof passage === "string" ? { passageSpans } : {}), ...(typeof passage === "string" && typeof rebuild === "string" ? { rebuildSpans } : {}) });
  }
  return { answers };
}

function describe(store: Store, language: string, entry: Entry, itemId: number | undefined, result: WordOutcome): AnswerWord {
  const item = itemId === undefined ? undefined : store.item(itemId);
  const own = typeof entry.pronunciation === "string" ? entry.pronunciation.trim() : "";
  const pronunciation = own || (itemId === undefined ? undefined : store.pronunciations(itemId)[0]?.pronunciation);
  const owed = result !== "checking" && result !== "not_checked" && owes(result);
  return {
    form: entry.form ?? item?.form ?? "", meaning: item?.meaning ?? entry.meaning?.trim() ?? "",
    ...(pronunciation ? { pronunciation } : {}), ...(item ? { itemId: item.id } : {}), result, owes: owed,
  };
}
