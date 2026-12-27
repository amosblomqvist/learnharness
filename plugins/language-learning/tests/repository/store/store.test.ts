import { declaredIds } from "../../../src/repository/extraction/pipeline.ts";
import { itemOf } from "../../../src/repository/words/word-match.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { PluginStorage } from "learnharness-plugin-api";
import { LIMITS, RepositoryFull } from "../../../src/repository/store/files.ts";
import path from "node:path";
import { it } from "node:test";
import { Store } from "../../../src/repository/store/store.ts";
import fs from "node:fs";
import { MOVED_REASON, correctLevels, levelBounds, wordStates } from "../../../src/repository/ladder/abilities.ts";
import { addMeaning, markForReview, storageIn, tempDir, tempStore } from "../helpers.ts";
import { formKey, mixedScripts } from "../../../src/repository/words/normalize.ts";

const evidence = { modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: "casa", usage: null, quote: "mi casa", fix: null,
  chat_id: "c1", message_id: "m1", occurred_at: "2026-11-15T00:00:00.000Z" };

const read = (dir: string, name: string) => fs.readFileSync(path.join(dir, "repository", name), "utf8");
const files = (dir: string) => fs.readdirSync(path.join(dir, "repository")).sort();
/** Every file's text but the list of sessions asked to be removed, which names them on purpose. */
const records = (dir: string) => files(dir).map(name => (name === "retry.json" ? JSON.stringify({ ...JSON.parse(read(dir, name)), removing: undefined }) : read(dir, name))).join("\n");

async function withItem(store: Store): Promise<number> {
  const { itemIds } = await store.saveBatch("c1", "m1", [{ ref: "a", language: "es", kind: "word", form: "Casa", form_key: "casa", meaning: "house" }],
    [{ ...evidence, item_ref: "a" }]);
  return itemIds[0]!;
}

it("keys words by language and form; two words may share a form", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await rawWords(store, "es", [["casa", "house"], ["Casa", "a firm"]]);
  assert.deepEqual(store.itemsIn("es").map(i => i.meaning), ["house", "a firm"], "the second casa is saved");
  await rawWords(store, "pt", [["casa", "house"]]);
  assert.equal(store.itemByKey("es", "casa")?.meaning, "house");
  assert.equal(store.itemByKey("fr", "casa"), undefined);
  assert.deepEqual(store.itemsByIds("es", [1, 2, 3, 99]).map(i => i.id), [1, 2]);
});

it("requires claim xor evidence, used_form for evidence only, fix only for mistakes", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  const none = { modality: null, task: null, help: null, outcome: null, used_form: null, fix: null };
  const save = (extra: object) => store.saveBatch("c1", JSON.stringify(extra), [], [{ ...evidence, message_id: "m2", item_id: item, ...extra }]);
  await assert.rejects(save({ claim: "knows" }), "a claim carries no answer");
  await assert.rejects(save({ used_form: null }), "an answer has a used form");
  await assert.rejects(save({ fix: "casa" }), "a right answer has no fix");
  await save({ ...none, claim: "dont_know" });
  await save({ outcome: "wrong", used_form: "caza", quote: "caza", fix: "casa", message_id: "m3" });
  assert.equal(store.allObservations(item).length, 3);
});

it("never reuses observation ids, also after a purge and a reopening, and exposes the newest assessment", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  await store.saveBatch("gone", "m2", [], [{ ...evidence, chat_id: "gone", message_id: "m2", item_id: item }]);
  const removed = Math.max(...store.allObservations(item).map(o => o.id));
  await store.purgeChat("gone");
  const again = await Store.open(storageIn(dir));
  await again.saveBatch("c1", "m3", [], [{ ...evidence, message_id: "m3", item_id: item }]);
  assert.ok(Math.max(...again.allObservations(item).map(o => o.id)) > removed);
  const base = { item_id: item, reason: "r", weak_points: null, trigger: "threshold" as const, model: "p/m", last_observation_id: 1, created_at: "2026-11-15T00:00:00.000Z" };
  await again.saveAssessment({ ...base, level: "recognizes" }, [], undefined);
  await again.saveAssessment({ ...base, level: "produces" }, [], "a home");
  assert.equal(again.currentAssessment(item)!.level, "produces");
  assert.equal(again.item(item)!.meaning, "house; a home");
});

it("saves nothing of a batch with a row it refuses", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await assert.rejects(store.saveBatch("c1", "m1", [{ ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }],
    [{ ...evidence, item_ref: "a" }, { ...evidence, item_ref: "missing" }]));
  assert.equal(store.itemSummaries(null).length, 0);
  assert.equal(store.batchState("c1", "m1"), undefined, "a refused batch is not marked saved");
});

it("creates a version 1 repository under repository/, counting answers toward reliable from its creation, and opens it again as it is", async t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const created = Date.parse("2026-12-01T09:30:00.000Z");
  const store = await Store.open(storageIn(dir), { now: () => created });
  assert.equal(store.reliableSince(), "2026-12-01T09:30:00.000Z");
  assert.deepEqual(JSON.parse(read(dir, "format.json")), { version: 1, createdAt: "2026-12-01T09:30:00.000Z" });
  const again = await Store.open(storageIn(dir), { now: () => created + 86_400_000 });
  assert.equal(again.reliableSince(), "2026-12-01T09:30:00.000Z", "a second open keeps the creation time");
  assert.deepEqual(files(dir), ["format.json"], "nothing else is written before there is something to save");
});

it("refuses a newer repository, a row it does not understand and a missing format.json, and rewrites nothing", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  await withItem(store);
  const snapshot = () => files(dir).map(name => [name, read(dir, name)]);
  const refused = async (change: () => void, message: RegExp) => {
    const saved = snapshot();
    change();
    const changed = snapshot();
    await assert.rejects(Store.open(storageIn(dir)), message);
    assert.deepEqual(snapshot(), changed, "nothing is rewritten");
    for (const name of files(dir)) fs.rmSync(path.join(dir, "repository", name));
    for (const [name, text] of saved) fs.writeFileSync(path.join(dir, "repository", name!), text!);
  };
  await refused(() => fs.writeFileSync(path.join(dir, "repository", "format.json"), '{"version":2,"createdAt":"2026-12-01T00:00:00.000Z"}\n'), /names version 2/);
  await refused(() => fs.appendFileSync(path.join(dir, "repository", "observations.jsonl"), '{"op":"x","surprise":true}\n'), /observations\.jsonl has a row this version does not understand/);
  await refused(() => fs.rmSync(path.join(dir, "repository", "format.json")), /format\.json is missing/);
});

it("allows one observation per item and message: a message seen again adds nothing", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  const due = store.schedule(item)!.due;
  // An edited message comes back under a new batchId with the same message id.
  await store.saveBatch("c1", "edited", [], [{ ...evidence, quote: "casa", outcome: "wrong", fix: "casa", item_id: item }]);
  assert.deepEqual(store.allObservations(item).map(o => o.quote), ["mi casa"], "no second observation");
  assert.equal(store.schedule(item)!.due, due, "no second rating");
  await store.saveBatch("c1", "b2", [], [{ ...evidence, message_id: "m2", item_id: item }]);
  assert.equal(store.allObservations(item).length, 2);
});

it("saves a batch once: the same batchId again adds no observations and no rating", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = (ref: string) => ({ ref, language: "es", kind: "word" as const, form: "perro", form_key: "perro", meaning: "dog" });
  const observation = (message_id: string) => ({ ...evidence, message_id, used_form: "perro", quote: "perro", item_ref: "p" });
  const first = await store.saveBatch("c1", "batch-1", [item("p")], [observation("m1")]);
  assert.equal(first.already, false);
  const schedule = { ...store.schedule(first.itemIds[0]!)! };
  const again = await store.saveBatch("c1", "batch-1", [item("p")], [observation("m1"), observation("m2")]);
  assert.equal(again.already, true);
  const [saved] = store.itemSummaries("es");
  assert.equal(store.itemSummaries("es").length, 1);
  assert.equal(saved!.observation_count, 1);
  assert.deepEqual({ ...store.schedule(saved!.id)! }, schedule);
  assert.equal(store.batchState("c1", "batch-1")?.outcome, "saved");
});

// Strikes are kept by the batch's first message, not by batchId, and crashes in a row count apart.
it("counts strikes by the batch's first message, so a batch that grows keeps its count, and skips it after the limit", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  assert.equal(store.batchState("c1", "b1"), undefined);
  assert.equal(await store.recordBatchFailure("c1", "b1", "m1", "rejected", 3), "retry");
  assert.equal(await store.recordBatchFailure("c1", "b1+", "m1", "rejected", 3), "retry", "the batch grew: a new batchId, the same first message");
  assert.deepEqual(store.batchStrikes("c1", "m1"), { failures: 2, crashes: 0 });
  assert.equal(await store.recordBatchFailure("c1", "b2", "m5", "rejected", 3), "retry", "another first message has its own count");
  assert.equal(await store.recordBatchFailure("c2", "b3", "m1", "rejected", 3), "retry", "another chat has its own count");
  assert.equal(await store.recordBatchFailure("c1", "b1++", "m1", "rejected", 3), "skipped");
  assert.equal(store.batchState("c1", "b1++")?.outcome, "skipped");
  assert.equal((await store.saveBatch("c1", "b1++", [], [])).already, true, "a skipped batch is not saved later");
});

it("skips a batch after the same worker crash three times in a row; a rejected answer between them ends the run", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  assert.equal(await store.recordBatchFailure("c1", "b1", "m1", "crash", 3), "retry");
  assert.equal(await store.recordBatchFailure("c1", "b1", "m1", "crash", 3), "retry");
  assert.equal(await store.recordBatchFailure("c1", "b1", "m1", "rejected", 3), "retry");
  assert.deepEqual(store.batchStrikes("c1", "m1"), { failures: 1, crashes: 0 });
  for (let i = 0; i < 2; i++) assert.equal(await store.recordBatchFailure("c1", "b1", "m1", "crash", 3), "retry");
  assert.equal(await store.recordBatchFailure("c1", "b1", "m1", "crash", 3), "skipped");
  assert.deepEqual([...store.skippedBatches()], [["c1", 1]], "shown under Skipped batches");
});

