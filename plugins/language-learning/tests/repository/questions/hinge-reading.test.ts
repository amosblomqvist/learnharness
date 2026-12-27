import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import {
  HINGE_LABEL, HINGE_PRACTICE_ONLY, HINGE_TOOL, HINGE_TYPE_ID, appearances, hingeDefinition, hingeProblems, hingeSpans, hingeSubmissionProblems, processHinge, readPickReliable, wordMatcher, type HingeContext, type HingePayload,
} from "../../../src/repository/questions/hinge-reading.ts";
import { practiceTargetProblems } from "../../../src/repository/questions/practice-target.ts";
import { broughtTokens } from "../../../src/repository/questions/hinge-reading.ts";
import type { Store } from "../../../src/repository/store/store.ts";
import { addWord, tempStore, datedFrom, twoTypesFrom } from "../helpers.ts";
import { formKey } from "../../../src/repository/words/normalize.ts";
import { HINGE_QUESTIONS, HINGE_TEXT, hingePayload, sentence } from "./hinge-fixtures.ts";

const compiled = Compile(hingeDefinition.problemSchema as never);
const problem = { Check: (value: unknown): boolean => compiled.Check(value) };
const answer = { help: "none", claim: null, usage: null, fix: null, chat_id: "old" };

/** 博物馆 (known spelling 博物館), 菜单, 卖完, 羊肉面, 香菜, and 要 whose read_pick is reliable: three unaided right read_pick
 * drill answers on two study days since the upgrade, before the two-types rule turned on. In Spanish café, ir (known spelling fui) and mesa. */
async function setup(t: { after(fn: () => void): void }) {
  const temp = await tempStore(); t.after(temp.dispose);
  const { store } = temp;
  datedFrom(store, "2026-11-01T00:00:00.000Z");
  // The two-types rule turned on after 要's three drills, so its read_pick keeps the reliable it had.
  twoTypesFrom(store, "2026-11-12T00:00:00.000Z");
  const item = (ref: string, language: string, form: string, meaning: string) => ({ ref, language, kind: "word" as const, form, form_key: form, meaning });
  const pick = (message_id: string, item_ref: string, used_form: string, occurred_at: string) =>
    ({ ...answer, message_id, modality: "read", task: "options", outcome: "right", used_form, quote: used_form, item_ref, question_form: "read_pick", question_type: "drill", occurred_at });
  await store.saveBatch("old", "b1", [
    item("bwg", "zh", "博物馆", "museum"), item("cd", "zh", "菜单", "menu"), item("mw", "zh", "卖完", "sold out"), item("yrm", "zh", "羊肉面", "lamb noodles"),
    item("xc", "zh", "香菜", "cilantro"), item("yao", "zh", "要", "to want"),
    item("cafe", "es", "café", "coffee"), item("ir", "es", "ir", "to go"), item("mesa", "es", "mesa", "table"),
  ], [
    { ...answer, message_id: "m0", modality: "wrote", task: "free_recall", outcome: "right", used_form: "博物館", quote: "博物館", item_ref: "bwg", occurred_at: "2026-11-02T10:00:00.000Z" },
    pick("m1", "yao", "要", "2026-11-10T10:00:00.000Z"), pick("m2", "yao", "要", "2026-11-10T11:00:00.000Z"), pick("m3", "yao", "要", "2026-11-11T10:00:00.000Z"),
    { ...answer, message_id: "m4", modality: "wrote", task: "free_recall", outcome: "right", used_form: "fui", quote: "fui", item_ref: "ir", occurred_at: "2026-11-02T10:00:00.000Z" },
    ...([["cd", "菜单"], ["mw", "卖完"], ["yrm", "羊肉面"], ["xc", "香菜"], ["cafe", "café"], ["mesa", "mesa"]] as const).map(([ref, form], i) =>
      ({ ...answer, message_id: `n${i}`, modality: "read", task: "options", outcome: "wrong", used_form: form, quote: form, item_ref: ref, occurred_at: "2026-11-02T10:00:00.000Z" })),
  ]);
  const id = (language: string, form: string) => store.itemByKey(language, form)!.id;
  return { store, bwg: id("zh", "博物馆"), cd: id("zh", "菜单"), mw: id("zh", "卖完"), yrm: id("zh", "羊肉面"), xc: id("zh", "香菜"), yao: id("zh", "要"),
    cafe: id("es", "café"), ir: id("es", "ir"), mesa: id("es", "mesa") };
}

const context = (store: Store, language = "zh"): HingeContext => ({ store, language, target: target => practiceTargetProblems(store, language, target) });
const zhPayload = (ids: { bwg: number; cd: number; mw: number; yrm: number; xc: number }): HingePayload =>
  hingePayload([{ id: ids.bwg }, { id: ids.cd }, { id: ids.mw }, { id: ids.yrm }, { id: ids.xc }]) as HingePayload;

it("is its own practice problem type, the hinge_reading tool labelled Read and answer", () => {
  assert.equal(hingeDefinition.id, "hinge_reading");
  assert.equal(HINGE_TYPE_ID, "hinge_reading");
  assert.equal(HINGE_TOOL, "hinge_reading");
  assert.equal(hingeDefinition.tool.toolName, "hinge_reading");
  assert.equal(hingeDefinition.label, "Read and answer");
  assert.equal(HINGE_LABEL, "Read and answer");
  assert.equal(hingeDefinition.contractVersion, 1);
  assert.equal(HINGE_PRACTICE_ONLY, "Hinge reading is only available in language practice sessions.");
});

