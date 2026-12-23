import assert from "node:assert/strict";
import { it } from "node:test";
import { languageError } from "../../src/repository/sessions/languages.ts";
import { formKey, accentFree, displayForm, parts, slotProblem, spacedScript } from "../../src/repository/words/normalize.ts";
import { DEFAULT_SETTINGS, SETTING_SPECS, applyChange, parseSettings } from "../../src/repository/sessions/settings.ts";
import { contradicts, dueStatus, weight, type ObservationFacts } from "../../src/repository/ladder/weights.ts";

const ev = (task: ObservationFacts["task"], help: ObservationFacts["help"], outcome: ObservationFacts["outcome"]): ObservationFacts => ({ task, help, outcome, claim: null });
const claim = (c: ObservationFacts["claim"]): ObservationFacts => ({ task: null, help: null, outcome: null, claim: c });
const s = DEFAULT_SETTINGS;

it("accepts base codes and rejects subtags, aliases and unknown codes", () => {
  for (const code of ["es", "zh", "yue", "fil", "ar"]) assert.equal(languageError(code), undefined, code);
  for (const code of ["pt-BR", "zh-Hant", "xx", "spa", "ES", "und", "", 3]) assert.ok(languageError(code), String(code));
});

it("normalizes form keys", () => {
  const rows: [string, string, string][] = [
    ["Haus", "de", "haus"],
    ["İstanbul", "tr", "istanbul"],
    ["café", "fr", "café"], // accents stay
    ["ＡＢＣ", "en", "abc"], // full width
    ["ｶﾀｶﾅ", "ja", "カタカナ"], // half width
    ["  tener   ganas\tde ", "es", "tener ganas de"],
    ["l’eau", "fr", "l'eau"],
    ["l‘eau", "fr", "l'eau"],
    ["一…就", "zh", "一…就"],
    ["一...就", "zh", "一…就"],
    ["一 … 就", "zh", "一…就"],
    ["一……就", "zh", "一…就"],
    ["一⋯就", "zh", "一…就"],
    ["一…就…", "zh", "一…就"],
    ["…就", "zh", "就"],
    ["not only ... but also", "en", "not only…but also"],
  ];
  for (const [form, language, key] of rows) assert.equal(formKey(form, language), key, form);
  assert.equal(accentFree("café"), "cafe");
});

it("shows forms with one gap marker and collapsed spaces", () => {
  assert.equal(displayForm("  tener   ganas de "), "tener ganas de");
  assert.equal(displayForm("一 ... 就"), "一…就");
  assert.equal(displayForm("not only…… but also"), "not only…but also");
  assert.equal(displayForm("Cafe\u0301"), "Café");
});

it("splits a key into its fixed words", () => {
  assert.deepEqual(parts("一…就", "zh"), ["一", "就"]);
  assert.deepEqual(parts("not only…but also", "en"), ["not", "only", "but", "also"]);
  assert.deepEqual(parts("tener ganas de", "es"), ["tener", "ganas", "de"]);
  assert.deepEqual(parts("一下子", "zh"), ["一下子"]);
  assert.deepEqual(parts("ir", "es"), ["ir"]);
});

it("finds slots in a form", () => {
  for (const [form, language] of [["把 + O + V", "zh"], ["ser + adj", "es"], ["[verb]", "en"], ["(algo)", "es"], ["sb/sth", "en"], ["V得", "zh"],
    ["一…就 V", "zh"], ["past tense -ed_", "en"], ["a ~ b", "en"], ["x = y", "en"], ["<n>", "en"], ["{x}", "en"], ["a*", "en"], ["把＋宾语", "zh"]] as const)
    assert.ok(slotProblem(form, language), form);
  for (const [form, language] of [["把", "zh"], ["一…就", "zh"], ["tener ganas de", "es"], ["not only…but also", "en"], ["l'eau", "fr"], ["カタカナ", "ja"], ["كتاب", "ar"], ["1 word", "en"]] as const)
    assert.equal(slotProblem(form, language), null, form);
});

it("a digit is never a slot, while the slot signs still are", () => {
  for (const [form, language] of [["2人", "ja"], ["3인분", "ko"], ["٣ أشخاص", "ar"], ["3个", "zh"], ["1 word", "en"]] as const)
    assert.equal(slotProblem(form, language), null, form);
  assert.equal(slotProblem("把 + O + V", "zh"), "+");
  assert.equal(slotProblem("～ください", "ja"), "~", "the fullwidth tilde, read after NFKC");
});

it("tells scripts written with spaces from scripts written without", () => {
  const rows: [string, boolean][] = [["es", true], ["zh", false], ["ja", false], ["ko", true], ["ar", true], ["th", false], ["yue", false]];
  for (const [language, spaced] of rows) assert.equal(spacedScript(language), spaced, language);
});

it("weights the table", () => {
  assert.equal(weight(ev("options", "none", "right"), s), 1);
  assert.equal(weight(ev("free_recall", "none", "wrong"), s), 6);
  assert.equal(weight(ev("cued_recall", "hinted", "partial"), s), 1.5);
  assert.equal(weight(claim("dont_know"), s), 4);
  assert.equal(weight(claim("knows"), s), 1);
});

it("triggers on the threshold with scripted scenarios", () => {
  assert.deepEqual(dueStatus([ev("free_recall", "none", "right"), ev("free_recall", "none", "right")], "recognizes", s), { due: true, trigger: "threshold" });
  assert.deepEqual(dueStatus([ev("options", "hinted", "right"), ev("options", "hinted", "right"), ev("options", "hinted", "right")], "recognizes", s), { due: false });
  assert.deepEqual(dueStatus([claim("dont_know"), ev("cued_recall", "none", "wrong")], "recognizes", s), { due: true, trigger: "threshold" });
  assert.deepEqual(dueStatus([], null, s), { due: false });
});