it("saves a second word with the same key when a batch brings one (v6)", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const casa = { ref: "a", language: "es", kind: "word" as const, form: "casa", form_key: "casa", meaning: "house" };
  const [id] = (await store.saveBatch("c1", "b1", [casa], [{ ...evidence, item_ref: "a" }])).itemIds;
  const [second] = (await store.saveBatch("c1", "b2", [{ ...casa, meaning: "home" }], [{ ...evidence, message_id: "m2", item_ref: "a" }])).itemIds;
  assert.notEqual(second, id, "two ids");
  assert.deepEqual([store.item(id!)!.meaning, store.item(second!)!.meaning], ["house", "home"]);
  assert.equal(store.allObservations(id!).length, 1);
  assert.equal(store.allObservations(second!).length, 1);
});

it("stores a usage note on evidence and on claims", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  await store.saveBatch("c1", "m2", [], [
    { ...evidence, message_id: "m2", usage: "casa + de + owner", item_id: item },
    { ...evidence, modality: null, task: null, help: null, outcome: null, claim: "asked_meaning", used_form: null, usage: "en casa", message_id: "m3", item_id: item },
  ]);
  assert.deepEqual(store.allObservations(item).map(o => o.usage), ["en casa", "casa + de + owner", null]);
});

it("remembers a spelling only from a right answer that differs from the form", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const ir = { ref: "ir", language: "es", kind: "word" as const, form: "ir", form_key: "ir", meaning: "to go" };
  const said = (message_id: string, used_form: string | null, outcome: string | null, extra: object = {}) =>
    ({ ...evidence, message_id, used_form, outcome, quote: used_form ?? "no sé", fix: outcome === "right" || outcome === null ? null : "fui", ...extra });
  const { itemIds: [id] } = await store.saveBatch("c1", "m1", [ir], [
    { ...said("m1", "Fui", "right"), item_ref: "ir" },
    { ...said("m2", "fue", "partial"), item_ref: "ir" },
    { ...said("m3", "va", "wrong"), item_ref: "ir" },
    { ...said("m4", "IR", "right"), item_ref: "ir" }, // the form itself
    { ...said("m5", "vamos", "right", { help: "hinted" }), item_ref: "ir" }, // help still counts
    { ...said("m6", null, null, { modality: null, task: null, help: null, claim: "knows" }), item_ref: "ir" },
  ]);
  assert.deepEqual(store.aliases(id!), ["Fui", "vamos"]);
  const spellings = store.spellings("es").map(s => [s.key, s.item_id, s.alias]);
  assert.deepEqual(spellings, [["ir", id, null], ["fui", id, "Fui"], ["vamos", id, "vamos"]]);
});

it("remembers no spelling from a used form of several words when the item's own form is one word, as einkaufen from \"kaufe ich heute im Supermarkt ein\", and still saves the answer with that used form; an item of several words, a one-word used form and a script written without spaces are as before", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const word = (ref: string, language: string, form: string) => ({ ref, language, kind: (/\s/.test(form) ? "expression" : "word") as "word" | "expression", form, form_key: form.toLocaleLowerCase(language), meaning: ref });
  const right = (message_id: string, item_ref: string, used_form: string) => ({ ...evidence, message_id, used_form, quote: used_form, item_ref });
  const { itemIds: [einkaufen, zumBeispiel, strasse, gehen, klein, mian] } = await store.saveBatch("c1", "b1", [
    word("einkaufen", "de", "einkaufen"), word("zum Beispiel", "de", "zum Beispiel"), word("die Straße", "de", "die Straße"), word("gehen", "de", "gehen"), word("klein", "de", "klein"), word("mian", "zh", "羊肉面"),
  ], [
    right("m1", "einkaufen", "  kaufe ich heute im Supermarkt ein "),
    right("m2", "zum Beispiel", "zum  Beispiel heute"),
    right("m3", "die Straße", "der Straße"),
    right("m4", "gehen", "ging"),
    right("m5", "klein", " kleine "),
    right("m6", "mian", "羊肉 麵"),
  ]);
  assert.deepEqual(store.aliases(einkaufen!), [], "einkaufen / kaufe ich heute im Supermarkt ein: no spelling");
  const [saved] = store.allObservations(einkaufen!);
  assert.deepEqual([saved!.outcome, saved!.used_form], ["right", "  kaufe ich heute im Supermarkt ein "], "the answer is still saved right with its used form");
  assert.ok(store.schedule(einkaufen!), "and still rated");
  assert.deepEqual(store.aliases(zumBeispiel!), ["zum Beispiel heute"], "an item of several words keeps a spelling of several words");
  assert.deepEqual(store.aliases(strasse!), ["der Straße"], "die Straße keeps one too");
  assert.deepEqual(store.aliases(gehen!), ["ging"], "a one-word used form, as before");
  assert.deepEqual(store.aliases(klein!), ["kleine"], "a one-word used form with spaces around it, as before");
  assert.deepEqual(store.aliases(mian!), ["羊肉 麵"], "a script written without spaces is not caught by the space");
});

it("a marked spelling that ends in an apostrophe, straight or curly, is not refused for it, so \"perche'\" is saved for perché; any other punctuation at the end or the start is still refused", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const word = (ref: string, form: string) => ({ ref, language: "it", kind: "word" as const, form, form_key: form, meaning: ref });
  const right = (message_id: string, item_ref: string, used_form: string) => ({ ...evidence, message_id, used_form, quote: used_form, item_ref, spelling: true });
  const forms = [["why", "perché"], ["because", "poiché"], ["coffee", "caffè"], ["also", "anche"], ["then", "allora"]] as const;
  const { itemIds } = await store.saveBatch("c1", "b1", forms.map(([ref, form]) => word(ref, form)), [
    right("m1", "why", "perche'"), right("m2", "because", "poiche\u2019"), right("m3", "coffee", "caffe."), right("m4", "also", "anche!"), right("m5", "then", "'allora"),
  ]);
  const aliases = itemIds.map(id => store.aliases(id));
  assert.deepEqual(aliases, [["perche'"], ["poiche\u2019"], [], [], []], "perche' and poiche’ saved; a full stop, an exclamation mark and a leading apostrophe refused");
});

it("remembers a spelling only when the background check marks it, refuses a marked one that is romanised, mixes scripts, holds a space the word lacks, starts or ends with punctuation or equals the word after markFold, and keeps the spellings saved before", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const word = (ref: string, language: string, form: string) => ({ ref, language, kind: "word" as const, form, form_key: form.toLocaleLowerCase(language), meaning: ref });
  const right = (message_id: string, item_ref: string, used_form: string, spelling: boolean) => ({ ...evidence, message_id, used_form, quote: used_form, item_ref, spelling });
  const forms = [["schön", "de", "schön"], ["gehen", "de", "gehen"], ["querer", "es", "querer"], ["hakkyo", "ko", "학교"], ["trem", "pt", "o trem"], ["futari", "ja", "二人"],
    ["moloko", "ru", "молоко"], ["chumon", "ja", "ご注文は"], ["unpo", "it", "un po' di"], ["hisab", "ar", "الحساب"], ["yoroshiku", "ja", "どうぞ よろしく"], ["bowuguan", "zh", "博物馆"]] as const;
  const { itemIds } = await store.saveBatch("c1", "b1", forms.map(([ref, language, form]) => word(ref, language, form)), [
    right("m1", "schön", "schoen", true),
    right("m2", "gehen", "ging", false),
    right("m3", "querer", "quiero", false),
    right("m4", "hakkyo", "학교에", false),
    right("m5", "trem", "comboio", false),
    right("m6", "futari", "futari", true),
    right("m7", "moloko", "молокo", true),
    right("m8", "chumon", "ご注文は?", true),
    right("m9", "unpo", "un po' d'", true),
    right("m10", "hisab", "الحسـاب", true),
    right("m11", "yoroshiku", "どうぞよろしく", true),
    right("m12", "bowuguan", "bówùguǎn", true),
  ]);
  const aliases = Object.fromEntries(forms.map(([ref], i) => [ref, store.aliases(itemIds[i]!)]));
  assert.deepEqual(aliases.schön, ["schoen"], "marked");
  assert.deepEqual(aliases.gehen, [], "another form, not marked");
  assert.deepEqual([aliases.querer, aliases.hakkyo, aliases.trem], [[], [], []], "not marked");
  assert.deepEqual(aliases.futari, [], "romanised");
  assert.deepEqual(aliases.moloko, [], "mixed scripts");
  assert.deepEqual(aliases.chumon, [], "punctuation at the end");
  assert.deepEqual(aliases.unpo, ["un po' d'"], "an apostrophe at the end is no reason to refuse");
  assert.deepEqual(aliases.hisab, [], "the same after markFold");
  assert.deepEqual(aliases.yoroshiku, ["どうぞよろしく"], "a script written without spaces");
  assert.deepEqual(aliases.bowuguan, [], "a pinyin answer is no spelling, even marked");
  assert.deepEqual(store.allObservations(itemIds[1]!).map(o => [o.outcome, o.used_form]), [["right", "ging"]], "the answer is still saved right with its used form");
  assert.deepEqual(store.allObservations(itemIds[0]!).map(o => Object.keys(o).includes("spelling")), [false], "the mark is not stored");
});

it("the mixed-script check counts kanji, kana, hangul and bopomofo as one script", () => {
  assert.equal(mixedScripts("食べる"), false);
  assert.equal(mixedScripts("ネコ"), false);
  assert.equal(mixedScripts("молокo"), true);
  assert.equal(mixedScripts("schoen"), false);
  assert.equal(mixedScripts("Tシャツ"), true);
});

it("never remembers a picked option as a spelling, and saves the rest of the observation", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const nihao = { ref: "nihao", language: "zh", kind: "word" as const, form: "你好", form_key: "你好", meaning: "hello" };
  const { itemIds: [id] } = await store.saveBatch("c1", "m1", [nihao], [
    { ...evidence, modality: "read", task: "options", used_form: "Hello", quote: "Hello", item_ref: "nihao" },
  ]);
  assert.deepEqual(store.aliases(id!), []);
  assert.deepEqual(store.spellings("zh").map(s => s.key), ["你好"]);
  const [saved] = store.allObservations(id!);
  assert.deepEqual([saved!.modality, saved!.task, saved!.outcome, saved!.used_form], ["read", "options", "right", "Hello"]);
  assert.ok(store.schedule(id!), "the pick is still rated");
});