it("problem schema: target, language, the text as sentences of words with pronunciation and meaning, and questions with sentence, question, options with stands_for, correctAnswer", () => {
  const payload = hingePayload([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }]);
  assert.ok(problem.Check(payload));
  for (const key of ["target", "language", "text", "questions"]) {
    const value: Record<string, unknown> = { ...payload };
    delete value[key];
    assert.equal(problem.Check(value), false, `${key} is required`);
  }
  assert.equal(problem.Check({ ...payload, text: [[{ w: "我", gloss: "I" }]] }), false, "a token takes w, pronunciation and meaning only");
  assert.equal(problem.Check({ ...payload, questions: [{ ...HINGE_QUESTIONS[0], options: [{ label: "A museum" }] }] }), false, "two options or more");
  assert.equal(problem.Check({ ...payload, questions: [{ ...HINGE_QUESTIONS[0], hint: "x" }] }), false);
  assert.ok(problem.Check({ ...payload, questions: HINGE_QUESTIONS.slice(0, 2) }), "the number of questions is checked in code, with the wording's message");
});

it("accepts three to five questions, each on a different word, and refuses two or six, and a target that does not match the questions", async t => {
  const ids = await setup(t);
  const zh = context(ids.store);
  const five = zhPayload(ids);
  assert.deepEqual(hingeProblems(five, zh), []);
  assert.deepEqual(hingeProblems({ ...five, target: five.target.slice(0, 3), questions: five.questions.slice(0, 3) }, zh), [], "three questions");
  assert.deepEqual(hingeProblems({ ...five, target: five.target.slice(0, 2), questions: five.questions.slice(0, 2) }, zh), ["A hinge reading has 3 to 5 questions."]);
  assert.deepEqual(hingeProblems({ ...five, target: [...five.target, { form: "电影", meaning: "film" }], questions: [...five.questions, { ...HINGE_QUESTIONS[0]!, sentence: 7 }] }, zh),
    ["A hinge reading has 3 to 5 questions."]);
  assert.deepEqual(hingeProblems({ ...five, target: five.target.slice(0, 4) }, zh), ["payload.target needs one entry per question, in question order."]);
  assert.deepEqual(hingeProblems({ ...five, target: [...five.target.slice(0, 4), { id: ids.bwg }] }, zh), ["target entry 5 repeats an earlier entry."], "each question on a different word");
  assert.deepEqual(hingeProblems({ ...five, target: [...five.target.slice(0, 4), { form: "香菜" }] }, zh), [], "a saved word by its form");
});

it("refuses each broken hinge reading with its own message", async t => {
  const ids = await setup(t);
  const zh = context(ids.store);
  const five = zhPayload(ids);
  const swap = (index: number, change: object) => ({ ...five, questions: five.questions.map((q, i) => (i === index ? { ...q, ...change } : q)) });
  const text = (s: number, words: string) => five.text.map((line, i) => (i === s - 1 ? sentence(words) : line));
  assert.deepEqual(hingeProblems({ ...five, text: text(7, "后来 我们 去 看 了 菜单 。") }, zh), ["Question 2: 菜单 must appear exactly once in the text, in sentence 4. It appears 2 times."], "菜单 twice in the text");
  assert.deepEqual(hingeProblems(swap(0, { sentence: 3 }), zh), ["Question 1: 博物馆 is not in sentence 3. If it stands there in another form, name that form in appears_as."], "博物馆 is not in sentence 3");
  assert.deepEqual(hingeProblems({ ...five, text: text(2, "我们 参观 了 。") }, zh), ["Question 1: 博物馆 is not in sentence 2. If it stands there in another form, name that form in appears_as."], "not in the text at all");
  assert.deepEqual(hingeProblems(swap(0, { sentence: 9 }), zh), ["Question 1: sentence 9 does not exist."]);
  assert.deepEqual(hingeProblems(swap(3, { options: [{ label: "Two bowls of beef noodles", stands_for: "牛肉面" }, { label: "Two bowls of lamb noodles" }] }), zh),
    ['Question 4: option "Two bowls of beef noodles" stands for 牛肉面, which is in the text. Take it out of the text, or change the option.']);
  assert.deepEqual(hingeProblems(swap(3, { options: [{ label: "两碗 of rice" }, { label: "Two bowls of lamb noodles" }] }), zh), ['Question 4: option "两碗 of rice" repeats "两碗" from the text.']);
  assert.deepEqual(hingeProblems(swap(3, { options: [{ label: "要了两碗" }, { label: "Two bowls of lamb noodles" }] }), zh), ['Question 4: option "要了两碗" repeats "要了两碗" from the text.'], "the longest run it repeats");
  assert.deepEqual(hingeProblems(swap(3, { options: [{ label: "碗" }, { label: "Two bowls of lamb noodles" }] }), zh), [], "one word of the text is no phrase");
  assert.deepEqual(hingeProblems(swap(3, { options: [{ label: "两，碗" }, { label: "Two bowls of lamb noodles" }] }), zh), [], "a run is broken by punctuation in the option");
  assert.deepEqual(hingeProblems(swap(4, { options: [{ label: "羊肉面不要" }, { label: "Cilantro" }], correctAnswer: "Cilantro" }), zh), [], "a run is broken by punctuation in the text");
  assert.deepEqual(hingeProblems({ ...five, target: [...five.target.slice(0, 4), { id: ids.yao }], questions: [...five.questions.slice(0, 4), { ...HINGE_QUESTIONS[4]!, question: "What did he do?" }] }, zh),
    ["Question 5: 要's read_pick is already reliable, so it gets no hinge question."], "要 with read_pick reliable");
  assert.deepEqual(hingeProblems(swap(1, { options: [{ label: "The menu" }, { label: "The menu " }] }), zh), ['Question 2: options[1] has the same label "The menu" as an earlier option; options must be distinct.']);
  assert.deepEqual(hingeProblems(swap(1, { correctAnswer: "The list" }), zh), ['Question 2: correctAnswer "The list" does not match any option label.']);
  const noMeaning = five.text.map((line, i) => (i === 0 ? line.map(token => (token.w === "朋友" ? { w: "朋友", pronunciation: "péngyou" } : token)) : line));
  assert.deepEqual(hingeProblems({ ...five, text: noMeaning }, zh), ['"朋友" in sentence 1 needs a meaning, so the learner can tap it.']);
  assert.deepEqual(hingeProblems(swap(1, { options: [{ label: "The menu" }, { label: "The bill", stands_for: "买单" }] }), zh), [], "a word the wrong option stands for that is not in the text");
  assert.deepEqual(hingeProblems({ ...five, target: [{ form: "博物馆" }, ...five.target.slice(1, 4), { form: "当地" }] }, zh),
    ['target entry 5 is a word that isn\'t saved, so it needs a short meaning: {"form": "当地", "meaning": "…"}.'], "the target checks come first");
});

