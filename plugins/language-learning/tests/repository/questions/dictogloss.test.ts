import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import {
  DICTOGLOSS_LABEL, DICTOGLOSS_MAX, DICTOGLOSS_TARGET_DESCRIPTION, DICTOGLOSS_PRACTICE_ONLY, DICTOGLOSS_TOOL, DICTOGLOSS_TYPE_ID, DICTOGLOSS_UNAVAILABLE, dictoglossDefinition, dictoglossProblems,
  dictoglossSubmissionProblems, processDictogloss, type DictoglossContext, type DictoglossPayload, type DictoglossSubmission,
} from "../../../src/repository/questions/dictogloss.ts";
import { TARGET_PRONUNCIATION_DESCRIPTION, practiceTargetProblems } from "../../../src/repository/questions/practice-target.ts";
import { drillDefinition } from "../../../src/repository/questions/drill.ts";
import { hingeDefinition } from "../../../src/repository/questions/hinge-reading.ts";
import { hingePayload } from "./hinge-fixtures.ts";
import type { Store } from "../../../src/repository/store/store.ts";
import { tempStore } from "../helpers.ts";
import { PASSAGE, PASSAGE_WORDS, dictoglossPayload } from "./dictogloss-fixtures.ts";

/** A new Mandarin pose carries its words; the fixture passage's by hand, any other split per character. */
const zhPayload = (target: object[], text = PASSAGE) => dictoglossPayload(target, text, "zh", text === PASSAGE ? PASSAGE_WORDS : [...text]);

const compiledProblem = Compile(dictoglossDefinition.problemSchema as never);
const compiledSubmission = Compile(dictoglossDefinition.submissionSchema as never);
const problemSchema = { Check: (value: unknown): boolean => compiledProblem.Check(value) };
const submissionSchema = { Check: (value: unknown): boolean => compiledSubmission.Check(value) };
const answer = { help: "none", claim: null, usage: null, fix: null, chat_id: "old" };

/** 博物馆 (known spelling 博物館), 参观 and 香菜 in Chinese; café in Spanish. */
async function setup(t: { after(fn: () => void): void }) {
  const temp = await tempStore(); t.after(temp.dispose);
  const { store } = temp;
  const item = (ref: string, language: string, form: string, meaning: string) => ({ ref, language, kind: "word" as const, form, form_key: form, meaning });
  await store.saveBatch("old", "b1", [item("bwg", "zh", "博物馆", "museum"), item("cg", "zh", "参观", "to visit"), item("xc", "zh", "香菜", "cilantro"), item("cafe", "es", "café", "coffee")], [
    { ...answer, message_id: "m0", modality: "wrote", task: "free_recall", outcome: "right", used_form: "博物館", quote: "博物館", item_ref: "bwg", occurred_at: "2026-11-02T10:00:00.000Z" },
    ...([["cg", "参观"], ["xc", "香菜"], ["cafe", "café"]] as const).map(([ref, form], i) =>
      ({ ...answer, message_id: `n${i}`, modality: "wrote", task: "free_recall", outcome: "wrong", used_form: form, quote: form, item_ref: ref, occurred_at: "2026-11-02T10:00:00.000Z" })),
  ]);
  const id = (language: string, form: string) => store.itemByKey(language, form)!.id;
  return { store, bwg: id("zh", "博物馆"), cg: id("zh", "参观"), xc: id("zh", "香菜"), cafe: id("es", "café") };
}

/** Speech set up unless `audio` says otherwise. */
const context = (store: Store, language = "zh", audio: DictoglossContext["audio"] = () => []): DictoglossContext =>
  ({ store, language, target: target => practiceTargetProblems(store, language, target), audio });
const input = (payload: object, statement = "Listen twice, then write the passage down from memory.", modelSolution = PASSAGE) =>
  ({ statement, payload: payload as DictoglossPayload, modelSolution });