it("never remembers a typed meaning as a spelling: only a written or spoken answer teaches one", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const mian = { ref: "mian", language: "zh", kind: "expression" as const, form: "我要一碗面", form_key: "我要一碗面", meaning: "I want a bowl of noodles" };
  const said = (message_id: string, modality: string, used_form: string) => ({ ...evidence, message_id, modality, task: "cued_recall", used_form, quote: used_form, item_ref: "mian" });
  const { itemIds: [id] } = await store.saveBatch("c1", "m1", [mian], [
    said("m1", "read", "I want a bowl of noodles"),
    said("m2", "heard", "I want one bowl of noodles"),
    said("m3", "wrote", "我要一碗麵"),
  ]);
  assert.deepEqual(store.aliases(id!), ["我要一碗麵"], "the typed meanings teach nothing, the written variant does");
  assert.equal(store.allObservations(id!).length, 3, "the read and heard answers are still saved");
});

it("remembers a right hear_type drill answer as a spelling only when the learner wrote the language; a purge keeps a spelling only on such an answer", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const mian = { ref: "mian", language: "zh", kind: "expression" as const, form: "我要一碗面", form_key: "我要一碗面", meaning: "I want a bowl of noodles" };
  const hearType = (chat: string, message_id: string, modality: string, used_form: string) => ({ ...evidence, chat_id: chat, message_id, modality, task: "cued_recall", used_form, quote: used_form, question_form: "hear_type" });
  const { itemIds: [id] } = await store.saveBatch("c1", "m1", [mian], [
    { ...hearType("c1", "m1", "wrote", "我要一碗麵"), item_ref: "mian" },
    // The learner typed the English meaning: the extractor says heard, so it is no spelling.
    { ...hearType("c1", "m2", "heard", "I want noodles"), item_ref: "mian" },
  ]);
  assert.deepEqual(store.aliases(id!), ["我要一碗麵"], "the answer written in the language teaches the spelling; the typed meaning does not");
  assert.deepEqual(store.itemsByAliasKeys("zh", ["i want noodles"]), []);
  // Another chat's hear_type answer typed as the meaning keeps nothing; one written in the language keeps the spelling.
  await store.saveBatch("c2", "b2", [], [{ ...hearType("c2", "m3", "heard", "我要一碗麵"), item_id: id! }]);
  await store.saveBatch("c3", "b3", [], [{ ...hearType("c3", "m4", "wrote", "我要一碗麵"), item_id: id! }]);
  await store.purgeChat("c1");
  assert.deepEqual(store.aliases(id!), ["我要一碗麵"], "the other chat's answer written in the language keeps the spelling");
  await store.purgeChat("c3");
  assert.deepEqual(store.aliases(id!), [], "a heard hear_type answer keeps no spelling");
});

it("never lets a hear_type answer written in the language lift the level toward produces: it gives no write_cued pass", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const { itemIds: [id] } = await store.saveBatch("c1", "m1", [{ ref: "a", language: "zh", kind: "word", form: "面", form_key: "面", meaning: "noodles" }],
    [{ ...evidence, modality: "wrote", task: "cued_recall", used_form: "面", quote: "面", question_form: "hear_type", item_ref: "a" }]);
  const answers = store.datedAttempts(id!);
  assert.deepEqual(levelBounds(wordStates(answers, store.reliableSince()), answers, []), { lowest: "understands", highest: "understands" });
});

it("lets one spelling point at two items and rolls aliases back with the batch", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = (ref: string, form: string) => ({ ref, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  const fue = (message_id: string, item_ref: string) => ({ ...evidence, message_id, used_form: "fue", quote: "fue", item_ref });
  await store.saveBatch("c1", "m2", [item("ir", "ir"), item("ser", "ser")], [fue("m1", "ir"), fue("m2", "ser")]);
  assert.deepEqual(store.spellings("es").filter(s => s.key === "fue").map(s => s.item_id).sort(), [1, 2]);
  await assert.rejects(store.saveBatch("c1", "m3", [], [{ ...evidence, message_id: "m3", used_form: "voy", quote: "voy", item_id: 1 }, { ...evidence, item_ref: "missing" }]));
  assert.deepEqual(store.aliases(1), ["fue"]);
});

it("adds to a meaning, never replaces or shortens it, and skips what it already says", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  await addMeaning(store, item, " home ");
  assert.equal(store.item(item)!.meaning, "house; home");
  await addMeaning(store, item, "HOUSE");
  await addMeaning(store, item, "");
  assert.equal(store.item(item)!.meaning, "house; home");
  await addMeaning(store, item, "x".repeat(300));
  assert.equal(store.item(item)!.meaning, "house; home", "an addition that would pass 300 characters is left out");
  await store.saveBatch("c1", "m2", [], [{ ...evidence, message_id: "m2", item_id: item }], [{ item_id: item, addition: "a building" }]);
  assert.equal(store.item(item)!.meaning, "house; home; a building");
  await assert.rejects(store.saveBatch("c1", "m3", [], [{ ...evidence, message_id: "m3", item_id: item }, { ...evidence, item_ref: "missing" }], [{ item_id: item, addition: "lost" }]));
  assert.equal(store.item(item)!.meaning, "house; home; a building");
});

it("pre-fills the languages setting from the saved words once, then keeps what is saved", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  assert.deepEqual(store.settings().languages, [], "a new repository lists no languages");
  await store.saveBatch("c1", "m1", [{ ref: "a", language: "zh", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" }],
    [{ ...evidence, used_form: "碗", quote: "碗", item_ref: "a" }]);
  assert.deepEqual(store.settings().languages, ["zh"], "the languages of the saved items");
  await store.saveSettings({ ...store.settings(), languages: ["es"] });
  assert.deepEqual(store.settings().languages, ["es"]);
  await store.saveSettings({ ...store.settings(), languages: [] });
  assert.deepEqual(store.settings().languages, [], "an emptied list stays empty");
});

it("persists the languages setting across reopening", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  await store.saveSettings({ ...store.settings(), languages: ["fr", "es"] });
  assert.deepEqual((await Store.open(storageIn(dir))).settings().languages, ["fr", "es"]);
});

it("uses the defaults while settings.json can't be read, and never overwrites it", async t => {
  const { dir, dispose } = await tempStore(); t.after(dispose);
  fs.writeFileSync(path.join(dir, "repository", "settings.json"), "{oops");
  const store = await Store.open(storageIn(dir));
  assert.deepEqual(store.settings().languages, []);
  await assert.rejects(store.saveSettings({ ...store.settings(), languages: ["es"] }), /was not overwritten/);
  assert.equal(read(dir, "settings.json"), "{oops");
});

it("a saved right unprompted use leaves the word's schedule as it was, and the purge rebuild agrees", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  const before = { ...store.schedule(item)! };
  const unprompted = { ...evidence, task: "unprompted", occurred_at: "2026-11-20T00:00:00.000Z" };
  await store.saveBatch("c2", "b2", [], [{ ...unprompted, chat_id: "c2", message_id: "m2", item_id: item }]);
  assert.equal(store.allObservations(item).length, 2, "the use is saved");
  assert.deepEqual({ ...store.schedule(item)! }, before, "and does not rate");
  await store.saveBatch("c3", "b3", [], [{ ...unprompted, outcome: "wrong", fix: "casa", chat_id: "c3", message_id: "m3", occurred_at: "2026-11-21T00:00:00.000Z", item_id: item }]);
  assert.equal(store.schedule(item)!.last_review, "2026-11-21T00:00:00.000Z", "a wrong one still rates");
  await store.purgeChat("c3");
  assert.deepEqual({ ...store.schedule(item)! }, before, "rebuilt from what is left, the right unprompted use rating nothing");
});

it("purges one chat's traces: its observations and spellings, the items left with none, and the assessments and schedules they fed", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const o = (chat: string, id: string, extra: object = {}) => ({ ...evidence, chat_id: chat, message_id: id, ...extra });
  const items = [
    { ref: "casa", language: "es", kind: "word" as const, form: "casa", form_key: "casa", meaning: "house" },
    { ref: "ir", language: "es", kind: "word" as const, form: "ir", form_key: "ir", meaning: "to go" },
  ];
  const { itemIds: [casa, ir] } = await store.saveBatch("gone", "b1", items, [
    { ...o("gone", "m1"), item_ref: "casa" },
    { ...o("gone", "m2", { used_form: "fui", quote: "fui" }), item_ref: "ir" },
  ]);
  await store.saveBatch("kept", "b2", [], [{ ...o("kept", "m3", { used_form: "voy", quote: "voy", occurred_at: "2026-11-16T00:00:00.000Z" }), item_id: ir! }]);
  const assessment = await store.saveAssessment({ item_id: ir!, level: "produces", reason: "r", weak_points: null, trigger: "threshold", model: "m", last_observation_id: 3, created_at: "2026-11-16T00:00:00.000Z" }, [2, 3], undefined);
  await store.recordBatchFailure("gone", "b9", "m9", "rejected", 3);
  assert.deepEqual(store.aliases(ir!), ["fui", "voy"]);
  assert.deepEqual(await store.purgeChat("gone"), [casa], "casa had only the purged chat's observation");
  assert.equal(store.item(casa!), undefined);
  assert.equal(store.schedule(casa!), undefined);
  assert.deepEqual(store.allObservations(ir!).map(o => o.chat_id), ["kept"]);
  assert.deepEqual(store.aliases(ir!), ["voy"], "the purged chat's spelling goes, the other chat's stays");
  assert.equal(store.currentAssessment(ir!), undefined, "the assessment that rested on the purged observation goes");
  assert.deepEqual(store.citations(assessment!), []);
  assert.equal(store.schedule(ir!)?.last_review, "2026-11-16T00:00:00.000Z", "the schedule is rebuilt from what is left");
  assert.deepEqual(store.batchStrikes("gone", "m9"), { failures: 0, crashes: 0 });
  assert.deepEqual(await store.purgeChat("gone"), [], "idempotent");
});