it("finds the question's word by the declared-word rule: a known spelling or an accent variant in the text is the word, and so is a word written as several tokens", async t => {
  const ids = await setup(t);
  const zh = context(ids.store);
  const five = zhPayload(ids);
  const known = five.text.map((line, i) => (i === 1 ? sentence("我们 参观 了 博物館 。") : line));
  assert.deepEqual(hingeProblems({ ...five, text: known }, zh), [], "博物館, a known spelling of 博物馆, appears once in sentence 2");
  const twice = known.map((line, i) => (i === 6 ? sentence("后来 我们 去 了 博物馆 。") : line));
  assert.deepEqual(hingeProblems({ ...five, text: twice }, zh), ["Question 1: 博物馆 must appear exactly once in the text, in sentence 2. It appears 2 times."], "the saved form and a known spelling count alike");
  const split = five.text.map((line, i) => (i === 5 ? sentence("我 要 了 两 碗 羊肉 面 ， 不要 香菜 。") : line));
  assert.deepEqual(hingeProblems({ ...five, text: split }, zh), [], "羊肉面 written as 羊肉 + 面");
  const es: HingePayload = {
    target: [{ id: ids.cafe }, { id: ids.ir }, { id: ids.mesa }], language: "es",
    text: [sentence("Ana pidió un café ."), sentence("Ayer fui al mercado ."), sentence("La mesa es grande .")],
    questions: [
      { sentence: 1, question: "What did Ana order?", options: [{ label: "A coffee" }, { label: "A tea", stands_for: "té" }], correctAnswer: "A coffee" },
      { sentence: 2, question: "What did the speaker do yesterday?", options: [{ label: "Went to the market" }, { label: "Saw the market" }], correctAnswer: "Went to the market" },
      { sentence: 3, question: "What is big?", options: [{ label: "The table" }, { label: "The chair", stands_for: "silla" }], correctAnswer: "The table" },
    ],
  };
  const withMeanings = (payload: HingePayload): HingePayload => ({ ...payload, text: payload.text.map(line => line.map(token => (/\p{L}/u.test(token.w) ? { ...token, meaning: "m" } : token))) });
  const spanish = context(ids.store, "es");
  assert.deepEqual(hingeProblems(withMeanings(es), spanish), [], "café in its saved form, fui a known spelling of ir");
  const accentless = withMeanings({ ...es, text: es.text.map((line, i) => (i === 0 ? sentence("Ana pidió un cafe .") : line)) });
  assert.deepEqual(hingeProblems(accentless, spanish), ["Question 1: café is not in sentence 1. If it stands there in another form, name that form in appears_as."], "cafe is another word than café");
  const options = (label: string) => withMeanings({ ...es, questions: es.questions.map((q, i) => (i === 0 ? { ...q, options: [{ label }, { label: "A tea" }], correctAnswer: label } : q)) });
  assert.deepEqual(hingeProblems(options("Un Café"), spanish), ['Question 1: option "Un Café" repeats "un café" from the text.'], "words joined with one space, ignoring case");
  assert.deepEqual(hingeProblems(options("Un cafetal"), spanish), [], "whole words only");
  const standsFor = withMeanings({ ...es, questions: es.questions.map((q, i) => (i === 2 ? { ...q, options: [{ label: "The table" }, { label: "Coffee", stands_for: "café" }] } : q)) });
  assert.deepEqual(hingeProblems(standsFor, spanish), ['Question 3: option "Coffee" stands for café, which is in the text. Take it out of the text, or change the option.'], "stands_for found by its key");
});

