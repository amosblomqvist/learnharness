import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import { APPEARS_AS_ASK, APPEARS_AS_DESCRIPTION, PRACTICE_TARGET_DESCRIPTION, PRACTICE_TARGET_SCHEMA, broughtWords, practiceTargetProblems } from "../../../src/repository/questions/practice-target.ts";
import { NEW_DESCRIPTION } from "../../../src/repository/words/word-identity.ts";
import { DICTOGLOSS_TARGET_DESCRIPTION, dictoglossDefinition } from "../../../src/repository/questions/dictogloss.ts";
import { HINGE_TARGET_DESCRIPTION, hingeDefinition } from "../../../src/repository/questions/hinge-reading.ts";
import { STORY_APPEARS_AS_DESCRIPTION, STORY_TARGET_DESCRIPTION, storyDefinition } from "../../../src/repository/questions/story-relay.ts";
import { hingePayload } from "./hinge-fixtures.ts";
import { drillDefinition } from "../../../src/repository/questions/drill.ts";
import type { Store } from "../../../src/repository/store/store.ts";
import { tempStore } from "../helpers.ts";
import { TARGET_DESCRIPTION, TARGET_SCHEMA, lessonTargetProblems, newEntryProblems, validateDeclared } from "../../../src/repository/questions/declare.ts";
import { formKey } from "../../../src/repository/words/normalize.ts";

const answer = { modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, usage: null, fix: null, chat_id: "c1", occurred_at: "2026-11-15T00:00:00.000Z" };