it("purge keeps a spelling another chat also taught, pointing it at that chat's observation, and drops it once none teaches it", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const o = (chat: string, id: string, extra: object = {}) => ({ ...evidence, chat_id: chat, message_id: id, used_form: "fui", quote: "fui", ...extra });
  const { itemIds: [ir] } = await store.saveBatch("gone", "b1", [{ ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" }],
    [{ ...o("gone", "m1"), item_ref: "ir" }]);
  await store.saveBatch("kept", "b2", [], [{ ...o("kept", "m2", { used_form: "Fui", occurred_at: "2026-11-16T00:00:00.000Z" }), item_id: ir! }]);
  await store.saveBatch("other", "b3", [], [{ ...o("other", "m3", { outcome: "wrong", fix: "fui", used_form: "fue" }), item_id: ir! }]);
  await store.saveBatch("reader", "b4", [], [{ ...o("reader", "m4", { modality: "read", task: "cued_recall", occurred_at: "2026-11-17T00:00:00.000Z" }), item_id: ir! }]);
  assert.deepEqual(store.aliases(ir!), ["fui"]);
  await store.purgeChat("gone");
  assert.deepEqual(store.aliases(ir!), ["Fui"], "kept's observation still teaches the spelling, as kept wrote it");
  await store.purgeChat("kept");
  assert.deepEqual(store.aliases(ir!), [], "no remaining observation teaches it: a wrong answer and a read answer teach no spelling");
});

// ─── version 4: pronunciations ─────────────────────────────────────────
const XING = [
  { pronunciation: "xíng", notation: "pinyin", meaning: "to walk; OK" },
  { pronunciation: "háng", notation: "pinyin", meaning: "a row; a trade" },
];

/** A word with one observation from `chat`. */
async function word(store: Store, language: string, form: string, meaning: string, chat = "c1"): Promise<number> {
  const { itemIds } = await store.saveBatch(chat, `${chat}:${language}:${form}`, [{ ref: "w", language, kind: "word", form, form_key: form.toLowerCase(), meaning }],
    [{ ...evidence, used_form: form, quote: form, chat_id: chat, message_id: `${chat}:${language}:${form}`, item_ref: "w" }]);
  return itemIds[0]!;
}

it("saves two words with the same letters and different meanings", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await rawWords(store, "ar", [["ذهب", "went"], ["ذهب", "gold"]]);
  assert.deepEqual(store.itemsIn("ar").map(i => [i.id, i.meaning]), [[1, "went"], [2, "gold"]]);
});

it("saves an answer's question type, drill, lesson, dialogue, dictogloss, hinge_reading or story_relay, and refuses any other value with the whole batch", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  await store.saveBatch("c1", "b2", [], [
    { ...evidence, message_id: "m2", question_form: "write_cued", question_type: "drill", item_id: item },
    { ...evidence, message_id: "m3", question_type: "lesson", item_id: item },
    { ...evidence, message_id: "m4", question_form: "hear_pick", question_type: "dialogue", item_id: item },
    { ...evidence, message_id: "m5", question_form: "hear_type", question_type: "dictogloss", item_id: item },
    { ...evidence, message_id: "m6", question_form: "read_pick", question_type: "hinge_reading", item_id: item },
    { ...evidence, message_id: "m7", question_form: "own_sentence", question_type: "story_relay", item_id: item },
  ]);
  assert.deepEqual(store.allObservations(item).map(o => [o.message_id, o.question_type]).sort(),
    [["m1", null], ["m2", "drill"], ["m3", "lesson"], ["m4", "dialogue"], ["m5", "dictogloss"], ["m6", "hinge_reading"], ["m7", "story_relay"]]);
  await assert.rejects(store.saveBatch("c1", "b3", [], [
    { ...evidence, message_id: "m8", item_id: item },
    { ...evidence, message_id: "m9", question_type: "quiz", item_id: item },
  ]), /^Error: Unknown question type "quiz"\.$/);
  assert.equal(store.allObservations(item).length, 7, "the refused batch saves nothing");
  assert.equal(store.batchState("c1", "b3"), undefined);
});

it("saves a brought word once with its meaning and no schedule, never overwrites a meaning, and saves nothing for a word saved by key, known spelling or mark variant", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const casa = await withItem(store);
  await store.saveBatch("c1", "b2", [{ ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" }],
    [{ ...evidence, message_id: "m2", used_form: "fui", quote: "fui", item_ref: "ir" }]);
  await store.saveBatch("c1", "b3", [{ ref: "cafe", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }], [{ ...evidence, message_id: "m3", used_form: "café", quote: "café", item_ref: "cafe" }]);
  const before = store.itemsIn("es").length;
  const ids = await store.saveBroughtWords("es", [
    { form: "vecino", meaning: "neighbour" }, { form: "Vecino", meaning: "next-door" }, { form: "a veces", meaning: "sometimes" }, { form: "ni...ni", meaning: "neither…nor" },
    { form: "casa", meaning: "home" }, { form: "fui", meaning: "I went" }, { form: "ca\u00ADfé", meaning: "coffee" },
  ], "c1");
  assert.equal(ids.length, 3, "three new words; the same key twice is one");
  assert.equal(store.itemsIn("es").length, before + 3);
  const vecino = store.itemByKey("es", "vecino")!;
  assert.deepEqual([vecino.form, vecino.kind, vecino.meaning], ["vecino", "word", "neighbour"], "the first meaning stays");
  assert.equal(store.itemByKey("es", "a veces")!.kind, "expression", "a form with a space is an expression");
  assert.deepEqual([store.itemByKey("es", "ni…ni")!.form, store.itemByKey("es", "ni…ni")!.kind], ["ni…ni", "expression"], "a form with … is an expression");
  assert.equal(store.schedule(vecino.id), undefined, "no schedule until its first rated answer");
  assert.equal(store.allObservations(vecino.id).length, 0);
  assert.equal(store.item(casa)!.meaning, "house", "a saved word's meaning is never overwritten");
  assert.deepEqual(await store.saveBroughtWords("es", [{ form: "vecino", meaning: "other" }], "c1"), [], "saved once");
  assert.equal(store.itemByKey("es", "vecino")!.meaning, "neighbour");
});

it("records each message of a saved batch as processed, once: a batch saved again adds nothing", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  assert.equal(store.processedMessage("c1", "m1"), false, "a batch saved with no message ids records none");
  await store.saveBatch("c1", "b2", [], [{ ...evidence, message_id: "m2", item_id: item }], [], ["t1", "m2"]);
  assert.equal(store.processedMessage("c1", "t1"), true);
  assert.equal(store.processedMessage("c1", "m2"), true);
  assert.equal(store.processedMessage("c2", "m2"), false, "by chat");
  assert.equal((await store.saveBatch("c1", "b2", [], [], [], ["m3"])).already, true);
  assert.equal(store.processedMessage("c1", "m3"), false, "a batch saved again adds nothing");
  await store.saveBatch("c1", "b3", [], [], [], ["m2", "m4"]);
  assert.deepEqual(["t1", "m2", "m4"].map(id => store.processedMessage("c1", id)), [true, true, true]);
  await assert.rejects(store.saveBatch("c1", "b4", [], [{ ...evidence, item_ref: "missing" }], [], ["m5"]));
  assert.equal(store.processedMessage("c1", "m5"), false, "a refused batch records nothing");
});

it("reads the observations saved from one message of one chat, oldest first, and none of another chat's message with the same id", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const casa = await withItem(store);
  const { itemIds } = await store.saveBatch("c1", "b2", [{ ref: "v", language: "es", kind: "word", form: "vecino", form_key: "vecino", meaning: "neighbour" }],
    [{ ...evidence, message_id: "m2", item_id: casa }, { ...evidence, message_id: "m2", outcome: "wrong", used_form: "vecina", item_ref: "v" }], [], ["m2"]);
  await store.saveBatch("c2", "b3", [{ ref: "m", language: "es", kind: "word", form: "mesa", form_key: "mesa", meaning: "table" }],
    [{ ...evidence, chat_id: "c2", message_id: "m2", item_ref: "m" }], [], ["m2"]);
  const vecino = itemIds.find(id => id !== casa)!;
  assert.deepEqual(store.observationsFor("c1", "m2").map(o => [o.item_id, o.outcome, o.chat_id]), [[casa, "right", "c1"], [vecino, "wrong", "c1"]]);
  assert.deepEqual(store.observationsFor("c2", "m2").map(o => o.chat_id), ["c2"], "another chat's message with the same id");
  assert.deepEqual(store.observationsFor("c1", "m9"), [], "a message with no rows");
});

it("marks words for a fresh assessment, and a saved assessment clears the word's mark", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const casa = await withItem(store);
  const perro = await word(store, "es", "perro", "dog");
  assert.deepEqual(store.markedForReview(), []);
  markForReview(store, [perro, casa]);
  markForReview(store, [casa]);
  assert.deepEqual(store.markedForReview(), [casa, perro].sort((a, b) => a - b), "each word once");
  await store.saveAssessment({ item_id: casa, level: "produces", reason: "r", weak_points: null, trigger: "threshold", model: "p/m", last_observation_id: 1, created_at: "2026-11-16T00:00:00.000Z" }, [], undefined);
  assert.deepEqual(store.markedForReview(), [perro], "the assessed word's mark goes, the other's stays");
});

it("purge removes the chat's processed messages and the marks of the words it removes, and keeps the rest", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const gone = await word(store, "zh", "行", "to walk", "gone");
  const kept = await word(store, "de", "Haus", "house", "gone");
  await store.saveBatch("kept", "k1", [], [{ ...evidence, used_form: "Haus", quote: "Haus", chat_id: "kept", message_id: "k1", item_id: kept }], [], ["k1"]);
  await store.saveBatch("gone", "g2", [], [], [], ["g2"]);
  markForReview(store, [gone, kept]);
  assert.deepEqual(await store.purgeChat("gone"), [gone]);
  assert.equal(store.item(gone), undefined);
  assert.equal(store.processedMessage("gone", "g2"), false, "the purged chat's processed messages go");
  assert.equal(store.processedMessage("kept", "k1"), true, "another chat's stay");
  assert.ok(!store.markedForReview().includes(gone), "the removed word's mark goes");
});

