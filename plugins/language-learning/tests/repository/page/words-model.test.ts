/** The word page's model, pure: search with tone and accent marks ignored, filters that combine and count, the sort
 * and the grouping per language. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALL, anyFilter, cleared, filterCounts, initialState, matchesSearch, openingLanguage, searchKey, shownInOrder, sortWords, visibleWords, wordGroups,
  type WordsState,
} from "../../../src/repository/page/words-model.ts";
import { FILTER_LABELS, LEVEL_NAMES, NOT_ASSESSED } from "../../../src/repository/page/words-text.ts";
import { NAMES, states, word, words } from "./words-fixtures.ts";

const forms = (list: readonly { form: string }[]) => list.map(w => w.form).sort();
const state = (partial: Partial<WordsState> = {}): WordsState => ({ ...initialState(ALL), ...partial, filters: { ...initialState(ALL).filters, ...partial.filters } });

test("search ignores tone and accent marks, case and spaces: maidan finds mǎidān, bu yao la finds bú yào là", () => {
  const all = words();
  const find = (query: string) => forms(all.filter(w => matchesSearch(w, query)));
  assert.deepEqual(find("maidan"), ["买单"]);
  assert.deepEqual(find("MǍIDĀN"), ["买单"]);
  assert.deepEqual(find("buyaola"), ["不要辣"], "spaces ignored");
  assert.deepEqual(find("bu yao"), ["不要辣"]);
  assert.equal(searchKey("Bú Yào"), "buyao");
});

test("search compares case by each word's language, so IŞIK and Işık find ışık and İYİ finds iyi", () => {
  const all = [word("ışık", { language: "tr", meaning: "light" }), word("iyi", { language: "tr", meaning: "good" })];
  const find = (query: string) => forms(all.filter(w => matchesSearch(w, query)));
  assert.deepEqual(find("IŞIK"), ["ışık"]);
  assert.deepEqual(find("Işık"), ["ışık"]);
  assert.deepEqual(find("İYİ"), ["iyi"]);
  assert.equal(searchKey("IŞIK"), "isik", "with no language, the default case rules");
  assert.equal(searchKey("IŞIK", "tr"), "ısık", "the dotless ı stays; the cedilla is an ignored mark");
});

test("a query matches under the word's own language's case rules or under the default ones, so \"Ice\" finds the Turkish buz by its meaning, as it finds the Spanish hielo, and IŞIK, Işık, ışık, İSTANBUL and istanbul still find their words", () => {
  const all = [word("buz", { language: "tr", meaning: "ice" }), word("hielo", { language: "es", meaning: "ice" }), word("ışık", { language: "tr", meaning: "light" }),
    word("İstanbul", { language: "tr", meaning: "Istanbul" })];
  const find = (query: string) => forms(all.filter(w => matchesSearch(w, query)));
  assert.deepEqual(find("Ice"), ["buz", "hielo"]);
  assert.deepEqual(find("ICE"), ["buz", "hielo"]);
  for (const query of ["IŞIK", "Işık", "ışık"]) assert.deepEqual(find(query), ["ışık"], query);
  for (const query of ["İSTANBUL", "istanbul"]) assert.deepEqual(find(query), ["İstanbul"], query);
});

test("search looks at the form, the meaning, other spellings and fetched pronunciations, in every script", () => {
  const all = words();
  const find = (query: string) => forms(all.filter(w => matchesSearch(w, query)));
  assert.deepEqual(find("买"), ["买单"]);
  assert.deepEqual(find("埋单"), ["买单"], "another spelling");
  assert.deepEqual(find("bill"), ["买单"], "the meaning");
  assert.deepEqual(find("vorfall"), ["Vorfall"]);
  assert.deepEqual(find("كتب"), ["كتب"]);
  assert.deepEqual(find("كَتَبَ"), ["كتب"], "Arabic vowel marks are ignored");
  assert.deepEqual(find("замо́к"), ["замок"], "a Russian stress mark is ignored");
  assert.deepEqual(find("hai"), ["还"], "a pronunciation already fetched");
  assert.deepEqual(find("shuaka"), [], "no pronunciation fetched, so none to match");
  assert.equal(all.filter(w => matchesSearch(w, "  ")).length, all.length, "an empty search matches everything");
});

test("the language picks the scope; All shows every language grouped by name, one group per language", () => {
  const all = words();
  assert.deepEqual(forms(visibleWords(all, state({ language: "de" }))), ["Vorfall"]);
  const groups = wordGroups(all, state(), NAMES);
  assert.deepEqual(groups.map(g => g.language), ["ar", "zh", "de", "ru"], "by language name: Arabic, Chinese, German, Russian");
  assert.equal(groups.find(g => g.language === "zh")!.words.length, 7);
  assert.deepEqual(wordGroups(all, state({ language: "zh" }), NAMES).map(g => g.language), ["zh"]);
  assert.deepEqual(wordGroups(all, state({ language: "fr" }), NAMES), [], "no words, no group");
});

test("the grid opens on the language of the most recent session, else on all", () => {
  assert.equal(openingLanguage("zh"), "zh");
  assert.equal(openingLanguage(null), ALL);
  assert.equal(initialState(openingLanguage("de")).language, "de");
});

test("Due uses due now; the said-don't-know word is never in it", () => {
  const all = words();
  assert.deepEqual(forms(visibleWords(all, state({ filters: { due: true } as never }))), ["Vorfall", "不要辣", "买单"]);
  assert.ok(!visibleWords(all, state({ filters: { due: true } as never })).some(w => w.said_unknown));
  assert.ok(!forms(visibleWords(all, state({ filters: { due: true } as never }))).includes("刷卡"), "due later today is not due now");
  assert.equal(filterCounts(all, state()).filters.due, 3);
});

test("Reads, not yet heard: a written pass that stands and no heard pass, also never tested by ear", () => {
  const all = words();
  assert.deepEqual(forms(visibleWords(all, state({ filters: { readsNotHeard: true } as never }))), ["Vorfall", "замок", "不要辣", "刷卡", "还"]);
});

test("Reads, not yet heard is a written ability passed or reliable and no heard ability passed or reliable; not passed yet is no pass", () => {
  const reads = (written: Parameters<typeof states>[0], heard: Parameters<typeof states>[0]) =>
    visibleWords([word("x", { bars: { written: states(written), heard: states(heard) } })], state({ filters: { readsNotHeard: true } as never })).length === 1;
  assert.equal(reads(["reliable", "not_tested", "not_tested", "not_tested"], ["not_tested", "not_tested"]), true, "a reliable written ability");
  assert.equal(reads(["passed", "passed", "not_passed", "not_tested"], ["not_passed", "not_tested"]), true, "a heard ability asked and never passed is no heard pass");
  assert.equal(reads(["passed", "not_tested", "not_tested", "not_tested"], ["passed", "not_tested"]), false, "a heard pass");
  assert.equal(reads(["passed", "not_tested", "not_tested", "not_tested"], ["reliable", "not_tested"]), false, "a reliable heard ability");
  assert.equal(reads(["not_passed", "not_passed", "not_tested", "not_tested"], ["not_tested", "not_tested"]), false, "asked in writing, never passed");
});

test("Missed, not fixed: an open miss on either track", () => {
  const all = words();
  assert.deepEqual(forms(visibleWords(all, state({ filters: { missed: true } as never }))), ["买单", "刷卡"]);
});

test("Pronunciation to get: missing or out of date, with the out-of-date part counted apart", () => {
  const all = words();
  assert.deepEqual(forms(visibleWords(all, state({ filters: { pronunciation: true } as never }))), ["刷卡", "筷子", "菜单", "还"]);
  const counts = filterCounts(all, state());
  assert.equal(counts.filters.pronunciation, 4);
  assert.equal(counts.outOfDate, 1);
});

test("Level, with a seventh entry for words never assessed", () => {
  const all = words();
  assert.deepEqual(forms(visibleWords(all, state({ level: "none" }))), ["刷卡"]);
  assert.deepEqual(forms(visibleWords(all, state({ level: "produces" }))), ["服务员", "菜单"]);
  const counts = filterCounts(all, state({ language: "zh" }));
  assert.deepEqual(counts.levels, { none: 1, unknown: 1, claimed: 0, recognizes: 1, understands: 0, produces_with_help: 2, produces: 2 });
  assert.equal(NOT_ASSESSED, "Not assessed yet");
  assert.deepEqual(Object.values(LEVEL_NAMES), ["Not known", "Says they know it", "Recognises", "Understands", "Produces with help", "Produces"]);
});

test("filters combine with AND, and each count follows the other active filters, within the language and the search", () => {
  const all = words();
  const both = state({ language: "zh", filters: { due: true, readsNotHeard: true } as never });
  assert.deepEqual(forms(visibleWords(all, both)), ["不要辣"]);
  const counts = filterCounts(all, both);
  assert.equal(counts.filters.due, 1, "Due among words that read but are not yet heard");
  assert.equal(counts.filters.readsNotHeard, 1, "reads-not-heard among due words");
  assert.equal(counts.filters.missed, 0, "a third filter counts the words that would stay");
  assert.equal(counts.filters.pronunciation, 0);
  assert.equal(counts.levels.produces_with_help, 1, "level counts follow the active filters too");
  const searched = filterCounts(all, state({ language: "zh", query: "bill" }));
  assert.equal(searched.filters.due, 1, "the search narrows every count");
  assert.equal(filterCounts(all, state({ language: "de" })).filters.due, 1, "the language narrows every count");
  assert.equal(filterCounts(all, state({ level: "produces", filters: { due: true } as never })).filters.due, 0, "the level narrows the other counts");
});

test("one Clear clears filters, the level and the search, and keeps the language and the sort", () => {
  const busy = state({ language: "zh", query: "mai", level: "produces", sort: "az", filters: { due: true } as never });
  assert.ok(anyFilter(busy));
  const after = cleared(busy);
  assert.ok(!anyFilter(after));
  assert.equal(after.language, "zh");
  assert.equal(after.sort, "az");
  assert.ok(!anyFilter(state()));
  assert.ok(anyFilter(state({ query: "x" })));
});

test("sort by due date puts a word that is not scheduled, one the learner only said they don't know, last with the words that have no date", () => {
  const a = word("甲", { due: "2026-11-30T00:00:00Z" });
  const b = word("乙", { due: "2026-11-01T00:00:00Z", said_unknown: true });
  const c = word("丙", { due: "2026-11-29T00:00:00Z" });
  const d = word("丁", { due: null });
  assert.deepEqual(sortWords([a, b, c, d], "due").map(w => w.form), ["丙", "甲", ...sortWords([b, d], "az").map(w => w.form)]);
});

test("sort: last seen first, due date soonest first, level weakest first, A to Z; no date goes last", () => {
  const a = word("甲", { last_seen: "2026-11-02T00:00:00Z", due: "2026-11-30T00:00:00Z", level: "produces" });
  const b = word("乙", { last_seen: "2026-11-05T00:00:00Z", due: null, level: null });
  const c = word("丙", { last_seen: null, due: "2026-11-29T00:00:00Z", level: "unknown" });
  const list = [a, b, c];
  assert.deepEqual(sortWords(list, "seen").map(w => w.form), ["乙", "甲", "丙"]);
  assert.deepEqual(sortWords(list, "due").map(w => w.form), ["丙", "甲", "乙"]);
  assert.deepEqual(sortWords(list, "level").map(w => w.form), ["乙", "丙", "甲"], "Not assessed yet, Not known, Produces");
  const de = [word("Zug", { language: "de" }), word("Äpfel", { language: "de" }), word("Bahn", { language: "de" })];
  assert.deepEqual(sortWords(de, "az").map(w => w.form), ["Äpfel", "Bahn", "Zug"], "the language's own order");
  assert.deepEqual(shownInOrder(wordGroups([...de], { ...state({ language: "de" }), sort: "az" })).map(w => w.form), ["Äpfel", "Bahn", "Zug"]);
});

test("the filter labels are the expected labels", () => {
  assert.deepEqual(Object.values(FILTER_LABELS), ["Due", "Reads, not yet heard", "Missed, not fixed", "Pronunciation to get"]);
});

test("two saved words with the same letters are two tiles, each with its meaning; a search on the letters finds both and one on a meaning finds its word", () => {
  const went = word("ذهب", { language: "ar", meaning: "went" }), gold = word("ذهب", { language: "ar", meaning: "gold" });
  const shown = (query: string) => visibleWords([went, gold], state({ language: "ar", query })).map(w => [w.id, w.meaning]);
  assert.deepEqual(shown(""), [[went.id, "went"], [gold.id, "gold"]]);
  assert.deepEqual(shown("ذهب"), [[went.id, "went"], [gold.id, "gold"]]);
  assert.deepEqual(shown("gold"), [[gold.id, "gold"]]);
});
