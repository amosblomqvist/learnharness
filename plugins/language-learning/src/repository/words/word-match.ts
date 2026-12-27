/** Where a text holds a word, shared by every practice type that reads text: which saved item a target entry stands
 * for (the declared-word rule), the keys the word may be written as, and the places a word or a named form stands in a
 * text, in scripts written with spaces and in texts that carry their own word lists. */
import type { AskedQuestion, Store } from "../store/store.ts";
import { GAP, formKey, hasContent, markFold, passageSentences, spacedScript } from "./normalize.ts";
import { fitIds, fitsOf } from "./word-identity.ts";

/** A target entry as the matchers read it. */
export type Entry = { id?: number; form?: string; new?: boolean };

/** The saved item a target entry stands for, by the declared-word rule: its id, or the one word its form fits (its key, a
 * known spelling or a mark variant, fitsOf). A form that fits several words stands for none, since
 * code never picks one of them by letters. A form marked "new" stands for the newest of two or more fits, the
 * word the posing turn saved beside the older one; with one fit or none its word is not saved yet. Null for a word that
 * isn't saved.
 *
 * `chatId` reads a question that was already asked in that chat: among several fits, the ones its questions used or
 * brought count, so a word saved later from another chat does not take the question over. With `question`, a question that has recorded words stands for none outside them, even when the spelling that led to its word
 * has since gone: "new" is the newest of the recorded fits, the one it brought, and a form with two of them says
 * neither. */
export function itemOf(store: Store, language: string, entry: Entry, chatId?: string, question?: AskedQuestion): number | null {
  if (entry.id !== undefined) return store.item(entry.id) ? entry.id : null;
  const fits = fitsOf(store, language, entry.form ?? "");
  const asked = chatId === undefined || question === undefined ? [] : fits.filter(fit => store.askedBy(chatId, question, fit.id));
  if (asked.length) return entry.new === true ? asked.at(-1)!.id : asked.length === 1 ? asked[0]!.id : null;
  if (chatId !== undefined && question !== undefined && store.askedIds(chatId, question).size) return null;
  const used = chatId === undefined ? [] : fits.filter(fit => store.usedBy(chatId, fit.id));
  if (entry.new === true) return fits.length >= 2 ? (used.at(-1) ?? fits.at(-1)!).id : null;
  if (fits.length === 1) return fits[0]!.id;
  return used.length === 1 ? used[0]!.id : null;
}

/** Every key the word may be written as: the declared form, the item's key and its known spellings. A form
 * with no single word and no "new" adds every fit's key and spellings. */
export function wordKeys(store: Store, language: string, entry: Entry, itemId: number | null): string[] {
  const keys = new Set<string>();
  if (entry.form !== undefined) keys.add(formKey(entry.form, language));
  const add = (id: number) => {
    const item = store.item(id);
    if (item) keys.add(item.form_key);
    for (const alias of store.aliases(id)) keys.add(formKey(alias, language));
  };
  if (itemId !== null) add(itemId);
  else if (entry.form !== undefined && entry.new !== true) for (const id of fitIds(store, language, entry.form)) add(id);
  return [...keys].filter(Boolean);
}

/** Whether a text names the cue's word by the declared-word rule: its key is one of the word's keys, or its letters fit
 * the saved item among the words they fit (a known spelling, a mark variant). */
export function isWord(store: Store, language: string, cue: string, keys: readonly string[], itemId: number | null): boolean {
  const key = formKey(cue, language);
  if (keys.includes(key)) return true;
  return itemId !== null && fitIds(store, language, cue).includes(itemId);
}

