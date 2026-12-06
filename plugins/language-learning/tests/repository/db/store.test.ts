import assert from "node:assert/strict";
import path from "node:path";
import { it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../../../src/repository/db/store.ts";
import fs from "node:fs";
import { MOVED_REASON, correctLevels, levelBounds, wordStates } from "../../../src/repository/ladder/abilities.ts";
import { tempDir, tempStore } from "../helpers.ts";
import { formKey, mixedScripts } from "../../../src/repository/words/normalize.ts";

const evidence = { modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: "casa", usage: null, quote: "mi casa", fix: null,
  chat_id: "c1", message_id: "m1", occurred_at: "2026-11-15T00:00:00.000Z" };

function withItem(store: Store): number {
  const { itemIds } = store.saveBatch("c1", "m1", [{ ref: "a", language: "es", kind: "word", form: "Casa", form_key: "casa", meaning: "house" }],
    [{ ...evidence, item_ref: "a" }]);
  return itemIds[0]!;
}

it("creates the schema and keys items by language and form; two words may share a form (v6)", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const insert = store.db.prepare("INSERT INTO symbol_item (language, kind, form, form_key, meaning) VALUES (?, ?, ?, ?, ?)");
  insert.run("es", "word", "casa", "casa", "house");
  insert.run("es", "expression", "Casa", "casa", "a firm");
  assert.deepEqual(store.itemsIn("es").map(i => i.meaning), ["house", "a firm"], "the second casa row is saved");
  assert.throws(() => insert.run("es", "grammar", "ser + adj", "ser + adj", "x"), /CHECK/);
  assert.throws(() => insert.run("es", "phrase", "x", "x", "x"), /CHECK/);
  insert.run("pt", "word", "casa", "casa", "house");
  assert.equal(store.itemByKey("es", "casa")?.meaning, "house");
  assert.equal(store.itemByKey("fr", "casa"), undefined);
  assert.deepEqual(store.itemsByIds("es", [1, 2, 3, 99]).map(i => i.id), [1, 2]);
});

it("requires claim xor evidence, used_form for evidence only, fix only for mistakes", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  const insert = store.db.prepare(`INSERT INTO observation (item_id, modality, task, help, outcome, claim, used_form, quote, fix, chat_id, message_id, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'c1', ?, '2026-11-15T00:00:00.000Z')`);
  insert.run(item, null, null, null, null, "dont_know", null, "what is casa?", null, "m2");
  assert.throws(() => insert.run(item, "wrote", "options", "none", "right", "knows", "casa", "q", null, "m3"), /CHECK/);
  assert.throws(() => insert.run(item, "wrote", "options", "none", "right", null, null, "q", null, "m3"), /CHECK/);
  assert.throws(() => insert.run(item, "wrote", "options", "none", "right", null, "casa", "q", "fix", "m3"), /CHECK/);
  insert.run(item, "wrote", "options", "none", "wrong", null, "caza", "caza", "casa", "m3");
});

it("never reuses observation ids and exposes the newest assessment", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  const first = store.allObservations(item)[0]!.id;
  store.db.prepare("DELETE FROM observation WHERE id = ?").run(first);
  store.saveBatch("c1", "m2", [], [{ ...evidence, message_id: "m2", item_id: item }]);
  assert.ok(store.allObservations(item)[0]!.id > first);
  const base = { item_id: item, reason: "r", weak_points: null, trigger: "threshold" as const, model: "p/m", last_observation_id: 2, created_at: "2026-11-15T00:00:00.000Z" };
  store.saveAssessment({ ...base, level: "recognizes" }, [], undefined);
  store.saveAssessment({ ...base, level: "produces" }, [], "a home");
  assert.equal(store.currentAssessment(item)!.level, "produces");
  assert.equal(store.item(item)!.meaning, "house; a home");
});

it("rolls a batch back as a whole", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  assert.throws(() => store.saveBatch("c1", "m1", [{ ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }],
    [{ ...evidence, item_ref: "a" }, { ...evidence, item_ref: "missing" }]));
  assert.equal(store.itemSummaries(null).length, 0);
  assert.equal(store.batchState("m1"), undefined, "a rolled-back batch is not marked saved");
});

it("refuses a newer database", t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const file = path.join(dir, "db.sqlite");
  new Store(file).close();
  const raw = new DatabaseSync(file); raw.exec("PRAGMA user_version = 99"); raw.close();
  assert.throws(() => new Store(file), /newer than this plugin/);
});

it("refuses a version 2 database, the first version newer than this plugin, and leaves it unchanged", t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const file = path.join(dir, "db.sqlite");
  new Store(file).close();
  const raw = new DatabaseSync(file); raw.exec("PRAGMA user_version = 2"); raw.close();
  const before = fs.readFileSync(file);
  assert.throws(() => new Store(file), /version 2, newer than this plugin \(1\)/);
  assert.deepEqual(fs.readFileSync(file), before, "the file is not rewritten");
});

it("creates a new database at version 1, counting answers toward reliable from its creation, and opens it again as it is", t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const file = path.join(dir, "db.sqlite");
  const created = Date.parse("2026-12-01T09:30:00.000Z");
  const store = new Store(file, () => created);
  assert.equal((store.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 1);
  assert.equal(store.reliableSince(), "2026-12-01T09:30:00.000Z");
  assert.deepEqual(store.db.prepare("SELECT key FROM plugin_meta").all().map(r => ({ ...r })), [{ key: "reliable_since" }]);
  store.close();
  const again = new Store(file, () => created + 86_400_000); t.after(() => again.close());
  assert.equal(again.reliableSince(), "2026-12-01T09:30:00.000Z", "a second open keeps the creation time");
  assert.deepEqual(fs.readdirSync(dir).filter(name => !name.startsWith("db.sqlite")), [], "no other file beside it");
});

it("allows one observation per item and message: a message seen again adds nothing", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  const due = store.schedule(item)!.due;
  // An edited message comes back under a new batchId with the same message id.
  store.saveBatch("c1", "edited", [], [{ ...evidence, quote: "casa", outcome: "wrong", fix: "casa", item_id: item }]);
  assert.deepEqual(store.allObservations(item).map(o => o.quote), ["mi casa"], "no second observation");
  assert.equal(store.schedule(item)!.due, due, "no second rating");
  store.saveBatch("c1", "b2", [], [{ ...evidence, message_id: "m2", item_id: item }]);
  assert.equal(store.allObservations(item).length, 2);
});