it("is its own practice problem type, the dictogloss tool labelled Listen and write it down", () => {
  assert.equal(dictoglossDefinition.id, "dictogloss");
  assert.equal(DICTOGLOSS_TYPE_ID, "dictogloss");
  assert.equal(DICTOGLOSS_TOOL, "dictogloss");
  assert.equal(dictoglossDefinition.tool.toolName, "dictogloss");
  assert.equal(dictoglossDefinition.label, "Listen and write it down");
  assert.equal(DICTOGLOSS_LABEL, "Listen and write it down");
  assert.equal(dictoglossDefinition.contractVersion, 1);
  assert.equal(DICTOGLOSS_PRACTICE_ONLY, "Dictogloss is only available in language practice sessions.");
  assert.equal(DICTOGLOSS_MAX, 2000);
});

it("problem schema: target with at least one word and a passage of one voice, its text and its language", () => {
  const payload = dictoglossPayload([{ id: 1 }]);
  assert.ok(problemSchema.Check(payload));
  for (const key of ["target", "passage"]) {
    const value: Record<string, unknown> = { ...payload };
    delete value[key];
    assert.equal(problemSchema.Check(value), false, `${key} is required`);
  }
  assert.equal(problemSchema.Check({ ...payload, target: [] }), false, "at least one judged word");
  assert.equal(problemSchema.Check({ ...payload, passage: { text: PASSAGE } }), false, "the passage's language is required");
  assert.equal(problemSchema.Check({ ...payload, passage: { text: " ", language: "zh" } }), false, "a passage says something");
  assert.equal(problemSchema.Check({ ...payload, passage: { text: PASSAGE, language: "zh", voiceId: "v1" } }), false, "one voice: the app's");
  assert.equal(problemSchema.Check({ ...payload, audio: { text: PASSAGE, language: "zh" } }), false);
});

it("judges any number of words, particles and grammar words included, each in the passage by its key or a known spelling, and an accent variant is another word", async t => {
  const ids = await setup(t);
  const zh = context(ids.store);
  assert.deepEqual(dictoglossProblems(input(zhPayload([{ id: ids.bwg }, { id: ids.cg }, { id: ids.xc }])), zh), []);
  assert.deepEqual(dictoglossProblems(input(zhPayload([{ id: ids.xc }])), zh), [], "one judged word");
  const many = [{ id: ids.bwg }, { id: ids.cg }, { id: ids.xc }, { form: "了", meaning: "completed-action marker" }, { form: "上周", meaning: "last week" },
    { form: "朋友", meaning: "friend" }, { form: "上海", meaning: "Shanghai" }, { form: "一碗", meaning: "one bowl" }, { form: "不要", meaning: "do not want" }];
  assert.deepEqual(dictoglossProblems(input(zhPayload(many)), zh), [], "no limit on how many, and 了 can be judged");
  assert.deepEqual(dictoglossProblems(input(zhPayload([{ form: "博物館" }])), zh), [], "declared by a known spelling, written in the passage by its saved form");
  const old = "我们参观了博物館。";
  assert.deepEqual(dictoglossProblems(input(dictoglossPayload([{ id: ids.bwg }], old, "zh", ["我们", "参观", "了", "博物館", "。"]), "Listen.", old), zh), [], "declared by id, written in the passage by a known spelling");
  const spanish = "Ana pidió un cafe con leche.";
  assert.deepEqual(dictoglossProblems(input(dictoglossPayload([{ id: ids.cafe }], spanish, "es"), "Escucha.", spanish), context(ids.store, "es")),
    ["café is judged but is not in the passage. If it stands there in another form, name that form in appears_as."], "an accent variant is another word");
  const accented = "Ana pidió un café con leche.";
  assert.deepEqual(dictoglossProblems(input(dictoglossPayload([{ id: ids.cafe }], accented, "es"), "Escucha.", accented), context(ids.store, "es")), [], "the word with its accent");
  assert.deepEqual(dictoglossProblems(input(dictoglossPayload([{ form: "mesa", meaning: "table" }], spanish, "es"), "Escucha.", spanish), context(ids.store, "es")),
    ["mesa is judged but is not in the passage. If it stands there in another form, name that form in appears_as."], "a whole word in a script written with spaces");
});