/** A store with 碗, café and ir, which has the known spelling fui. */
async function setup(t: { after(fn: () => void): void }): Promise<{ store: Store; wan: number }> {
  const temp = await tempStore(); t.after(temp.dispose);
  const { itemIds } = await temp.store.saveBatch("c1", "b1", [
    { ref: "wan", language: "zh", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" },
    { ref: "cafe", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" },
    { ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" },
  ], [
    { ...answer, message_id: "m1", used_form: "碗", quote: "碗", item_ref: "wan" },
    { ...answer, message_id: "m2", used_form: "café", quote: "café", item_ref: "cafe" },
    { ...answer, message_id: "m3", used_form: "fui", quote: "fui", item_ref: "ir" },
  ]);
  return { store: temp.store, wan: itemIds[0]! };
}

it("takes {id}, {form} or {form, meaning}, and \"new\", in the schema of every practice type's target, with the drafted description", () => {
  const schema = Compile({ ...PRACTICE_TARGET_SCHEMA, description: PRACTICE_TARGET_DESCRIPTION } as never);
  for (const value of [[{ id: 1 }], [{ form: "当地" }], [{ form: "当地", meaning: "local" }], [{ id: 1, meaning: "x" }], [{ form: "ذهب", meaning: "gold", new: true }]]) assert.ok(schema.Check(value), JSON.stringify(value));
  for (const value of [[{ form: "当地", meaning: 1 }], [{ form: "当地", gloss: "local" }], [{ form: "ذهب", meaning: "gold", new: "yes" }]]) assert.equal(schema.Check(value), false, JSON.stringify(value));
  assert.equal(PRACTICE_TARGET_DESCRIPTION, 'One entry each: {"id": 12} for a saved item (ids come from due_items and lookup_items), or {"form": "当地", "meaning": "local"} for a word the learner brings that isn\'t saved yet, with its dictionary form and a short meaning; the app saves it. For a word with the letters of a saved item and an unrelated meaning, add "new": true, such as {"form": "ذهب", "meaning": "gold", "new": true}. Join the fixed words of a paired phrase with … ("一…就"). To test a pattern, put its closest fixed word.');
  assert.equal(PRACTICE_TARGET_SCHEMA.items.properties.new.description, "true for a word whose letters are saved with an unrelated meaning. Only with form and meaning, and only when lookup_items finds those letters.");
  assert.deepEqual(drillDefinition.problemSchema.properties.target.items, PRACTICE_TARGET_SCHEMA.items, "the drill's target takes the same entries");
  assert.equal(drillDefinition.problemSchema.properties.target.description, 'REQUIRED. The one to 3 words or fixed phrases of the language being learned that this drill tests. One entry each: {"id": 12} for a saved item (ids come from due_items and lookup_items), or {"form": "当地", "meaning": "local"} for a word the learner brings that isn\'t saved yet, with its dictionary form and a short meaning; the app saves it. For a word with the letters of a saved item and an unrelated meaning, add "new": true, such as {"form": "ذهب", "meaning": "gold", "new": true}. To test a pattern, put its closest fixed word.');
  for (const definition of [dictoglossDefinition, hingeDefinition, storyDefinition])
    assert.equal((definition.problemSchema.properties.target.items.properties as Record<string, { description?: string }>).new!.description, PRACTICE_TARGET_SCHEMA.items.properties.new.description, "the derived schemas inherit it");
});

it("refuses a word that isn't saved without a meaning and a meaning on an id, and accepts a saved word by its form, known spelling or mark variant with or without a meaning", async t => {
  const { store, wan } = await setup(t);
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ form: "当地" }]), ['target entry 1 is a word that isn\'t saved, so it needs a short meaning: {"form": "当地", "meaning": "…"}.']);
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ id: wan }, { form: "当地", meaning: " " }]), ['target entry 2 is a word that isn\'t saved, so it needs a short meaning: {"form": "当地", "meaning": "…"}.'], "a blank meaning is none");
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ form: "当地", meaning: "local" }]), []);
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ id: wan, meaning: "bowl" }]), ["target entry 1: meaning goes only with form."]);
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ form: "碗" }, { form: "米饭", meaning: "rice" }]), [], "a saved form needs no meaning");
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ form: "碗", meaning: "bowl" }]),
    ['target entry 1: "碗" is already saved: [1] 碗 "bowl". Use its id. For another word with the same letters, add "new": true.'], "a saved form with a meaning is refused with the list");
  assert.deepEqual(practiceTargetProblems(store, "es", [{ form: "fui" }, { form: "ca\u00ADfé" }]), [], "a known spelling and a mark variant (a soft hyphen) are saved words");
  assert.deepEqual(practiceTargetProblems(store, "es", [{ form: "cafe" }]), ['target entry 1 is a word that isn\'t saved, so it needs a short meaning: {"form": "cafe", "meaning": "…"}.'], "an accent variant is another word");
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ id: 999 }]), ["id 999 is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form."], "the target checks still apply");
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ form: "当地", meaning: "local" }, { form: "当地", meaning: "here" }]), ["target entry 2 repeats an earlier entry."]);
});

it("lists the {form, meaning} entries of a target, the words a pose brings", () => {
  assert.deepEqual(broughtWords([{ id: 1 }, { form: "碗" }, { form: " 当地 ", meaning: " local " }, { form: "一…就", meaning: "as soon as" }, { form: "x", meaning: " " }, null, "y", { form: "ذهب", meaning: "gold", new: true }]),
    [{ form: "当地", meaning: "local", new: false }, { form: "一…就", meaning: "as soon as", new: false }, { form: "ذهب", meaning: "gold", new: true }]);
  assert.deepEqual(broughtWords(undefined), []);
});

it("a declared form that is only a letter-mark variant of a saved word is a new word and needs its meaning, while one that differs by optional marks is the saved word", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const answer = { modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, usage: null, fix: null, chat_id: "c1", occurred_at: "2026-11-15T00:00:00.000Z" };
  for (const [language, form] of [["tr", "su"], ["ar", "أكل"]] as const)
    await store.saveBatch("c1", form, [{ ref: "x", language, kind: "word", form, form_key: form, meaning: "m" }], [{ ...answer, used_form: form, quote: form, message_id: form, item_ref: "x" }]);
  assert.deepEqual(practiceTargetProblems(store, "tr", [{ form: "şu" }]), ['target entry 1 is a word that isn\'t saved, so it needs a short meaning: {"form": "şu", "meaning": "…"}.']);
  assert.deepEqual(practiceTargetProblems(store, "ar", [{ form: "أَكَلَ" }]), [], "Arabic vowel marks dropped");
});

