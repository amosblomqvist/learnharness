/** The `payload.target` of every practice question type. An entry is a saved item by id, or a
 * word by its form; a word the learner brings that isn't saved also carries a short meaning, and the app saves it when
 * the turn that posed the question settles. A pattern is tested on its closest fixed word, so a target holds words and
 * fixed phrases only. */
import type { Store } from "../store/store.ts";
import { entryProblems, validateDeclared } from "./declare.ts";
import { formKey, hasContent } from "../words/normalize.ts";
import { NEW_DESCRIPTION, fitsOf } from "../words/word-identity.ts";

/** The base text of every practice type's target description, after the type's own first sentence. */
export const PRACTICE_TARGET_DESCRIPTION = 'One entry each: {"id": 12} for a saved item (ids come from due_items and lookup_items), or {"form": "当地", "meaning": "local"} for a word the learner brings that isn\'t saved yet, with its dictionary form and a short meaning; the app saves it. For a word with the letters of a saved item and an unrelated meaning, add "new": true, such as {"form": "ذهب", "meaning": "gold", "new": true}. Join the fixed words of a paired phrase with … ("一…就"). To test a pattern, put its closest fixed word.';

/** One list of entries, each {id}, {form} or {form, meaning}, the last with "new" for a second word with saved letters. "Exactly one of id and form", "meaning only with form" and "new only with form and
 * meaning" are checked by practiceTargetProblems, so the schema needs no union. Each type adds its description. */
export const PRACTICE_TARGET_SCHEMA = {
  type: "array",
  items: {
    type: "object", additionalProperties: false,
    properties: { id: { type: "integer" }, form: { type: "string" }, meaning: { type: "string" }, new: { type: "boolean", description: NEW_DESCRIPTION } },
  },
} as const;

/** The dictogloss's and story relay's target entries may carry the word's pronunciation,
 * which the card shows with the word's result. The drill's and the hinge reading's entries do not take it. */
export const TARGET_PRONUNCIATION_DESCRIPTION = "How the word is said, in the notation the section on the language names. The card shows it with the word's result.";
/** The sentence the dictogloss's and story relay's target descriptions end with. */
export const TARGET_PRONUNCIATION_ASK = 'Add "pronunciation" to each entry.';

/** The named form of a dictogloss or hinge target entry, the word exactly as it
 * stands in the text. It is read from the question itself and never stored. */
export const APPEARS_AS_DESCRIPTION = 'The word exactly as it stands in the text, when that is not its saved form: with its endings or attached words ("esse" for essen, "Haus" for das Haus, "öğrenciyim" for öğrenci), as several words ("जाती हैं"), or in another script of the language (ねこ for 猫). For a word split inside a sentence, write its parts with … between them ("kaufe … ein"). Leave it out when the word stands in its saved form.';
/** The sentence the dictogloss's and hinge reading's target descriptions end with. */
export const APPEARS_AS_ASK = 'When a word stands in another form, name that form in "appears_as".';

/** PRACTICE_TARGET_SCHEMA with an optional named form on each entry, for the hinge reading. */
export const PRACTICE_TARGET_WITH_FORM_SCHEMA = {
  ...PRACTICE_TARGET_SCHEMA,
  items: { ...PRACTICE_TARGET_SCHEMA.items, properties: { ...PRACTICE_TARGET_SCHEMA.items.properties, appears_as: { type: "string", description: APPEARS_AS_DESCRIPTION } } },
} as const;

/** PRACTICE_TARGET_SCHEMA with an optional pronunciation and an optional named form on each entry, for the
 * dictogloss and story relay only; the story relay gives appears_as its own description. */
export const PRACTICE_TARGET_WITH_PRONUNCIATION_SCHEMA = {
  ...PRACTICE_TARGET_SCHEMA,
  items: { ...PRACTICE_TARGET_SCHEMA.items, properties: { ...PRACTICE_TARGET_WITH_FORM_SCHEMA.items.properties, pronunciation: { type: "string", description: TARGET_PRONUNCIATION_DESCRIPTION } } },
} as const;

/** The refusals. `i` counts entries from 1, as the target checks do. */
export const needsMeaningRefusal = (i: number, form: string) => `target entry ${i} is a word that isn't saved, so it needs a short meaning: {"form": "${form}", "meaning": "…"}.`;
export const emptyPronunciationRefusal = (i: number) => `target entry ${i}: pronunciation is empty. Leave it out, or give it.`;
export const emptyAppearsAsRefusal = (i: number) => `target entry ${i}: appears_as is empty. Leave it out, or give it.`;

/** Whether a form is a saved word of the language: an item's key, a known spelling of an item, or a mark variant of
 * either (the declared-word rule). */
function savedForm(store: Store, language: string, form: string): boolean {
  return fitsOf(store, language, form).length > 0;
}

/** validateDeclared, and each entry at most once (by id, or by form as the repository keys it). */
export function declaredOnce(store: Store, language: string, target: unknown): string[] {
  const problems = validateDeclared(store, language, target);
  if (problems.length || !Array.isArray(target)) return problems;
  const keys = (target as { id?: number; form?: string }[]).map(entry => (entry.id !== undefined ? `id:${entry.id}` : `form:${formKey(entry.form!, language)}`));
  keys.forEach((key, i) => { if (keys.indexOf(key) !== i) problems.push(`target entry ${i + 1} repeats an earlier entry.`); });
  return problems;
}

/** The checks of a practice question's target: declaredOnce, then a meaning for each word that isn't saved, no
 * meaning on an id, no empty pronunciation and no empty appears_as. A saved word needs no
 * meaning. First, "new" only with a form and a meaning, a saved form with a meaning only with "new",
 * and "new" only on letters a saved word has. */
export function practiceTargetProblems(store: Store, language: string, target: unknown): string[] {
  const problems = declaredOnce(store, language, target);
  if (problems.length || !Array.isArray(target)) return problems;
  target.forEach((entry: unknown, i) => {
    const { id, form, meaning, pronunciation, appears_as } = (entry ?? {}) as { id?: unknown; form?: unknown; meaning?: unknown; pronunciation?: unknown; appears_as?: unknown };
    problems.push(...entryProblems(store, language, entry, i));
    if (id === undefined && typeof form === "string" && !hasContent(meaning) && !savedForm(store, language, form)) problems.push(needsMeaningRefusal(i + 1, form));
    // Only the types whose schema takes a pronunciation get this far with one.
    if (pronunciation !== undefined && !hasContent(pronunciation)) problems.push(emptyPronunciationRefusal(i + 1));
    // Only the dictogloss's, hinge reading's and story relay's schemas take a named form.
    if (appears_as !== undefined && !hasContent(appears_as)) problems.push(emptyAppearsAsRefusal(i + 1));
  });
  return problems;
}

/** The words a target brings: its {form, meaning} entries with a meaning, trimmed, each saying whether it is marked as a
 * second word with saved letters. Tolerates bad shapes. */
export function broughtWords(target: unknown): { form: string; meaning: string; new: boolean }[] {
  if (!Array.isArray(target)) return [];
  return target.flatMap((entry: unknown) => {
    const { form, meaning, new: isNew } = (entry && typeof entry === "object" ? entry : {}) as { form?: unknown; meaning?: unknown; new?: unknown };
    return typeof form === "string" && hasContent(form) && typeof meaning === "string" && hasContent(meaning) ? [{ form: form.trim(), meaning: meaning.trim(), new: isNew === true }] : [];
  });
}