it("saves a batch once: the same batchId again adds no observations and no rating", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = (ref: string) => ({ ref, language: "es", kind: "word" as const, form: "perro", form_key: "perro", meaning: "dog" });
  const observation = (message_id: string) => ({ ...evidence, message_id, used_form: "perro", quote: "perro", item_ref: "p" });
  const first = store.saveBatch("c1", "batch-1", [item("p")], [observation("m1")]);
  assert.equal(first.already, false);
  const schedule = { ...store.schedule(first.itemIds[0]!)! };
  const again = store.saveBatch("c1", "batch-1", [item("p")], [observation("m1"), observation("m2")]);
  assert.equal(again.already, true);
  const [saved] = store.itemSummaries("es");
  assert.equal(store.itemSummaries("es").length, 1);
  assert.equal(saved!.observation_count, 1);
  assert.deepEqual({ ...store.schedule(saved!.id)! }, schedule);
  assert.equal(store.batchState("batch-1")?.outcome, "saved");
});

// Strikes are kept by the batch's first message, not by batchId, and crashes in a row count apart.
it("counts strikes by the batch's first message, so a batch that grows keeps its count, and skips it after the limit", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  assert.equal(store.batchState("b1"), undefined);
  assert.equal(store.recordBatchFailure("c1", "b1", "m1", "rejected", 3), "retry");
  assert.equal(store.recordBatchFailure("c1", "b1+", "m1", "rejected", 3), "retry", "the batch grew: a new batchId, the same first message");
  assert.deepEqual(store.batchStrikes("c1", "m1"), { failures: 2, crashes: 0 });
  assert.equal(store.recordBatchFailure("c1", "b2", "m5", "rejected", 3), "retry", "another first message has its own count");
  assert.equal(store.recordBatchFailure("c2", "b3", "m1", "rejected", 3), "retry", "another chat has its own count");
  assert.equal(store.recordBatchFailure("c1", "b1++", "m1", "rejected", 3), "skipped");
  assert.equal(store.batchState("b1++")?.outcome, "skipped");
  assert.equal(store.saveBatch("c1", "b1++", [], []).already, true, "a skipped batch is not saved later");
});

it("skips a batch after the same worker crash three times in a row; a rejected answer between them ends the run", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  assert.equal(store.recordBatchFailure("c1", "b1", "m1", "crash", 3), "retry");
  assert.equal(store.recordBatchFailure("c1", "b1", "m1", "crash", 3), "retry");
  assert.equal(store.recordBatchFailure("c1", "b1", "m1", "rejected", 3), "retry");
  assert.deepEqual(store.batchStrikes("c1", "m1"), { failures: 1, crashes: 0 });
  for (let i = 0; i < 2; i++) assert.equal(store.recordBatchFailure("c1", "b1", "m1", "crash", 3), "retry");
  assert.equal(store.recordBatchFailure("c1", "b1", "m1", "crash", 3), "skipped");
  assert.deepEqual([...store.skippedBatches()], [["c1", 1]], "shown under Skipped batches");
});

it("saves a second word with the same key when a batch brings one (v6)", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const casa = { ref: "a", language: "es", kind: "word" as const, form: "casa", form_key: "casa", meaning: "house" };
  const [id] = store.saveBatch("c1", "b1", [casa], [{ ...evidence, item_ref: "a" }]).itemIds;
  const [second] = store.saveBatch("c1", "b2", [{ ...casa, meaning: "home" }], [{ ...evidence, message_id: "m2", item_ref: "a" }]).itemIds;
  assert.notEqual(second, id, "two ids");
  assert.deepEqual([store.item(id!)!.meaning, store.item(second!)!.meaning], ["house", "home"]);
  assert.equal(store.allObservations(id!).length, 1);
  assert.equal(store.allObservations(second!).length, 1);
});

it("enforces the item_schedule state range", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  const insert = store.db.prepare(`INSERT OR REPLACE INTO item_schedule (item_id, due, due_day, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, learning_steps, state, last_review)
    VALUES (?, '2026-11-19T04:00:00.000Z', NULL, 0, 0, 0, 0, 0, 0, 0, ?, NULL)`);
  assert.throws(() => insert.run(item, 4), /CHECK/);
  insert.run(item, 3);
});

it("stores a usage note on evidence and on claims", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  store.saveBatch("c1", "m2", [], [
    { ...evidence, message_id: "m2", usage: "casa + de + owner", item_id: item },
    { ...evidence, modality: null, task: null, help: null, outcome: null, claim: "asked_meaning", used_form: null, usage: "en casa", message_id: "m3", item_id: item },
  ]);
  assert.deepEqual(store.allObservations(item).map(o => o.usage), ["en casa", "casa + de + owner", null]);
});