it("refuses a passage over 2,000 characters, a judged word that is not in it, a statement that holds one of its sentences and a modelSolution that does not quote it", async t => {
  const ids = await setup(t);
  const zh = context(ids.store);
  const target = [{ id: ids.bwg }, { id: ids.cg }, { id: ids.xc }];
  const long = PASSAGE + "我们去看了电影。".repeat(Math.ceil((2001 - [...PASSAGE].length) / 8));
  const over = long.slice(0, 2001 - [...PASSAGE].length + PASSAGE.length);
  assert.equal([...over].length, 2001);
  assert.deepEqual(dictoglossProblems(input(zhPayload(target, over), "Listen.", over), zh), ["The passage has 2,001 characters; a dictogloss speaks at most 2,000."]);
  assert.deepEqual(dictoglossProblems(input(zhPayload(target, over.slice(0, 2000)), "Listen.", over.slice(0, 2000)), zh), [], "2,000 is allowed");
  assert.deepEqual(dictoglossProblems(input(zhPayload([...target, { form: "电影", meaning: "film" }])), zh), ["电影 is judged but is not in the passage. If it stands there in another form, name that form in appears_as."]);
  assert.deepEqual(dictoglossProblems(input(zhPayload(target), "Listen, then write: 我们参观了博物馆 and the rest."), zh),
    ['statement must not hold the passage: "我们参观了博物馆。" is in it.']);
  assert.deepEqual(dictoglossProblems(input(zhPayload(target), "Listen.", "上周我和朋友去了上海。我们参观了博物馆。"), zh),
    ["payload.modelSolution must quote the passage exactly; the learner sees it only when the dictogloss concludes."]);
  assert.deepEqual(dictoglossProblems(input(zhPayload([{ form: "电影" }])), zh), ['target entry 1 is a word that isn\'t saved, so it needs a short meaning: {"form": "电影", "meaning": "…"}.'],
    "the shared target checks come first");
});

it("is refused while speech isn't set up, with its own message, and carries the speech part's checks of the passage", async t => {
  const ids = await setup(t);
  const target = [{ id: ids.bwg }];
  const off = context(ids.store, "zh", () => [DICTOGLOSS_UNAVAILABLE]);
  assert.equal(DICTOGLOSS_UNAVAILABLE, "Text-to-speech isn't set up, so dictogloss is unavailable. Use a drill in writing.");
  assert.deepEqual(dictoglossProblems(input(dictoglossPayload([...target, { form: "电影" }]), "我们参观了博物馆"), off), [DICTOGLOSS_UNAVAILABLE], "nothing else matters until speech is set up");
  const seen: unknown[] = [];
  const model = context(ids.store, "zh", passage => { seen.push(passage); return ["passage.text has 31 characters; Flash accepts at most 20."]; });
  assert.deepEqual(dictoglossProblems(input(zhPayload(target)), model), ["passage.text has 31 characters; Flash accepts at most 20."]);
  assert.deepEqual(seen, [{ text: PASSAGE, language: "zh" }]);
});

it("submission schema: the rebuild, \"I don't know\" or the text shown, each with the listens used (0 to 2), or the audio unavailable", () => {
  for (const ok of [{ status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }, { status: "answered", dontKnow: true, listens: 2 }, { status: "text_shown", listens: 1 },
    { status: "text_shown", listens: 0 }, { status: "audio_unavailable" }]) assert.ok(submissionSchema.Check(ok), JSON.stringify(ok));
  for (const bad of [{ status: "answered", rebuild: "x" }, { status: "answered", rebuild: "x", listens: 3 }, { status: "answered", rebuild: "x", listens: 2, notes: "n" },
    { status: "answered", dontKnow: false, listens: 2 }, { status: "text_shown" }, { status: "answered", rebuild: "x", listens: 2, dontKnow: true }, { status: "audio_unavailable", listens: 2 }])
    assert.equal(submissionSchema.Check(bad), false, JSON.stringify(bad));
});

