/** The pronunciation button of the repository page: the approved instruction text, the
 * model's input, and the parser and checks of its answer. Pure: no store, no model call. Names no language and no
 * notation: which notation to use is the model's choice, told by the instruction text and the notation in use. */
import { formKey, parts } from "./normalize.ts";

/** The approved instruction text, locked by tests/code-strings.test.ts. */
export const PRONUNCIATION_INSTRUCTIONS = `You give the pronunciation of words a learner has saved.
You get the language, maybe the notation in use, and a list of words. Each word has an id, its form, its kind (word or expression), its saved meaning, and up to two sentences from the learner's right answers.

Which notation:
- Use the notation learners of this language are normally shown (for example pinyin with tone marks, vowel marks, a stress mark). These are examples, not a list.
- Where learners are normally shown none, because the spelling gives the sound, use IPA.
- When a notation in use is given, use it. The learner's other words in this language are written in it.
- Use one notation for every word in the list.
- Name the notation in a few plain words, such as "pinyin", "vowel marks", "stress mark" or "IPA".

Which rows:
- Cover only the meanings in the saved meaning. Leave out other meanings the form has.
- When all the saved meanings are said the same way, give one row, with the whole saved meaning.
- When saved meanings are said differently, give one row per way of saying it, with the meanings that go with it, copied from the saved meaning.
- Use the sentences only to see which meaning the learner met.
- Give every word at least one row.

How to write it:
- An expression: write each word's pronunciation, with a space between words (for example "bú yào là").
- Where a sound changes inside an expression, write it as it is said there.
- Write IPA without slashes or brackets.
- Write only the pronunciation. No explanation.

Answer with JSON only:
{"words":[{"id":12,"pronunciations":[{"pronunciation":"…","notation":"…","meaning":"…"}]}]}
Give every id from the list once, in the list's order.`;

/** The most sentences sent per word: the newest right answers whose quote holds the word. */
export const MAX_SENTENCES = 2;
/** The most rows a word may get, and the longest field, in characters. Sane caps, not a rule about any language. */
export const MAX_ROWS = 8;
const MAX_LENGTH = { pronunciation: 200, notation: 60, meaning: 300 } as const;
const FIELDS = ["pronunciation", "notation", "meaning"] as const;

interface PronunciationWord { id: number; form: string; kind: "word" | "expression"; meaning: string; sentences: string[] }
/** What the model is sent, as JSON. No assessments, no other history. */
export interface PronunciationInput { language: string; languageName: string; notationInUse?: string; words: PronunciationWord[] }
interface PronunciationRowInput { pronunciation: string; notation: string; meaning: string }

/** A saved word as the builder takes it: `quotes` are its right answers' quotes, newest first; `spellings` the
 * spellings the learner got right. */
interface WordSource {
  id: number; form: string; form_key: string; kind: "word" | "expression"; meaning: string; quotes: readonly string[]; spellings: readonly string[];
}

/** True when the quote holds the word: every fixed part of its key, or one of its remembered spellings. A key with
 * no fixed part ("…" alone gives an empty key) holds a quote only by a spelling. */
function holds(quote: string, word: WordSource, language: string): boolean {
  const key = formKey(quote, language);
  const fixed = parts(word.form_key, language);
  if (fixed.length > 0 && fixed.every(part => key.includes(part))) return true;
  return word.spellings.some(spelling => { const s = formKey(spelling, language); return !!s && key.includes(s); });
}

/** The model's input. */
export function pronunciationInput(args: { language: string; languageName: string; notationInUse: string | null; words: readonly WordSource[] }): PronunciationInput {
  return {
    language: args.language, languageName: args.languageName, ...(args.notationInUse ? { notationInUse: args.notationInUse } : {}),
    words: args.words.map(w => ({ id: w.id, form: w.form, kind: w.kind, meaning: w.meaning,
      sentences: w.quotes.filter(q => holds(q, w, args.language)).slice(0, MAX_SENTENCES) })),
  };
}

/** The model's answer text as JSON: plain, or inside one fenced block. */
export function parseAnswer(text: string): { ok: true; value: unknown } | { ok: false; reason: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: "The answer is empty." };
  const fenced = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?\s*```$/.exec(trimmed);
  try { return { ok: true, value: JSON.parse(fenced ? fenced[1]! : trimmed) }; }
  catch (error) { return { ok: false, reason: `The answer is not JSON: ${error instanceof Error ? error.message : String(error)}` }; }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The problem with one row, or null. Each field is a non-empty string on one line, under its cap. The meaning is
 * not checked against the saved meaning. */
function rowProblem(row: unknown): string | null {
  if (!isRecord(row)) return "a row is not an object";
  for (const field of FIELDS) {
    const value = row[field];
    if (typeof value !== "string" || !value.trim()) return `a row has no ${field}`;
    if (/[\r\n]/.test(value)) return `a row's ${field} is not on one line`;
    if (value.trim().length > MAX_LENGTH[field]) return `a row's ${field} is longer than ${MAX_LENGTH[field]} characters`;
  }
  return null;
}

/** Checks the parsed answer against the ids asked about. The answer as a whole is malformed when it is not an object
 * with a `words` list. Otherwise each word asked about is saved or failed on its own: a word missing, given more
 * than once, with no row, more than MAX_ROWS rows, or a bad row fails. Entries for other ids are ignored. */
export function checkAnswer(value: unknown, ids: readonly number[]):
  { malformed: string } | { words: Map<number, PronunciationRowInput[]>; failed: { id: number; reason: string }[] } {
  if (!isRecord(value) || !Array.isArray(value.words)) return { malformed: "The answer has no list of words." };
  const asked = new Set(ids);
  const given = new Map<number, unknown[]>();
  for (const entry of value.words) {
    if (!isRecord(entry) || typeof entry.id !== "number" || !asked.has(entry.id)) continue;
    given.set(entry.id, [...(given.get(entry.id) ?? []), entry.pronunciations]);
  }
  const words = new Map<number, PronunciationRowInput[]>();
  const failed: { id: number; reason: string }[] = [];
  for (const id of ids) {
    const entries = given.get(id);
    if (!entries) { failed.push({ id, reason: "The word is missing from the answer." }); continue; }
    if (entries.length > 1) { failed.push({ id, reason: "The word is in the answer more than once." }); continue; }
    const rows = entries[0];
    if (!Array.isArray(rows) || rows.length === 0) { failed.push({ id, reason: "The word has no pronunciation." }); continue; }
    if (rows.length > MAX_ROWS) { failed.push({ id, reason: `The word has more than ${MAX_ROWS} pronunciations.` }); continue; }
    const problem = rows.map(rowProblem).find(p => p !== null);
    if (problem) { failed.push({ id, reason: `The word's answer is not usable: ${problem}.` }); continue; }
    words.set(id, rows.map(row => { const r = row as Record<string, string>; return { pronunciation: r.pronunciation!.trim(), notation: r.notation!.trim(), meaning: r.meaning!.trim() }; }));
  }
  return { words, failed };
}