it("reads every answer of a word with its id, time, question form and question type, in time order", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const { itemIds: [item] } = await store.saveBatch("c1", "b1", [{ ref: "a", language: "zh", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" }], [
    { ...evidence, message_id: "late", used_form: "碗", occurred_at: "2026-11-17T10:00:00.000Z", question_form: "write_cued", question_type: "drill", item_ref: "a" },
    { ...evidence, message_id: "early", used_form: "碗", occurred_at: "2026-11-16T10:00:00.000Z", question_type: "lesson", item_ref: "a" },
    { ...evidence, message_id: "claim", modality: null, task: null, help: null, outcome: null, claim: "knows", used_form: null, occurred_at: "2026-11-15T10:00:00.000Z", item_ref: "a" },
  ]);
  const ids = new Map(store.allObservations(item!).map(o => [o.message_id, o.id]));
  const expected = [
    { id: ids.get("early"), occurred_at: "2026-11-16T10:00:00.000Z", question_form: null, question_type: "lesson" },
    { id: ids.get("late"), occurred_at: "2026-11-17T10:00:00.000Z", question_form: "write_cued", question_type: "drill" },
  ];
  const pick = (rows: { id: number; occurred_at: string; question_form: string | null; question_type: string | null }[]) =>
    rows.map(r => ({ id: r.id, occurred_at: r.occurred_at, question_form: r.question_form, question_type: r.question_type }));
  assert.deepEqual(pick(store.datedAttempts(item!)), expected, "datedAttempts()");
  assert.deepEqual(pick(store.attemptsByItem("zh").get(item!)!), expected, "attemptsByItem()");
  assert.match(store.reliableSince(), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

it("replaces a word's pronunciations in one go: the old rows go, the date is set and the stale mark cleared", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const xing = await word(store, "zh", "行", "to walk; OK; a row; a trade");
  const haus = await word(store, "de", "Haus", "house");
  await store.replacePronunciations(xing, XING, "2026-11-28T10:00:00.000Z");
  await store.replacePronunciations(haus, [{ pronunciation: "haʊs", notation: "IPA", meaning: "house" }], "2026-11-28T10:00:00.000Z");
  assert.deepEqual(store.pronunciations(xing).map(r => ({ ...r })), [{ item_id: xing, position: 0, ...XING[0] }, { item_id: xing, position: 1, ...XING[1] }]);
  await addMeaning(store, xing, "a bank");
  assert.equal(store.item(xing)!.pronunciations_stale, 1);
  await store.replacePronunciations(xing, [{ pronunciation: "xíng", notation: "pinyin", meaning: "to walk; OK; a row; a trade" }], "2026-11-29T10:00:00.000Z");
  assert.deepEqual(store.pronunciations(xing).map(r => [r.position, r.pronunciation]), [[0, "xíng"]], "the old rows are gone");
  assert.equal(store.item(xing)!.pronunciations_fetched_at, "2026-11-29T10:00:00.000Z");
  assert.equal(store.item(xing)!.pronunciations_stale, 0);
  assert.deepEqual(store.pronunciations(haus).map(r => r.pronunciation), ["haʊs"], "another word's rows stay");
  const all = store.pronunciationsByItem(null);
  assert.deepEqual([...all.keys()].sort(), [xing, haus].sort());
  assert.deepEqual([...store.pronunciationsByItem("de").keys()], [haus]);
  await assert.rejects(store.replacePronunciations(9999, XING, "2026-11-29T10:00:00.000Z"), /Unknown item/);
});

it("purge removes a removed word's pronunciations with it, and keeps those of a word that stays", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const gone = await word(store, "zh", "行", "to walk", "gone");
  const kept = await word(store, "de", "Haus", "house", "gone");
  await store.saveBatch("kept", "k1", [], [{ ...evidence, used_form: "Haus", quote: "Haus", chat_id: "kept", message_id: "k1", item_id: kept }]);
  await store.replacePronunciations(gone, XING, "2026-11-28T10:00:00.000Z");
  await store.replacePronunciations(kept, [{ pronunciation: "haʊs", notation: "IPA", meaning: "house" }], "2026-11-28T10:00:00.000Z");
  assert.deepEqual(await store.purgeChat("gone"), [gone]);
  assert.equal(store.item(gone), undefined);
  assert.deepEqual(store.pronunciations(gone), []);
  assert.deepEqual(store.pronunciations(kept).map(r => r.pronunciation), ["haʊs"]);
  assert.equal(store.item(kept)!.pronunciations_fetched_at, "2026-11-28T10:00:00.000Z");
});

it("finds the notation the learner's other words in a language use most, ignoring other languages and the words asked about", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const ids: number[] = [];
  for (const form of ["行", "好", "吃"]) ids.push(await word(store, "zh", form, form));
  const haus = await word(store, "de", "Haus", "house");
  assert.equal(store.notationInUse("zh", []), null, "none fetched yet");
  await store.replacePronunciations(haus, [{ pronunciation: "haʊs", notation: "IPA", meaning: "house" }], "2026-11-28T10:00:00.000Z");
  assert.equal(store.notationInUse("zh", []), null, "another language's notation is not used");
  await store.replacePronunciations(ids[0]!, XING, "2026-11-28T10:00:00.000Z");
  await store.replacePronunciations(ids[1]!, [{ pronunciation: "hǎo", notation: "pinyin", meaning: "good" }], "2026-11-28T10:00:00.000Z");
  await store.replacePronunciations(ids[2]!, [{ pronunciation: "chi1", notation: "pinyin with tone numbers", meaning: "eat" }], "2026-11-28T11:00:00.000Z");
  assert.equal(store.notationInUse("zh", []), "pinyin", "counted by words: two words use it, one does not");
  assert.equal(store.notationInUse("zh", [ids[0]!, ids[1]!]), "pinyin with tone numbers", "the words asked about are left out");
  assert.equal(store.notationInUse("zh", ids), null);
  assert.equal(store.notationInUse("de", []), "IPA");
});

it("marks a word's pronunciations out of date when its meaning really grows, with no model call; never for a word never fetched", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const xing = await word(store, "zh", "行", "to walk");
  const never = await word(store, "zh", "好", "good");
  await store.replacePronunciations(xing, [XING[0]!], "2026-11-28T10:00:00.000Z");
  await addMeaning(store, xing, "TO WALK");
  assert.equal(store.item(xing)!.pronunciations_stale, 0, "text it already holds is no growth");
  await addMeaning(store, xing, "x".repeat(400));
  assert.equal(store.item(xing)!.pronunciations_stale, 0, "an addition past the cap is no growth");
  await addMeaning(store, xing, "a row");
  assert.equal(store.item(xing)!.meaning, "to walk; a row");
  assert.equal(store.item(xing)!.pronunciations_stale, 1, "the meaning grew");
  assert.deepEqual(store.pronunciations(xing).map(r => r.pronunciation), ["xíng"], "the old rows stay visible");
  await addMeaning(store, never, "fine");
  assert.equal(store.item(never)!.pronunciations_stale, 0, "a word never fetched has nothing to mark");
  await store.replacePronunciations(xing, XING, "2026-11-29T10:00:00.000Z", "to walk; a row");
  assert.equal(store.item(xing)!.pronunciations_stale, 0, "a fetch for the current meaning clears the mark");
});

it("a fetch started for an older meaning saves its rows and leaves the word out of date when the meaning grew meanwhile", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const xing = await word(store, "zh", "行", "to walk");
  const sent = store.item(xing)!.meaning;
  await addMeaning(store, xing, "a row");
  await store.replacePronunciations(xing, [XING[0]!], "2026-11-28T10:00:00.000Z", sent);
  assert.deepEqual(store.pronunciations(xing).map(r => r.pronunciation), ["xíng"], "the rows are saved");
  assert.equal(store.item(xing)!.pronunciations_fetched_at, "2026-11-28T10:00:00.000Z");
  assert.equal(store.item(xing)!.pronunciations_stale, 1, "the meaning they were fetched for is no longer the saved one");
});

/** A word saved with hand-built answers and a stored level, as on a file that had answers before the upgrade. */
async function assessedWord(store: Store, form: string, level: string, answers: Record<string, unknown>[]): Promise<number> {
  const base = { modality: null, task: null, question_form: null, question_type: null, help: null, outcome: null, claim: null, used_form: null, usage: null,
    quote: form, fix: null, chat_id: "c1", item_ref: "w" };
  const { itemIds } = await store.saveBatch("c1", `b-${form}`, [{ ref: "w", language: "zh", kind: "word", form, form_key: form, meaning: form }],
    answers.map((a, i) => ({ ...base, message_id: `${form}-${i}`, occurred_at: `2026-11-${String(10 + i).padStart(2, "0")}T10:00:00.000Z`, ...a })) as never);
  const id = itemIds[0]!;
  const last = Math.max(...store.allObservations(id).map(o => o.id));
  await store.saveAssessment({ item_id: id, level: level as never, reason: "Old reason.", weak_points: `${form}: old weak point`, trigger: "threshold",
    model: "fake/m", last_observation_id: last, created_at: "2026-11-20T10:00:00.000Z" }, [last], undefined);
  return id;
}
const unprompted = { modality: "wrote", task: "unprompted", help: "none", outcome: "right", used_form: "看" };
const pick = (used_form: string) => ({ modality: "read", task: "options", help: "none", outcome: "right", used_form });

it("moves each stored level outside its bounds to the nearest bound as a code assessment and marks the word", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const kan = await assessedWord(store, "看", "produces", [unprompted, unprompted]);
  const guang = await assessedWord(store, "逛", "unknown", [{ claim: "knows" }, { claim: "knows" }, { claim: "knows" }, pick("逛"),
    { modality: "wrote", task: "free_recall", question_form: "write_free", help: "hinted", outcome: "partial", used_form: "逛" }, pick("逛")]);
  const canguan = await assessedWord(store, "参观", "unknown", [{ claim: "dont_know" }, { claim: "dont_know" }, { claim: "dont_know" }, pick("参观")]);
  const inside = await assessedWord(store, "菜单", "recognizes", [pick("菜单"), pick("菜单")]);
  const old = (id: number) => store.currentAssessment(id)!;
  const before = new Map([kan, guang, canguan, inside].map(id => [id, old(id)]));

  assert.deepEqual((await correctLevels(store, "2026-11-30T09:00:00.000Z")).sort(), [kan, guang, canguan].sort());
  const moved = (id: number) => old(id);
  assert.deepEqual(["看", "逛", "参观"].map(f => moved(store.itemByKey("zh", f)!.id).level), ["understands", "recognizes", "recognizes"]);
  for (const id of [kan, guang, canguan]) {
    const row = moved(id), prior = before.get(id)!;
    assert.deepEqual([row.reason, row.model, row.trigger, row.weak_points, row.last_observation_id, row.created_at],
      ["Moved by the app into the range its ladders allow. A fresh assessment follows.", "code", "contradiction", prior.weak_points, prior.last_observation_id, "2026-11-30T09:00:00.000Z"]);
    assert.deepEqual(store.citations(row.id), store.citations(prior.id), "it rests on the same answers as the level it moves");
    assert.equal(store.assessments(id).length, 2, "nothing is deleted");
  }
  assert.equal(MOVED_REASON, "Moved by the app into the range its ladders allow. A fresh assessment follows.");
  assert.deepEqual(store.markedForReview(), [kan, guang, canguan].sort((a, b) => a - b), "each moved word is marked for a fresh assessment");
  assert.equal(store.assessments(inside).length, 1, "a level inside its bounds gets no row");
});