it("remembers a spelling only from a right answer that differs from the form", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const ir = { ref: "ir", language: "es", kind: "word" as const, form: "ir", form_key: "ir", meaning: "to go" };
  const said = (message_id: string, used_form: string | null, outcome: string | null, extra: object = {}) =>
    ({ ...evidence, message_id, used_form, outcome, quote: used_form ?? "no sé", fix: outcome === "right" || outcome === null ? null : "fui", ...extra });
  const { itemIds: [id] } = store.saveBatch("c1", "m1", [ir], [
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

it("remembers no spelling from a used form of several words when the item's own form is one word, as einkaufen from \"kaufe ich heute im Supermarkt ein\", and still saves the answer with that used form; an item of several words, a one-word used form and a script written without spaces are as before", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const word = (ref: string, language: string, form: string) => ({ ref, language, kind: (/\s/.test(form) ? "expression" : "word") as "word" | "expression", form, form_key: form.toLocaleLowerCase(language), meaning: ref });
  const right = (message_id: string, item_ref: string, used_form: string) => ({ ...evidence, message_id, used_form, quote: used_form, item_ref });
  const { itemIds: [einkaufen, zumBeispiel, strasse, gehen, klein, mian] } = store.saveBatch("c1", "b1", [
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

it("a marked spelling that ends in an apostrophe, straight or curly, is not refused for it, so \"perche'\" is saved for perché; any other punctuation at the end or the start is still refused", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const word = (ref: string, form: string) => ({ ref, language: "it", kind: "word" as const, form, form_key: form, meaning: ref });
  const right = (message_id: string, item_ref: string, used_form: string) => ({ ...evidence, message_id, used_form, quote: used_form, item_ref, spelling: true });
  const forms = [["why", "perché"], ["because", "poiché"], ["coffee", "caffè"], ["also", "anche"], ["then", "allora"]] as const;
  const { itemIds } = store.saveBatch("c1", "b1", forms.map(([ref, form]) => word(ref, form)), [
    right("m1", "why", "perche'"), right("m2", "because", "poiche\u2019"), right("m3", "coffee", "caffe."), right("m4", "also", "anche!"), right("m5", "then", "'allora"),
  ]);
  const aliases = itemIds.map(id => store.aliases(id));
  assert.deepEqual(aliases, [["perche'"], ["poiche\u2019"], [], [], []], "perche' and poiche’ saved; a full stop, an exclamation mark and a leading apostrophe refused");
});

it("remembers a spelling only when the background check marks it, refuses a marked one that is romanised, mixes scripts, holds a space the word lacks, starts or ends with punctuation or equals the word after markFold, and keeps the spellings saved before", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const word = (ref: string, language: string, form: string) => ({ ref, language, kind: "word" as const, form, form_key: form.toLocaleLowerCase(language), meaning: ref });
  const right = (message_id: string, item_ref: string, used_form: string, spelling: boolean) => ({ ...evidence, message_id, used_form, quote: used_form, item_ref, spelling });
  const forms = [["schön", "de", "schön"], ["gehen", "de", "gehen"], ["querer", "es", "querer"], ["hakkyo", "ko", "학교"], ["trem", "pt", "o trem"], ["futari", "ja", "二人"],
    ["moloko", "ru", "молоко"], ["chumon", "ja", "ご注文は"], ["unpo", "it", "un po' di"], ["hisab", "ar", "الحساب"], ["yoroshiku", "ja", "どうぞ よろしく"], ["bowuguan", "zh", "博物馆"]] as const;
  const { itemIds } = store.saveBatch("c1", "b1", forms.map(([ref, language, form]) => word(ref, language, form)), [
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
  // A spelling saved before this rule stays and still finds its word.
  store.db.prepare("INSERT INTO item_alias (language, alias_key, item_id, alias, observation_id) VALUES (?, ?, ?, ?, ?)").run("de", "ging", itemIds[1]!, "ging", store.allObservations(itemIds[1]!)[0]!.id);
  assert.deepEqual(store.itemsByAliasKeys("de", ["ging"]).map(i => i.id), [itemIds[1]]);
});

it("the mixed-script check counts kanji, kana, hangul and bopomofo as one script", () => {
  assert.equal(mixedScripts("食べる"), false);
  assert.equal(mixedScripts("ネコ"), false);
  assert.equal(mixedScripts("молокo"), true);
  assert.equal(mixedScripts("schoen"), false);
  assert.equal(mixedScripts("Tシャツ"), true);
});

it("never remembers a picked option as a spelling, and saves the rest of the observation", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const nihao = { ref: "nihao", language: "zh", kind: "word" as const, form: "你好", form_key: "你好", meaning: "hello" };
  const { itemIds: [id] } = store.saveBatch("c1", "m1", [nihao], [
    { ...evidence, modality: "read", task: "options", used_form: "Hello", quote: "Hello", item_ref: "nihao" },
  ]);
  assert.deepEqual(store.aliases(id!), []);
  assert.deepEqual(store.spellings("zh").map(s => s.key), ["你好"]);
  const [saved] = store.allObservations(id!);
  assert.deepEqual([saved!.modality, saved!.task, saved!.outcome, saved!.used_form], ["read", "options", "right", "Hello"]);
  assert.ok(store.schedule(id!), "the pick is still rated");
});

it("never remembers a typed meaning as a spelling: only a written or spoken answer teaches one", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const mian = { ref: "mian", language: "zh", kind: "expression" as const, form: "我要一碗面", form_key: "我要一碗面", meaning: "I want a bowl of noodles" };
  const said = (message_id: string, modality: string, used_form: string) => ({ ...evidence, message_id, modality, task: "cued_recall", used_form, quote: used_form, item_ref: "mian" });
  const { itemIds: [id] } = store.saveBatch("c1", "m1", [mian], [
    said("m1", "read", "I want a bowl of noodles"),
    said("m2", "heard", "I want one bowl of noodles"),
    said("m3", "wrote", "我要一碗麵"),
  ]);
  assert.deepEqual(store.aliases(id!), ["我要一碗麵"], "the typed meanings teach nothing, the written variant does");
  assert.equal(store.allObservations(id!).length, 3, "the read and heard answers are still saved");
});

it("remembers a right hear_type drill answer as a spelling only when the learner wrote the language; a purge keeps a spelling only on such an answer", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const mian = { ref: "mian", language: "zh", kind: "expression" as const, form: "我要一碗面", form_key: "我要一碗面", meaning: "I want a bowl of noodles" };
  const hearType = (chat: string, message_id: string, modality: string, used_form: string) => ({ ...evidence, chat_id: chat, message_id, modality, task: "cued_recall", used_form, quote: used_form, question_form: "hear_type" });
  const { itemIds: [id] } = store.saveBatch("c1", "m1", [mian], [
    { ...hearType("c1", "m1", "wrote", "我要一碗麵"), item_ref: "mian" },
    // The learner typed the English meaning: the extractor says heard, so it is no spelling.
    { ...hearType("c1", "m2", "heard", "I want noodles"), item_ref: "mian" },
  ]);
  assert.deepEqual(store.aliases(id!), ["我要一碗麵"], "the answer written in the language teaches the spelling; the typed meaning does not");
  assert.deepEqual(store.itemsByAliasKeys("zh", ["i want noodles"]), []);
  // Another chat's hear_type answer typed as the meaning keeps nothing; one written in the language keeps the spelling.
  store.saveBatch("c2", "b2", [], [{ ...hearType("c2", "m3", "heard", "我要一碗麵"), item_id: id! }]);
  store.saveBatch("c3", "b3", [], [{ ...hearType("c3", "m4", "wrote", "我要一碗麵"), item_id: id! }]);
  store.purgeChat("c1");
  assert.deepEqual(store.aliases(id!), ["我要一碗麵"], "the other chat's answer written in the language keeps the spelling");
  store.purgeChat("c3");
  assert.deepEqual(store.aliases(id!), [], "a heard hear_type answer keeps no spelling");
});

it("never lets a hear_type answer written in the language lift the level toward produces: it gives no write_cued pass", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const { itemIds: [id] } = store.saveBatch("c1", "m1", [{ ref: "a", language: "zh", kind: "word", form: "面", form_key: "面", meaning: "noodles" }],
    [{ ...evidence, modality: "wrote", task: "cued_recall", used_form: "面", quote: "面", question_form: "hear_type", item_ref: "a" }]);
  const answers = store.datedAttempts(id!);
  assert.deepEqual(levelBounds(wordStates(answers, store.reliableSince()), answers, []), { lowest: "understands", highest: "understands" });
});

it("lets one spelling point at two items and rolls aliases back with the batch", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = (ref: string, form: string) => ({ ref, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  const fue = (message_id: string, item_ref: string) => ({ ...evidence, message_id, used_form: "fue", quote: "fue", item_ref });
  store.saveBatch("c1", "m2", [item("ir", "ir"), item("ser", "ser")], [fue("m1", "ir"), fue("m2", "ser")]);
  assert.deepEqual(store.spellings("es").filter(s => s.key === "fue").map(s => s.item_id).sort(), [1, 2]);
  assert.throws(() => store.saveBatch("c1", "m3", [], [{ ...evidence, message_id: "m3", used_form: "voy", quote: "voy", item_id: 1 }, { ...evidence, item_ref: "missing" }]));
  assert.deepEqual(store.aliases(1), ["fue"]);
});

it("adds to a meaning, never replaces or shortens it, and skips what it already says", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  store.appendMeaning(item, " home ");
  assert.equal(store.item(item)!.meaning, "house; home");
  store.appendMeaning(item, "HOUSE");
  store.appendMeaning(item, "");
  assert.equal(store.item(item)!.meaning, "house; home");
  store.appendMeaning(item, "x".repeat(300));
  assert.equal(store.item(item)!.meaning, "house; home", "an addition that would pass 300 characters is left out");
  store.saveBatch("c1", "m2", [], [{ ...evidence, message_id: "m2", item_id: item }], [{ item_id: item, addition: "a building" }]);
  assert.equal(store.item(item)!.meaning, "house; home; a building");
  assert.throws(() => store.saveBatch("c1", "m3", [], [{ ...evidence, message_id: "m3", item_id: item }, { ...evidence, item_ref: "missing" }], [{ item_id: item, addition: "lost" }]));
  assert.equal(store.item(item)!.meaning, "house; home; a building");
});

it("pre-fills the languages setting from the database once, then keeps what is saved", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  assert.deepEqual(store.settings().languages, [], "a new database lists no languages");
  store.saveBatch("c1", "m1", [{ ref: "a", language: "zh", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" }],
    [{ ...evidence, used_form: "碗", quote: "碗", item_ref: "a" }]);
  assert.deepEqual(store.settings().languages, ["zh"], "the languages of the saved items");
  store.saveSettings({ ...store.settings(), languages: ["es"] });
  assert.deepEqual(store.settings().languages, ["es"]);
  store.saveSettings({ ...store.settings(), languages: [] });
  assert.deepEqual(store.settings().languages, [], "an emptied list stays empty");
});

it("persists the languages setting across reopening", t => {
  const { dir, dispose } = tempDir(); t.after(dispose);
  const file = path.join(dir, "db.sqlite");
  const first = new Store(file);
  first.saveSettings({ ...first.settings(), languages: ["fr", "es"] });
  first.close();
  const second = new Store(file); t.after(() => second.close());
  assert.deepEqual(second.settings().languages, ["fr", "es"]);
});

it("a saved right unprompted use leaves the word's schedule as it was, and the purge rebuild agrees", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  const before = { ...store.schedule(item)! };
  const unprompted = { ...evidence, task: "unprompted", occurred_at: "2026-11-20T00:00:00.000Z" };
  store.saveBatch("c2", "b2", [], [{ ...unprompted, chat_id: "c2", message_id: "m2", item_id: item }]);
  assert.equal(store.allObservations(item).length, 2, "the use is saved");
  assert.deepEqual({ ...store.schedule(item)! }, before, "and does not rate");
  store.saveBatch("c3", "b3", [], [{ ...unprompted, outcome: "wrong", fix: "casa", chat_id: "c3", message_id: "m3", occurred_at: "2026-11-21T00:00:00.000Z", item_id: item }]);
  assert.equal(store.schedule(item)!.last_review, "2026-11-21T00:00:00.000Z", "a wrong one still rates");
  store.purgeChat("c3");
  assert.deepEqual({ ...store.schedule(item)! }, before, "rebuilt from what is left, the right unprompted use rating nothing");
});

it("purges one chat's traces: its observations and spellings, the items left with none, and the assessments and schedules they fed", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const o = (chat: string, id: string, extra: object = {}) => ({ ...evidence, chat_id: chat, message_id: id, ...extra });
  const items = [
    { ref: "casa", language: "es", kind: "word" as const, form: "casa", form_key: "casa", meaning: "house" },
    { ref: "ir", language: "es", kind: "word" as const, form: "ir", form_key: "ir", meaning: "to go" },
  ];
  const { itemIds: [casa, ir] } = store.saveBatch("gone", "b1", items, [
    { ...o("gone", "m1"), item_ref: "casa" },
    { ...o("gone", "m2", { used_form: "fui", quote: "fui" }), item_ref: "ir" },
  ]);
  store.saveBatch("kept", "b2", [], [{ ...o("kept", "m3", { used_form: "voy", quote: "voy", occurred_at: "2026-11-16T00:00:00.000Z" }), item_id: ir! }]);
  const assessment = store.saveAssessment({ item_id: ir!, level: "produces", reason: "r", weak_points: null, trigger: "threshold", model: "m", last_observation_id: 3, created_at: "2026-11-16T00:00:00.000Z" }, [2, 3], undefined);
  store.recordBatchFailure("gone", "b9", "m9", "rejected", 3);
  assert.deepEqual(store.aliases(ir!), ["fui", "voy"]);
  assert.deepEqual(store.purgeChat("gone"), [casa], "casa had only the purged chat's observation");
  assert.equal(store.item(casa!), undefined);
  assert.equal(store.schedule(casa!), undefined);
  assert.deepEqual(store.allObservations(ir!).map(o => o.chat_id), ["kept"]);
  assert.deepEqual(store.aliases(ir!), ["voy"], "the purged chat's spelling goes, the other chat's stays");
  assert.equal(store.currentAssessment(ir!), undefined, "the assessment that rested on the purged observation goes");
  assert.deepEqual(store.citations(assessment), []);
  assert.equal(store.schedule(ir!)?.last_review, "2026-11-16T00:00:00.000Z", "the schedule is rebuilt from what is left");
  assert.deepEqual(store.batchStrikes("gone", "m9"), { failures: 0, crashes: 0 });
  assert.deepEqual(store.purgeChat("gone"), [], "idempotent");
});

it("purge keeps a spelling another chat also taught, pointing it at that chat's observation, and drops it once none teaches it", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const o = (chat: string, id: string, extra: object = {}) => ({ ...evidence, chat_id: chat, message_id: id, used_form: "fui", quote: "fui", ...extra });
  const { itemIds: [ir] } = store.saveBatch("gone", "b1", [{ ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" }],
    [{ ...o("gone", "m1"), item_ref: "ir" }]);
  store.saveBatch("kept", "b2", [], [{ ...o("kept", "m2", { used_form: "Fui", occurred_at: "2026-11-16T00:00:00.000Z" }), item_id: ir! }]);
  store.saveBatch("other", "b3", [], [{ ...o("other", "m3", { outcome: "wrong", fix: "fui", used_form: "fue" }), item_id: ir! }]);
  store.saveBatch("reader", "b4", [], [{ ...o("reader", "m4", { modality: "read", task: "cued_recall", occurred_at: "2026-11-17T00:00:00.000Z" }), item_id: ir! }]);
  assert.deepEqual(store.aliases(ir!), ["fui"]);
  store.purgeChat("gone");
  assert.deepEqual(store.aliases(ir!), ["fui"], "kept's observation still teaches the spelling");
  const kept = store.allObservations(ir!).find(x => x.chat_id === "kept")!.id;
  const row = store.db.prepare("SELECT observation_id FROM item_alias WHERE item_id = ?").get(ir!) as { observation_id: number };
  assert.equal(row.observation_id, kept, "the spelling now rests on kept's observation");
  store.purgeChat("kept");
  assert.deepEqual(store.aliases(ir!), [], "no remaining observation teaches it: a wrong answer and a read answer teach no spelling");
});

// ─── version 4: pronunciations ─────────────────────────────────────────
const XING = [
  { pronunciation: "xíng", notation: "pinyin", meaning: "to walk; OK" },
  { pronunciation: "háng", notation: "pinyin", meaning: "a row; a trade" },
];

/** A word with one observation from `chat`. */
function word(store: Store, language: string, form: string, meaning: string, chat = "c1"): number {
  const { itemIds } = store.saveBatch(chat, `${chat}:${language}:${form}`, [{ ref: "w", language, kind: "word", form, form_key: form.toLowerCase(), meaning }],
    [{ ...evidence, used_form: form, quote: form, chat_id: chat, message_id: `${chat}:${language}:${form}`, item_ref: "w" }]);
  return itemIds[0]!;
}

it("saves two words with the same letters and different meanings", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const insert = store.db.prepare("INSERT INTO symbol_item (language, kind, form, form_key, meaning) VALUES (?, ?, ?, ?, ?)");
  insert.run("ar", "word", "ذهب", "ذهب", "went");
  insert.run("ar", "word", "ذهب", "ذهب", "gold");
  assert.deepEqual(store.itemsIn("ar").map(i => [i.id, i.meaning]), [[1, "went"], [2, "gold"]]);
});

it("saves an answer's question type, drill, lesson, dialogue, dictogloss, hinge_reading or story_relay, and refuses any other value with the whole batch", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  store.saveBatch("c1", "b2", [], [
    { ...evidence, message_id: "m2", question_form: "write_cued", question_type: "drill", item_id: item },
    { ...evidence, message_id: "m3", question_type: "lesson", item_id: item },
    { ...evidence, message_id: "m4", question_form: "hear_pick", question_type: "dialogue", item_id: item },
    { ...evidence, message_id: "m5", question_form: "hear_type", question_type: "dictogloss", item_id: item },
    { ...evidence, message_id: "m6", question_form: "read_pick", question_type: "hinge_reading", item_id: item },
    { ...evidence, message_id: "m7", question_form: "own_sentence", question_type: "story_relay", item_id: item },
  ]);
  assert.deepEqual(store.allObservations(item).map(o => [o.message_id, o.question_type]).sort(),
    [["m1", null], ["m2", "drill"], ["m3", "lesson"], ["m4", "dialogue"], ["m5", "dictogloss"], ["m6", "hinge_reading"], ["m7", "story_relay"]]);
  assert.throws(() => store.saveBatch("c1", "b3", [], [
    { ...evidence, message_id: "m8", item_id: item },
    { ...evidence, message_id: "m9", question_type: "quiz", item_id: item },
  ]), /^Error: Unknown question type "quiz"\.$/);
  assert.equal(store.allObservations(item).length, 7, "the refused batch saves nothing");
  assert.equal(store.batchState("b3"), undefined);
});