it("submission, one per question: the pick or \"I don't know\", with every word tapped so far; a question out of range and an option not of the question are refused with the learner's messages; processing names the word, correct or dontKnow, and whether the word was looked up", async t => {
  const ids = await setup(t);
  const submission = Compile(hingeDefinition.submissionSchema as never);
  for (const value of [{ status: "answered", question: 1, choice: "A museum", tapped: [] }, { status: "answered", question: 2, dontKnow: true, tapped: ["参观"] }])
    assert.ok(submission.Check(value), JSON.stringify(value));
  for (const value of [{ status: "answered", question: 1, choice: "A museum" }, { status: "answered", question: 1, dontKnow: false, tapped: [] }, { status: "audio_unavailable" },
    { status: "answered", question: 1, choice: "x", tapped: [], pinyinShown: true }, { status: "answered", question: "1", choice: "x", tapped: [] }])
    assert.equal(submission.Check(value), false, JSON.stringify(value));
  const five = zhPayload(ids);
  assert.deepEqual(hingeSubmissionProblems(five, { status: "answered", question: 6, choice: "A museum", tapped: [] }), ["That question is not part of this text."]);
  assert.deepEqual(hingeSubmissionProblems(five, { status: "answered", question: 0, dontKnow: true, tapped: [] }), ["That question is not part of this text."]);
  assert.deepEqual(hingeSubmissionProblems(five, { status: "answered", question: 1, choice: "The menu", tapped: [] }), ["That option is not part of this question."]);
  assert.deepEqual(hingeSubmissionProblems(five, { status: "answered", question: 1, choice: "A museum", tapped: [] }), []);
  const zh = { store: ids.store, language: "zh" };
  assert.deepEqual(processHinge(five, { status: "answered", question: 1, choice: "A museum", tapped: ["参观"] }, zh), { question: 1, word: "博物馆", correct: true, lookedUp: false });
  assert.deepEqual(processHinge(five, { status: "answered", question: 2, choice: "The bill", tapped: [] }, zh), { question: 2, word: "菜单", correct: false, lookedUp: false });
  assert.deepEqual(processHinge(five, { status: "answered", question: 4, choice: "Two bowls of lamb noodles", tapped: ["参观", "羊肉面"] }, zh), { question: 4, word: "羊肉面", correct: true, lookedUp: true });
  assert.deepEqual(processHinge(five, { status: "answered", question: 1, choice: "A museum", tapped: ["博物館"] }, zh), { question: 1, word: "博物馆", correct: true, lookedUp: true }, "a known spelling is the word");
  assert.deepEqual(processHinge(five, { status: "answered", question: 5, dontKnow: true, tapped: [] }, zh), { question: 5, word: "香菜", dontKnow: true, lookedUp: false });
  const brought = hingePayload([{ form: "博物馆" }, ...five.target.slice(1)]) as HingePayload;
  assert.deepEqual(processHinge(brought, { status: "answered", question: 1, choice: "A museum", tapped: ["博物館"] }, zh), { question: 1, word: "博物馆", correct: true, lookedUp: true }, "a word declared by its form");
  assert.equal(HINGE_TEXT.length, 7);
});

it("processing counts the question's word as the card sends it for a tap on any part of it (die Straße for a tap on Straße, the parts of a paired phrase), and a word of one token as before; a bare token is a tap outside the word", async t => {
  const temp = await tempStore(); t.after(temp.dispose);
  const { store } = temp;
  const item = (ref: string, language: string, form: string, meaning: string) => ({ ref, language, kind: "word" as const, form, form_key: formKey(form, language), meaning });
  await store.saveBatch("old", "b1", [item("strasse", "de", "die Straße", "the street"), item("hund", "de", "Hund", "dog"), item("bahnhof", "de", "der Bahnhof", "the station"), item("yijiu", "zh", "一…就", "as soon as")], [
    ...(["strasse", "hund", "bahnhof", "yijiu"] as const).map((ref, i) => ({ ...answer, message_id: `w${i}`, modality: "read", task: "options", outcome: "wrong", used_form: "x", quote: "x", item_ref: ref, occurred_at: "2026-11-02T10:00:00.000Z" })),
  ]);
  const id = (language: string, form: string) => store.itemByKey(language, formKey(form, language))!.id;
  const tokens = (line: string) => line.split(" ").map(w => ({ w, ...(/\p{L}/u.test(w) ? { meaning: w } : {}) }));
  const ask = (sentence: number) => ({ sentence, question: "?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A" });
  const de = { target: [{ id: id("de", "die Straße") }, { id: id("de", "Hund") }, { id: id("de", "der Bahnhof") }], language: "de",
    text: ["Anna geht die Straße entlang .", "Sie sieht einen Hund .", "Der Bahnhof ist groß ."].map(tokens), questions: [ask(1), ask(2), ask(3)] } as HingePayload;
  const deContext = { store, language: "de" };
  const looked = (payload: HingePayload, question: number, tapped: string[], context: { store: Store; language: string }) =>
    processHinge(payload, { status: "answered", question, choice: "A", tapped }, context).lookedUp;
  assert.equal(looked(de, 1, ["die Straße"], deContext), true, "die Straße / Straße: the word the card sends for a tap on Straße");
  assert.equal(looked(de, 1, ["Straße"], deContext), false, "a bare Straße is a tap outside the word");
  assert.equal(looked(de, 3, ["die Straße", "Der Bahnhof"], deContext), true, "der Bahnhof as the text writes it");
  assert.equal(looked(de, 2, ["Hund"], deContext), true, "a word of one token, unchanged");
  assert.equal(looked(de, 2, ["die Straße"], deContext), false, "another question's word does not help this one");
  const zh = { target: [{ id: id("zh", "一…就") }, { form: "睡", meaning: "to sleep" }, { form: "家", meaning: "home" }], language: "zh",
    text: [tokens("我 一 到 家 就 睡 了 。")], questions: [ask(1), ask(1), ask(1)] } as HingePayload;
  assert.deepEqual(hingeSpans(zh, store, "zh")[0], { sentence: 1, tokens: [1, 4] });
  assert.equal(looked(zh, 1, ["一就"], { store, language: "zh" }), true, "the parts of a paired phrase, as the card joins them");
});