/** Text as words compared by markFold: in a script written with spaces, each word between spaces and punctuation. */
const words = (text: string, language: string) => markFold(formKey(text, language)).replace(/[^\p{L}\p{M}\p{N}'…]+/gu, " ").trim();

/** Text compared by markFold and with no spaces, in a script written without them (羊肉 面 is 羊肉面). */
const unspaced = (text: string, language: string) => markFold(formKey(text, language)).replace(/\s+/gu, "");

/** Whether a text holds the word as one of its keys, compared by markFold (exact letters, optional reading aids
 * dropped). In a script written with spaces a key
 * must be whole words; in one written without them, spaces are ignored. A paired phrase ("ni…ni") needs its fixed parts
 * in order. */
export function holdsWord(text: string, keys: readonly string[], language: string): boolean {
  const spaced = spacedScript(language);
  const body = spaced ? ` ${words(text, language)} ` : unspaced(text, language);
  return keys.some(key => {
    const parts = key.split(GAP).map(part => (spaced ? words(part, language) : unspaced(part, language))).filter(Boolean);
    if (!parts.length) return false;
    let from = 0;
    for (const part of parts) {
      const at = body.indexOf(spaced ? ` ${part} ` : part, from);
      if (at < 0) return false;
      from = at + part.length;
    }
    return true;
  });
}

/** A range of characters in a text, as string offsets: from `start`, up to and without `end`. */
export type TextSpan = { start: number; end: number };

/** A target entry's named form, trimmed, or null when it names none (a pose without one, or a blank one,
 * which the target check refuses). */
export function namedForm(entry: unknown): string | null {
  const form = (entry && typeof entry === "object" ? entry as { appears_as?: unknown } : {}).appears_as;
  return typeof form === "string" && hasContent(form) ? form.trim() : null;
}

/** The fixed parts of a named form, by the identity key's rules (any gap marker is "…"). */
const formParts = (form: string, language: string) => formKey(form, language).split(GAP).map(part => part.trim()).filter(Boolean);

/** Each sentence of a text with its offset in the text. */
function sentencesAt(text: string): { sentence: string; at: number }[] {
  let from = 0;
  return passageSentences(text).map(sentence => {
    const at = text.indexOf(sentence, from);
    from = at + sentence.length;
    return { sentence, at };
  });
}

/** Whether a named form (a target entry's appears_as) stands in a text, compared
 * as holdsWord compares (whole words in a script written with spaces, anywhere in one written without them, markFold).
 * A form split with "…" stands when one sentence holds every part, in either order. */
export function holdsForm(text: string, form: string, language: string): boolean {
  return formSpans(text, form, language).length > 0;
}

/** Where a named form stands in a text, as wordSpans gives ranges: every place a form of one part
 * stands, and for a split form each part in every sentence that holds all of them, in either order. */
export function formSpans(text: string, form: string, language: string): TextSpan[] {
  const parts = formParts(form, language);
  if (parts.length === 0) return [];
  if (parts.length === 1) return wordSpans(text, parts, language);
  const found: TextSpan[] = [];
  for (const { sentence, at } of sentencesAt(text)) {
    const chosen: TextSpan[] = [];
    for (const part of parts) {
      const free = wordSpans(sentence, [part], language).find(span => !chosen.some(other => other.start < span.end && span.start < other.end));
      if (!free) break;
      chosen.push(free);
    }
    if (chosen.length === parts.length) found.push(...chosen.map(span => ({ start: span.start + at, end: span.end + at })));
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Where a text holds the word, by holdsWord's matching, as ranges in the original text: every
 * place a key stands, and for a paired phrase each of its parts. In a script written with spaces a key must be whole
 * words; in one written without them, spaces are ignored, so a range may hold one. Each character, with the marks that
 * follow it, is compared as holdsWord compares it (NFKC, lower case, markFold); ranges are in order and do not
 * overlap. */
export function wordSpans(text: string, keys: readonly string[], language: string): TextSpan[] {
  const spaced = spacedScript(language);
  // The text as holdsWord reads it, with the original range of each character read.
  let body = "";
  const from: number[] = [], to: number[] = [];
  const push = (char: string, start: number, end: number) => { body += char; from.push(start); to.push(end); };
  if (spaced) push(" ", 0, 0);
  // Read a character with the marks that follow it, so markFold sees a stress mark with its letter.
  for (const cluster of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const i = cluster.index, end = i + cluster[0].length;
    const read = markFold(cluster[0].normalize("NFKC").replace(/[‘’ʼ]/gu, "'").toLocaleLowerCase(language));
    // A character markFold drops (a tatweel, a format character) reads as nothing: it belongs to the character before it.
    if (!read && body && body.at(-1) !== " ") to[to.length - 1] = end;
    for (const char of read) {
      if (spaced) {
        if (/[\p{L}\p{M}\p{N}'…]/u.test(char)) push(char, i, end);
        else if (!body.endsWith(" ")) push(" ", i, end);
      } else if (!/\s/u.test(char)) push(char, i, end);
    }
  }
  if (spaced && !body.endsWith(" ")) push(" ", text.length, text.length);
  const found: TextSpan[] = [];
  for (const key of keys) {
    const parts = key.split(GAP).map(part => (spaced ? words(part, language) : unspaced(part, language))).filter(Boolean);
    if (!parts.length) continue;
    let start = 0;
    for (;;) {
      const spans: TextSpan[] = [];
      let at = start;
      for (const part of parts) {
        const hit = body.indexOf(spaced ? ` ${part} ` : part, at);
        if (hit < 0) break;
        const first = spaced ? hit + 1 : hit, last = first + part.length - 1;
        spans.push({ start: from[first]!, end: to[last]! });
        at = last + 1;
      }
      if (spans.length < parts.length) break;
      found.push(...spans);
      start = at;
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  return found.filter((span, i) => !found.slice(0, i).some(other => other.start < span.end && span.start < other.end));
}

/** The longest run of words a word may be written as (羊肉 + 面 for 羊肉面), in a hinge text and in a text that carries its
 * words. */
export const MAX_RUN = 4;

/** A word, as opposed to punctuation: it holds a letter or a digit. Punctuation needs no meaning and breaks a run. */
export const isWordText = (word: string): boolean => /[\p{L}\p{N}]/u.test(word);

/** Words of a run as written: joined without spaces in scripts written without them (zh, ja), with one space otherwise. */
export const joinWords = (words: readonly string[], language: string): string => words.join(spacedScript(language) ? " " : "");

/** The first run of up to MAX_RUN words, from word `from` on, that `matches`: its word indices, or null when none. The
 * hinge text and a text with its words share it. */
export function firstWordRun(words: readonly string[], from: number, matches: (written: string) => boolean, language: string, to = words.length): number[] | null {
  for (let i = from; i < to; i++) {
    for (let length = 1; length <= MAX_RUN && i + length <= to; length++) {
      const run = words.slice(i, i + length);
      if (!run.every(isWordText)) break;
      if (matches(joinWords(run, language))) return Array.from({ length }, (_, k) => i + k);
    }
  }
  return null;
}

/** Whether a word list gives a text in order: "missing" with no list, "mismatch" when it is not a
 * list of words, each with something in it, that rebuilds the text with all whitespace dropped, else null. */
export function wordsProblem(text: string, words: unknown): "missing" | "mismatch" | null {
  if (words === undefined) return "missing";
  if (!Array.isArray(words) || !words.every(word => typeof word === "string" && /\S/u.test(word))) return "mismatch";
  const bare = (value: string) => value.replace(/\s+/gu, "");
  return bare(words.join("")) === bare(text) ? null : "mismatch";
}

/** Where each word of a list stands in the text, as ranges of characters (whitespace between them skipped), or null when
 * the list does not rebuild the text. */
function wordPlaces(text: string, words: readonly string[]): TextSpan[] | null {
  if (wordsProblem(text, words) !== null) return null;
  const places: TextSpan[] = [];
  let at = 0;
  for (const word of words) {
    const letters = word.replace(/\s+/gu, "");
    while (at < text.length && /\s/u.test(text[at]!)) at++;
    const start = at;
    for (let k = 0; k < letters.length;) {
      if (/\s/u.test(text[at]!)) { at++; continue; }
      at++; k++;
    }
    places.push({ start, end: at });
  }
  return places;
}

/** A key's part as a run is compared: the identity key, markFold. */
const runKey = (written: string, language: string) => markFold(formKey(written, language));
const keyParts = (key: string, language: string) => key.split(GAP).map(part => runKey(part.trim(), language)).filter(Boolean);

/** The spans of word runs, in order and without overlaps. */
const ordered = (found: TextSpan[]) => {
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  return found.filter((span, i) => !found.slice(0, i).some(other => other.start < span.end && span.start < other.end));
};
const runSpan = (places: readonly TextSpan[], run: readonly number[]): TextSpan => ({ start: places[run[0]!]!.start, end: places[run.at(-1)!]!.end });

/** Where a text that carries its words holds the word, as wordSpans gives ranges: every run of up to
 * MAX_RUN whole words written as one of the keys (compared by the identity key and markFold), and for a paired phrase
 * ("一…就") each part's run, in order. A list that does not rebuild the text falls back to wordSpans. */
export function wordRunSpans(text: string, words: readonly string[], keys: readonly string[], language: string): TextSpan[] {
  const places = wordPlaces(text, words);
  if (!places) return wordSpans(text, keys, language);
  const found: TextSpan[] = [];
  for (const key of keys) {
    const parts = keyParts(key, language);
    if (!parts.length) continue;
    let start = 0;
    for (;;) {
      const spans: TextSpan[] = [];
      let at = start;
      for (const part of parts) {
        const run = firstWordRun(words, at, written => runKey(written, language) === part, language);
        if (!run) break;
        spans.push(runSpan(places, run));
        at = run.at(-1)! + 1;
      }
      if (spans.length < parts.length) break;
      found.push(...spans);
      start = at;
    }
  }
  return ordered(found);
}

/** Where a named form stands in a text that carries its words, as formSpans gives ranges: every
 * run written as an unbroken form, and for a split form each part's run in every sentence (up to a word that ends with
 * 。！？.!?) that holds all of them, in either order. A list that does not rebuild the text falls back to formSpans. */
export function formRunSpans(text: string, words: readonly string[], form: string, language: string): TextSpan[] {
  const places = wordPlaces(text, words);
  if (!places) return formSpans(text, form, language);
  const parts = keyParts(formKey(form, language), language);
  if (parts.length === 0) return [];
  if (parts.length === 1) return wordRunSpans(text, words, [form], language);
  const found: TextSpan[] = [];
  for (let from = 0; from < words.length;) {
    let to = from;
    while (to < words.length && !/[。！？.!?]$/u.test(words[to]!)) to++;
    to = Math.min(to + 1, words.length);
    const chosen: number[][] = [];
    for (const part of parts) {
      let at = from, run: number[] | null;
      for (;;) {
        run = firstWordRun(words, at, written => runKey(written, language) === part, language, to);
        if (!run || !run.some(i => chosen.some(other => other.includes(i)))) break;
        at = run[0]! + 1;
      }
      if (!run) break;
      chosen.push(run);
    }
    if (chosen.length === parts.length) found.push(...chosen.map(run => runSpan(places, run)));
    from = to;
  }
  return found.sort((a, b) => a.start - b.start);
}