it("takes a rebuild only after the second listen and with some text; \"I don't know\", the text shown and no audio are taken as they come", () => {
  const problems = (submission: DictoglossSubmission) => dictoglossSubmissionProblems(submission);
  assert.deepEqual(problems({ status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }), []);
  assert.deepEqual(problems({ status: "answered", rebuild: "我们参观了博物馆。", listens: 1 }), ["Write your rebuild after the second listen."]);
  assert.deepEqual(problems({ status: "answered", rebuild: "  ", listens: 2 }), ["Write your rebuild."]);
  assert.deepEqual(problems({ status: "answered", dontKnow: true, listens: 2 }), []);
  assert.deepEqual(problems({ status: "answered", dontKnow: true, listens: 1 }), ["Write your rebuild after the second listen."], "\"I don't know\" needs both listens too");
  assert.deepEqual(problems({ status: "text_shown", listens: 1 }), []);
  assert.deepEqual(problems({ status: "audio_unavailable" }), []);
});

it("returns the rebuild and the listens used, or dontKnow, or textShown, or outcome audio_unavailable, never a verdict", () => {
  assert.deepEqual(processDictogloss({ status: "answered", rebuild: "我们参观了博物馆。", listens: 2 }), { rebuild: "我们参观了博物馆。", listens: 2 });
  assert.deepEqual(processDictogloss({ status: "answered", dontKnow: true, listens: 2 }), { dontKnow: true, listens: 2 });
  assert.deepEqual(processDictogloss({ status: "text_shown", listens: 1 }), { textShown: true, listens: 1 });
  assert.deepEqual(processDictogloss({ status: "audio_unavailable" }), { outcome: "audio_unavailable" });
});

it("lets each judged word carry its pronunciation for the card, refuses an empty one, and leaves the drill's and the hinge reading's target as they were", async t => {
  const ids = await setup(t);
  const target = [{ id: ids.bwg, pronunciation: "bówùguǎn" }, { form: "上海", meaning: "Shanghai", pronunciation: "Shànghǎi" }];
  assert.ok(problemSchema.Check(dictoglossPayload(target)), "an entry with a pronunciation");
  assert.equal(problemSchema.Check(dictoglossPayload([{ id: 1, pronunciation: 3 }])), false, "a pronunciation is text");
  const items = dictoglossDefinition.problemSchema.properties.target.items;
  assert.deepEqual([items.properties.pronunciation.description, items.additionalProperties], [TARGET_PRONUNCIATION_DESCRIPTION, false]);
  assert.equal(TARGET_PRONUNCIATION_DESCRIPTION, "How the word is said, in the notation the section on the language names. The card shows it with the word's result.");
  assert.ok(DICTOGLOSS_TARGET_DESCRIPTION.includes(' Add "pronunciation" to each entry.'), "the named form's sentence follows it");
  const zh = context(ids.store);
  assert.deepEqual(dictoglossProblems(input(zhPayload([...target, { form: "参观", pronunciation: " " }])), zh), ["target entry 3: pronunciation is empty. Leave it out, or give it."]);
  assert.deepEqual(dictoglossProblems(input(zhPayload([{ id: ids.bwg, pronunciation: "" }])), zh), ["target entry 1: pronunciation is empty. Leave it out, or give it."], "on an id too");
  assert.deepEqual(dictoglossProblems(input(zhPayload(target)), zh), []);
  const drill = Compile(drillDefinition.problemSchema as never), hinge = Compile(hingeDefinition.problemSchema as never);
  assert.equal("pronunciation" in drillDefinition.problemSchema.properties.target.items.properties, false, "the drill's schema is unchanged");
  const hinged = hingePayload([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }]);
  assert.ok(hinge.Check({ ...hinged }));
  assert.equal(hinge.Check({ ...hinged, target: [{ id: 1, pronunciation: "bówùguǎn" }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }] }), false, "the hinge reading refuses the field");
  assert.ok(drill.Check({ form: "write_cued", target: [{ id: 1 }] }));
  assert.equal(drill.Check({ form: "write_cued", target: [{ id: 1, pronunciation: "bówùguǎn" }] }), false, "the drill refuses the field");
});