it("places and marks a question's word as the question recorded it, not as a word with the same letters saved since with its own spelling", async t => {
  const temp = await tempStore(); t.after(temp.dispose);
  const { store } = temp;
  await addWord(store, "es", "banco", "bench");
  const bank = await addWord(store, "es", "banco", "bank");
  await store.saveQuestions("es", [], "chat1", () => [{ itemId: bank, messageId: "r1", question: "c1" }]);
  const shoal = await addWord(store, "es", "banco", "shoal of fish");
  await store.saveBatch("old", "b1", [], [{ ...answer, item_id: shoal, message_id: "w1", modality: "wrote", task: "free_recall", outcome: "right", used_form: "banca", quote: "banca", occurred_at: "2026-11-02T10:00:00.000Z" }]);
  assert.deepEqual(store.aliases(shoal), ["banca"]);
  const payload = { target: [{ form: "banco", meaning: "bank", new: true }], language: "es", text: ["La banca está junto al banco .".split(" ").map(w => ({ w }))],
    questions: [{ sentence: 1, question: "?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A" }] } as unknown as HingePayload;
  const posed = { chatId: "chat1", question: { messageId: "r1", question: "c1" } };
  assert.deepEqual(hingeSpans(payload, store, "es", undefined, posed), [{ sentence: 1, tokens: [5] }]);
  assert.equal(processHinge(payload, { status: "answered", question: 1, choice: "A", tapped: ["banco"] }, { store, language: "es", posed }).lookedUp, true);
});

it("要's read_pick, reliable on drills alone when the two-types rule turned on, keeps it; with the rule on since before, a hinge answer is its second type", async t => {
  const { store, yao } = await setup(t);
  assert.equal(readPickReliable(store, yao), true, "reliable when the rule turned on");
  twoTypesFrom(store, "2026-11-01T00:00:00.000Z");
  assert.equal(readPickReliable(store, yao), false, "drills alone since the rule turned on: one question type");
  await store.saveBatch("old", "b2", [], [{ ...answer, message_id: "h1", modality: "read", task: "options", outcome: "right", used_form: "要", quote: "要", item_id: yao,
    question_form: "read_pick", question_type: "hinge_reading", occurred_at: "2026-11-12T10:00:00.000Z" }]);
  assert.equal(readPickReliable(store, yao), true, "a drill and a hinge answer");
});

it("finds where each question's word sits in its sentence, by the same matching as the one-appearance check: one token, a run of two, a known spelling, and a paired phrase by its parts", async t => {
  const ids = await setup(t);
  const five = zhPayload(ids);
  assert.deepEqual(hingeSpans(five, ids.store, "zh"), [
    { sentence: 2, tokens: [3] }, { sentence: 4, tokens: [4] }, { sentence: 5, tokens: [1] }, { sentence: 6, tokens: [5] }, { sentence: 6, tokens: [8] },
  ], "博物馆, 菜单, 卖完, 羊肉面 and 香菜, each one token");
  const split = five.text.map((line, i) => (i === 5 ? sentence("我 要 了 两 碗 羊肉 面 ， 不要 香菜 。") : i === 1 ? sentence("我们 参观 了 博物館 。") : line));
  const spans = hingeSpans({ ...five, text: split }, ids.store, "zh");
  assert.deepEqual(spans[3], { sentence: 6, tokens: [5, 6] }, "羊肉面 written as 羊肉 + 面 is one word of two tokens");
  assert.deepEqual(spans[0], { sentence: 2, tokens: [3] }, "博物館, a known spelling of 博物馆");
  assert.deepEqual(spans[4], { sentence: 6, tokens: [9] });
  const paired: HingePayload = {
    target: [{ form: "ni…ni", meaning: "neither…nor" }, { id: ids.cafe }, { id: ids.mesa }], language: "es",
    text: [sentence("No quiere ni té ni agua ."), sentence("Ana pidió un cafe ."), sentence("La mesa es grande .")],
    questions: es3,
  };
  assert.deepEqual(hingeSpans(paired, ids.store, "es"), [{ sentence: 1, tokens: [2, 4] }, { sentence: 2, tokens: [] }, { sentence: 3, tokens: [1] }], "a paired phrase gives its parts; cafe is another word than café");
  const missing = { ...paired, questions: paired.questions.map((q, i) => (i === 2 ? { ...q, sentence: 9 } : q)) };
  assert.deepEqual(hingeSpans(missing, ids.store, "es")[2], { sentence: 9, tokens: [] }, "a sentence that does not exist lights nothing");
});