it("saves a brought word once with its meaning and no schedule, never overwrites a meaning, and saves nothing for a word saved by key, known spelling or mark variant", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const casa = withItem(store);
  store.saveBatch("c1", "b2", [{ ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" }],
    [{ ...evidence, message_id: "m2", used_form: "fui", quote: "fui", item_ref: "ir" }]);
  store.saveBatch("c1", "b3", [{ ref: "cafe", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }], [{ ...evidence, message_id: "m3", used_form: "café", quote: "café", item_ref: "cafe" }]);
  const before = store.itemsIn("es").length;
  const ids = store.saveBroughtWords("es", [
    { form: "vecino", meaning: "neighbour" }, { form: "Vecino", meaning: "next-door" }, { form: "a veces", meaning: "sometimes" }, { form: "ni...ni", meaning: "neither…nor" },
    { form: "casa", meaning: "home" }, { form: "fui", meaning: "I went" }, { form: "ca\u00ADfé", meaning: "coffee" },
  ]);
  assert.equal(ids.length, 3, "three new words; the same key twice is one");
  assert.equal(store.itemsIn("es").length, before + 3);
  const vecino = store.itemByKey("es", "vecino")!;
  assert.deepEqual([vecino.form, vecino.kind, vecino.meaning], ["vecino", "word", "neighbour"], "the first meaning stays");
  assert.equal(store.itemByKey("es", "a veces")!.kind, "expression", "a form with a space is an expression");
  assert.deepEqual([store.itemByKey("es", "ni…ni")!.form, store.itemByKey("es", "ni…ni")!.kind], ["ni…ni", "expression"], "a form with … is an expression");
  assert.equal(store.schedule(vecino.id), undefined, "no schedule until its first rated answer");
  assert.equal(store.allObservations(vecino.id).length, 0);
  assert.equal(store.item(casa)!.meaning, "house", "a saved word's meaning is never overwritten");
  assert.deepEqual(store.saveBroughtWords("es", [{ form: "vecino", meaning: "other" }]), [], "saved once");
  assert.equal(store.itemByKey("es", "vecino")!.meaning, "neighbour");
});

it("records each message of a saved batch as processed, once: a batch saved again adds nothing", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const item = withItem(store);
  assert.equal(store.processedMessage("c1", "m1"), false, "a batch saved with no message ids records none");
  store.saveBatch("c1", "b2", [], [{ ...evidence, message_id: "m2", item_id: item }], [], ["t1", "m2"]);
  assert.equal(store.processedMessage("c1", "t1"), true);
  assert.equal(store.processedMessage("c1", "m2"), true);
  assert.equal(store.processedMessage("c2", "m2"), false, "by chat");
  assert.equal(store.saveBatch("c1", "b2", [], [], [], ["m3"]).already, true);
  assert.equal(store.processedMessage("c1", "m3"), false, "a batch saved again adds nothing");
  store.saveBatch("c1", "b3", [], [], [], ["m2", "m4"]);
  assert.deepEqual(store.db.prepare("SELECT message_id FROM processed_message WHERE chat_id = 'c1' ORDER BY message_id").all().map(r => (r as { message_id: string }).message_id),
    ["m2", "m4", "t1"], "a message seen again in a later batch is kept once");
  assert.throws(() => store.saveBatch("c1", "b4", [], [{ ...evidence, item_ref: "missing" }], [], ["m5"]));
  assert.equal(store.processedMessage("c1", "m5"), false, "a rolled-back batch records nothing");
});

