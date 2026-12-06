import assert from "node:assert/strict";
import { it } from "node:test";
import { markFold, mixedScripts, romanized, slotProblem, spacedScript } from "../../../src/repository/words/normalize.ts";
import { textDirection } from "../../../src/repository/page/words-nodes.ts";
import { allLanguages } from "../../../src/repository/sessions/languages.ts";
import { PROFILES, SCRIPT_FACTS, profileOf, supported } from "../../../src/repository/sessions/language-profiles.ts";

// The script facts move into one module, and every answer stays as it was. These tests
// were written against the old tables and pass unchanged after the move.

const TWELVE = ["zh", "de", "es", "fr", "it", "pt", "ru", "tr", "ar", "hi", "ja", "ko"];
const OUTSIDE = ["nl", "th", "he", "uk", "yue", "el", "und", "lo", "km", "my", "fa", "ur", "sr", "ka", "am", "ain", "xx"];

it("spacedScript gives the same answers as before the move, for the twelve and for languages outside them", () => {
  const unspaced = new Set(["zh", "ja", "th", "yue", "lo", "km", "my"]);
  for (const language of [...TWELVE, ...OUTSIDE]) assert.equal(spacedScript(language), !unspaced.has(language), language);
  for (const language of ["zh", "ja", "ko", "de", "ar", "hi", "th", "yue", "he", "el", "und"])
    assert.equal(spacedScript(language), !["zh", "ja", "th", "yue"].includes(language), language);
});

it("across every language the runtime names, exactly these are written without spaces", () => {
  const found = allLanguages().filter(language => !spacedScript(language.code)).map(language => language.code).sort();
  assert.deepEqual(found, ["gan", "hak", "hsn", "ja", "km", "lo", "lzh", "my", "nan", "shn", "th", "wuu", "yue", "zh"]);
});

it("slotProblem and romanized read the script as before: a Latin letter is a slot only outside Latin-script languages", () => {
  const latin = new Set(["de", "es", "fr", "it", "pt", "tr", "nl", "und"]);
  for (const language of [...TWELVE, ...OUTSIDE]) {
    assert.equal(slotProblem("abc", language), latin.has(language) ? null : "a", language);
    assert.equal(slotProblem("Tシャツ", language), latin.has(language) ? null : "T", language);
    assert.equal(romanized("ni hao", language), !latin.has(language), language);
  }
  assert.equal(slotProblem("把 + O + V", "zh"), "+");
  assert.equal(slotProblem("2人", "ja"), null, "a digit is no slot");
});

it("markFold gives the table's answers", () => {
  const rows: [string, string][] = [
    ["كَتَبَ", "كتب"], ["مُدَرِّسٌ", "مدرس"], ["كـبير", "كبير"], ["قُرْآن", "قرآن"], ["שָׁלוֹם", "שלום"],
    ["कि‍ताब", "किताब"], ["日本​語", "日本語"], ["‏سلام", "سلام"],
    ["за́мок", "замок"], ["за̀мок", "замок"], ["вѐс", "вес"], ["мѝр", "мир"], ["всё́", "всё"],
    ["ё", "ё"], ["й", "й"], ["ѓ", "ѓ"], ["ќ", "ќ"], ["über", "über"], ["أكل", "أكل"], ["إكل", "إكل"],
    ["が", "が"], ["ぱ", "ぱ"], ["मा", "मा"], ["माँ", "माँ"], ["क़", "क़"], ["mǎidān", "mǎidān"], ["ά", "ά"], ["é", "é"],
  ];
  for (const [text, folded] of rows) assert.equal(markFold(text), folded.normalize("NFC"), text);
});

it("mixedScripts is unchanged", () => {
  const rows: [string, boolean][] = [
    ["食べる", false], ["молокo", true], ["한국語", false], ["молоко", false], ["Haus", false], ["日本語abc", true],
    ["שלום world", true], ["中ㄅ", false], ["12", false], ["", false],
    // Letters of scripts outside the groups all count as one "other" script, as before.
    ["ܫܠܡܐ ދިވެހި", false], ["ދިވެހި ߒߞߏ", false], ["ꦗꦮ ᎠᏂ", false],
  ];
  for (const [text, mixed] of rows) assert.equal(mixedScripts(text), mixed, text);
});

it("textDirection is unchanged: rtl for Arabic, Hebrew, Syriac, Thaana, N'Ko and Adlam letters", () => {
  for (const text of ["ܫܠܡܐ", "ދިވެހި", "ߒߞߏ", "𞤀𞤣𞤤𞤢𞤥", "שלום", "سلام", "1 سلام"]) assert.equal(textDirection(text), "rtl", text);
  for (const text of ["abc", "Ⴀ", "我们", "Привет", "नमस्ते", ""]) assert.equal(textDirection(text), "ltr", text);
});