it("moves only the words it is asked to check", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const kan = await assessedWord(store, "看", "produces", [unprompted]);
  assert.deepEqual(await correctLevels(store, "2026-11-30T09:00:00.000Z", []), []);
  assert.equal(store.currentAssessment(kan)!.level, "produces");
  assert.deepEqual(await correctLevels(store, "2026-11-30T09:00:00.000Z", [kan]), [kan], "the same code moves it when it is asked to");
  assert.equal(store.currentAssessment(kan)!.level, "understands");
});

/** Saves a word with one right written answer. A spelling given is the form the answer used, which teaches it. */
async function saveWord(store: Store, language: string, form: string, spelling?: string): Promise<number> {
  const ref = `w${store.itemsIn(language).length}`;
  const { itemIds } = await store.saveBatch("c1", `${language}-${form}`, [{ ref, language, kind: "word", form, form_key: form.normalize("NFC").toLocaleLowerCase(language), meaning: `${form} meaning` }],
    [{ ...evidence, used_form: spelling ?? form, quote: spelling ?? form, message_id: `${language}-${form}`, item_ref: ref }]);
  return itemIds[0]!;
}

it("markVariants gives the saved words whose key or spelling is the key after markFold, first by id; an accent, a hamza, a dakuten or a vowel sign is a letter", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const zamok = await saveWord(store, "ru", "за́мок"), zamok2 = await saveWord(store, "ru", "замо́к");
  const kutub = await saveWord(store, "ar", "كُتُب", "كتب"), akala = await saveWord(store, "ar", "أكل");
  await saveWord(store, "pt", "a avó"); await saveWord(store, "tr", "su"); await saveWord(store, "ja", "かぎ"); await saveWord(store, "hi", "काम"); const cafe = await saveWord(store, "es", "café");
  assert.deepEqual(store.markVariants("ru", "замок").map(i => i.id), [zamok, zamok2], "both stress marks fold to one key, first by id");
  assert.deepEqual(store.markVariants("ar", "كتب").map(i => i.id), [kutub], "by its key and its spelling, once");
  assert.deepEqual(store.markVariants("ar", "أَكَلَ").map(i => i.id), [akala]);
  assert.deepEqual(store.markVariants("ar", "إكل"), [], "hamza below is not hamza above");
  assert.deepEqual(store.markVariants("pt", "a avô"), []);
  assert.deepEqual(store.markVariants("tr", "şu"), []);
  assert.deepEqual(store.markVariants("ja", "かき"), []);
  assert.deepEqual(store.markVariants("hi", "कमी"), []);
  assert.deepEqual(store.markVariants("es", "cafe"), [], "an accent is a letter");
  assert.deepEqual(store.markVariants("es", "café").map(i => i.id), [cafe]);
});

it("a brought word that is only an accent or hamza variant of a saved word is a new word; a mark variant saves nothing", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await saveWord(store, "es", "café"); await saveWord(store, "ar", "أكل");
  assert.equal((await store.saveBroughtWords("es", [{ form: "cafe", meaning: "?" }], "c1")).length, 1);
  assert.equal((await store.saveBroughtWords("ar", [{ form: "إكل", meaning: "?" }], "c1")).length, 1);
  assert.equal((await store.saveBroughtWords("ar", [{ form: "أَكَلَ", meaning: "ate" }], "c1")).length, 0, "Arabic vowel marks dropped");
});

it("markVariants over 2,000 saved words stays fast", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await rawWords(store, "ru", Array.from({ length: 2000 }, (_, i): [string, string] => [`слово${i}`, "x"]));
  const started = performance.now();
  for (let i = 0; i < 100; i++) store.markVariants("ru", `сло́во${i * 20}`);
  const elapsed = performance.now() - started;
  assert.equal(store.markVariants("ru", "сло́во7")[0]?.form, "слово7");
  assert.ok(elapsed < 3000, `100 lookups took ${Math.round(elapsed)} ms`);
});

it("a marked spelling that starts with punctuation is refused (\"«schoen\" for schön)", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const ids = (await store.saveBatch("c1", "b1", [{ ref: "s", language: "de", kind: "word", form: "schön", form_key: "schön", meaning: "beautiful" }],
    [{ ...evidence, used_form: "«schoen", quote: "«schoen", message_id: "m1", item_ref: "s", spelling: true }] as never)).itemIds;
  assert.deepEqual(store.aliases(ids[0]!), []);
});

it("markVariants finds a saved word through one of its spellings, not only through its key: schoen and the voweled مُعَلِّم find their words", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const schoen = await saveWord(store, "de", "schön", "schoen"), teacher = await saveWord(store, "ar", "أستاذ", "معلم");
  assert.deepEqual(store.markVariants("de", "schoen").map(i => i.id), [schoen], "the spelling's key");
  assert.deepEqual(store.markVariants("ar", "مُعَلِّم").map(i => i.id), [teacher], "the spelling after markFold");
});

// ─── One lookup by letters ──────────────────────────────────────────────
/** Saves words with no answers, as `[form, meaning]`, keyed as the pipeline keys them. Returns their ids. */
async function rawWords(store: Store, language: string, words: [string, string][]): Promise<number[]> {
  await store.saveBatch("seed", randomUUID(), words.map(([form, meaning], i) => ({ ref: `w${i}`, language, kind: "word" as const, form, form_key: formKey(form, language), meaning })), []);
  return store.itemsIn(language).slice(-words.length).map(item => item.id);
}

it("finds the words whose dictionary form has the same letters, optional marks dropped, and no word by a known spelling", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const [, , dhahabi] = await rawWords(store, "ar", [["ذَهَبَ", "went"], ["ذهب", "gold"], ["ذهبي", "golden"]]);
  await store.saveBatch("c1", "m1", [], [{ ...evidence, used_form: "ذهب", quote: "ذهب", message_id: "m1", item_id: dhahabi! }]);
  assert.deepEqual(store.sameLetters("ar", "ذهب").map(i => i.id), [1, 2]);
  assert.deepEqual(store.markVariants("ar", "ذهب").map(i => i.id), [1, 2, 3], "markVariants also finds the spelling");
});

it("finds both Russian words that differ only by stress and one Mandarin word, not a longer one", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await rawWords(store, "ru", [["за́мок", "castle"], ["замо́к", "lock"], ["замки", "castles"]]);
  assert.deepEqual(store.sameLetters("ru", "замок").map(i => i.id), [1, 2]);
  await rawWords(store, "zh", [["行", "to walk"], ["行人", "pedestrian"]]);
  assert.deepEqual(store.sameLetters("zh", "行").map(i => i.meaning), ["to walk"]);
});

it("itemByKey gives the lowest id when two words share a key", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await rawWords(store, "ar", [["ذهب", "went"], ["ذهب", "gold"]]);
  assert.equal(store.itemByKey("ar", "ذهب")?.id, 1);
});

// Turned on once the last caller outside the store is gone.
it("no repository source outside the store decides a word by itemByKey", () => {
  const root = path.join(import.meta.dirname, "../../../src/repository");
  const callers = (fs.readdirSync(root, { recursive: true }) as string[])
    .filter(name => name.endsWith(".ts") && path.normalize(name) !== path.join("store", "store.ts"))
    .filter(name => fs.readFileSync(path.join(root, name), "utf8").includes("itemByKey("));
  assert.deepEqual(callers, []);
});

it("a brought word marked new is saved beside a saved word with its letters, once per letters in one save; one without new still saves nothing", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await rawWords(store, "de", [["Schloss", "castle"]]);
  assert.deepEqual(await store.saveBroughtWords("de", [{ form: "Schloss", meaning: "lock" }], "c1"), [], "no new: saves nothing");
  const [lock] = await store.saveBroughtWords("de", [{ form: "Schloss", meaning: "lock", new: true }], "c1");
  assert.deepEqual(store.itemsIn("de").map(i => [i.id, i.form, i.meaning]), [[1, "Schloss", "castle"], [lock, "Schloss", "lock"]]);
  await rawWords(store, "ar", [["ذهب", "went"]]);
  const ids = await store.saveBroughtWords("ar", [{ form: "ذهب", meaning: "gold", new: true }, { form: "ذهب", meaning: "gold", new: true }], "c1");
  assert.equal(ids.length, 1, "one word per letters in one save");
  assert.deepEqual(store.itemsIn("ar").map(i => i.meaning), ["went", "gold"]);
});

it("one save brings ذهب \"gold\" marked new twice, once with optional marks, and saves one word with the first entry's form", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await rawWords(store, "ar", [["ذهب", "went"]]);
  const ids = await store.saveBroughtWords("ar", [{ form: "ذهب", meaning: "gold", new: true }, { form: "ذَهَب", meaning: "gold", new: true }], "c1");
  assert.equal(ids.length, 1, "one word per letters in one save");
  assert.deepEqual(store.itemsIn("ar").map(i => [i.form, i.meaning]), [["ذهب", "went"], ["ذهب", "gold"]]);
});

// ─── Interrupted and refused writes ─────────────────────────────────────
/** The host's storage, failing the first append to the named file. */
function failingAppend(dir: string, file: string): PluginStorage {
  const real = storageIn(dir);
  let failed = false;
  return { withWriteScope: (write, options) => real.withWriteScope(scope => write({ ...scope,
    appendJsonl(target, rows) {
      if (!failed && target === `repository/${file}`) { failed = true; throw new Error("disk trouble"); }
      scope.appendJsonl(target, rows);
    } }), options) };
}

it("finishes a write that stopped part way, from pending.json, once and whole", async t => {
  for (const file of ["words.jsonl", "observations.jsonl", "finalized.jsonl"]) {
    const { dir, dispose } = tempDir(); t.after(dispose);
    const casa = { ref: "a", language: "es", kind: "word" as const, form: "casa", form_key: "casa", meaning: "house" };
    const store = await Store.open(failingAppend(dir, file));
    await assert.rejects(store.saveBatch("c1", "b1", [casa], [{ ...evidence, item_ref: "a" }], [], ["m1"]), /disk trouble/);
    const reopened = await Store.open(storageIn(dir));
    assert.equal(reopened.itemsIn("es").length, 1, `${file}: the word once`);
    assert.equal(reopened.allObservations(1).length, 1, `${file}: the answer once`);
    assert.equal(reopened.batchState("c1", "b1")?.outcome, "saved");
    assert.equal(reopened.processedMessage("c1", "m1"), true);
    assert.equal(read(dir, "pending.json"), "null\n");
    // The store that failed reads the files again before its next write, which the host sends again.
    assert.equal((await store.saveBatch("c1", "b1", [casa], [{ ...evidence, item_ref: "a" }])).already, true);
    assert.equal(store.allObservations(1).length, 1);
  }
});