it("the dictogloss, hinge and story target entries take appears_as, the drill's do not, and an empty one is refused", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const checker = (schema: unknown) => { const compiled = Compile(schema as never); return { Check: (value: unknown): boolean => compiled.Check(value) }; };
  const dictogloss = checker(dictoglossDefinition.problemSchema), hinge = checker(hingeDefinition.problemSchema);
  const story = checker(storyDefinition.problemSchema), drill = checker(drillDefinition.problemSchema);
  const named = { form: "essen", meaning: "to eat", appears_as: "esse" };
  assert.ok(dictogloss.Check({ target: [named], passage: { text: "Ich esse ihn jetzt.", language: "de" } }));
  assert.equal(dictogloss.Check({ target: [{ ...named, appears_as: 3 }], passage: { text: "Ich esse ihn jetzt.", language: "de" } }), false, "appears_as is text");
  const hinged = hingePayload([{ id: 1, appears_as: "Haus" }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }]);
  assert.ok(hinge.Check(hinged));
  assert.equal(hinge.Check({ ...hinged, target: [{ id: 1, pronunciation: "x" }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }] }), false, "the hinge reading still refuses a pronunciation");
  assert.ok(story.Check({ target: [{ id: 1, appears_as: "aime" }], form: "write_cued", cue: "to love", story: [], line: "Paul arrive.", start: "Il" }));
  assert.ok(drill.Check({ form: "write_cued", target: [{ id: 1 }] }));
  assert.equal(drill.Check({ form: "write_cued", target: [{ id: 1, appears_as: "esse" }] }), false, "the drill refuses the field");
  assert.equal(APPEARS_AS_DESCRIPTION, 'The word exactly as it stands in the text, when that is not its saved form: with its endings or attached words ("esse" for essen, "Haus" for das Haus, "öğrenciyim" for öğrenci), as several words ("जाती हैं"), or in another script of the language (ねこ for 猫). For a word split inside a sentence, write its parts with … between them ("kaufe … ein"). Leave it out when the word stands in its saved form.');
  assert.equal(APPEARS_AS_ASK, 'When a word stands in another form, name that form in "appears_as".');
  assert.equal(STORY_APPEARS_AS_DESCRIPTION, 'The form the word takes in payload.modelSolution, when that is not its saved form ("aime" for aimer). The cue, your line and the start must not hold it.');
  const items = (schema: { properties: { target: { items: { properties: Record<string, { description?: string }> } } } }) => schema.properties.target.items.properties;
  assert.equal(items(dictoglossDefinition.problemSchema as never).appears_as!.description, APPEARS_AS_DESCRIPTION);
  assert.equal(items(hingeDefinition.problemSchema as never).appears_as!.description, APPEARS_AS_DESCRIPTION);
  assert.equal(items(storyDefinition.problemSchema as never).appears_as!.description, STORY_APPEARS_AS_DESCRIPTION);
  assert.ok(DICTOGLOSS_TARGET_DESCRIPTION.endsWith(' Add "pronunciation" to each entry. When a word stands in another form, name that form in "appears_as".'));
  assert.ok(HINGE_TARGET_DESCRIPTION.endsWith(' To test a pattern, put its closest fixed word. When a word stands in another form, name that form in "appears_as".'));
  assert.ok(STORY_TARGET_DESCRIPTION.endsWith(' Add "pronunciation" to each entry. Name in "appears_as" the form the word takes in payload.modelSolution when it is not its saved form.'));
  assert.deepEqual(practiceTargetProblems(store, "de", [{ ...named, appears_as: " " }]), ["target entry 1: appears_as is empty. Leave it out, or give it."]);
  assert.deepEqual(practiceTargetProblems(store, "de", [{ form: "gehen", meaning: "to go" }, { ...named, appears_as: "" }]), ["target entry 2: appears_as is empty. Leave it out, or give it."]);
  assert.deepEqual(practiceTargetProblems(store, "de", [named]), []);
});

