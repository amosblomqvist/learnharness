/** The saved result of each answer to one practice problem, for its cards. An answer is one
 * submission that judges words. Read-only: it reads the chat and the saved rows, and saves nothing. */
import type { ObservationRow, Store } from "../db/store.ts";
import { declaredIds } from "../extraction/pipeline.ts";
import { posedProblems, problemSnapshot, toolResults, type LhMessage } from "../extraction/transcript.ts";
import { formRunSpans, formSpans, itemOf, namedForm, wordKeys, wordRunSpans, wordSpans, type TextSpan } from "../words/word-match.ts";
import { DICTOGLOSS_TYPE_ID, passageWords } from "../questions/dictogloss.ts";
import { formKey } from "../words/normalize.ts";
import { owes, resultOf, type Result } from "./results.ts";

/** An answer's state: not read by the background check yet, read, or never to be read (a dismissed problem, a batch
 * skipped after three failures). */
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
  /** The word comes back later. Never on a dismissed problem. */
  owes: boolean;
};
export type AnswerResult = {
  submission: unknown; state: AnswerState; dismissed: boolean; words: AnswerWord[];
  /** For a dictogloss answer only: per judged word (in the order of `words`), where it stands in the
   * passage, read or not. */
  passageSpans?: TextSpan[][];
  /** The same, for a rebuild: where a judged word with a right or missed row stands in the rebuild, by the form the
   * learner wrote; none for a word left out, said another way, or not checked yet. */
  rebuildSpans?: TextSpan[][];
};
export type PracticeResults = { answers: AnswerResult[] };

type Block = { type?: string; id?: unknown; name?: unknown; arguments?: unknown };
type Entry = { id?: number; form?: string; meaning?: string; pronunciation?: string; appears_as?: string };

/** The outcome of each concluded practice problem, by problem id: a conclude closes the problem posed before it, as
 * sessionProgress reads it. A dismissal is a conclude with outcome "dismissed". */
function concludedOutcomes(messages: readonly LhMessage[]): Map<string, unknown> {
  const results = toolResults(messages);
  const outcomes = new Map<string, unknown>();
  let open: string | null = null;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const b of m.content as Block[]) {
      if (b.type !== "toolCall" || typeof b.id !== "string") continue;
      const result = results.get(b.id);
      if (!result || result.isError) continue;
      const snapshot = problemSnapshot(result.details);
      if (typeof snapshot?.problemId === "string") open = snapshot.problemId;
      else if (b.name === "conclude" && open !== null) { outcomes.set(open, (b.arguments as { outcome?: unknown } | undefined)?.outcome); open = null; }
    }
  }
  return outcomes;
}

/** Every answer to the problem, in chat order, each with its submission value (a card finds its own entry by
 * that value), its state and each judged word's result. `skipped` tells a message the background check skipped. */
export function practiceResults(store: Store, input: { chatId: string; problemId: string; language: string; messages: readonly LhMessage[]; skipped(messageId: string): boolean }): PracticeResults {
  const { chatId, problemId, language, messages } = input;
  const posed = posedProblems(messages).get(problemId);
  if (!posed) return { answers: [] };
  const dismissed = concludedOutcomes(messages).get(problemId) === "dismissed";
  const answers: AnswerResult[] = [];
  for (const m of messages) {
    if (m.role !== "custom" || m.customType !== "plugin-problem-submission") continue;
    const envelope = m.details as { kind?: unknown; problemId?: unknown; typeId?: unknown; submission?: unknown } | null;
    if (envelope?.kind !== "plugin-problem-submission" || envelope.problemId !== problemId || envelope.typeId !== posed.type.typeId) continue;
    const judged = posed.type.judged(posed.payload, envelope.submission);
    if (!judged) continue;
    const entries = (Array.isArray(judged.target) ? judged.target : []) as Entry[];
    // "I don't know" is its own result, at once; a dismissed problem is not checked.
    const dontKnow = posed.type.dontKnow(envelope.submission);
    const state: AnswerState = dontKnow ? "checked" : dismissed ? "not_checked" : store.processedMessage(chatId, m.id) ? "checked" : input.skipped(m.id) ? "not_checked" : "checking";
    const rows = state === "checked" && !dontKnow ? store.observationsFor(chatId, m.id) : [];
    const posedPassage = posed.type.typeId === DICTOGLOSS_TYPE_ID ? (posed.payload as { passage?: { text?: unknown; words?: unknown } } | null)?.passage : undefined;
    const passage = posedPassage?.text;
    // A passage with its words (a script written without spaces) is coloured on whole words.
    const passageList = passageWords(posedPassage, language);
    const rebuild = (envelope.submission as { rebuild?: unknown } | null)?.rebuild;
    const passageSpans: TextSpan[][] = [], rebuildSpans: TextSpan[][] = [];
    const words = entries.map(entry => {
      const declared = declaredIds(store, language, [entry]);
      const row: ObservationRow | undefined = rows.find(r => declared.ids.has(r.item_id) && resultOf(r) !== null);
      const result: WordOutcome = dontKnow ? "didntKnow" : state !== "checked" ? state
        // A judged word of a checked rebuild with no row was said another way; on any other type it is not checked.
        : row ? resultOf(row)! : posed.type.rebuild ? "saidAnotherWay" : "not_checked";
      const word = describe(store, language, entry, row?.item_id, result, dismissed);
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
    answers.push({ submission: envelope.submission, state, dismissed, words,
      ...(typeof passage === "string" ? { passageSpans } : {}), ...(typeof passage === "string" && typeof rebuild === "string" ? { rebuildSpans } : {}) });
  }
  return { answers };
}

function describe(store: Store, language: string, entry: Entry, rowItem: number | undefined, result: WordOutcome, dismissed: boolean): AnswerWord {
  const itemId = rowItem ?? itemOf(store, language, entry) ?? undefined;
  const item = itemId === undefined ? undefined : store.item(itemId);
  const own = typeof entry.pronunciation === "string" ? entry.pronunciation.trim() : "";
  const pronunciation = own || (itemId === undefined ? undefined : store.pronunciations(itemId)[0]?.pronunciation);
  const owed = result !== "checking" && result !== "not_checked" && !dismissed && owes(result);
  return {
    form: entry.form ?? item?.form ?? "", meaning: item?.meaning ?? entry.meaning?.trim() ?? "",
    ...(pronunciation ? { pronunciation } : {}), ...(item ? { itemId: item.id } : {}), result, owes: owed,
  };
}
