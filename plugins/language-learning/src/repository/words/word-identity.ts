/** A word is its dictionary form plus its meaning, so a form may fit several saved words. Code
 * finds the words a form fits by letters and never picks one of several by letters alone. */
import { formKey } from "./normalize.ts";
import type { ItemRow, Store } from "../store/store.ts";

/** The words a form fits by the declared-word rule: its key or a known spelling, after markFold, first by id. */
export function fitsOf(store: Store, language: string, form: string): ItemRow[] {
  return store.markVariants(language, formKey(form, language));
}

/** The ids of fitsOf, first by id. */
export function fitIds(store: Store, language: string, form: string): number[] {
  return fitsOf(store, language, form).map(item => item.id);
}

/** What a word is, with the examples the extractor and the resolver share word for word. */
export const WORD_TEST = `A word is one dictionary form with one meaning. Unrelated meanings are two words. Shades of one idea are one word. The test: would knowing one meaning help the learner guess the other? If not, they are two words.
- Two words: ذهب "went" and ذهب "gold"; Schloss "castle" and Schloss "lock"; замок "castle" and замок "lock"; banco "bench" and banco "bank"; yüz "face", yüz "hundred" and yüz "to swim" (three words); सोना "gold" and सोना "to sleep"; 行 "to walk" and 行 "row, trade"; tiempo "time" and tiempo "weather"; louer "to rent" and louer "to praise"; 花 "flower" and 花 "to spend"; sein "to be" and sein "his".
- One word: el café "coffee" and "café"; 月 "moon" and "month", whatever its reading; 碗 "bowl" and its use as a measure word; acı "spicy", "bitter" and "pain"; por in all its uses; कल "yesterday" and "tomorrow"; 过 "to pass". The marker 过 is a grammar piece.
- A different pronunciation is a hint. It never makes two words by itself.
- Marks that normal writing leaves out never make two words: ذهب and ذَهَبَ are one word when they mean the same.
- When you are not sure, it is the same word.`;

/** Several saved meanings of one form's letters, shown in the hinge tap, are joined by this. */
export const MEANINGS_JOIN = " / ";

/** The saved words a form fits, as a refusal lists them: `[12] ذهب "went", [31] ذهب "gold"`. */
export function savedList(items: readonly ItemRow[]): string {
  return items.map(item => `[${item.id}] ${item.form} "${item.meaning}"`).join(", ");
}

/** The description of a target entry's "new", in practice and in lessons. */
export const NEW_DESCRIPTION = "true for a word whose letters are saved with an unrelated meaning. Only with form and meaning, and only when lookup_items finds those letters.";

/** An entry with a form and a meaning whose letters are saved, without "new". */
export const alreadySavedRefusal = (i: number, form: string, list: string) =>
  `target entry ${i}: "${form}" is already saved: ${list}. Use its id. For another word with the same letters, add "new": true.`;
/** "new" with an id, or without a form and a meaning. */
export const newOnlyWithMeaningRefusal = (i: number) => `target entry ${i}: "new" goes only with form and meaning.`;
/** "new" on letters no saved word has. */
export const notSavedNewRefusal = (i: number, form: string) => `target entry ${i}: no saved item has the letters of "${form}". Send it without "new".`;

/** A form that fits several saved words, in any question (one text), where a second
 * word with those letters may be brought. `i` counts entries from 1. */
export const manyFitsNewRefusal = (i: number, form: string, list: string) =>
  `target entry ${i}: "${form}" fits more than one saved item: ${list}. Use the id of the one this question tests, or add "meaning" and "new": true for another word.`;
