import assert from "node:assert/strict";
import { it } from "node:test";
import { markFold } from "../../../src/repository/words/normalize.ts";

/** markFold drops only the marks that are optional reading aids in their script. */
it("markFold drops Arabic vowel marks, shadda and tatweel", () => {
  assert.equal(markFold("كَتَبَ"), "كتب");
  assert.equal(markFold("كُتُب"), "كتب");
  assert.equal(markFold("أَكَلَ"), "أكل");
  assert.equal(markFold("مُدَرِّسٌ"), "مدرس", "shadda and tanwin are dropped");
  assert.equal(markFold("كـبير"), "كبير", "tatweel");
  assert.equal(markFold("قُرْآن"), "قرآن", "sukun dropped, madda kept");
});

it("markFold drops Hebrew points", () => {
  assert.equal(markFold("שָׁלוֹם"), "שלום");
  assert.equal(markFold("סֵפֶר"), "ספר");
});

it("markFold drops a combining acute or grave on a Cyrillic letter only", () => {
  assert.equal(markFold("за́мок"), "замок");
  assert.equal(markFold("замо́к"), "замок");
  assert.equal(markFold("за̀мок"), "замок", "a grave stress mark");
  assert.equal(markFold("всё́"), "всё", "ё keeps its dots when a stress mark is dropped from it");
  assert.equal(markFold("кни́га"), "книга");
  assert.equal(markFold("ά"), "ά", "the Greek tonos is a letter mark (precomposed)");
  assert.equal(markFold("ά"), "ά", "the Greek tonos is a letter mark (combining)");
  assert.equal(markFold("é"), "é", "a combining acute on a Latin letter stays");
  assert.equal(markFold("ќ"), "ќ", "a precomposed Cyrillic letter with an acute stays a letter");
});

it("markFold drops an acute or grave on a Cyrillic vowel (а е ё и о у ы э ю я і ї є ѣ ѵ), also when NFC makes it precomposed ѐ or ѝ, and keeps ѓ, ќ, й and ё as letters", () => {
  assert.equal(markFold("в\u0435\u0300с"), "вес", "е + a combining grave, which NFC composes into ѐ");
  assert.equal(markFold("вѐс"), "вес", "precomposed ѐ");
  assert.equal(markFold("м\u0438\u0300р"), "мир", "и + a combining grave, which NFC composes into ѝ");
  assert.equal(markFold("мѝр"), "мир", "precomposed ѝ");
  assert.equal(markFold("ЀЍ"), "ЕИ", "capitals too");
  assert.equal(markFold("ве́с"), "вес", "an acute on е, as before");
  assert.equal(markFold("ѓ"), "ѓ", "Macedonian ѓ, г with an acute: a consonant, a letter");
  assert.equal(markFold("г\u0301"), "ѓ", "г + a combining acute composes into the letter ѓ");
  assert.equal(markFold("к\u0301"), "ќ", "к + a combining acute composes into the letter ќ");
  assert.equal(markFold("ЃЌ"), "ЃЌ");
  assert.equal(markFold("й"), "й", "й is a letter (и with a breve)");
  assert.equal(markFold("ё"), "ё", "ё is a letter (е with a diaeresis)");
});

it("markFold drops invisible format characters in every script", () => {
  assert.equal(markFold("कि‍ताब"), "किताब", "zero-width joiner");
  assert.equal(markFold("مي‌خواهم"), "ميخواهم", "zero-width non-joiner");
  assert.equal(markFold("日本​語"), "日本語", "zero-width space");
  assert.equal(markFold("Haus­tür"), "Haustür", "soft hyphen");
  assert.equal(markFold("‏سلام"), "سلام", "right-to-left mark");
});

it("markFold keeps every mark that counts as a letter", () => {
  for (const kept of [
    "ёлка", "йогурт", "über", "café", "año", "ça", "ışık", "İyi", "أكل", "إكل", "ؤ", "ئ", "が", "ぱ", "मा", "माँ", "में", "क़", "ज़", "한국어", "mǎidān", "nǚ", "schön", "straße", "ά", "ἀ", "ş", "ğ",
  ]) assert.equal(markFold(kept), kept.normalize("NFC"), kept);
  assert.notEqual(markFold("माँ"), markFold("मा"), "chandrabindu");
  assert.notEqual(markFold("में"), markFold("म"), "a vowel sign and its nasal mark");
  assert.notEqual(markFold("क़"), markFold("क"), "nukta");
  assert.notEqual(markFold("أكل"), markFold("اكل"), "hamza");
  assert.notEqual(markFold("かぎ"), markFold("かき"), "dakuten");
  assert.notEqual(markFold("mǎi"), markFold("mai"), "a pinyin tone mark");
});

it("markFold returns NFC, and leaves text with no optional marks unchanged", () => {
  assert.equal(markFold("école"), "école");
  for (const text of ["我去机场", "一…就", "das Haus", "l'eau", "물을 주세요"]) assert.equal(markFold(text), text);
});