it("saves nothing for a batch whose signal the host revoked", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const revoked = new AbortController();
  revoked.abort();
  await assert.rejects(store.saveBatch("c1", "b1", [{ ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }],
    [{ ...evidence, item_ref: "a" }], [], ["m1"], revoked.signal));
  assert.equal(store.itemSummaries(null).length, 0);
  assert.equal(store.batchState("c1", "b1"), undefined);
});

it("refuses a write past a file's limit before writing any of it, and can still remove records", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  const limit = LIMITS.rows;
  t.after(() => { LIMITS.rows = limit; });
  LIMITS.rows = 1;
  const before = files(dir).map(name => read(dir, name));
  await assert.rejects(store.saveBatch("c1", "b2", [], [{ ...evidence, message_id: "m2", item_id: item }]), RepositoryFull);
  assert.deepEqual(files(dir).map(name => read(dir, name)), before);
  assert.deepEqual(await store.purgeChat("c1"), [item]);
});

it("refuses a record the host's row limit would refuse before anything is staged, so later writes still work", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  const before = files(dir).map(name => read(dir, name));
  await assert.rejects(store.saveBatch("c1", "b2", [], [{ ...evidence, message_id: "m2", item_id: item, quote: "a".repeat(1024 * 1024) }]), /over 1 MiB/);
  assert.deepEqual(files(dir).map(name => read(dir, name)), before);
  await store.saveBatch("c1", "b3", [], [{ ...evidence, message_id: "m3", item_id: item }]);
  assert.equal(store.datedAttempts(item).length, 2);
});

it("purge leaves none of the removed chat's text in any file", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  const kept = await withItem(store);
  await store.saveBatch("gone", "g1", [{ ref: "a", language: "es", kind: "word", form: "secretword", form_key: "secretword", meaning: "secret-meaning" }],
    [{ ...evidence, chat_id: "gone", message_id: "g1", used_form: "secretword", quote: "secret-quote", item_ref: "a" },
      { ...evidence, chat_id: "gone", message_id: "g2", used_form: "casa", quote: "secret-quote-two", item_id: kept }],
    [{ item_id: kept, addition: "secret-sense" }], ["g1", "g2"]);
  const secret = store.itemsIn("es").find(i => i.form === "secretword")!.id;
  await store.saveAssessment({ item_id: kept, level: "produces", reason: "secret-reason", weak_points: null, trigger: "threshold", model: "p/m", last_observation_id: 3, created_at: "2026-11-16T00:00:00.000Z" }, [], undefined);
  await store.replacePronunciations(secret, [{ pronunciation: "secret-sound", notation: "IPA", meaning: "secret-meaning" }], "2026-11-28T10:00:00.000Z");
  await store.replacePronunciations(kept, [{ pronunciation: "ˈkasa", notation: "IPA", meaning: "secret-sense" }], "2026-11-28T10:00:00.000Z");
  await store.recordBatchFailure("gone", "g3", "g3", "rejected", 3);
  await store.purgeChat("gone");
  assert.doesNotMatch(records(dir), /secret|gone/);
  assert.deepEqual([...store.removing()], ["gone"]);
  assert.equal(store.item(kept)!.meaning, "house");
});

const casa = { ref: "a", language: "es", kind: "word" as const, form: "casa", form_key: "casa", meaning: "house" };
const perro = { ref: "b", language: "es", kind: "word" as const, form: "perro", form_key: "perro", meaning: "dog" };
const two = [{ ...evidence, item_ref: "a" }, { ...evidence, message_id: "m2", used_form: "perro", item_ref: "b" }];

/** The host's storage, writing only the first row of an append to the named file and then failing. */
function shortAppend(dir: string, file: string): PluginStorage {
  const real = storageIn(dir);
  let failed = false;
  return { withWriteScope: (write, options) => real.withWriteScope(scope => write({ ...scope,
    appendJsonl(target, rows) {
      if (!failed && target === `repository/${file}`) { failed = true; scope.appendJsonl(target, rows.slice(0, 1)); throw new Error("disk trouble"); }
      scope.appendJsonl(target, rows);
    } }), options) };
}

it("finishes an append that stopped between two rows, adding only the missing ones", async t => {
  for (const file of ["words.jsonl", "observations.jsonl"]) {
    const { dir, dispose } = tempDir(); t.after(dispose);
    const store = await Store.open(shortAppend(dir, file));
    await assert.rejects(store.saveBatch("c1", "b1", [casa, perro], two), /disk trouble/);
    await store.recover();
    assert.deepEqual(store.itemsIn("es").map(i => i.form), ["casa", "perro"], file);
    assert.deepEqual(store.itemsIn("es").map(i => store.allObservations(i.id).length), [1, 1], file);
    assert.equal(store.batchState("c1", "b1")?.outcome, "saved");
  }
});

it("refuses an interrupted write the files disagree with, or damaged files, and changes nothing", async t => {
  const broken = async (damage: (dir: string) => void, why: RegExp) => {
    const { dir, dispose } = tempDir(); t.after(dispose);
    const store = await Store.open(shortAppend(dir, "words.jsonl"));
    await assert.rejects(store.saveBatch("c1", "b1", [casa, perro], two), /disk trouble/);
    damage(dir);
    const before = files(dir).map(name => read(dir, name));
    await assert.rejects(Store.open(storageIn(dir)), why);
    assert.deepEqual(files(dir).map(name => read(dir, name)), before);
  };
  const write = (dir: string, name: string, text: string) => fs.writeFileSync(path.join(dir, "repository", name), text);
  await broken(dir => write(dir, "words.jsonl", read(dir, "words.jsonl").replace('"house"', '"home"')), /does not match/);
  await broken(dir => write(dir, "pronunciations.jsonl", "not json\n"), /pronunciations\.jsonl/);
  await broken(dir => write(dir, "pronunciations.jsonl", `${JSON.stringify({ op: "x", item_id: 99, pronunciation: "a", notation: "IPA", meaning: "b", fetched_at: "2026-11-28T10:00:00.000Z" })}\n`), /pronunciations\.jsonl/);
});

it("refuses a repository that uses a word id twice", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  await withItem(store);
  const file = path.join(dir, "repository", "words.jsonl");
  fs.appendFileSync(file, fs.readFileSync(file, "utf8"));
  await assert.rejects(Store.open(storageIn(dir)), /words\.jsonl.*uses an id twice/);
});

it("a removal stopped between any two files can be run again and leaves nothing of the chat", async t => {
  const seed = async (dir: string) => {
    const store = await Store.open(storageIn(dir));
    const kept = await withItem(store);
    await store.saveBatch("gone", "g1", [{ ...casa, form: "secretword", form_key: "secretword", meaning: "secret-meaning" }],
      [{ ...evidence, chat_id: "gone", message_id: "g1", used_form: "secretword", quote: "secret-quote", item_ref: "a" },
        { ...evidence, chat_id: "gone", message_id: "g2", quote: "secret-quote-two", item_id: kept }], [{ item_id: kept, addition: "secret-sense" }], ["g1", "g2"]);
    const secret = store.itemsIn("es").find(i => i.form === "secretword")!.id;
    await store.saveAssessment({ item_id: kept, level: "produces", reason: "secret-reason", weak_points: null, trigger: "threshold", model: "p/m", last_observation_id: 3, created_at: "2026-11-16T00:00:00.000Z" }, [], undefined);
    await store.replacePronunciations(secret, [{ pronunciation: "secret-sound", notation: "IPA", meaning: "secret-meaning" }], "2026-11-28T10:00:00.000Z");
    await store.replacePronunciations(kept, [{ pronunciation: "ˈkasa", notation: "IPA", meaning: "secret-sense" }], "2026-11-28T10:00:00.000Z");
    await store.recordBatchFailure("gone", "g3", "g3", "rejected", 3);
    await store.recordAssessmentFailure(secret, 2);
    return kept;
  };
  let replaced = 0;
  for (let stopAt = 1; stopAt === 1 || replaced >= stopAt; stopAt++) {
    const { dir, dispose } = tempDir(); t.after(dispose);
    const kept = await seed(dir);
    const real = storageIn(dir);
    replaced = 0;
    const count = () => { if (++replaced === stopAt) throw new Error("stopped"); };
    const stopping: PluginStorage = { withWriteScope: (write, options) => real.withWriteScope(scope => write({ ...scope,
      replaceText(target, text) { count(); scope.replaceText(target, text); },
      replaceJsonl(target, rows) { count(); scope.replaceJsonl(target, rows); } }), options) };
    const store = await Store.open(stopping);
    replaced = 0;
    const stopped = await store.purgeChat("gone").then(() => false, () => true);
    const reopened = await Store.open(storageIn(dir));
    await reopened.purgeChat("gone");
    assert.doesNotMatch(records(dir), /secret|gone/, `stopped before file ${stopAt}`);
    assert.deepEqual(reopened.itemsIn("es").map(i => i.id), [kept]);
    if (!stopped) break;
  }
});

it("keeps both answers when two chats use one message id", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  await store.saveBatch("c2", "b2", [], [{ ...evidence, chat_id: "c2", item_id: item }]);
  assert.equal(store.allObservations(item).length, 2);
});

it("applies two settings changes made at once, both", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  await Promise.all([store.updateSettings(s => ({ ...s, languages: ["es"] })), store.updateSettings(s => ({ ...s, regions: { es: "MX" } }))]);
  const reopened = await Store.open(storageIn(dir));
  assert.deepEqual([reopened.settings().languages, reopened.settings().regions], [["es"], { es: "MX" }]);
});

it("does not save pronunciations asked for before records were removed", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const item = await withItem(store);
  const asked = store.removals();
  await store.purgeChat("another");
  await assert.rejects(store.replacePronunciations(item, [{ pronunciation: "ˈkasa", notation: "IPA", meaning: "house" }], "2026-11-28T10:00:00.000Z", "house", asked), /removed while/);
  assert.equal(store.pronunciations(item).length, 0);
});

it("keeps an asked question on the word its chat used when another chat saves a third word with those letters", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  await store.saveBroughtWords("es", [{ form: "banco", meaning: "bank", new: true }], "first");
  const [bench] = await store.saveBroughtWords("es", [{ form: "banco", meaning: "bench", new: true }], "c1");
  const [shoal] = await store.saveBroughtWords("es", [{ form: "banco", meaning: "shoal", new: true }], "other");
  assert.equal(itemOf(store, "es", { form: "banco", new: true }, "c1"), bench);
  assert.deepEqual([...declaredIds(store, "es", [{ form: "banco", meaning: "bench", new: true }], "c1").ids], [bench]);
  assert.equal(itemOf(store, "es", { form: "banco", new: true }), shoal, "a question being asked now means the newest");
});