// ─── A form that fits several saved words ─────────────────────────────
/** Saves these `[language, form, meaning]` words, each with one answer, in order. */
async function words(t: { after(fn: () => void): void }, list: [string, string, string][]): Promise<Store> {
  const temp = await tempStore(); t.after(temp.dispose);
  for (const [i, [language, form, meaning]] of list.entries()) await temp.store.saveBatch("c1", `w${i}`, [{ ref: "w", language, kind: "word", form, form_key: formKey(form, language), meaning }],
    [{ ...answer, message_id: `w${i}`, used_form: form, quote: form, item_ref: "w" }]);
  return temp.store;
}

it("a bare form that fits two saved words is refused with the list, in a lesson and in a practice question", async t => {
  const ar = await words(t, [["ar", "ذهب", "went"], ["ar", "ذهب", "gold"]]);
  assert.deepEqual(validateDeclared(ar, "ar", [{ form: "ذهب" }]),
    ['target entry 1: "ذهب" fits more than one saved item: [1] ذهب "went", [2] ذهب "gold". Use the id of the one this question tests, or add "meaning" and "new": true for another word.'], "one text everywhere");
  assert.deepEqual(practiceTargetProblems(ar, "ar", [{ form: "ذهب" }]),
    ['target entry 1: "ذهب" fits more than one saved item: [1] ذهب "went", [2] ذهب "gold". Use the id of the one this question tests, or add "meaning" and "new": true for another word.']);
  assert.deepEqual(validateDeclared(ar, "ar", [{ id: 2 }]), [], "an id is accepted");
  const ru = await words(t, [["ru", "за́мок", "castle"], ["ru", "замо́к", "lock"]]);
  assert.deepEqual(practiceTargetProblems(ru, "ru", [{ form: "замок" }]),
    ['target entry 1: "замок" fits more than one saved item: [1] за́мок "castle", [2] замо́к "lock". Use the id of the one this question tests, or add "meaning" and "new": true for another word.']);
});

it("a lesson entry marked new passes the several-fits check and the entry check takes it; a bare form that fits two saved words is refused with the text that offers new", async t => {
  const ar = await words(t, [["ar", "ذهب", "went"], ["ar", "ذهب", "gold"]]);
  assert.deepEqual(validateDeclared(ar, "ar", [{ form: "ذهب", new: true }]), [], "the several-fits check leaves new to the entry check");
  assert.deepEqual(newEntryProblems(ar, "ar", [{ form: "ذهب", new: true }]), ['target entry 1: "new" goes only with form and meaning.']);
  assert.deepEqual(newEntryProblems(ar, "ar", [{ form: "ذهب", meaning: "ring", new: true }]), []);
  assert.deepEqual(validateDeclared(ar, "ar", [{ form: "ذهب" }]), ['target entry 1: "ذهب" fits more than one saved item: [1] ذهب "went", [2] ذهب "gold". Use the id of the one this question tests, or add "meaning" and "new": true for another word.']);
});