it("finds a question's word by the word its saved answer names when the saved item the question names is gone, and lights nothing without one", async t => {
  const ids = await setup(t);
  const gone: HingePayload = { ...zhPayload(ids), target: [{ id: 9_999 }, { id: 9_998 }, ...zhPayload(ids).target.slice(2)] };
  assert.deepEqual(hingeSpans(gone, ids.store, "zh").slice(0, 2), [{ sentence: 2, tokens: [] }, { sentence: 4, tokens: [] }], "no saved answer: nothing lit");
  const saved = (question: number) => (question === 1 ? "博物馆" : question === 2 ? "牛肉面" : undefined);
  assert.deepEqual(hingeSpans(gone, ids.store, "zh", saved).slice(0, 2), [{ sentence: 2, tokens: [3] }, { sentence: 4, tokens: [] }],
    "the saved answer's word, where its sentence holds it");
  assert.deepEqual(hingeSpans(zhPayload(ids), ids.store, "zh", () => "我们")[0], { sentence: 2, tokens: [3] }, "a saved item that is still there decides");
});

const es3 = [1, 2, 3].map(sentence => ({ sentence, question: "?", options: [{ label: "a" }, { label: "b" }], correctAnswer: "a" }));

it("the hinge matcher compares exact letters after markFold: a letter mark tells two words apart, a stress mark does not", async t => {
  const temp = await tempStore(); t.after(temp.dispose);
  const { store } = temp;
  await store.saveBatch("old", "b1", [{ ref: "zamok", language: "ru", kind: "word", form: "замок", form_key: "замок", meaning: "castle" }], []);
  const count = (words: string, form: string, language: string) => appearances([sentence(words)], wordMatcher(store, language, { form }), language)[0];
  assert.equal(count("Dice él que el café está frío .", "él", "es"), 1, "el is not él");
  assert.equal(count("Мой друг и мои друзья .", "мой", "ru"), 1, "мои is not мой");
  assert.equal(count("माँ घर में हैं ।", "माँ", "hi"), 1, "में is not माँ");
  assert.equal(count("Это за́мок .", "замок", "ru"), 1, "a stress mark is dropped");
  assert.equal(wordMatcher(store, "ru", { id: store.itemByKey("ru", "замок")!.id }).matches("за́мок"), true, "by the saved item");
  assert.equal(count("Pidió un cafe .", "café", "es"), 0, "an accent variant is another word");
});

/** A German hinge reading whose every word token has a meaning; das Haus stands as "einem Haus". */
const deTarget = (house: object = { appears_as: "einem Haus" }) => [{ form: "das Haus", meaning: "the house", ...house }, { form: "wohnen", meaning: "to live", appears_as: "wohne" }, { form: "groß", meaning: "big" }];
const deHinge = (target: object[], first = "Ich wohne in einem Haus ."): HingePayload => ({
  target, language: "de",
  text: [first, "Es ist sehr groß ."].map(line => line.split(" ").map(w => (/\p{L}/u.test(w) ? { w, meaning: `${w} (tutor)` } : { w }))),
  questions: [
    { sentence: 1, question: "Where does the speaker live?", options: [{ label: "In a house" }, { label: "In a flat", stands_for: "die Wohnung" }], correctAnswer: "In a house" },
    { sentence: 1, question: "What does the speaker do there?", options: [{ label: "Lives" }, { label: "Works", stands_for: "arbeiten" }], correctAnswer: "Lives" },
    { sentence: 2, question: "How is it?", options: [{ label: "Big" }, { label: "Small", stands_for: "klein" }], correctAnswer: "Big" },
  ],
}) as HingePayload;

it("a hinge question's word may stand in the form its appears_as names, which is found, lit and looked up; without it the word must stand by its keys", async t => {
  const temp = await tempStore(); t.after(temp.dispose);
  const de = context(temp.store, "de");
  assert.deepEqual(hingeProblems(deHinge(deTarget()), de), [], "das Haus as \"einem Haus\", wohnen as \"wohne\"");
  assert.deepEqual(hingeSpans(deHinge(deTarget()), temp.store, "de"), [{ sentence: 1, tokens: [3, 4] }, { sentence: 1, tokens: [1] }, { sentence: 2, tokens: [3] }]);
  assert.deepEqual(hingeSpans(deHinge(deTarget({ appears_as: "Haus" })), temp.store, "de")[0], { sentence: 1, tokens: [4] }, "question 1 as \"Haus\"");
  assert.deepEqual(hingeProblems(deHinge(deTarget({ appears_as: "Haus" })), de), []);
  const processed = (target: object[], tapped: string[]) => processHinge(deHinge(target), { status: "answered", question: 1, choice: "In a house", tapped }, { store: temp.store, language: "de" });
  assert.equal(processed(deTarget(), ["einem Haus"]).lookedUp, true, "the card sends a tap on a part as the whole word");
  assert.equal(processed(deTarget({ appears_as: "Haus" }), ["Haus"]).lookedUp, true, "a tap on \"Haus\"");
  assert.equal(processed(deTarget({ appears_as: "Haus" }), ["wohne"]).lookedUp, false);
  assert.deepEqual(hingeProblems(deHinge(deTarget({})), de), ["Question 1: das Haus is not in sentence 1. If it stands there in another form, name that form in appears_as."], "no named form");
  assert.deepEqual(hingeProblems(deHinge(deTarget({ appears_as: "einen Haus" })), de), ['Question 1: das Haus appears as "einen Haus", but "einen Haus" is not in sentence 1.']);
  assert.deepEqual(hingeProblems(deHinge(deTarget({ appears_as: "Haus" }), "Ich wohne in einem Haus , das Haus ist alt ."), de),
    ["Question 1: das Haus must appear exactly once in the text, in sentence 1. It appears 2 times."], "the named form and the keys count together");
});