it("reads the observations saved from one message of one chat, oldest first, and none of another chat's message with the same id", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const casa = withItem(store);
  const { itemIds } = store.saveBatch("c1", "b2", [{ ref: "v", language: "es", kind: "word", form: "vecino", form_key: "vecino", meaning: "neighbour" }],
    [{ ...evidence, message_id: "m2", item_id: casa }, { ...evidence, message_id: "m2", outcome: "wrong", used_form: "vecina", item_ref: "v" }], [], ["m2"]);
  store.saveBatch("c2", "b3", [{ ref: "m", language: "es", kind: "word", form: "mesa", form_key: "mesa", meaning: "table" }],
    [{ ...evidence, chat_id: "c2", message_id: "m2", item_ref: "m" }], [], ["m2"]);
  const vecino = itemIds.find(id => id !== casa)!;
  assert.deepEqual(store.observationsFor("c1", "m2").map(o => [o.item_id, o.outcome, o.chat_id]), [[casa, "right", "c1"], [vecino, "wrong", "c1"]]);
  assert.deepEqual(store.observationsFor("c2", "m2").map(o => o.chat_id), ["c2"], "another chat's message with the same id");
  assert.deepEqual(store.observationsFor("c1", "m9"), [], "a message with no rows");
});

it("marks words for a fresh assessment, and a saved assessment clears the word's mark", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const casa = withItem(store);
  const perro = word(store, "es", "perro", "dog");
  assert.deepEqual(store.markedForReview(), []);
  store.markForReview([perro, casa]);
  store.markForReview([casa]);
  assert.deepEqual(store.markedForReview(), [casa, perro].sort((a, b) => a - b), "each word once");
  store.saveAssessment({ item_id: casa, level: "produces", reason: "r", weak_points: null, trigger: "threshold", model: "p/m", last_observation_id: 1, created_at: "2026-11-16T00:00:00.000Z" }, [], undefined);
  assert.deepEqual(store.markedForReview(), [perro], "the assessed word's mark goes, the other's stays");
});