it("a lesson target takes a meaning and new by the practice rules: a saved form with a meaning needs new, new needs saved letters, a meaning goes only with a form, and a form with one fit or an unsaved form with a meaning is accepted", async t => {
  const store = await words(t, [["ar", "ذهب", "went"], ["zh", "碗", "bowl"]]);
  const lesson = (value: unknown, language = "ar") => lessonTargetProblems(store, language, value);
  assert.deepEqual(lesson([{ form: "ذهب" }]), [], "one fit");
  assert.deepEqual(lesson([{ form: "ذهب", meaning: "gold" }]), ['target entry 1: "ذهب" is already saved: [1] ذهب "went". Use its id. For another word with the same letters, add "new": true.']);
  assert.deepEqual(lesson([{ form: "ذهب", meaning: "gold", new: true }]), []);
  assert.deepEqual(lesson([{ form: "بركة", meaning: "pool", new: true }]), ['target entry 1: no saved item has the letters of "بركة". Send it without "new".']);
  assert.deepEqual(lesson([{ id: 1, meaning: "x" }]), ["target entry 1: meaning goes only with form."]);
  assert.deepEqual(lesson([{ id: 1, new: true }]), ['target entry 1: "new" goes only with form and meaning.']);
  assert.deepEqual(lesson([{ form: "بركة", meaning: "pool" }]), [], "an unsaved form with a meaning");
  assert.deepEqual(lesson([{ form: "碗" }], "zh"), []);
  const items = (TARGET_SCHEMA.items as { properties: Record<string, unknown> }).properties;
  assert.deepEqual(items.meaning, { type: "string" });
  assert.deepEqual(items.new, { type: "boolean", description: NEW_DESCRIPTION });
  assert.equal(Compile(TARGET_SCHEMA as never).Check([{ form: "ذهب", meaning: "gold", new: true }]), true);
});

it("a bare form that fits one saved word is accepted as before, Mandarin included", async t => {
  const store = await words(t, [["de", "Schloss", "castle"], ["zh", "碗", "bowl"]]);
  assert.deepEqual(practiceTargetProblems(store, "de", [{ form: "Schloss" }]), []);
  assert.deepEqual(practiceTargetProblems(store, "zh", [{ form: "碗" }]), []);
  assert.deepEqual(validateDeclared(store, "zh", [{ form: "碗" }]), []);
});

it("the lesson target description asks for the id when a form fits more than one saved item, and for a meaning and new for another word with saved letters", () => {
  assert.ok(TARGET_DESCRIPTION.includes('in its dictionary form. When a form fits more than one saved item, use the id of the one the question tests. For a word with the letters of a saved item and an unrelated meaning, add its meaning and "new": true, such as {"form": "ذهب", "meaning": "gold", "new": true}; the app saves it. Join the fixed words'));
});

// ─── "new": true ────────────────────────────────────────────────────────
it("a saved form with a meaning is refused with the list, \"new\" goes only with form and meaning beside saved letters, and a form marked new beside a saved word is accepted", async t => {
  const de = await words(t, [["de", "Schloss", "castle"]]);
  assert.deepEqual(practiceTargetProblems(de, "de", [{ form: "Schloss", meaning: "lock" }]),
    ['target entry 1: "Schloss" is already saved: [1] Schloss "castle". Use its id. For another word with the same letters, add "new": true.']);
  assert.deepEqual(practiceTargetProblems(de, "de", [{ form: "Schloss", meaning: "lock", new: true }]), []);
  assert.deepEqual(practiceTargetProblems(de, "de", [{ id: 1, new: true }]), ['target entry 1: "new" goes only with form and meaning.']);
  assert.deepEqual(practiceTargetProblems(de, "de", [{ form: "Schloss", new: true }]), ['target entry 1: "new" goes only with form and meaning.']);
  assert.deepEqual(practiceTargetProblems(de, "de", [{ form: "Burg", meaning: "castle", new: true }]), ['target entry 1: no saved item has the letters of "Burg". Send it without "new".']);
  assert.deepEqual(practiceTargetProblems(de, "de", [{ form: "Burg", meaning: "castle" }]), [], "sent again without new, a normal brought word");
  const ru = await words(t, [["ru", "за́мок", "castle"]]);
  assert.deepEqual(practiceTargetProblems(ru, "ru", [{ form: "замо́к", meaning: "lock", new: true }]), []);
  const ar = await words(t, [["ar", "ذهب", "went"], ["ar", "ذهب", "gold"]]);
  assert.deepEqual(practiceTargetProblems(ar, "ar", [{ form: "ذهب", meaning: "ring", new: true }]), [], "a form marked new passes the several-fits check");
  assert.deepEqual(validateDeclared(ar, "ar", [{ form: "ذهب", new: true }]), [], "validateDeclared leaves it to the entry check");
});
