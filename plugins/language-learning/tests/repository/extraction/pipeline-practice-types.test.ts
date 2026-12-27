// Story, hinge and practice-type code rows.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { FAKE_MISS_QUOTE, fakeConclude, fakePose, fakeSubmit, withFakeType } from "../questions/fake-practice-type.ts";
import { ratingOf } from "../../../src/repository/ladder/rating.ts";
import { storyConclude, storyPayload, storyPose, storySubmit } from "../questions/story-fixtures.ts";
import { hingeConclude, hingePayload, hingePose, hingeSubmit } from "../questions/hinge-fixtures.ts";
import { processHinge, type HingePayload } from "../../../src/repository/questions/hinge-reading.ts";
import { formKey } from "../../../src/repository/words/normalize.ts";
import { PRACTICE, harness, resolveSame, user, teacher, freeRecall } from "./pipeline-harness.ts";

it("saves an observation a practice type's code asks for, with its fixed quote, form and type, rated Again, only where the extractor recorded nothing on that word from that message, and saves a word it brings with its meaning", async t => {
  withFakeType(t);
  let ids: number[] = [];
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      { id: ids[1], basis: "tested", observations: [{ message_id: "s1", modality: "read", task: "options", help: "none", outcome: "right", used_form: "The menu", quote: "The menu" }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const item = (ref: string, form: string, meaning: string) => ({ ref, language: "zh", kind: "word" as const, form, form_key: form, meaning });
  ids = (await h.store.saveBatch("old", "x1", [item("a", "博物馆", "museum"), item("b", "菜单", "menu")], [
    { ...freeRecall("x1", "博物馆"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
    { ...freeRecall("x2", "菜单"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "b" } as never,
  ])).itemIds;
  h.record.kind = "language-learning:zh-practice" as never;
  h.record.messages = [
    ...fakePose(1, { target: [{ id: ids[0]! }, { id: ids[1]! }], questions: ["Where?", "What?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "The menu", missed: [{ id: ids[0]! }, { form: "菜单" }, { form: "参观", meaning: "to visit" }, { form: "香菜" }] }),
    ...fakeConclude(1),
    teacher("t1", "Done."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const fromS1 = (itemId: number) => h.store.allObservations(itemId).filter(o => o.message_id === "s1");
  const [museum] = fromS1(ids[0]!);
  assert.deepEqual([museum!.quote, museum!.outcome, museum!.help, museum!.claim, museum!.question_form, museum!.question_type, museum!.modality, museum!.task],
    [FAKE_MISS_QUOTE, "wrong", "none", null, "read_pick", "lesson", "read", "options"]);
  assert.equal(ratingOf(museum!), 1, "rated Again");
  assert.deepEqual(fromS1(ids[1]!).map(o => [o.quote, o.outcome]), [["The menu", "right"]], "the extractor's observation on that word from that message stands; none is added");
  const visit = h.store.itemByKey("zh", "参观")!;
  assert.deepEqual([visit.form, visit.meaning, visit.kind], ["参观", "to visit", "word"], "a word that is not saved is created with its meaning");
  assert.deepEqual(fromS1(visit.id).map(o => [o.quote, o.outcome]), [[FAKE_MISS_QUOTE, "wrong"]]);
  assert.equal(h.store.itemByKey("zh", "香菜"), undefined, "a form with no meaning that is not saved saves nothing");
});

it("saves a story turn's answer with its form and the type story_relay: unaided when right, hinted after a start whatever the extractor says, its usage note kept, another saved word in the sentence as unprompted use, and \"I don't know\" as the word's dont_know claim", async t => {
  const marker = '(pressed "I don\'t know")';
  const right = (message_id: string, used_form: string, quote: string, task = "free_recall", usage?: string) =>
    ({ message_id, modality: "wrote", task, help: "none", outcome: "right", used_form, quote, ...(usage ? { usage } : {}) });
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "逛", meaning: "to stroll", basis: "tested", observations: [right("s1", "逛", "下午他去逛了公园"), right("s4", "逛", "他逛了超市", "free_recall", "does not follow the story")] },
      { kind: "word", form: "推荐", meaning: "to recommend", basis: "tested", observations: [right("s2", "推荐", "朋友给他推荐了一家饭馆", "cued_recall")] },
      // 面条 is saved and used rightly in the sentence, but the turn did not declare it.
      { kind: "word", form: "面条", meaning: "noodles", basis: "tested", observations: [right("s1", "面条", "吃了面条")] },
      { kind: "word", form: "当地", meaning: "local", basis: "self_report", observations: [{ message_id: "s3", claim: "dont_know", quote: marker }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const saved = (form: string) => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  const { itemIds: [guang, tuijian, , dangdi] } = await h.store.saveBatch("old", "x1", ["逛", "推荐", "面条", "当地"].map(saved),
    ["逛", "推荐", "面条", "当地"].map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...storyPose(1, storyPayload([{ id: guang }], "own_sentence", "逛")), storySubmit("s1", 1, { status: "answered", text: "下午他去逛了公园，吃了面条。", startShown: false }), ...storyConclude(1),
    ...storyPose(2, storyPayload([{ id: tuijian }], "write_cued", "to recommend")), storySubmit("s2", 2, { status: "answered", text: "朋友给他推荐了一家饭馆。", startShown: true }), ...storyConclude(2),
    ...storyPose(3, storyPayload([{ id: dangdi }], "write_cued", "local")), storySubmit("s3", 3, { status: "answered", dontKnow: true, startShown: false }), ...storyConclude(3, "movedOn"),
    ...storyPose(4, storyPayload([{ id: guang }], "own_sentence", "逛")), storySubmit("s4", 4, { status: "answered", text: "他逛了超市。", startShown: false }), ...storyConclude(4),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const at = (item: number, message: string) => h.store.allObservations(item).find(o => o.message_id === message)!;
  const pick = (o: ReturnType<typeof at>) => [o.modality, o.task, o.question_form, o.question_type, o.help, o.outcome];
  assert.deepEqual(pick(at(guang!, "s1")), ["wrote", "free_recall", "own_sentence", "story_relay", "none", "right"], "unaided right");
  assert.deepEqual(pick(at(tuijian!, "s2")), ["wrote", "cued_recall", "write_cued", "story_relay", "hinted", "right"], "write_cued, hinted after a start");
  const noodles = h.store.allObservations(h.store.itemByKey("es", "面条")!.id).find(o => o.message_id === "s1")!;
  assert.deepEqual([noodles.task, noodles.question_form, noodles.question_type, noodles.outcome], ["unprompted", null, null, "right"], "unprompted use, never a pass");
  const claim = at(dangdi!, "s3");
  assert.deepEqual([claim.claim, claim.question_type], ["dont_know", null], "the word's dont_know claim, no type");
  assert.equal(at(guang!, "s4").usage, "does not follow the story", "right, with the note in usage");
  assert.equal(at(guang!, "s4").outcome, "right");
});

it("saves each hinge answer on its question's word at read_pick with the type hinge_reading: unaided when the word was not looked up, hinted when it was whatever the extractor says, \"I don't know\" as the word's dont_know claim, and a chat line between questions never an unaided pass on an open word and helped on an answered one", async t => {
  const marker = '(pressed "I don\'t know")';
  const pick = (message_id: string, quote: string, outcome = "right") => ({ message_id, modality: "read", task: "options", help: "none", outcome, used_form: quote, quote });
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "博物馆", meaning: "museum", basis: "tested", observations: [pick("q1", "A museum"), freeRecall("u1", "博物馆", "博物馆 is a museum")] },
      { kind: "word", form: "菜单", meaning: "menu", basis: "tested", observations: [freeRecall("u1", "菜单", "菜单 means menu"), pick("q2", "The bill", "wrong")] },
      { kind: "word", form: "羊肉面", meaning: "lamb noodles", basis: "tested", observations: [pick("q4", "Two bowls of lamb noodles")] },
      { kind: "word", form: "香菜", meaning: "cilantro", basis: "self_report", observations: [{ message_id: "q5", claim: "dont_know", quote: marker }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const forms = ["博物馆", "菜单", "卖完", "羊肉面", "香菜"];
  const saved = (form: string) => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  await h.store.saveBatch("old", "x1", forms.map(saved), forms.map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
  const [museum, menu, , lamb, cilantro] = forms.map(form => h.store.itemByKey("es", form)!.id);
  const result = (question: number, extra: object) => ({ question, word: forms[question - 1], ...extra });
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...hingePose(1, hingePayload(forms.map(form => ({ form })))),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A museum", tapped: [] }, result(1, { correct: true, lookedUp: false })),
    user("u1", "菜单 means menu, right? And 博物馆 is a museum."),
    hingeSubmit("q2", 1, { status: "answered", question: 2, choice: "The bill", tapped: [] }, result(2, { correct: false, lookedUp: false })),
    hingeSubmit("q4", 1, { status: "answered", question: 4, choice: "Two bowls of lamb noodles", tapped: ["羊肉面"] }, result(4, { correct: true, lookedUp: true })),
    hingeSubmit("q5", 1, { status: "answered", question: 5, dontKnow: true, tapped: ["羊肉面"] }, result(5, { dontKnow: true, lookedUp: false })),
    ...hingeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const at = (item: number, message: string) => h.store.allObservations(item).find(o => o.message_id === message)!;
  const row = (o: ReturnType<typeof at>) => [o.modality, o.task, o.question_form, o.question_type, o.help, o.outcome];
  assert.deepEqual(row(at(museum!, "q1")), ["read", "options", "read_pick", "hinge_reading", "none", "right"], "unaided right");
  assert.deepEqual(row(at(menu!, "q2")), ["read", "options", "read_pick", "hinge_reading", "none", "wrong"], "an unaided miss");
  assert.deepEqual(row(at(lamb!, "q4")), ["read", "options", "read_pick", "hinge_reading", "hinted", "right"], "looked up, so hinted");
  assert.deepEqual([at(cilantro!, "q5").claim, at(cilantro!, "q5").question_type], ["dont_know", null]);
  assert.equal(at(menu!, "u1").help, "hinted", "before question 2's first answer, never an unaided pass on 菜单");
  assert.equal(at(museum!, "u1").help, "hinted", "after question 1's first answer, helped on 博物馆");
});

it("saves a tap on a supporting word of a hinge reading as an asked_meaning claim on that word with its fixed quote, saving a word that isn't saved with the tutor's meaning, once per tap, and none on a word a question is about; no question changes", async t => {
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "博物馆", meaning: "museum", basis: "tested", observations: [{ message_id: "q1", modality: "read", task: "options", help: "none", outcome: "right", used_form: "A museum", quote: "A museum" }] },
      { kind: "word", form: "菜单", meaning: "menu", basis: "tested", observations: [{ message_id: "q2", modality: "read", task: "options", help: "none", outcome: "right", used_form: "The menu", quote: "The menu" }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const forms = ["博物馆", "菜单", "卖完", "羊肉面", "香菜", "朋友"];
  const saved = (form: string) => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  await h.store.saveBatch("old", "x1", forms.map(saved), forms.map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
  const id = (form: string) => h.store.itemByKey("es", form)!.id;
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...hingePose(1, hingePayload(forms.slice(0, 5).map(form => ({ id: id(form) })))),
    // 参观 is not saved; 朋友 is; 羊肉面 is question 4's word; 博物馆 is question 1's own word.
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A museum", tapped: ["参观", "朋友", "羊肉面", "博物馆", "not in the text"] }, { question: 1, word: "博物馆", correct: true, lookedUp: true }),
    hingeSubmit("q2", 1, { status: "answered", question: 2, choice: "The menu", tapped: ["参观", "朋友", "羊肉面", "博物馆"] }, { question: 2, word: "菜单", correct: true, lookedUp: false }),
    ...hingeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const visit = h.store.itemByKey("es", "参观")!;
  assert.deepEqual([visit.form, visit.meaning, visit.kind], ["参观", "to visit; tour", "word"], "saved with the tutor's meaning");
  const claims = (itemId: number) => h.store.allObservations(itemId).filter(o => o.claim !== null).map(o => [o.message_id, o.claim, o.quote, o.question_form, o.question_type]);
  assert.deepEqual(claims(visit.id), [["q1", "asked_meaning", "(tapped the word for its meaning)", null, null]], "one claim for the tap, not one per answer that carries it");
  assert.deepEqual(claims(id("朋友")), [["q1", "asked_meaning", "(tapped the word for its meaning)", null, null]], "a saved supporting word");
  assert.deepEqual(claims(id("羊肉面")), [], "no claim on a word a question is about");
  assert.deepEqual(claims(id("博物馆")), [], "nor on the question's own word");
  const museum = h.store.allObservations(id("博物馆")).find(o => o.message_id === "q1")!;
  assert.deepEqual([museum.help, museum.outcome], ["hinted", "right"], "looking up its own word makes question 1 helped");
  const menu = h.store.allObservations(id("菜单")).find(o => o.message_id === "q2")!;
  assert.deepEqual([menu.help, menu.outcome], ["none", "right"], "a tap on another word costs question 2 nothing");
});

it("a tap on Straße of the question's word die Straße, sent as the whole word, saves no new word Straße and no asked_meaning claim, and question 1's row is right with help; so for Bahnhof of a later question's der Bahnhof; a supporting word and a word of one token are as before", async t => {
  const pick = (message_id: string, quote: string) => ({ message_id, modality: "read", task: "options", help: "none", outcome: "right", used_form: quote, quote });
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "die Straße", meaning: "the street", basis: "tested", observations: [pick("q1", "Along the street")] },
      { kind: "word", form: "Hund", meaning: "dog", basis: "tested", observations: [pick("q2", "A dog")] },
      { kind: "word", form: "der Bahnhof", meaning: "the station", basis: "tested", observations: [pick("q3", "The station")] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["de"] });
  t.after(h.dispose);
  const forms = ["die Straße", "Hund", "der Bahnhof"];
  await h.store.saveBatch("old", "x1", forms.map(form => ({ ref: form, language: "de", kind: "word" as const, form, form_key: formKey(form, "de"), meaning: form })),
    forms.map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
  const id = (form: string) => h.store.itemByKey("de", formKey(form, "de"))!.id;
  const token = (w: string) => ({ w, ...(/\p{L}/u.test(w) ? { meaning: w === "Katze" ? "cat" : w } : {}) });
  const ask = (sentence: number, label: string) => ({ sentence, question: "?", options: [{ label }, { label: "Something else" }], correctAnswer: label });
  const payload = { target: forms.map(form => ({ id: id(form) })), language: "de",
    text: ["Anna geht die Straße entlang .", "Sie sieht einen Hund und eine Katze .", "Der Bahnhof ist groß ."].map(line => line.split(" ").map(token)),
    questions: [ask(1, "Along the street"), ask(2, "A dog"), ask(3, "The station")] } as HingePayload;
  const submit = (id: string, question: number, choice: string, tapped: string[]) => {
    const submission = { status: "answered" as const, question, choice, tapped };
    return hingeSubmit(id, 1, submission, processHinge(payload, submission, { store: h.store, language: "de" }));
  };
  h.record.kind = "language-learning:de-practice" as never;
  h.record.messages = [
    ...hingePose(1, payload),
    // The card sends die Straße for a tap on Straße and Der Bahnhof, as the text writes it, for a tap on Bahnhof; Katze is a supporting word.
    submit("q1", 1, "Along the street", ["die Straße", "Katze", "Der Bahnhof"]),
    submit("q2", 2, "A dog", ["die Straße", "Katze", "Der Bahnhof", "Hund"]),
    submit("q3", 3, "The station", ["die Straße", "Katze", "Der Bahnhof", "Hund"]),
    ...hingeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.store.itemByKey("de", formKey("Straße", "de")), undefined, "die Straße / Straße: no new word Straße");
  assert.equal(h.store.itemByKey("de", formKey("Bahnhof", "de")), undefined, "no new word Bahnhof");
  const claims = (itemId: number) => h.store.allObservations(itemId).filter(o => o.claim !== null).map(o => [o.message_id, o.claim]);
  for (const form of forms) assert.deepEqual(claims(id(form)), [], `no asked_meaning claim on ${form}`);
  const row = (form: string, message: string) => { const o = h.store.allObservations(id(form)).find(o => o.message_id === message)!; return [o.question_type, o.help, o.outcome]; };
  assert.deepEqual(row("die Straße", "q1"), ["hinge_reading", "hinted", "right"], "die Straße / Straße: right with help");
  assert.deepEqual(row("Hund", "q2"), ["hinge_reading", "hinted", "right"], "a word of one token, unchanged");
  assert.deepEqual(row("der Bahnhof", "q3"), ["hinge_reading", "hinted", "right"], "a part of a later question's word, tapped before it opened");
  const cat = h.store.itemByKey("de", formKey("Katze", "de"))!;
  assert.deepEqual(claims(cat.id), [["q1", "asked_meaning"]], "a supporting word is saved with its claim, as before");
});

it("a hinge tap on a question's word where its named form stands saves no new word and no asked_meaning claim and makes the row helped: in Arabic بِالكِتَابِ for the saved كتاب, in German \"Haus\" for das Haus; a supporting word and a word of one token are as before", async t => {
  const run = async (language: string, forms: string[], namedAs: string, lines: string[], tapped: string[]) => {
    const pick = (message_id: string, quote: string) => ({ message_id, modality: "read", task: "options", help: "none", outcome: "right", used_form: quote, quote });
    const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
      if (def === "extract-v1") return { items: forms.map((form, i) => ({ kind: "word", form, meaning: form, basis: "tested", observations: [pick(`q${i + 1}`, "A")] })) };
      return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
    }, { languages: [language] });
    t.after(h.dispose);
    await h.store.saveBatch("old", "x1", forms.map(form => ({ ref: form, language, kind: "word" as const, form, form_key: formKey(form, language), meaning: form })),
      forms.map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
    const id = (form: string) => h.store.itemByKey(language, formKey(form, language))!.id;
    const ask = (sentence: number) => ({ sentence, question: "?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A" });
    const payload = { target: forms.map((form, i) => ({ id: id(form), ...(i === 0 ? { appears_as: namedAs } : {}) })), language,
      text: lines.map(line => line.split(" ").map(w => ({ w, ...(/\p{L}/u.test(w) ? { meaning: `${w} (tutor)` } : {}) }))), questions: [ask(1), ask(2), ask(3)] } as HingePayload;
    const submit = (message: string, question: number) => {
      const submission = { status: "answered" as const, question, choice: "A", tapped };
      return hingeSubmit(message, 1, submission, processHinge(payload, submission, { store: h.store, language }));
    };
    h.record.kind = `language-learning:${language}-practice` as never;
    h.record.messages = [...hingePose(1, payload), submit("q1", 1), submit("q2", 2), submit("q3", 3), ...hingeConclude(1)] as unknown as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    const claims = (itemId: number) => h.store.allObservations(itemId).filter(o => o.claim !== null).map(o => [o.message_id, o.claim]);
    const row = (form: string, message: string) => { const o = h.store.allObservations(id(form)).find(o => o.message_id === message)!; return [o.question_type, o.help, o.outcome]; };
    return { h, id, claims, row };
  };
  const ar = await run("ar", ["كتاب", "جديد", "ساخنة"], "بِالكِتَابِ", ["أنا أكتب بِالكِتَابِ .", "هذا قلم جديد .", "القهوة ساخنة ."], ["بِالكِتَابِ", "قلم", "جديد"]);
  assert.equal(ar.h.store.itemByKey("ar", formKey("بِالكِتَابِ", "ar")), undefined, "بِالكِتَابِ: no new word");
  assert.deepEqual(ar.claims(ar.id("كتاب")), [], "no asked_meaning claim on كتاب");
  assert.deepEqual(ar.row("كتاب", "q1"), ["hinge_reading", "hinted", "right"], "بِالكِتَابِ for كتاب: right with help");
  assert.deepEqual(ar.row("جديد", "q2"), ["hinge_reading", "hinted", "right"], "a word of one token, unchanged");
  assert.deepEqual(ar.claims(ar.h.store.itemByKey("ar", formKey("قلم", "ar"))!.id), [["q1", "asked_meaning"]], "a supporting word, as before");
  const de = await run("de", ["das Haus", "Hund", "groß"], "Haus", ["Ich wohne in einem Haus .", "Sie sieht einen Hund und eine Katze .", "Es ist groß ."], ["Haus", "Katze", "Hund"]);
  assert.equal(de.h.store.itemByKey("de", formKey("Haus", "de")), undefined, "\"Haus\" for das Haus: no new word");
  assert.deepEqual(de.claims(de.id("das Haus")), [], "no asked_meaning claim on das Haus");
  assert.deepEqual(de.row("das Haus", "q1"), ["hinge_reading", "hinted", "right"], "\"Haus\" for das Haus: right with help");
  assert.deepEqual(de.row("Hund", "q2"), ["hinge_reading", "hinted", "right"], "a word of one token, unchanged");
  assert.deepEqual(de.claims(de.h.store.itemByKey("de", formKey("Katze", "de"))!.id), [["q1", "asked_meaning"]], "a supporting word, as before");
});

it("saves a story turn as helped when the backend saw \"Give me a start\", though a reload lost the flag from the submission", async t => {
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [{ kind: "word", form: "推荐", meaning: "to recommend", basis: "tested",
      observations: [{ message_id: "s1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "推荐", quote: "朋友给他推荐了一家饭馆" }] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [tuijian] } = await h.store.saveBatch("old", "x1", [{ ref: "t", language: "es", kind: "word", form: "推荐", form_key: "推荐", meaning: "to recommend" }],
    [{ ...freeRecall("x1", "推荐"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "t" }] as never);
  const submitted = storySubmit("s1", 1, { status: "answered", text: "朋友给他推荐了一家饭馆。", startShown: false });
  // The backend's processing of the submission says the start was shown.
  const details = { ...submitted.details, processing: { result: { form: "write_cued", modality: "wrote", task: "cued_recall", startShown: true } } };
  h.record.kind = PRACTICE as never;
  h.record.messages = [...storyPose(1, storyPayload([{ id: tuijian! }], "write_cued", "to recommend")), { ...submitted, details, content: JSON.stringify(details) }, ...storyConclude(1)] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const o = h.store.allObservations(tuijian!).find(x => x.message_id === "s1")!;
  assert.deepEqual([o.help, o.outcome], ["hinted", "right"]);
});

it("saves each hinge answer's right or wrong and help from the code's check at Submit, whatever the extractor says, and writes the row when the extractor gives none, so the card and the Words page agree; after a processing error no score is saved, as the card says Not checked", async t => {
  const marker = '(pressed "I don\'t know")';
  const pick = (message_id: string, quote: string, outcome = "right", help = "none") => ({ message_id, modality: "read", task: "options", help, outcome, used_form: quote, quote });
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [
      // The extractor says right; the pick is not the committed answer.
      { kind: "word", form: "菜单", meaning: "menu", basis: "tested", observations: [pick("q2", "The bill")] },
      // Looked up, but the extractor says no help.
      { kind: "word", form: "羊肉面", meaning: "lamb noodles", basis: "tested", observations: [pick("q4", "Two bowls of lamb noodles")] },
      // Not looked up, but the extractor says primed (the tutor named the word).
      { kind: "word", form: "博物馆", meaning: "museum", basis: "tested", observations: [pick("q1", "A museum", "right", "primed")] },
      // A processing error: nothing checked this pick, so the extractor's score is dropped.
      { kind: "word", form: "博物馆", meaning: "museum", basis: "tested", observations: [pick("q6", "A shop", "wrong")] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const forms = ["博物馆", "菜单", "卖完", "羊肉面", "香菜"];
  const saved = (form: string) => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  await h.store.saveBatch("old", "x1", forms.map(saved), forms.map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
  const [museum, menu, soldOut, lamb, cilantro] = forms.map(form => h.store.itemByKey("es", form)!.id);
  const result = (question: number, extra: object) => ({ question, word: forms[question - 1], ...extra });
  const errored = { ...hingeSubmit("q6", 2, { status: "answered", question: 1, choice: "A shop", tapped: [] }) };
  (errored.details as Record<string, unknown>).processing = { error: { message: "failed" } };
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...hingePose(1, hingePayload(forms.map(form => ({ form })))),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A museum", tapped: [] }, result(1, { correct: true, lookedUp: false })),
    hingeSubmit("q2", 1, { status: "answered", question: 2, choice: "The bill", tapped: [] }, result(2, { correct: false, lookedUp: false })),
    hingeSubmit("q3", 1, { status: "answered", question: 3, choice: "They were sold out", tapped: [] }, result(3, { correct: true, lookedUp: false })),
    hingeSubmit("q4", 1, { status: "answered", question: 4, choice: "Two bowls of lamb noodles", tapped: ["羊肉面"] }, result(4, { correct: true, lookedUp: true })),
    hingeSubmit("q5", 1, { status: "answered", question: 5, dontKnow: true, tapped: [] }, result(5, { dontKnow: true, lookedUp: false })),
    ...hingeConclude(1),
    ...hingePose(2, hingePayload(forms.map(form => ({ form })))), errored, ...hingeConclude(2),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const at = (item: number, message: string) => h.store.allObservations(item).find(o => o.message_id === message);
  const row = (o: ReturnType<typeof at>) => (o ? [o.modality, o.task, o.question_form, o.question_type, o.help, o.outcome, o.claim] : null);
  assert.deepEqual(row(at(menu!, "q2")), ["read", "options", "read_pick", "hinge_reading", "none", "wrong", null], "the code's wrong wins");
  assert.deepEqual(row(at(lamb!, "q4")), ["read", "options", "read_pick", "hinge_reading", "hinted", "right", null], "looked up, so helped");
  assert.deepEqual(row(at(museum!, "q1")), ["read", "options", "read_pick", "hinge_reading", "none", "right", null], "not looked up: no help, whatever the extractor says");
  const written = at(soldOut!, "q3")!;
  assert.deepEqual([...row(written)!, written.quote, written.used_form], ["read", "options", "read_pick", "hinge_reading", "none", "right", null, "They were sold out", "They were sold out"], "the code writes the row");
  const dontKnow = at(cilantro!, "q5")!;
  assert.deepEqual([dontKnow.claim, dontKnow.question_type, dontKnow.outcome, dontKnow.quote], ["dont_know", null, null, marker], "the code writes the dont_know claim");
  assert.equal(row(at(museum!, "q6")), null, "no saved check, so no score");
});

it("turns the extractor's row on a hinge answer into the code's answer: a claim on a pick is saved as the pick's answer, and an answer on \"I don't know\" as the dont_know claim", async t => {
  const h = await harness([], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "博物馆", meaning: "museum", basis: "self_report", observations: [{ message_id: "q1", claim: "knows", quote: "A museum" }] },
      { kind: "word", form: "菜单", meaning: "menu", basis: "tested", observations: [{ message_id: "q2", modality: "read", task: "options", help: "none", outcome: "wrong", used_form: "know", quote: '(pressed "I don\'t know")', fix: "菜单" }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const forms = ["博物馆", "菜单", "卖完", "羊肉面", "香菜"];
  const saved = (form: string) => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  await h.store.saveBatch("old", "x1", forms.map(saved), forms.map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
  const [museum, menu] = forms.map(form => h.store.itemByKey("es", form)!.id);
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...hingePose(1, hingePayload(forms.map(form => ({ form })))),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A museum", tapped: [] }, { question: 1, word: "博物馆", correct: true, lookedUp: false }),
    hingeSubmit("q2", 1, { status: "answered", question: 2, dontKnow: true, tapped: [] }, { question: 2, word: "菜单", dontKnow: true, lookedUp: false }),
    ...hingeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const at = (item: number, message: string) => h.store.allObservations(item).find(o => o.message_id === message)!;
  const museumRow = at(museum!, "q1");
  assert.deepEqual([museumRow.claim, museumRow.modality, museumRow.task, museumRow.question_type, museumRow.help, museumRow.outcome, museumRow.used_form], [null, "read", "options", "hinge_reading", "none", "right", "A museum"]);
  const menuRow = at(menu!, "q2");
  assert.deepEqual([menuRow.claim, menuRow.modality, menuRow.task, menuRow.question_type, menuRow.help, menuRow.outcome, menuRow.fix], ["dont_know", null, null, null, null, null, null]);
});

it("a hinge tap on a Mandarin word with one fit is saved on it as before", async t => {
  const h = await harness([], (def, given) => (def === "extract-v1" ? { items: [] } : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }));
  t.after(h.dispose);
  const forms = ["博物馆", "菜单", "卖完", "羊肉面", "香菜", "碗"];
  const saved = (form: string) => ({ ref: form, language: "zh", kind: "word" as const, form, form_key: form, meaning: form });
  await h.store.saveBatch("old", "x1", forms.map(saved), forms.map((form, i) => ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form }) as never));
  const id = (form: string) => h.store.itemsIn("zh").find(i => i.form === form)!.id;
  h.record.kind = "language-learning:zh-practice" as never;
  h.record.messages = [
    ...hingePose(1, hingePayload(forms.slice(0, 5).map(form => ({ id: id(form) })))),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A museum", tapped: ["碗"] }, { question: 1, word: "博物馆", correct: true, lookedUp: false }),
    ...hingeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(id("碗")).filter(o => o.claim !== null).map(o => [o.message_id, o.claim]), [["q1", "asked_meaning"]]);
});

it("after the settle save, a tap on a hinge token marked new writes its claim on the newest fit, once per card", async t => {
  const h = await harness([], (def, given) => (def === "extract-v1" ? { items: [] } : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }), { languages: ["ar"] });
  t.after(h.dispose);
  const item = (ref: string, meaning: string, form = "ذهب") => ({ ref, language: "ar", kind: "word" as const, form, form_key: form, meaning });
  // ذهب "went" saved earlier, then ذهب "gold" saved by the settle save of the turn that posed the text.
  await h.store.saveBatch("old", "x1", [item("went", "went"), item("ring", "ring", "خاتم"), item("bought", "bought", "اشترى")], []);
  await h.store.saveBroughtWords("ar", [{ form: "ذهب", meaning: "gold", new: true }], "c1");
  const ids = (form: string) => h.store.itemsIn("ar").filter(i => i.form === form).map(i => i.id);
  const [went, gold] = ids("ذهب");
  const text = [[{ w: "اشترى", meaning: "bought" }, { w: "خاتم", meaning: "ring" }, { w: "ذهب", meaning: "gold", new: true }, { w: "." }]];
  const question = (q: string) => ({ sentence: 1, question: q, options: [{ label: "A" }, { label: "B" }], correctAnswer: "A" });
  h.record.kind = "language-learning:ar-practice" as never;
  h.record.messages = [
    ...hingePose(1, { target: [{ id: ids("خاتم")[0] }, { id: ids("اشترى")[0] }], language: "ar", text, questions: [question("What?"), question("Who?")] }),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A", tapped: ["ذهب"] }, { question: 1, word: "خاتم", correct: true, lookedUp: false }),
    hingeSubmit("q2", 1, { status: "answered", question: 2, choice: "A", tapped: ["ذهب"] }, { question: 2, word: "اشترى", correct: true, lookedUp: false }),
    ...hingeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver(["ha1", "hr1", "q1"]);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const claims = (itemId: number) => h.store.allObservations(itemId).filter(o => o.chat_id === "chat1" && o.claim !== null).map(o => [o.message_id, o.claim]);
  assert.deepEqual(claims(gold!), [["q1", "asked_meaning"]], "one claim, on the newest fit");
  assert.deepEqual(claims(went!), []);
  assert.deepEqual(ids("ذهب"), [went, gold], "one word ذهب gold");
});

for (const answer of ["the other word with its letters", "a new word"] as const) {
  it(`counts a score that quotes only the picked option for the hinge question's word alone, with the resolver answering ${answer}; claims and what the learner's thinking holds stay`, async t => {
    let bench = 0;
    const pick = (quote: string) => ({ message_id: "q1", modality: "read", task: "options", help: "none", outcome: "right", used_form: quote, quote });
    let ids: number[] = [];
    const h = await harness([], (def, given) => {
      if (def === "resolve-v1") return { decisions: given.items.map((i: { index: number; form: string; candidates: { id: number }[] }) =>
        ({ index: i.index, match: i.form !== "banco" ? i.candidates[0]!.id : answer === "a new word" ? "new" : bench })) };
      if (def !== "extract-v1") return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
      const word = (form: string, meaning: string) => ({ kind: "word", form, meaning, basis: "tested" });
      return { items: [
        // Named by its spelling, not its id, and read as the other "banco".
        { kind: "word", form: "banco", meaning: "bench", basis: "tested", observations: [pick("banco")] },
        { ...word("madera", "wood"), observations: [pick("madera")] },
        { kind: "word", form: "parque", meaning: "park", basis: "tested", observations: [pick("parque")] },
        { ...word("mesa", "table"), basis: "self_report", observations: [{ message_id: "q1", claim: "dont_know", quote: "mesa" }] },
        { ...word("silla", "chair"), observations: [pick("silla")] },
        { ...word("puerta", "door"), observations: [pick("puerta")] },
      ] };
    });
    t.after(h.dispose);
    const words = ["bank", "bench", "wood", "table", "chair", "door"].map((meaning, i) => ({ ref: String(i), language: "es", kind: "word" as const,
      form: ["banco", "banco", "madera", "mesa", "silla", "puerta"][i]!, form_key: ["banco", "banco", "madera", "mesa", "silla", "puerta"][i]!, meaning }));
    ids = (await h.store.saveBatch("old", "x1", words, words.map((word, i) =>
      ({ ...freeRecall(`x${i}`, word.form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: word.ref }) as never))).itemIds;
    bench = ids[1]!;
    const label = "El banco de madera, la mesa, la silla y el parque";
    const payload = { target: [{ id: ids[0]! }], language: "es", text: [[{ w: "banco", meaning: "bank" }]],
      questions: [{ sentence: 1, question: "?", options: [{ label }, { label: "Nada" }], correctAnswer: "Nada" }] };
    h.record.kind = PRACTICE as never;
    h.record.messages = [
      ...hingePose(1, payload),
      hingeSubmit("q1", 1, { status: "answered", question: 1, choice: label, tapped: [] }, { question: 1, word: "banco", correct: false, lookedUp: false }, "Vi la silla y la puerta."),
      ...hingeConclude(1),
    ] as unknown as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    const saved = (item: number) => h.store.allObservations(item).filter(o => o.message_id === "q1").map(o => [o.task, o.outcome, o.claim]);
    const [bank, , wood, table, chair, door] = ids as [number, number, number, number, number, number];
    assert.deepEqual(saved(bank), [["options", "wrong", null]], "the code's answer on the question's word");
    assert.deepEqual(saved(bench), [], "no pass from the tutor's option on the other word");
    assert.deepEqual(saved(wood), [], "nor on any other saved word in it");
    assert.equal(h.store.itemByKey("es", "parque"), undefined, "no word saved from the tutor's option");
    assert.equal(h.store.itemsIn("es").length, 6);
    assert.deepEqual(saved(table), [[null, null, "dont_know"]], "a claim stays");
    assert.deepEqual(saved(chair), [["unprompted", "right", null]], "the thinking holds it too");
    assert.deepEqual(saved(door), [["unprompted", "right", null]], "the thinking alone");
  });
}

it("saves a hinge reading's look-up on a word whose score from the picked option was dropped", async t => {
  const h = await harness([], (def, given) => (def === "resolve-v1" ? resolveSame(given) : def === "extract-v1" ? { items: [
    { kind: "word", form: "madera", meaning: "wood", basis: "tested", observations: [{ message_id: "q1", modality: "read", task: "options", help: "none", outcome: "right", used_form: "madera", quote: "madera" }] },
  ] } : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }));
  t.after(h.dispose);
  const forms = ["banco", "madera", "puerta"];
  const words = ["bank", "wood", "door"].map((meaning, i) => ({ ref: String(i), language: "es", kind: "word" as const, form: forms[i]!, form_key: forms[i]!, meaning }));
  const ids = (await h.store.saveBatch("old", "x1", words, words.map((word, i) =>
    ({ ...freeRecall(`x${i}`, word.form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: word.ref }) as never))).itemIds;
  const label = "El banco de madera";
  const payload = { target: [{ id: ids[0]! }], language: "es", text: [[{ w: "banco", meaning: "bank" }, { w: "madera", meaning: "wood" }, { w: "puerta", meaning: "door" }]],
    questions: [{ sentence: 1, question: "?", options: [{ label }, { label: "Nada" }], correctAnswer: "Nada" }] };
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...hingePose(1, payload),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: label, tapped: ["madera", "puerta"] }, { question: 1, word: "banco", correct: false, lookedUp: false }),
    ...hingeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const saved = (item: number) => h.store.allObservations(item).filter(o => o.message_id === "q1").map(o => [o.task, o.outcome, o.claim]);
  assert.deepEqual(saved(ids[1]!), [[null, null, "asked_meaning"]], "the word in the picked option, looked up");
  assert.deepEqual(saved(ids[2]!), [[null, null, "asked_meaning"]], "a word the extractor said nothing about");
});