it("a named form is found as it stands in each script, a second occurrence counts, and a split form counts once per sentence that holds its parts in either order", async t => {
  const temp = await tempStore(); t.after(temp.dispose);
  const count = (words: string, entry: object, language: string) => appearances([sentence(words)], wordMatcher(temp.store, language, entry), language)[0];
  assert.equal(count("私 は 毎日 ご飯 を 食べます 。", { form: "食べる", appears_as: "食べます" }, "ja"), 1);
  assert.equal(count("오늘 은 정말 추워요 .", { form: "춥다", appears_as: "추워요" }, "ko"), 1);
  assert.equal(count("Ben öğrenciyim .", { form: "öğrenci", appears_as: "öğrenciyim" }, "tr"), 1);
  assert.equal(count("वे घर जाती हैं ।", { form: "जाना", appears_as: "जाती हैं" }, "hi"), 1, "a run of two tokens");
  assert.equal(count("أكتب بالكتاب .", { form: "كتاب", appears_as: "بالكتاب" }, "ar"), 1);
  assert.equal(count("ねこ が 好き 。", { form: "猫", appears_as: "ねこ" }, "ja"), 1, "another script of the language");
  assert.equal(count("ねこ と ねこ 。", { form: "猫", appears_as: "ねこ" }, "ja"), 2, "a second occurrence counts");
  assert.equal(count("Ich kaufe heute ein .", { form: "einkaufen", appears_as: "kaufe … ein" }, "de"), 1, "a split form");
  assert.equal(count("Levanto-me cedo .", { form: "levantar-se", appears_as: "me … levanto" }, "pt"), 0, "a token is not split at its hyphen");
  const split: HingePayload = { ...deHinge(deTarget()), target: [{ form: "einkaufen", meaning: "to shop", appears_as: "kaufe … ein" }, ...deTarget().slice(1)] };
  const spans = hingeSpans({ ...split, text: [sentence("Ich wohne und kaufe heute ein ."), split.text[1]!] }, temp.store, "de");
  assert.deepEqual(spans[0], { sentence: 1, tokens: [3, 5] }, "both parts are lit");
});

it("a wrong option's stands_for is not looked for inside the question word's own tokens; a word elsewhere in the text is still refused", async t => {
  const temp = await tempStore(); t.after(temp.dispose);
  const fr = context(temp.store, "fr");
  const withMeanings = (line: string) => line.split(" ").map(w => (/\p{L}/u.test(w) ? { w, meaning: `${w} (tutor)` } : { w }));
  const pose = (standsFor: string): HingePayload => ({
    target: [{ form: "le livre", meaning: "the book", appears_as: "un livre" }, { form: "poser", meaning: "to put", appears_as: "pose" }, { form: "la table", meaning: "the table" }], language: "fr",
    text: [withMeanings("Mon ami pose un livre sur la table ."), withMeanings("Il part .")],
    questions: [
      { sentence: 1, question: "What does the friend put down?", options: [{ label: "A book" }, { label: "A pen", stands_for: standsFor }], correctAnswer: "A book" },
      { sentence: 1, question: "What does he do?", options: [{ label: "Puts" }, { label: "Takes", stands_for: "prend" }], correctAnswer: "Puts" },
      { sentence: 1, question: "Where?", options: [{ label: "On the table" }, { label: "On the chair", stands_for: "la chaise" }], correctAnswer: "On the table" },
    ],
  });
  assert.deepEqual(hingeProblems(pose("livre"), fr), [], "inside the question's own word");
  assert.deepEqual(hingeProblems(pose("avô"), fr), [], "a word not in the text");
  assert.deepEqual(hingeProblems(pose("table"), fr), ['Question 1: option "A pen" stands for table, which is in the text. Take it out of the text, or change the option.'], "elsewhere in the text");
});

it("a hinge reading saved before appears_as, in today's shape, still validates, lights its words and takes and processes its answers as before", async t => {
  const ids = await setup(t);
  const five = zhPayload(ids);
  assert.ok(problem.Check(five));
  assert.deepEqual(hingeProblems(five, context(ids.store)), []);
  assert.deepEqual(hingeSpans(five, ids.store, "zh").map(span => span.tokens), [[3], [4], [1], [5], [8]]);
  const submission = { status: "answered" as const, question: 1, choice: five.questions[0]!.correctAnswer, tapped: ["博物馆"] };
  assert.deepEqual(hingeSubmissionProblems(five, submission), []);
  assert.deepEqual(processHinge(five, submission, { store: ids.store, language: "zh" }), { question: 1, word: "博物馆", correct: true, lookedUp: true });
});