it("a judged word's named form must stand in the passage, split parts in one sentence and either order; without one the word must stand there by its keys, with a hint at appears_as", async t => {
  const { store } = await setup(t);
  const de = context(store, "de");
  const pose = (target: object[], text: string) => dictoglossProblems(input(dictoglossPayload(target, text, "de"), "Hör zweimal zu.", text), de);
  const essen = { form: "essen", meaning: "to eat" };
  assert.deepEqual(pose([{ ...essen, appears_as: "esse" }], "Ich esse ihn jetzt."), []);
  assert.deepEqual(pose([essen], "Ich esse ihn jetzt."), ["essen is judged but is not in the passage. If it stands there in another form, name that form in appears_as."]);
  assert.deepEqual(pose([{ ...essen, appears_as: "isst" }], "Ich esse ihn jetzt."), ['essen is judged as "isst", but "isst" is not in the passage. Split parts must stand in one sentence.']);
  assert.deepEqual(pose([essen], "Wir essen ihn jetzt."), [], "the saved form needs no appears_as");
  const einkaufen = { form: "einkaufen", meaning: "to shop", appears_as: "kaufe … ein" };
  assert.deepEqual(pose([einkaufen], "Ich kaufe heute ein."), []);
  assert.deepEqual(pose([einkaufen], "Ich kaufe. Ein Haus."), ['einkaufen is judged as "kaufe … ein", but "kaufe … ein" is not in the passage. Split parts must stand in one sentence.']);
  const es = context(store, "es");
  assert.deepEqual(dictoglossProblems(input(dictoglossPayload([{ form: "levantarse", meaning: "to get up", appears_as: "me … levanto" }], "Siempre levanto-me pronto.", "es"), "Escucha.", "Siempre levanto-me pronto."), es), [], "either order");
});

it("a dictogloss saved before appears_as, in today's shape, still validates, takes its answers and processes them as before", async t => {
  const ids = await setup(t);
  const zh = context(ids.store);
  const target = [{ id: ids.bwg, pronunciation: "bówùguǎn" }, { id: ids.cg }, { form: "上海", meaning: "Shanghai" }];
  const payload = dictoglossPayload(target);
  assert.ok(problemSchema.Check(payload));
  // Posed again today, a Mandarin dictogloss needs its words; the saved one is read as it is.
  assert.deepEqual(dictoglossProblems(input(zhPayload(target)), zh), []);
  const submission: DictoglossSubmission = { status: "answered", rebuild: PASSAGE, listens: 2 };
  assert.deepEqual(dictoglossSubmissionProblems(submission), []);
  assert.deepEqual(processDictogloss(submission), { rebuild: PASSAGE, listens: 2 });
});

// In a script written without spaces, a new dictogloss gives its passage's
// words, and a judged word must stand there as whole words.
const zhPose = (words: string[] | undefined, target: object[], text = "他是中国人。") =>
  input(dictoglossPayload(target, text, "zh", words), "Listen twice.", text);