// One profile per supported language.
it("the twelve are supported and have a profile; a language outside them has none and keeps its script facts", () => {
  assert.deepEqual(Object.keys(PROFILES), TWELVE);
  for (const code of TWELVE) { assert.equal(supported(code), true, code); assert.equal(profileOf(code)?.code, code, code); }
  assert.equal(supported("nl"), false);
  assert.equal(profileOf("nl"), null);
  assert.equal(profileOf("th"), null);
  assert.equal(spacedScript("th"), false, "th still has no spaces");
  assert.equal(supported("pt-BR"), false, "a base code only");
  assert.deepEqual(profileOf("pt")?.regions.map(region => region.code), ["BR", "PT"]);
});

it("each profile's script, spacing, direction and regions", () => {
  const rows: [string, string, boolean, "ltr" | "rtl", string[]][] = [
    ["zh", "Hans", false, "ltr", ["CN", "TW"]], ["de", "Latn", true, "ltr", []], ["es", "Latn", true, "ltr", ["ES", "MX"]],
    ["fr", "Latn", true, "ltr", []], ["it", "Latn", true, "ltr", []], ["pt", "Latn", true, "ltr", ["BR", "PT"]],
    ["ru", "Cyrl", true, "ltr", []], ["tr", "Latn", true, "ltr", []], ["ar", "Arab", true, "rtl", []],
    ["hi", "Deva", true, "ltr", []], ["ja", "Jpan", false, "ltr", []], ["ko", "Kore", true, "ltr", []],
  ];
  for (const [code, script, spaces, direction, regions] of rows) {
    const profile = profileOf(code)!;
    assert.equal(profile.script, script, code);
    assert.equal(SCRIPT_FACTS[script]?.spaces, spaces, code);
    assert.equal(spacedScript(code), spaces, code);
    assert.equal(SCRIPT_FACTS[script]?.direction, direction, code);
    assert.deepEqual(profile.regions.map(region => region.code), regions, code);
    assert.equal(profile.script, new Intl.Locale(code).maximize().script, `${code}: the same script as the runtime's`);
  }
});

it("each profile names its notation, and has a block of at most six lines under its heading", () => {
  const notations: Record<string, string> = {
    zh: "pinyin with tone marks", de: "IPA", es: "IPA", fr: "IPA", it: "IPA", pt: "IPA", ru: "the word with a stress mark", tr: "IPA",
    ar: "transliteration", hi: "IAST", ja: "kana in brackets", ko: "Revised Romanization",
  };
  for (const code of TWELVE) {
    const profile = profileOf(code)!;
    assert.equal(profile.notation, notations[code], code);
    const lines = profile.block.trimEnd().split("\n");
    assert.equal(lines[0], "## {language}: notation and spelling", code);
    assert.ok(lines.length - 1 <= 6 && lines.length > 1, `${code}: ${lines.length - 1} lines`);
    assert.ok(lines.slice(1).every(line => line.startsWith("- ")), code);
  }
  assert.equal(profileOf("zh")!.regions.find(region => region.code === "TW")?.note, "Write traditional characters.");
});

// The documentation page has a section for each supported language, in the outline's order, and no
// section says anybody has heard its audio. Each section has the same six parts, in order; zh is headed
// "Chinese (Mandarin)", as the app names it Chinese.
it("docs/language-support.md has a section for each supported language, in the outline's order, each in the same six parts and saying nobody has listened to its audio yet", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../../../../../docs/language-support.md", import.meta.url), "utf8");
  const name = (code: string) => new Intl.DisplayNames(["en"], { type: "language" }).of(code)!;
  const heading = (code: string) => (code === "zh" ? "Chinese (Mandarin)" : name(code));
  const order = ["zh", "de", "es", "fr", "it", "pt", "ru", "tr", "ar", "hi", "ja", "ko"];
  assert.deepEqual(Object.keys(PROFILES).sort(), [...order].sort(), "the outline lists every supported language");
  const at = order.map(code => page.indexOf(`\n## ${heading(code)}\n`));
  const parts = ["\n**What the test saw**\n", "\n**What changed since**\n", "\n**Known limits**\n", "\n**Notation.** ", "\n**Typed letters.**", "\n**Voice.** "];
  for (const [i, code] of order.entries()) {
    assert.ok(at[i]! >= 0, `a section for ${code}`);
    assert.ok(supported(code));
    const section = page.slice(at[i]!, page.indexOf("\n## ", at[i]! + 1));
    assert.ok(section.includes(`Nobody has listened to the ${name(code)} audio yet.`), `${code}: voice`);
    const places = parts.map(part => section.indexOf(part));
    assert.ok(places.every(place => place >= 0), `${code}: every part`);
    assert.deepEqual([...places].sort((a, b) => a - b), places, `${code}: the parts in order`);
    assert.ok(parts.every(part => section.split(part).length === 2), `${code}: each part once`);
  }
  assert.deepEqual([...at].sort((a, b) => a - b), at, "in the outline's order");
  for (const part of ["## What supported means", "## How to read a section", "## Adding a language"]) assert.ok(page.includes(`\n${part}\n`), part);
  assert.ok(!page.includes(".temp"), "no local folder is named");
});