it("purge removes the chat's processed messages and the marks of the words it removes, and keeps the rest (foreign keys)", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const gone = word(store, "zh", "行", "to walk", "gone");
  const kept = word(store, "de", "Haus", "house", "gone");
  store.saveBatch("kept", "k1", [], [{ ...evidence, used_form: "Haus", quote: "Haus", chat_id: "kept", message_id: "k1", item_id: kept }], [], ["k1"]);
  store.saveBatch("gone", "g2", [], [], [], ["g2"]);
  store.markForReview([gone, kept]);
  assert.deepEqual(store.purgeChat("gone"), [gone]);
  assert.equal(store.item(gone), undefined);
  assert.equal(store.processedMessage("gone", "g2"), false, "the purged chat's processed messages go");
  assert.equal(store.processedMessage("kept", "k1"), true, "another chat's stay");
  assert.ok(!store.markedForReview().includes(gone), "the removed word's mark goes");
});

it("reads every answer of a word with its id, time, question form and question type, in time order, and the upgrade's time", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const { itemIds: [item] } = store.saveBatch("c1", "b1", [{ ref: "a", language: "zh", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" }], [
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
  assert.equal(store.reliableSince(), store.meta("reliable_since"));
  assert.match(store.reliableSince()!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

it("replaces a word's pronunciations in one go: the old rows go, the date is set and the stale mark cleared", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const xing = word(store, "zh", "行", "to walk; OK; a row; a trade");
  const haus = word(store, "de", "Haus", "house");
  store.replacePronunciations(xing, XING, "2026-11-28T10:00:00.000Z");
  store.replacePronunciations(haus, [{ pronunciation: "haʊs", notation: "IPA", meaning: "house" }], "2026-11-28T10:00:00.000Z");
  assert.deepEqual(store.pronunciations(xing).map(r => ({ ...r })), [{ item_id: xing, position: 0, ...XING[0] }, { item_id: xing, position: 1, ...XING[1] }]);
  store.db.prepare("UPDATE symbol_item SET pronunciations_stale = 1 WHERE id = ?").run(xing);
  store.replacePronunciations(xing, [{ pronunciation: "xíng", notation: "pinyin", meaning: "to walk; OK; a row; a trade" }], "2026-11-29T10:00:00.000Z");
  assert.deepEqual(store.pronunciations(xing).map(r => [r.position, r.pronunciation]), [[0, "xíng"]], "the old rows are gone");
  assert.equal(store.item(xing)!.pronunciations_fetched_at, "2026-11-29T10:00:00.000Z");
  assert.equal(store.item(xing)!.pronunciations_stale, 0);
  assert.deepEqual(store.pronunciations(haus).map(r => r.pronunciation), ["haʊs"], "another word's rows stay");
  const all = store.pronunciationsByItem(null);
  assert.deepEqual([...all.keys()].sort(), [xing, haus].sort());
  assert.deepEqual([...store.pronunciationsByItem("de").keys()], [haus]);
  assert.throws(() => store.replacePronunciations(9999, XING, "2026-11-29T10:00:00.000Z"), /Unknown item/);
});

it("purge removes a removed word's pronunciations with it, and keeps those of a word that stays (foreign keys)", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const gone = word(store, "zh", "行", "to walk", "gone");
  const kept = word(store, "de", "Haus", "house", "gone");
  store.saveBatch("kept", "k1", [], [{ ...evidence, used_form: "Haus", quote: "Haus", chat_id: "kept", message_id: "k1", item_id: kept }]);
  store.replacePronunciations(gone, XING, "2026-11-28T10:00:00.000Z");
  store.replacePronunciations(kept, [{ pronunciation: "haʊs", notation: "IPA", meaning: "house" }], "2026-11-28T10:00:00.000Z");
  assert.deepEqual(store.purgeChat("gone"), [gone]);
  assert.equal(store.item(gone), undefined);
  assert.deepEqual(store.pronunciations(gone), []);
  assert.deepEqual(store.pronunciations(kept).map(r => r.pronunciation), ["haʊs"]);
  assert.equal(store.item(kept)!.pronunciations_fetched_at, "2026-11-28T10:00:00.000Z");
});

it("finds the notation the learner's other words in a language use most, ignoring other languages and the words asked about", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const ids = ["行", "好", "吃"].map(form => word(store, "zh", form, form));
  const haus = word(store, "de", "Haus", "house");
  assert.equal(store.notationInUse("zh", []), null, "none fetched yet");
  store.replacePronunciations(haus, [{ pronunciation: "haʊs", notation: "IPA", meaning: "house" }], "2026-11-28T10:00:00.000Z");
  assert.equal(store.notationInUse("zh", []), null, "another language's notation is not used");
  store.replacePronunciations(ids[0]!, XING, "2026-11-28T10:00:00.000Z");
  store.replacePronunciations(ids[1]!, [{ pronunciation: "hǎo", notation: "pinyin", meaning: "good" }], "2026-11-28T10:00:00.000Z");
  store.replacePronunciations(ids[2]!, [{ pronunciation: "chi1", notation: "pinyin with tone numbers", meaning: "eat" }], "2026-11-28T11:00:00.000Z");
  assert.equal(store.notationInUse("zh", []), "pinyin", "counted by words: two words use it, one does not");
  assert.equal(store.notationInUse("zh", [ids[0]!, ids[1]!]), "pinyin with tone numbers", "the words asked about are left out");
  assert.equal(store.notationInUse("zh", ids), null);
  assert.equal(store.notationInUse("de", []), "IPA");
});

it("marks a word's pronunciations out of date when its meaning really grows, with no model call; never for a word never fetched", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const xing = word(store, "zh", "行", "to walk");
  const never = word(store, "zh", "好", "good");
  store.replacePronunciations(xing, [XING[0]!], "2026-11-28T10:00:00.000Z");
  store.appendMeaning(xing, "TO WALK");
  assert.equal(store.item(xing)!.pronunciations_stale, 0, "text it already holds is no growth");
  store.appendMeaning(xing, "x".repeat(400));
  assert.equal(store.item(xing)!.pronunciations_stale, 0, "an addition past the cap is no growth");
  store.appendMeaning(xing, "a row");
  assert.equal(store.item(xing)!.meaning, "to walk; a row");
  assert.equal(store.item(xing)!.pronunciations_stale, 1, "the meaning grew");
  assert.deepEqual(store.pronunciations(xing).map(r => r.pronunciation), ["xíng"], "the old rows stay visible");
  store.appendMeaning(never, "fine");
  assert.equal(store.item(never)!.pronunciations_stale, 0, "a word never fetched has nothing to mark");
  store.replacePronunciations(xing, XING, "2026-11-29T10:00:00.000Z", "to walk; a row");
  assert.equal(store.item(xing)!.pronunciations_stale, 0, "a fetch for the current meaning clears the mark");
});

it("a fetch started for an older meaning saves its rows and leaves the word out of date when the meaning grew meanwhile", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const xing = word(store, "zh", "行", "to walk");
  const sent = store.item(xing)!.meaning;
  store.appendMeaning(xing, "a row");
  store.replacePronunciations(xing, [XING[0]!], "2026-11-28T10:00:00.000Z", sent);
  assert.deepEqual(store.pronunciations(xing).map(r => r.pronunciation), ["xíng"], "the rows are saved");
  assert.equal(store.item(xing)!.pronunciations_fetched_at, "2026-11-28T10:00:00.000Z");
  assert.equal(store.item(xing)!.pronunciations_stale, 1, "the meaning they were fetched for is no longer the saved one");
});

