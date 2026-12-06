/** The `target` field on the host question tools in language sessions, and its check when a question is posed. It also
 * holds the entry checks that lesson and practice targets share (validateDeclared, newEntryProblems). */
import type { PluginToolField } from "learnharness-plugin-api";
import type { Store } from "../db/store.ts";
import { hasContent, slotProblem } from "../words/normalize.ts";
import { NEW_DESCRIPTION, alreadySavedRefusal, fitsOf, manyFitsNewRefusal, newOnlyWithMeaningRefusal, notSavedNewRefusal, savedList } from "../words/word-identity.ts";

/** What the model reads on every question tool in a language session. */
export const TARGET_DESCRIPTION = "REQUIRED. The words or fixed phrases of the language being learned that this question tests. One entry each: {\"id\": 12} for a saved item (ids come from lookup_items and due_items), or {\"form\": \"ir\"} for a word that isn't saved yet, in its dictionary form. When a form fits more than one saved item, use the id of the one the question tests. For a word with the letters of a saved item and an unrelated meaning, add its meaning and \"new\": true, such as {\"form\": \"ذهب\", \"meaning\": \"gold\", \"new\": true}; the app saves it. Join the fixed words of a paired phrase with … (\"一…就\"). Never write a pattern with placeholders; to test a pattern, declare the fixed word it depends on. Use [] when the question tests no particular word.";

/** One list of entries, each {id} or {form}, or {form, meaning, "new": true} for a second word with
 * saved letters. "Exactly one" is checked by validateDeclared and the meaning and "new" by newEntryProblems, so the schema
 * needs no union. */
export const TARGET_SCHEMA = {
  type: "array",
  description: TARGET_DESCRIPTION,
  items: {
    type: "object", additionalProperties: false,
    properties: { id: { type: "integer" }, form: { type: "string" }, meaning: { type: "string" }, new: { type: "boolean", description: NEW_DESCRIPTION } },
  },
};

/** An id must be a saved item of the chat's language; a form must hold no slot. A form that is
 * already saved as one word is accepted (code links it by form). A form that fits two or more saved
 * words, unless marked "new" (checked by newEntryProblems), is refused with their list, in lessons and in practice. Returns the problems that refuse the question. */
export function validateDeclared(store: Store, language: string, value: unknown): string[] {
  if (!Array.isArray(value)) return ["target must be a list of entries."];
  const problems: string[] = [];
  value.forEach((entry: unknown, i) => {
    const e = (entry && typeof entry === "object" ? entry : {}) as { id?: unknown; form?: unknown; new?: unknown };
    const hasId = e.id !== undefined, hasForm = e.form !== undefined;
    if (hasId === hasForm) { problems.push(`target entry ${i + 1} needs exactly one of id and form.`); return; }
    if (hasId) {
      const id = e.id as number;
      if (!Number.isInteger(id) || store.itemsByIds(language, [id]).length === 0)
        problems.push(`id ${String(e.id)} is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form.`);
      return;
    }
    if (!hasContent(e.form)) { problems.push(`target entry ${i + 1} has an empty form.`); return; }
    if (slotProblem(e.form, language)) {
      problems.push(`"${e.form}" is a pattern. Declare the fixed word or phrase it tests, and join the fixed words of a paired phrase with … ("一…就").`);
      return;
    }
    if (e.new === true) return;
    const fits = fitsOf(store, language, e.form as string);
    if (fits.length >= 2) problems.push(manyFitsNewRefusal(i + 1, e.form as string, savedList(fits)));
  });
  return problems;
}

/** The field for one language session. On `problem` it takes the place of the host's `target`. */
export function declaredField(store: Store, language: string): PluginToolField {
  return {
    name: "target",
    replace: true,
    schema: TARGET_SCHEMA as unknown as PluginToolField["schema"],
    validate: value => lessonTargetProblems(store, language, value),
  };
}

/** A lesson question's target: validateDeclared, then its meanings and "new" (newEntryProblems). */
export function lessonTargetProblems(store: Store, language: string, value: unknown): string[] {
  const problems = validateDeclared(store, language, value);
  return problems.length ? problems : newEntryProblems(store, language, value);
}

/** The refusal of a meaning on an id entry. `i` counts entries from 1, as the target checks do. */
export const meaningOnlyWithFormRefusal = (i: number) => `target entry ${i}: meaning goes only with form.`;

/** The checks of a target's meanings and "new", in practice and in lessons: "new" only with
 * a form and a meaning, a saved form with a meaning only with "new", "new" only on letters a saved word has, and a
 * meaning only with a form. A lesson runs it after validateDeclared. */
export function newEntryProblems(store: Store, language: string, target: unknown): string[] {
  return Array.isArray(target) ? target.flatMap((entry: unknown, i) => entryProblems(store, language, entry, i)) : [];
}

/** newEntryProblems for entry `i` (counted from 0). */
export function entryProblems(store: Store, language: string, entry: unknown, i: number): string[] {
  const { id, form, meaning, new: isNew } = (entry ?? {}) as { id?: unknown; form?: unknown; meaning?: unknown; new?: unknown };
  const problems: string[] = [];
  if ((isNew !== undefined && id !== undefined) || (isNew === true && !(typeof form === "string" && hasContent(meaning)))) problems.push(newOnlyWithMeaningRefusal(i + 1));
  else if (typeof form === "string" && hasContent(meaning)) {
    const fits = fitsOf(store, language, form);
    if (isNew !== true && fits.length) problems.push(alreadySavedRefusal(i + 1, form, savedList(fits)));
    else if (isNew === true && !fits.length) problems.push(notSavedNewRefusal(i + 1, form));
  }
  if (id !== undefined && meaning !== undefined) problems.push(meaningOnlyWithFormRefusal(i + 1));
  return problems;
}
