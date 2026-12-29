import assert from "node:assert/strict";
import fs from "node:fs";
import { it } from "node:test";
import { MAX_ROWS, MAX_SENTENCES, PRONUNCIATION_INSTRUCTIONS, checkAnswer, parseAnswer, pronunciationInput, type PronunciationInput } from "../../../src/repository/words/pronunciation.ts";

const SOURCE = new URL("../../../src/repository/words/pronunciation.ts", import.meta.url);

const xing = { id: 12, form: "行", form_key: "行", kind: "word" as const, meaning: "to walk; a row", spellings: [] as string[],
  quotes: ["我们行了", "这个不行", "行", "银行"], assessments: [{ level: "produces" }] };

it("builds the input from the word, its kind, language and saved meaning, the notation in use, and the two newest right-answer quotes that hold the word", () => {
  const input = pronunciationInput({ language: "zh", languageName: "Chinese", notationInUse: "pinyin", words: [xing,
    { id: 13, form: "bú yào", form_key: "bú yào", kind: "expression", meaning: "don't", spellings: [], quotes: ["no", "我不要"] }] });
  assert.deepEqual(input, {
    language: "zh", languageName: "Chinese", notationInUse: "pinyin",
    words: [
      { id: 12, form: "行", kind: "word", meaning: "to walk; a row", sentences: ["我们行了", "这个不行"] },
      { id: 13, form: "bú yào", kind: "expression", meaning: "don't", sentences: [] },
    ],
  } satisfies PronunciationInput);
  assert.equal(MAX_SENTENCES, 2);
  assert.ok(!JSON.stringify(input).includes("produces"), "no assessments");
  assert.equal("notationInUse" in pronunciationInput({ language: "de", languageName: "German", notationInUse: null, words: [] }), false, "no notation in use: left out");
});

it("a quote holds the word by its normalised form, each fixed part of a paired phrase, or a spelling the learner got right", () => {
  const words = pronunciationInput({ language: "es", languageName: "Spanish", notationInUse: null, words: [
    { id: 1, form: "ir", form_key: "ir", kind: "word", meaning: "to go", spellings: ["fui"], quotes: ["Ayer FUI al cine", "no"] },
    { id: 2, form: "no solo…sino", form_key: "no solo…sino", kind: "expression", meaning: "not only…but", spellings: [], quotes: ["No solo come, sino bebe", "solo"] },
  ] }).words;
  assert.deepEqual(words.map(w => w.sentences), [["Ayer FUI al cine"], ["No solo come, sino bebe"]]);
});

it("a word whose key has no fixed part holds no quote, unless by a remembered spelling", () => {
  const sentences = (form_key: string, spellings: string[] = []) => pronunciationInput({ language: "es", languageName: "Spanish", notationInUse: null,
    words: [{ id: 1, form: "x", form_key, kind: "word", meaning: "m", spellings, quotes: ["uno", "dos", "tres"] }] }).words[0]!.sentences;
  assert.deepEqual(sentences(""), []);
  assert.deepEqual(sentences("…"), []);
  assert.deepEqual(sentences("…", ["dos"]), ["dos"]);
  assert.deepEqual(sentences("", ["dos"]), ["dos"]);
  assert.deepEqual(sentences("dos"), ["dos"], "a key with one fixed part still holds the quote that has it");
});

it("parses a plain JSON answer, tolerates a fenced block, and refuses anything else with a reason", () => {
  const answer = { words: [{ id: 12, pronunciations: [{ pronunciation: "xíng", notation: "pinyin", meaning: "to walk" }] }] };
  assert.deepEqual(parseAnswer(JSON.stringify(answer)), { ok: true, value: answer });
  assert.deepEqual(parseAnswer(`\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``), { ok: true, value: answer });
  assert.deepEqual(parseAnswer(`  \`\`\`\n${JSON.stringify(answer)}\n\`\`\`  `), { ok: true, value: answer });
  for (const bad of ["", "Here you go: {}", "{\"words\": [", "```json\n{]\n```"]) {
    const parsed = parseAnswer(bad);
    assert.equal(parsed.ok, false, bad);
    assert.ok(!parsed.ok && parsed.reason.length > 0);
  }
});