/** A word saved with hand-built answers and a stored level, as on a file that had answers before the upgrade. */
function assessedWord(store: Store, form: string, level: string, answers: Record<string, unknown>[]): number {
  const base = { modality: null, task: null, question_form: null, question_type: null, help: null, outcome: null, claim: null, used_form: null, usage: null,
    quote: form, fix: null, chat_id: "c1", item_ref: "w" };
  const { itemIds } = store.saveBatch("c1", `b-${form}`, [{ ref: "w", language: "zh", kind: "word", form, form_key: form, meaning: form }],
    answers.map((a, i) => ({ ...base, message_id: `${form}-${i}`, occurred_at: `2026-11-${String(10 + i).padStart(2, "0")}T10:00:00.000Z`, ...a })) as never);
  const id = itemIds[0]!;
  const last = Math.max(...store.allObservations(id).map(o => o.id));
  store.saveAssessment({ item_id: id, level: level as never, reason: "Old reason.", weak_points: `${form}: old weak point`, trigger: "threshold",
    model: "fake/m", last_observation_id: last, created_at: "2026-11-20T10:00:00.000Z" }, [last], undefined);
  return id;
}
const unprompted = { modality: "wrote", task: "unprompted", help: "none", outcome: "right", used_form: "看" };
const pick = (used_form: string) => ({ modality: "read", task: "options", help: "none", outcome: "right", used_form });

it("moves each stored level outside its bounds to the nearest bound as a code assessment and marks the word", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const kan = assessedWord(store, "看", "produces", [unprompted, unprompted]);
  const guang = assessedWord(store, "逛", "unknown", [{ claim: "knows" }, { claim: "knows" }, { claim: "knows" }, pick("逛"),
    { modality: "wrote", task: "free_recall", question_form: "write_free", help: "hinted", outcome: "partial", used_form: "逛" }, pick("逛")]);
  const canguan = assessedWord(store, "参观", "unknown", [{ claim: "dont_know" }, { claim: "dont_know" }, { claim: "dont_know" }, pick("参观")]);
  const inside = assessedWord(store, "菜单", "recognizes", [pick("菜单"), pick("菜单")]);
  const old = (id: number) => store.currentAssessment(id)!;
  const before = new Map([kan, guang, canguan, inside].map(id => [id, old(id)]));

  assert.deepEqual(correctLevels(store, "2026-11-30T09:00:00.000Z").sort(), [kan, guang, canguan].sort());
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

it("moves only the words it is asked to check", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const kan = assessedWord(store, "看", "produces", [unprompted]);
  assert.deepEqual(correctLevels(store, "2026-11-30T09:00:00.000Z", []), []);
  assert.equal(store.currentAssessment(kan)!.level, "produces");
  assert.deepEqual(correctLevels(store, "2026-11-30T09:00:00.000Z", [kan]), [kan], "the same code moves it when it is asked to");
  assert.equal(store.currentAssessment(kan)!.level, "understands");
});

it("reads the time the two-types rule turned on from plugin_meta, none until it is written", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  assert.equal(store.twoTypesSince(), undefined);
  store.setMeta("two_types_since", "2026-12-01T09:30:00.000Z");
  assert.equal(store.twoTypesSince(), "2026-12-01T09:30:00.000Z");
});

/** Saves a word with one observation, and its spelling straight into the spelling table when given. */
function saveWord(store: Store, language: string, form: string, spelling?: string): number {
  const ref = `w${store.itemsIn(language).length}`;
  const { itemIds } = store.saveBatch("c1", `${language}-${form}`, [{ ref, language, kind: "word", form, form_key: form.normalize("NFC").toLocaleLowerCase(language), meaning: `${form} meaning` }],
    [{ ...evidence, used_form: form, quote: form, message_id: `${language}-${form}`, item_ref: ref }]);
  const id = itemIds[0]!;
  if (spelling !== undefined) {
    const { id: observation } = store.db.prepare("SELECT id FROM observation WHERE item_id = ?").get(id) as { id: number };
    store.db.prepare("INSERT INTO item_alias (language, alias_key, item_id, alias, observation_id) VALUES (?, ?, ?, ?, ?)").run(language, spelling.toLocaleLowerCase(language), id, spelling, observation);
  }
  return id;
}