it("processing counts a tap as looking up the question's word only inside that word's place in the text: in Arabic بِالكِتَابِ for the saved كتاب, not كتاب standing in another sentence; in German \"einem Haus\" (and \"Haus\" named alone), not another \"einem\"; a word of one token unchanged", async t => {
  const temp = await tempStore(); t.after(temp.dispose);
  const { store } = temp;
  await store.saveBatch("old", "b1", [{ ref: "k", language: "ar", kind: "word", form: "كتاب", form_key: formKey("كتاب", "ar"), meaning: "book" }],
    [{ ...answer, message_id: "w1", modality: "read", task: "options", outcome: "wrong", used_form: "x", quote: "x", item_ref: "k", occurred_at: "2026-11-02T10:00:00.000Z" }]);
  const book = store.itemByKey("ar", formKey("كتاب", "ar"))!.id;
  const words = (line: string) => line.split(" ").map(w => (/\p{L}/u.test(w) ? { w, meaning: w } : { w }));
  const ask = (sentence: number) => ({ sentence, question: "?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A" });
  const ar = { target: [{ id: book, appears_as: "بِالكِتَابِ" }, { form: "جديد", meaning: "new" }, { form: "ساخنة", meaning: "hot" }], language: "ar",
    text: ["أنا أكتب بِالكِتَابِ .", "هذا كتاب جديد .", "القهوة ساخنة ."].map(words), questions: [ask(1), ask(2), ask(3)] } as HingePayload;
  const looked = (payload: HingePayload, question: number, tapped: string[], language: string) =>
    processHinge(payload, { status: "answered", question, choice: "A", tapped }, { store, language }).lookedUp;
  assert.equal(looked(ar, 1, ["بِالكِتَابِ"], "ar"), true, "بِالكِتَابِ, the named form of the saved كتاب");
  assert.equal(looked(ar, 1, ["كتاب"], "ar"), false, "كتاب in sentence 2 is outside question 1's word");
  assert.equal(looked(ar, 2, ["جديد"], "ar"), true, "a word of one token, unchanged");
  const de = deHinge(deTarget(), "Ich wohne in einem Haus , einem Freund .");
  assert.equal(looked(de, 1, ["einem Haus"], "de"), true, "\"einem Haus\", as the card sends a tap on Haus");
  assert.equal(looked(de, 1, ["einem"], "de"), false, "another \"einem\" is not das Haus");
  assert.equal(looked(deHinge(deTarget({ appears_as: "Haus" })), 1, ["Haus"], "de"), true, "\"Haus\" named alone");
  assert.equal(looked(de, 3, ["groß"], "de"), true, "a word of one token, unchanged");
});

it("a word token holds one word, a punctuation token only punctuation, so si tiene tiempo, casa. and .้ are refused while l'eau and Levanto-me are words", async t => {
  const ids = await setup(t);
  const zh = context(ids.store);
  const five = zhPayload(ids);
  const withToken = (token: { w: string; meaning?: string }) => ({ ...five, text: five.text.map((line, i) => (i === 0 ? [...line.slice(0, -1), token, line.at(-1)!] : line)) });
  assert.deepEqual(hingeProblems(withToken({ w: "si tiene tiempo", meaning: "if he has time" }), zh), ['Sentence 1: "si tiene tiempo" holds more than one word. Give each word its own token.']);
  assert.deepEqual(hingeProblems(withToken({ w: "casa.", meaning: "house" }), zh), ['Sentence 1: "casa." mixes a word and punctuation. Give the punctuation its own token.']);
  assert.deepEqual(hingeProblems(withToken({ w: "面。", meaning: "noodles" }), zh), ['Sentence 1: "面。" mixes a word and punctuation. Give the punctuation its own token.'], "Mandarin too");
  assert.deepEqual(hingeProblems(withToken({ w: "¿Qué", meaning: "what" }), zh), ['Sentence 1: "¿Qué" mixes a word and punctuation. Give the punctuation its own token.']);
  assert.deepEqual(hingeProblems(withToken({ w: ".้" }), zh), ['Sentence 1: ".้" is neither a word nor a punctuation mark.']);
  assert.deepEqual(hingeProblems(withToken({ w: " " }), zh), ['Sentence 1: " " is neither a word nor a punctuation mark.']);
  for (const w of ["l'eau", "l’eau", "Levanto-me", "2", "3个", "食べた", "मां", "كِتَاب"]) assert.deepEqual(hingeProblems(withToken({ w, meaning: "m" }), zh), [], w);
  for (const w of ["。", "，", "...", "«", "»", "¿", "!?", "—", "+"]) assert.deepEqual(hingeProblems(withToken({ w }), zh), [], w);
});

it("a text token may carry \"new\" only when its letters fit a saved word", async t => {
  const ids = await setup(t);
  const marked = (w: string): HingePayload => ({ ...zhPayload(ids), text: HINGE_TEXT.map(line => line.map(token => (token.w === w ? { ...token, new: true } : token))) });
  assert.deepEqual(hingeProblems(marked("要"), context(ids.store)), [], "要 is saved, so a second word 要 may be brought");
  assert.deepEqual(hingeProblems(marked("电影"), context(ids.store)), ['Sentence 7: no saved item has the letters of "电影". Leave "new" out.']);
  const check = Compile(hingeDefinition.problemSchema as never);
  assert.ok(check.Check(marked("要")), "the token schema takes new");
  const token = (hingeDefinition.problemSchema.properties.text.items.items.properties as Record<string, { description?: string }>);
  assert.equal(token.new!.description, "true when this word has the letters of a saved item but an unrelated meaning here.");
  assert.ok(hingeDefinition.tool.description.includes('so the learner can tap a word to see its meaning. Mark a word with "new": true when lookup_items finds its letters only with an unrelated meaning. Each question names'));
  assert.deepEqual(broughtTokens(marked("要")), [{ form: "要", meaning: "to want; would like", new: true }], "the tokens marked new, with their meanings");
  assert.deepEqual(broughtTokens(zhPayload(ids)), []);
});