it("detects contradictions up and down", () => {
  assert.ok(contradicts(ev("options", "none", "wrong"), "understands"));
  assert.ok(!contradicts(ev("options", "none", "wrong"), "recognizes"));
  assert.ok(contradicts(ev("free_recall", "none", "right"), "claimed"));
  assert.ok(contradicts(ev("unprompted", "none", "right"), null));
  assert.ok(!contradicts(ev("free_recall", "hinted", "right"), "unknown"));
  assert.ok(!contradicts(ev("options", "none", "right"), "unknown"));
  assert.deepEqual(dueStatus([ev("options", "none", "wrong")], "produces", s), { due: true, trigger: "contradiction" });
});

it("validates settings changes and ignores bad stored values", () => {
  assert.equal(applyChange(s, { "task.options": 2 }).task.options, 2);
  assert.equal(s.task.options, 1);
  assert.throws(() => applyChange(s, { threshold: 0 }));
  assert.throws(() => applyChange(s, { assessorCap: 5.5 }));
  assert.throws(() => applyChange(s, { nope: 1 }));
  assert.equal(parseSettings({ threshold: 8, task: { options: 99 } }).threshold, 8);
  assert.equal(parseSettings({ threshold: 8, task: { options: 99 } }).task.options, 1);
});

it("has a quiet period setting of 1 to 240 whole minutes, 10 by default", () => {
  assert.equal(s.quietMinutes, 10);
  assert.equal(applyChange(s, { quietMinutes: 240 }).quietMinutes, 240);
  assert.throws(() => applyChange(s, { quietMinutes: 0 }));
  assert.throws(() => applyChange(s, { quietMinutes: 241 }));
  assert.throws(() => applyChange(s, { quietMinutes: 2.5 }));
  assert.equal(parseSettings({ quietMinutes: 30 }).quietMinutes, 30);
});

it("still reads stored settings that hold the removed suggestLimit key", () => {
  const parsed = parseSettings({ threshold: 7, suggestLimit: 12 });
  assert.equal(parsed.threshold, 7);
  assert.equal("suggestLimit" in parsed, false);
  assert.throws(() => applyChange(s, { suggestLimit: 5 }), /Unknown setting/);
});

it("has a retention setting from 0.80 to 0.97, 0.9 by default", () => {
  assert.equal(s.retention, 0.9);
  assert.equal(applyChange(s, { retention: 0.97 }).retention, 0.97);
  assert.equal(applyChange(s, { retention: 0.8 }).retention, 0.8);
  assert.throws(() => applyChange(s, { retention: 0.79 }));
  assert.throws(() => applyChange(s, { retention: 0.98 }));
});

it("has due-item limits: 1 to 50 (10 by default) and a ceiling of 10 to 200 (50 by default)", () => {
  assert.equal(s.dueLimit, 10);
  assert.equal(s.dueCeiling, 50);
  assert.throws(() => applyChange(s, { dueLimit: 0 }));
  assert.throws(() => applyChange(s, { dueLimit: 51 }));
  assert.throws(() => applyChange(s, { dueCeiling: 9 }));
  assert.throws(() => applyChange(s, { dueCeiling: 201 }));
  assert.equal(applyChange(s, { dueCeiling: 200 }).dueCeiling, 200);
});

it("has no known-item settings, and reads old saved settings that still carry them", () => {
  assert.ok(!("knownLimit" in s) && !("knownCeiling" in s));
  assert.ok(!SETTING_SPECS.some(spec => spec.key.startsWith("known")));
  assert.throws(() => applyChange(s, { knownLimit: 20 }), /Unknown setting knownLimit/);
  const old = parseSettings({ ...DEFAULT_SETTINGS, dueLimit: 7, knownLimit: 3, knownCeiling: 10 });
  assert.equal(old.dueLimit, 7, "the other values are kept");
  assert.ok(!("knownLimit" in old) && !("knownCeiling" in old));
});

it("keeps a languages list: empty by default, base codes only, each once", () => {
  assert.deepEqual(s.languages, []);
  assert.deepEqual(applyChange(s, { languages: ["es", "zh"] }).languages, ["es", "zh"]);
  assert.deepEqual(s.languages, [], "the defaults are not changed");
  assert.deepEqual(applyChange(s, { languages: [] }).languages, []);
  assert.throws(() => applyChange(s, { languages: "es" }), /languages: /);
  assert.throws(() => applyChange(s, { languages: ["es", "pt-BR"] }), /pt-BR/);
  assert.throws(() => applyChange(s, { languages: ["es", "es"] }), /es/);
  assert.deepEqual(parseSettings({ languages: ["fr", "de"] }).languages, ["fr", "de"]);
  assert.deepEqual(parseSettings({ languages: ["fr", "xx"] }).languages, [], "a bad stored list falls back to the default");
});

it("still reads stored settings that hold the removed chunkTokens key", () => {
  const parsed = parseSettings({ threshold: 7, chunkTokens: 4096 });
  assert.equal(parsed.threshold, 7);
  assert.equal("chunkTokens" in parsed, false, "the host's record kind sets the batch size now");
  assert.throws(() => applyChange(s, { chunkTokens: 2000 }), /Unknown setting/);
});