it("a full file is known again after a reopening, before anything is asked", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  await withItem(store);
  const limit = LIMITS.rows;
  t.after(() => { LIMITS.rows = limit; });
  LIMITS.rows = 1;
  assert.ok((await Store.open(storageIn(dir))).full() instanceof RepositoryFull);
});

it("drops the removed chat's unfinished write instead of finishing it", async t => {
  for (const file of ["observations.jsonl", "finalized.jsonl"]) {
    const { dir, dispose } = tempDir(); t.after(dispose);
    const store = await Store.open(failingAppend(dir, file));
    await assert.rejects(store.saveBatch("gone", "b1", [casa, perro], two.map(o => ({ ...o, chat_id: "gone" }))), /disk trouble/);
    // Finishing it would need this append, which fails: the removal must not depend on it.
    await store.purgeChat("gone");
    assert.deepEqual(store.itemsIn("es"), [], file);
    assert.equal(read(dir, "pending.json"), "null\n");
    assert.doesNotMatch(records(dir), /casa|perro|gone/, file);
    assert.deepEqual((await Store.open(storageIn(dir))).itemsIn("es"), []);
  }
});

it("refuses to finish a write that no longer fits, and changes nothing", async t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const store = await Store.open(failingAppend(dir, "observations.jsonl"));
  await assert.rejects(store.saveBatch("c1", "b1", [casa, perro], two), /disk trouble/);
  const limit = LIMITS.rows;
  t.after(() => { LIMITS.rows = limit; });
  LIMITS.rows = 1;
  const before = files(dir).map(name => read(dir, name));
  await assert.rejects(Store.open(storageIn(dir)), /does not fit/);
  assert.deepEqual(files(dir).map(name => read(dir, name)), before);
});

it("refuses to finish a write when the file as written on disk has no room, and changes nothing", async t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  await withItem(await Store.open(storageIn(dir)));
  await assert.rejects((await Store.open(failingAppend(dir, "observations.jsonl"))).saveBatch("c1", "b1", [casa, perro], two), /disk trouble/);
  const before = files(dir).map(name => read(dir, name));
  // The rows fit as this plugin writes them; the file holds them longer.
  await assert.rejects(Store.open(storageIn(dir), { bytesOnDisk: () => LIMITS.bytes }), /does not fit/);
  assert.deepEqual(files(dir).map(name => read(dir, name)), before);
});

it("keeps the sessions asked to be removed when it finishes a write that was saved before", async t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const store = await Store.open(failingAppend(dir, "finalized.jsonl"));
  await assert.rejects(store.recordBatchFailure("c1", "b1", "m1", "rejected", 1), /disk trouble/);
  await store.markRemoving("gone");
  const reopened = await Store.open(storageIn(dir));
  assert.deepEqual([...reopened.removing()], ["gone"]);
  assert.equal(reopened.batchState("c1", "b1")?.outcome, "skipped");
});

/** The question `ask` below saves under this id. */
const asked = (question: string) => ({ messageId: question, question });

it("keeps each question on the word it brought when one chat saves two words with the same letters", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  const ask = (question: string, meaning: string) => store.saveQuestions("es", [{ form: "banco", meaning, new: true, messageId: question, question }], "c1", () => []);
  const [bank] = await ask("q1", "bank");
  const [bench] = await ask("q2", "bench");
  const reopened = await Store.open(storageIn(dir));
  for (const entry of [{ form: "banco", new: true }, { form: "banco" }]) {
    assert.equal(itemOf(reopened, "es", entry, "c1", asked("q1")), bank);
    assert.equal(itemOf(reopened, "es", entry, "c1", asked("q2")), bench);
  }
  assert.deepEqual([...declaredIds(reopened, "es", [{ form: "banco" }], "c1", asked("q1")).ids], [bank]);
});

it("gives up the removed session's receipts in the same replacement that keeps the ids given out", async t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const store = await Store.open(storageIn(dir));
  for (const batchId of ["b1", "b2", "b3"]) await store.saveBatch("gone", batchId, [], []);
  await store.saveBatch("kept", "b4", [], []);
  const rows = () => read(dir, "finalized.jsonl").trim().split("\n").length;
  const before = rows();
  const base = storageIn(dir);
  const bounded: typeof base = { ...base, withWriteScope: (step, options) => base.withWriteScope(scope => step({ ...scope,
    replaceJsonl: (file, lines) => {
      if (file.endsWith("finalized.jsonl")) assert.ok(lines.length <= before, "never more rows than the file held");
      scope.replaceJsonl(file, lines);
    } }), options) };
  await (await Store.open(bounded)).purgeChat("gone");
  assert.equal(rows(), 2, "the other session's receipt and the ids");
});

it("makes nothing new from a session once its removal is asked for, before the records are gone", async t => {
  const { store, dir, dispose } = await tempStore(); t.after(dispose);
  const id = await withItem(store);
  await store.saveBatch("gone", "b2", [], [{ ...evidence, item_id: id, chat_id: "gone", quote: "mi secreto casa" }], [{ item_id: id, addition: "secret den" }]);
  assert.equal(store.rightQuotes(id).length, 2);
  const removals = store.removals();
  await store.markRemoving("gone");
  for (const open of [store, await Store.open(storageIn(dir))]) {
    assert.deepEqual(open.rightQuotes(id), ["mi casa"]);
    assert.deepEqual(open.allObservations(id).map(o => o.chat_id), ["c1"]);
    assert.equal(open.item(id)!.meaning, "house");
  }
  await assert.rejects(store.replacePronunciations(id, [], "2026-12-26T10:00:00Z", "house", removals), /removed while/);
});

it("never lets a question stand for a same-letter word it did not record", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const ask = (question: string, meaning: string, uses: number[] = []) => store.saveQuestions("es",
    [{ form: "banco", meaning, new: true, messageId: question, question }], "c1", () => uses.map(itemId => ({ itemId, messageId: question, question })));
  const [bank] = await ask("q0", "bank");
  const [bench] = await ask("q1", "bench", [bank!]);
  await ask("q2", "shoal");
  assert.equal(itemOf(store, "es", { form: "banco", new: true }, "c1", asked("q1")), bench, "the one it brought");
  assert.equal(itemOf(store, "es", { form: "banco" }, "c1", asked("q1")), null, "two of its words have the letters");
  assert.deepEqual([...declaredIds(store, "es", [{ form: "banco" }], "c1", asked("q1")).ids], [bank, bench]);
});

it("has no assessment for a word a pending removal touches, and saves none", async t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const store = await Store.open(storageIn(dir));
  const id = await withItem(store);
  await store.saveBatch("gone", "b2", [], [{ ...evidence, item_id: id, chat_id: "gone", quote: "mi secreto casa" }]);
  const judgment = { item_id: id, level: "produces" as const, reason: "said mi secreto casa", weak_points: null, trigger: "threshold" as const,
    model: "m", last_observation_id: 2, created_at: "2026-12-26T10:00:00Z" };
  await store.saveAssessment(judgment, [1], undefined);
  assert.equal(store.currentAssessment(id)?.reason, judgment.reason);
  await store.markRemoving("gone");
  for (const open of [store, await Store.open(storageIn(dir))]) {
    assert.equal(open.currentAssessment(id), undefined);
    assert.equal(open.withheld(id), true);
    assert.equal(await open.saveAssessment(judgment, [1], "a secret den"), null);
  }
  assert.equal(read(dir, "assessments.jsonl").trim().split("\n").length, 1, "nothing new saved");
  await store.purgeChat("gone");
  assert.equal(store.withheld(id), false);
  assert.equal(read(dir, "assessments.jsonl").trim(), "");
  assert.notEqual(await store.saveAssessment({ ...judgment, reason: "again", last_observation_id: 1 }, [1], undefined), null);
});

it("shows readers, while a removal is pending, the words the finished removal will leave", async t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const store = await Store.open(storageIn(dir));
  const word = (ref: string, form: string) => ({ ref, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  const said = (chat_id: string, message_id: string) => ({ ...evidence, chat_id, message_id });
  const { itemIds: [alone, shared] } = await store.saveBatch("gone", "b1", [word("a", "guarida"), word("s", "casa")],
    [{ ...said("gone", "m1"), item_ref: "a" }, { ...said("gone", "m2"), item_ref: "s" }]);
  await store.saveBatch("kept", "b2", [], [{ ...said("kept", "m3"), item_id: shared! }], [{ item_id: shared!, addition: "home" }]);
  const [held] = await store.saveBroughtWords("es", [{ form: "cueva", meaning: "cave", new: true }], "gone");
  const view = (s: Store) => ({ words: s.itemsIn("es").map(i => [i.id, i.form, i.meaning]), answers: s.allObservations(shared!).map(o => o.chat_id) });
  const otherUses = () => [{ itemId: store.itemByKey("es", "cueva")!.id, chatId: "asked", messageId: "r1", question: "c1" }];
  await store.markRemoving("gone");
  assert.equal(store.item(alone!), undefined);
  assert.equal(store.item(held!), undefined);
  assert.equal(await store.saveAssessment({ item_id: alone!, level: "produces", reason: "r", weak_points: null, trigger: "threshold",
    model: "m", last_observation_id: 1, created_at: "2026-12-26T10:00:00Z" }, [1], undefined), null, "a judgment asked before is dropped");
  const pending = view(store);
  assert.deepEqual(view(await Store.open(storageIn(dir))), pending);
  await store.purgeChat("gone", otherUses);
  assert.deepEqual(view(store).words, [...pending.words, [held, "cueva", "cave"]], "and a word an unrecorded saved question holds is kept");
  assert.deepEqual(view(store).answers, pending.answers);
});

it("refuses a batch a removal was asked during, so what the models were shown is not saved from it", async t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const store = await Store.open(storageIn(dir));
  const removals = store.removals();
  await store.markRemoving("gone");
  await assert.rejects(store.saveBatch("other", "b1", [], [], [], [], undefined, removals), /removed while/);
  assert.equal(store.batchState("other", "b1"), undefined);
  assert.deepEqual(await store.saveBatch("other", "b1", [], []), { itemIds: [], already: false });
});