it("a judged word that stands only inside a longer word is refused; split into its own word it is accepted", async t => {
  const zh = context((await setup(t)).store);
  const china = { form: "中国", meaning: "China" };
  assert.deepEqual(dictoglossProblems(zhPose(["他", "是", "中国人", "。"], [china]), zh),
    ["中国 is judged but is not in the passage. If it stands there in another form, name that form in appears_as."]);
  assert.deepEqual(dictoglossProblems(zhPose(["他", "是", "中国", "人", "。"], [china]), zh), []);
  assert.deepEqual(dictoglossProblems(zhPose(["他", "是", "中国人", "。"], [{ ...china, appears_as: "中国人" }]), zh), [], "the longer word named as the form it stands in");
  assert.deepEqual(dictoglossProblems(zhPose(["他", "是", "中国人", "。"], [{ ...china, appears_as: "中国" }]), zh),
    ['中国 is judged as "中国", but "中国" is not in the passage. Split parts must stand in one sentence.'], "a named form is matched by whole words too");
});

it("a new Mandarin dictogloss without passage.words, or with words that do not give its text, is refused", async t => {
  const zh = context((await setup(t)).store);
  const china = { form: "中国", meaning: "China" };
  assert.deepEqual(dictoglossProblems(zhPose(undefined, [china]), zh),
    ["Chinese is written without spaces, so give passage.words: the passage split into its words and punctuation marks, in order."]);
  assert.deepEqual(dictoglossProblems(zhPose(["他", "是", "中国人"], [china]), zh), ["passage.words must give the passage's text in order, with nothing left out or added."]);
  assert.deepEqual(dictoglossProblems(zhPose(["他", "是", "中国", "人", "人", "。"], [china]), zh), ["passage.words must give the passage's text in order, with nothing left out or added."]);
  assert.deepEqual(dictoglossProblems(zhPose(undefined, [{ form: "中国" }]), zh), ['target entry 1 is a word that isn\'t saved, so it needs a short meaning: {"form": "中国", "meaning": "…"}.'],
    "the shared target checks still come first");
});

it("a German dictogloss may carry passage.words, and the list is ignored", async t => {
  const de = context((await setup(t)).store, "de");
  const text = "Ich esse jetzt.";
  const pose = (words: string[]) => dictoglossProblems(input(dictoglossPayload([{ form: "essen", meaning: "to eat", appears_as: "esse" }], text, "de", words), "Hör zu.", text), de);
  assert.deepEqual(pose(["Ich", "esse", "jetzt", "."]), []);
  assert.deepEqual(pose(["nothing", "like", "it"]), [], "not even checked");
  assert.ok(problemSchema.Check(dictoglossPayload([{ id: 1 }], text, "de", ["Ich", "esse", "jetzt", "."])), "the schema takes it");
});

it("a paired phrase in a Mandarin passage with words holds when its parts stand in order", async t => {
  const zh = context((await setup(t)).store);
  const text = "他一到家就睡。", words = ["他", "一", "到", "家", "就", "睡", "。"];
  assert.deepEqual(dictoglossProblems(input(dictoglossPayload([{ form: "一…就", meaning: "as soon as" }], text, "zh", words), "Listen.", text), zh), []);
});

it("the schema takes passage.words as an optional list of words, and an old pose without it", () => {
  assert.ok(problemSchema.Check(dictoglossPayload([{ id: 1 }])), "an old pose");
  assert.ok(problemSchema.Check(dictoglossPayload([{ id: 1 }], PASSAGE, "zh", PASSAGE_WORDS)));
  assert.equal(problemSchema.Check(dictoglossPayload([{ id: 1 }], PASSAGE, "zh", ["上周", " "])), false, "a blank word");
  assert.equal(problemSchema.Check({ target: [{ id: 1 }], passage: { text: PASSAGE, language: "zh", words: "上周 我" } }), false, "a list");
  assert.equal(dictoglossDefinition.problemSchema.properties.passage.properties.words.description,
    "For a language written without spaces (zh, ja): the passage split into its words and punctuation marks, in order, as in a hinge text. Leave it out for a language written with spaces.");
});