it("markVariants gives the saved words whose key or spelling is the key after markFold, first by id; an accent, a hamza, a dakuten or a vowel sign is a letter", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const zamok = saveWord(store, "ru", "за́мок"), zamok2 = saveWord(store, "ru", "замо́к");
  const kutub = saveWord(store, "ar", "كُتُب", "كتب"), akala = saveWord(store, "ar", "أكل");
  saveWord(store, "pt", "a avó"); saveWord(store, "tr", "su"); saveWord(store, "ja", "かぎ"); saveWord(store, "hi", "काम"); const cafe = saveWord(store, "es", "café");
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

it("a brought word that is only an accent or hamza variant of a saved word is a new word; a mark variant saves nothing", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  saveWord(store, "es", "café"); saveWord(store, "ar", "أكل");
  assert.equal(store.saveBroughtWords("es", [{ form: "cafe", meaning: "?" }]).length, 1);
  assert.equal(store.saveBroughtWords("ar", [{ form: "إكل", meaning: "?" }]).length, 1);
  assert.equal(store.saveBroughtWords("ar", [{ form: "أَكَلَ", meaning: "ate" }]).length, 0, "Arabic vowel marks dropped");
});

it("markVariants over 2,000 saved words stays fast", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const insert = store.db.prepare("INSERT INTO symbol_item (language, kind, form, form_key, meaning) VALUES ('ru', 'word', ?, ?, 'x')");
  for (let i = 0; i < 2000; i++) insert.run(`слово${i}`, `слово${i}`);
  const started = performance.now();
  for (let i = 0; i < 100; i++) store.markVariants("ru", `сло́во${i * 20}`);
  const elapsed = performance.now() - started;
  assert.equal(store.markVariants("ru", "сло́во7")[0]?.form, "слово7");
  assert.ok(elapsed < 3000, `100 lookups took ${Math.round(elapsed)} ms`);
});

it("a marked spelling that starts with punctuation is refused (\"«schoen\" for schön)", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const ids = store.saveBatch("c1", "b1", [{ ref: "s", language: "de", kind: "word", form: "schön", form_key: "schön", meaning: "beautiful" }],
    [{ ...evidence, used_form: "«schoen", quote: "«schoen", message_id: "m1", item_ref: "s", spelling: true }] as never).itemIds;
  assert.deepEqual(store.aliases(ids[0]!), []);
});

it("markVariants finds a saved word through one of its spellings, not only through its key: schoen and the voweled مُعَلِّم find their words", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const schoen = saveWord(store, "de", "schön", "schoen"), teacher = saveWord(store, "ar", "أستاذ", "معلم");
  assert.deepEqual(store.markVariants("de", "schoen").map(i => i.id), [schoen], "the spelling's key");
  assert.deepEqual(store.markVariants("ar", "مُعَلِّم").map(i => i.id), [teacher], "the spelling after markFold");
});

// ─── One lookup by letters ──────────────────────────────────────────────
/** Saves words straight into the table, as `[form, meaning]`, ids from 1, keyed as the pipeline keys them. */
function rawWords(store: Store, language: string, words: [string, string][]): number[] {
  const insert = store.db.prepare("INSERT INTO symbol_item (language, kind, form, form_key, meaning) VALUES (?, 'word', ?, ?, ?)");
  return words.map(([form, meaning]) => Number(insert.run(language, form, formKey(form, language), meaning).lastInsertRowid));
}

it("finds the words whose dictionary form has the same letters, optional marks dropped, and no word by a known spelling", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const [, , dhahabi] = rawWords(store, "ar", [["ذَهَبَ", "went"], ["ذهب", "gold"], ["ذهبي", "golden"]]);
  const observation = Number(store.db.prepare(`INSERT INTO observation (item_id, modality, task, help, outcome, used_form, quote, chat_id, message_id, occurred_at)
    VALUES (?, 'wrote', 'free_recall', 'none', 'right', 'ذهب', 'ذهب', 'c1', 'm1', '2026-12-02T00:00:00.000Z')`).run(dhahabi!).lastInsertRowid);
  store.db.prepare("INSERT INTO item_alias (language, alias_key, item_id, alias, observation_id) VALUES ('ar', 'ذهب', ?, 'ذهب', ?)").run(dhahabi!, observation);
  assert.deepEqual(store.sameLetters("ar", "ذهب").map(i => i.id), [1, 2]);
  assert.deepEqual(store.markVariants("ar", "ذهب").map(i => i.id), [1, 2, 3], "markVariants also finds the spelling");
});

it("finds both Russian words that differ only by stress and one Mandarin word, not a longer one", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  rawWords(store, "ru", [["за́мок", "castle"], ["замо́к", "lock"], ["замки", "castles"]]);
  assert.deepEqual(store.sameLetters("ru", "замок").map(i => i.id), [1, 2]);
  rawWords(store, "zh", [["行", "to walk"], ["行人", "pedestrian"]]);
  assert.deepEqual(store.sameLetters("zh", "行").map(i => i.meaning), ["to walk"]);
});

it("itemByKey gives the lowest id when two words share a key", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  rawWords(store, "ar", [["ذهب", "went"], ["ذهب", "gold"]]);
  assert.equal(store.itemByKey("ar", "ذهب")?.id, 1);
});

// Turned on once the last caller outside the store is gone.
it("no repository source outside the store decides a word by itemByKey", () => {
  const root = path.join(import.meta.dirname, "../../../src/repository");
  const callers = (fs.readdirSync(root, { recursive: true }) as string[])
    .filter(name => name.endsWith(".ts") && path.normalize(name) !== path.join("db", "store.ts"))
    .filter(name => fs.readFileSync(path.join(root, name), "utf8").includes("itemByKey("));
  assert.deepEqual(callers, []);
});

it("a brought word marked new is saved beside a saved word with its letters, once per letters in one save; one without new still saves nothing", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  rawWords(store, "de", [["Schloss", "castle"]]);
  assert.deepEqual(store.saveBroughtWords("de", [{ form: "Schloss", meaning: "lock" }]), [], "no new: saves nothing");
  const [lock] = store.saveBroughtWords("de", [{ form: "Schloss", meaning: "lock", new: true }]);
  assert.deepEqual(store.itemsIn("de").map(i => [i.id, i.form, i.meaning]), [[1, "Schloss", "castle"], [lock, "Schloss", "lock"]]);
  rawWords(store, "ar", [["ذهب", "went"]]);
  const ids = store.saveBroughtWords("ar", [{ form: "ذهب", meaning: "gold", new: true }, { form: "ذهب", meaning: "gold", new: true }]);
  assert.equal(ids.length, 1, "one word per letters in one save");
  assert.deepEqual(store.itemsIn("ar").map(i => i.meaning), ["went", "gold"]);
});

it("one save brings ذهب \"gold\" marked new twice, once with optional marks, and saves one word with the first entry's form", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  rawWords(store, "ar", [["ذهب", "went"]]);
  const ids = store.saveBroughtWords("ar", [{ form: "ذهب", meaning: "gold", new: true }, { form: "ذَهَب", meaning: "gold", new: true }]);
  assert.equal(ids.length, 1, "one word per letters in one save");
  assert.deepEqual(store.itemsIn("ar").map(i => [i.form, i.meaning]), [["ذهب", "went"], ["ذهب", "gold"]]);
});