it("refuses a malformed answer as a whole, with a reason", () => {
  for (const bad of [null, [], "words", {}, { words: "x" }, { words: {} }]) {
    const checked = checkAnswer(bad, [12]);
    assert.ok("malformed" in checked && checked.malformed.length > 0, JSON.stringify(bad));
  }
});

it("refuses a missing, repeated or broken word for that word only, and saves the rest trimmed", () => {
  const row = (extra: object = {}) => ({ pronunciation: " xíng ", notation: "pinyin", meaning: "to walk", ...extra });
  const checked = checkAnswer({ words: [
    { id: 1, pronunciations: [row(), row({ pronunciation: "háng", meaning: "a row" })] },
    { id: 2, pronunciations: [] },
    { id: 3, pronunciations: [row({ notation: "" })] },
    { id: 4, pronunciations: [row({ meaning: "two\nlines" })] },
    { id: 5, pronunciations: [row({ pronunciation: "x".repeat(201) })] },
    { id: 6, pronunciations: [row()] }, { id: 6, pronunciations: [row()] },
    { id: 7, pronunciations: Array.from({ length: MAX_ROWS + 1 }, () => row()) },
    { id: 8, pronunciations: [row({ meaning: 3 })] },
    { id: 9, pronunciations: [row()] },
    { id: 99, pronunciations: [row()] },
    "noise",
  ] }, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(!("malformed" in checked));
  if ("malformed" in checked) return;
  assert.deepEqual([...checked.words.keys()], [1, 9]);
  assert.deepEqual(checked.words.get(1), [{ pronunciation: "xíng", notation: "pinyin", meaning: "to walk" }, { pronunciation: "háng", notation: "pinyin", meaning: "a row" }]);
  assert.deepEqual(checked.failed.map(f => f.id), [2, 3, 4, 5, 6, 7, 8, 10]);
  for (const f of checked.failed) assert.ok(f.reason.length > 0);
  assert.match(checked.failed.find(f => f.id === 10)!.reason, /missing/);
  assert.match(checked.failed.find(f => f.id === 6)!.reason, /more than once/);
  assert.equal(checked.words.has(99), false, "a word not asked about is ignored");
});

it("does not check a row's meaning against the saved meaning", () => {
  const checked = checkAnswer({ words: [{ id: 1, pronunciations: [{ pronunciation: "xíng", notation: "pinyin", meaning: "anything at all" }] }] }, [1]);
  assert.ok(!("malformed" in checked) && checked.words.has(1));
});

it("the instruction text is the expected wording, and the module names no language and no notation outside it", () => {
  assert.ok(PRONUNCIATION_INSTRUCTIONS.startsWith("You give the pronunciation of words a learner has saved.\n"));
  assert.ok(PRONUNCIATION_INSTRUCTIONS.endsWith("Give every id from the list once, in the list's order."));
  let rest = fs.readFileSync(SOURCE, "utf8");
  assert.ok(rest.includes(PRONUNCIATION_INSTRUCTIONS), "the text sits in the source as one block");
  rest = rest.replace(PRONUNCIATION_INSTRUCTIONS, "").toLowerCase();
  const display = new Intl.DisplayNames(["en"], { type: "language" });
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const codes = [...letters].flatMap(a => [...letters].map(b => a + b)).filter(code => { try { return display.of(code) !== code; } catch { return false; } });
  const names = new Set(codes.map(code => display.of(code)!.toLowerCase()).filter(name => /^[a-z ]+$/.test(name)));
  for (const name of [...names, "mandarin", "cantonese", "pinyin", "ipa", "romaji", "jyutping", "zhuyin", "bopomofo", "furigana", "harakat", "tashkeel", "tone", "stress", "vowel"])
    assert.ok(!new RegExp(`\\b${name}\\b`).test(rest), `the module names "${name}"`);
  for (const [, code] of rest.matchAll(/["'`]([a-z]{2,3})(?:-[a-z]+)?["'`]/g)) assert.ok(!codes.includes(code!), `the module names the code "${code}"`);
});
