// New words, the resolver, candidates, extractor input and models.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord, ModelCatalogResponse } from "learnharness-plugin-api";
import { validateExtract, type ExtractInput } from "../../../src/repository/extraction/workers/extract.ts";
import { validateResolve, type ResolveInput } from "../../../src/repository/extraction/workers/resolve.ts";
import { validateAssess, type AssessInput } from "../../../src/repository/extraction/workers/assess.ts";
import { PRACTICE, harness, resolveSame, user, teacher, freeRecall, phraseChat, phraseRow, dhahab, backgroundCheck, tested, answerNew } from "./pipeline-harness.ts";

it("resolves only when near candidates exist", async t => {
  let round = 0;
  const h = await harness([user("u1", "cafe"), teacher("a1", "Café, con acento."), user("u2", "un cafe por favor"), teacher("a2", "Otra vez sin acento.")], (def, input) => {
    if (def === "extract-v1") {
      round++;
      const id = round === 1 ? "u1" : "u2";
      return { items: [{ kind: "word", form: round === 1 ? "café" : "cafe", meaning: "coffee", basis: "mistake",
        observations: [freeRecall(id, "cafe", "cafe", "partial")] }] };
    }
    if (def === "resolve-v1") return { decisions: input.items.map((i: any) => ({ index: i.index, match: i.candidates[0].id })) };
    throw new Error(def);
  });
  t.after(h.dispose);
  await h.deliver(["u1", "a1"]);
  assert.deepEqual(h.calls.map(c => c.definitionId), ["extract-v1"]);
  await h.deliver(["u2", "a2"]);
  assert.deepEqual(h.calls.map(c => c.definitionId), ["extract-v1", "extract-v1", "resolve-v1", "assess-v1"]); // 2 × 4.5 ≥ 6
  assert.deepEqual(h.calls[2]!.input.items[0].candidates.map((c: any) => [c.form, c.kind, c.why]), [["café", "word", "accent"]]);
  const items = h.store.itemSummaries("es");
  assert.equal(items.length, 1);
  assert.equal(items[0]!.observation_count, 2);
});

// A new form with saved letters goes to the resolver, which decides by meaning.
it("sends a new form with the letters of a saved word to the resolver as \"same letters\": \"new\" saves a second word, an id links to the saved one", async t => {
  for (const answer of ["new", "id"] as const) {
    let round = 0;
    const h = await harness([user("u1", "el banco"), teacher("a1", "Bien."), user("u2", "en el Banco"), teacher("a2", "Bien.")], (def, given) => {
      if (def === "assess-v1") return { level: "produces", reason: "ok", cited_observation_ids: given.shownIds };
      if (def === "resolve-v1") return answer === "id" ? resolveSame(given) : { decisions: given.items.map((i: any) => ({ index: i.index, match: "new" })) };
      if (def !== "extract-v1") throw new Error(def);
      round++;
      const [id, form, kind, meaning, quote] = [["u1", "banco", "word", "bench", "banco"], ["u2", " Banco ", "word", "bank", "Banco"]][round - 1]!;
      return { items: [{ kind, form, meaning, basis: "tested", observations: [freeRecall(id!, quote!, quote!)] }] };
    });
    t.after(h.dispose);
    await h.deliver(["u1", "a1"]);
    await h.deliver(["u2", "a2"]);
    assert.equal(h.pipeline.status.lastError, null);
    assert.deepEqual(h.calls.map(c => c.definitionId).filter(d => d !== "assess-v1"), ["extract-v1", "extract-v1", "resolve-v1"], answer);
    assert.deepEqual(h.calls.find(c => c.definitionId === "resolve-v1")!.input.items[0].candidates.map((c: any) => [c.form, c.meaning, c.why]), [["banco", "bench", "same letters"]]);
    const items = h.store.itemsIn("es").map(i => [i.form, i.meaning, h.store.allObservations(i.id).length]);
    assert.deepEqual(items, answer === "new" ? [["banco", "bench", 1], ["Banco", "bank", 1]] : [["banco", "bench", 2]], answer);
  }
});

it("checks the usage note and saves it with the observation", async t => {
  const input: ExtractInput = { language: "es", languageName: "Spanish", candidateIds: [], evidence: { u1: "Lo hice por ti" } };
  const item = (usage: unknown) => ({ items: [{ kind: "word", form: "por", meaning: "for", basis: "tested", observations: [{ ...freeRecall("u1", "por", "por ti"), usage }] }] });
  assert.throws(() => validateExtract(item(" "), input), /usage is empty/);
  assert.throws(() => validateExtract(item("x".repeat(121)), input), /usage is longer than 120 characters/);
  validateExtract(item(` ${"x".repeat(120)} `), input); // exactly 120 characters once trimmed
  validateExtract(item("por for cause"), input);
  validateExtract({ items: [{ kind: "word", form: "por", meaning: "for", basis: "self_report", observations: [{ message_id: "u1", claim: "knows", usage: "por + person", quote: "por ti" }] }] }, input);
  const h = await harness([user("u1", "Lo hice por ti"), teacher("a1", "¡Bien!")], def => {
    if (def === "extract-v1") return item(" por for cause ");
    return { level: "produces", reason: "ok", cited_observation_ids: [1] };
  });
  t.after(h.dispose);
  await h.deliver();
  const [saved] = h.store.itemSummaries("es");
  assert.equal(h.store.allObservations(saved!.id)[0]!.usage, "por for cause");
});

it("links an answer given by id and sends an id from outside the list back", async t => {
  const input: ExtractInput = { language: "es", languageName: "Spanish", candidateIds: [12], evidence: { u1: "Ayer fui al cine" } };
  const byId = (id: number, extra: object = {}) => ({ items: [{ id, basis: "tested", observations: [freeRecall("u1", "fui", "fui al cine")], ...extra }] });
  validateExtract(byId(12), input);
  assert.throws(() => validateExtract(byId(99), input), /id 99 is not in the saved items list\. Use an id from the list, or give form, kind and meaning\./);
  assert.throws(() => validateExtract(byId(12, { form: "ir", kind: "word", meaning: "to go" }), input), /either id or form/);
  assert.throws(() => validateExtract({ items: [{ basis: "tested", observations: [freeRecall("u1", "fui", "fui al cine")] }] }, input), /needs id or form/);

  const h = await harness([user("u1", "Ayer fui al cine"), teacher("a1", "¡Bien!")], (def, given) => {
    if (def === "extract-v1") return byId(given.candidateIds[0]);
    return { level: "produces", reason: "ok", cited_observation_ids: [2] };
  });
  t.after(h.dispose);
  const { itemIds: [ir] } = await h.store.saveBatch("old", "x1", [{ ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" }],
    [{ ...freeRecall("x1", "fui"), claim: null, fix: null, chat_id: "old", message_id: "x1", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "ir" } as never]);
  await h.deliver();
  assert.deepEqual(h.calls[0]!.input.candidateIds, [ir]);
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.store.itemSummaries("es").length, 1);
  assert.equal(h.store.allObservations(ir!).length, 2);
  assert.match(h.calls[0]!.prompt, new RegExp(`\\[${ir}\\] ir \\(word\\): to go\\. Found as: spelling "fui"\\nBatch:`));
});

it("sends a phrase that shares its fixed words with a saved one to the auditor, and creates it on \"new\"", async t => {
  const h = await harness([user("u1", "No solo canta sino que baila"), teacher("a1", "¡Bien!")], def => {
    if (def === "extract-v1") return { items: [{ form: "no solo … sino", kind: "expression", meaning: "not only … but", basis: "tested", observations: [freeRecall("u1", "No solo", "No solo canta")] }] };
    if (def === "resolve-v1") return { decisions: [{ index: 0, match: "new" }] };
    return { level: "produces", reason: "ok", cited_observation_ids: [2] };
  });
  t.after(h.dispose);
  const item = (ref: string, kind: "word" | "expression", form: string) => ({ ref, language: "es", kind, form, form_key: form, meaning: form });
  await h.store.saveBatch("old", "x1", [item("a", "expression", "no solo…sino también"), item("b", "expression", "sino que…no"), item("c", "word", "solo")],
    [{ ...freeRecall("x1", "solo"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "c" } as never]);
  await h.deliver();
  const resolve = h.calls.find(c => c.definitionId === "resolve-v1")!;
  assert.deepEqual(resolve.input.items.map((i: any) => i.candidates.map((c: any) => [c.form, c.why])), [[["no solo…sino también", "shared words"]]],
    "a one-word item and a phrase that only overlaps are no candidates");
  assert.deepEqual(h.store.itemSummaries("es").map(i => i.form).sort(), ["no solo…sino", "no solo…sino también", "sino que…no", "solo"]);
});

it("sends a new form that is a known spelling of another item to the auditor", async t => {
  const h = await harness([user("u1", "Ella fue muy amable"), teacher("a1", "¡Bien!")], def => {
    if (def === "extract-v1") return { items: [{ form: "fue", kind: "word", meaning: "was", basis: "tested", observations: [freeRecall("u1", "fue", "fue muy")] }] };
    if (def === "resolve-v1") return { decisions: [{ index: 0, match: 2 }] };
    return { level: "produces", reason: "ok", cited_observation_ids: [3] };
  });
  t.after(h.dispose);
  const item = (ref: string, form: string) => ({ ref, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  await h.store.saveBatch("old", "x2", [item("ir", "ir"), item("ser", "ser")], [
    { ...freeRecall("x1", "fue"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "ir" } as never,
    { ...freeRecall("x2", "fue"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "ser" } as never,
  ]);
  // "fue" is also on the saved items list, but the extractor proposed it as a new form.
  await h.deliver();
  const resolve = h.calls.find(c => c.definitionId === "resolve-v1")!;
  assert.deepEqual(resolve.input.items[0].candidates.map((c: any) => [c.form, c.why]), [["ir", "known spelling"], ["ser", "known spelling"]]);
  assert.deepEqual(h.store.itemSummaries("es").map(i => [i.form, i.observation_count]).sort(), [["ir", 1], ["ser", 2]]);
});

it("adds a meaning the extractor sees for a saved item, and only for a saved item", async t => {
  const input: ExtractInput = { language: "es", languageName: "Spanish", candidateIds: [1], evidence: { u1: "Me siento en el banco" } };
  const entry = (extra: object) => ({ items: [{ basis: "tested", observations: [freeRecall("u1", "banco", "el banco")], ...extra }] });
  assert.throws(() => validateExtract(entry({ form: "banco", kind: "word", meaning: "bank", meaning_addition: "bench" }), input), /meaning_addition only goes with an id/);
  assert.throws(() => validateExtract(entry({ id: 1, meaning_addition: " " }), input), /meaning_addition is empty/);
  // An addition is a shade of the saved meaning; bench and bank are two words now.
  const h = await harness([user("u1", "Me siento en el banco con el café"), teacher("a1", "¡Bien!")], (def, given) => {
    if (def === "extract-v1") return entry({ id: given.candidateIds[0], meaning_addition: "café" });
    return { level: "produces", reason: "ok", cited_observation_ids: [2] };
  });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [{ ref: "b", language: "es", kind: "word", form: "el café", form_key: "el café", meaning: "coffee" }],
    [{ ...freeRecall("x1", "el café"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "b" } as never]);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.store.itemSummaries("es")[0]!.meaning, "coffee; café");
  assert.throws(() => validateAssess({ level: "produces", reason: "ok", cited_observation_ids: [1], meaning_addition: " " }, { shownIds: [1] } as AssessInput), /meaning_addition is empty/);
});

it("in a tracked practice session, shows the extractor the declared and handed-out items only", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [freeRecall("u1", "fui", "Yo fui")] }] };
    return { level: "produces", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const item = (ref: string, form: string) => ({ ref, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  const { itemIds: [ir, casa, perro] } = await h.store.saveBatch("old", "x1", [item("a", "ir"), item("b", "casa"), item("c", "perro")], [
    { ...freeRecall("x1", "ir"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
    { ...freeRecall("x2", "casa"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "b" } as never,
    { ...freeRecall("x3", "perro"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "c" } as never,
  ]);
  const tool = (id: string, callId: string, name: string, args: object) => ({ id, role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }], stopReason: "toolUse", timestamp: 1 });
  const result = (id: string, callId: string, name: string, details: unknown) => ({ id, role: "toolResult", toolCallId: callId, toolName: name, content: [], details, isError: false, timestamp: 1 });
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    tool("a0", "d1", "due_items", {}), result("r0", "d1", "due_items", { items: [{ id: ir, form: "ir" }, { id: casa, form: "casa" }] }),
    tool("a1", "p1", "problem", { statement: "Say: I went", target: [{ id: ir }] }), result("r1", "p1", "problem", null),
    user("u1", "Yo fui, con mi perro"),
    tool("a2", "k1", "conclude", { outcome: "solved", verdict: "Right.", rung: null, missClass: null }), result("r2", "k1", "conclude", null),
    teacher("a3", "¡Bien!"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.calls[0]!.input.candidateIds, [ir, casa], "no spelling scan: perro is not listed");
  assert.match(h.calls[0]!.prompt, new RegExp(`\\[${ir}\\] ir \\(word\\): ir\\. Found as: declared in \\[p1\\]\\n\\[${casa}\\] casa \\(word\\): casa\\. Found as: handed out for this practice session`));
  assert.equal(h.store.allObservations(ir!).length, 2);
  assert.ok(perro);
});

const extractCalls = (h: Awaited<ReturnType<typeof harness>>) => h.calls.filter(c => c.definitionId === "extract-v1");

it("with the region Taiwan, the background check is told to save new Chinese words in traditional characters", async t => {
  const rows = [phraseRow("word", "這個", "this", "這個", "這個")];
  const h = await phraseChat("zh", [{ form: "這個", meaning: "this" }], "這個多少錢？", rows);
  t.after(h.dispose);
  await h.store.saveSettings({ ...h.store.settings(), regions: { zh: "TW" } });
  await h.deliver();
  const [call] = extractCalls(h);
  assert.equal(call!.input.region, "TW");
  assert.ok(call!.prompt.includes("Notes on Chinese:"), "the zh block reaches the background check");
  assert.ok(call!.prompt.includes("- Write traditional characters.\n"), "the Taiwan note");
  assert.ok(call!.prompt.includes("- Use the words and spellings of Taiwan."), "the region line");
});

it("with no region, the background check's input carries no region and its notes are the plain block", async t => {
  const rows = [phraseRow("word", "这个", "this", "这个", "这个")];
  const h = await phraseChat("zh", [{ form: "这个", meaning: "this" }], "这个多少钱？", rows);
  t.after(h.dispose);
  await h.deliver();
  const [call] = extractCalls(h);
  assert.ok(!("region" in call!.input));
  assert.ok(call!.prompt.includes("Write simplified characters unless") && !call!.prompt.includes("spellings of"));
});

/** An Arabic lesson chat with ذهب "went" [1] and ذهب "gold" [2] (saved by the settle save of the posing turn): a typed
 * task on {form: "ذهب", meaning: "gold", new: true}, answered in r1 "اشتريت خاتم من ذهب". The extractor answers `item`. */
async function lessonGold(t: { after(fn: () => void): void }, item: (given: ExtractInput) => object, resolve?: (input: ResolveInput) => unknown) {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [item(given)] };
    if (def === "resolve-v1") return resolve!(given);
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["ar"] });
  t.after(h.dispose);
  const [went, gold] = await dhahab(h.store);
  h.record.kind = "language-learning:ar-lesson" as never;
  h.record.messages = [
    { id: "a-c1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "typed_question", arguments: {} }], stopReason: "toolUse", timestamp: 1,
      lhQuestions: { "0": { questionId: "q-c1", pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: { kind: "construction", target: [{ form: "ذهب", meaning: "gold", new: true }], correctAnswer: "x", explanation: "." } } } } },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "typed_question", content: [], isError: false, timestamp: 1_763_200_000_000,
      details: { kind: "plugin-question", questionId: "q-c1", pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer: { text: "اشتريت خاتم من ذهب" } } },
    teacher("t1", "أحسنت"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const rows = (id: number) => h.store.allObservations(id).filter(o => o.chat_id === "chat1").map(o => [o.message_id, o.task, o.question_form]);
  return { h, went: went!, gold: gold!, rows };
}

it("in a lesson, the extractor is given both words with the letters of a form marked new, and its answer by the new word's id is the question's answer", async t => {
  let ids: number[] = [];
  const { gold, went, rows } = await lessonGold(t, given => { ids = given.candidateIds; return { id: 2, basis: "tested", observations: [freeRecall("r1", "ذهب", "اشتريت خاتم من ذهب")] }; });
  assert.ok(ids.includes(went) && ids.includes(gold), "both same-letters words are listed");
  assert.deepEqual(rows(gold), [["r1", "free_recall", "construction"]]);
  assert.deepEqual(rows(went), []);
});

it("in a lesson, the form ذهب \"gold\" given by its form goes to the resolver with both saved words as same letters; its answer 2 puts the row on the new word and saves no third word", async t => {
  const { h, gold, went, rows } = await lessonGold(t, () => ({ kind: "word", form: "ذهب", meaning: "gold", basis: "tested", observations: [freeRecall("r1", "ذهب", "اشتريت خاتم من ذهب")] }),
    input => ({ decisions: [{ index: input.items[0]!.index, match: 2 }] }));
  const call = h.calls.find(c => c.definitionId === "resolve-v1")!;
  assert.deepEqual(whys(call), [[[went, "same letters"], [gold, "same letters"]]]);
  assert.deepEqual(call.input.listed.map((c: any) => [c.id, c.why]), [[went, "declared"], [gold, "declared"]]);
  assert.deepEqual(rows(gold), [["r1", "free_recall", "construction"]]);
  assert.equal(h.store.itemsIn("ar").length, 2);
});

/** An Arabic lesson chat with كتب "he wrote" and كتاب "book" saved (or only `saved`): a quiz declares كتاب by its id, and
 * the learner writes "كتبا". The extractor gives `form` "books"; the resolver answers with `resolve`. */
async function books(t: { after(fn: () => void): void }, resolve: (input: ResolveInput, book: number) => unknown, form = "كتب", saved: [string, string][] = [["كتب", "he wrote"], ["كتاب", "book"]]) {
  let book = 0;
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ kind: "word", form, meaning: "books", basis: "tested", observations: [freeRecall("u1", "كتبا")] }] };
    if (def === "resolve-v1") return resolve(given, book);
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["ar"] });
  t.after(h.dispose);
  for (const [i, [f, meaning]] of saved.entries()) await h.store.saveBatch("old", `x${i}`, [{ ref: "w", language: "ar", kind: "word", form: f, form_key: f, meaning }],
    [{ ...freeRecall(`x${i}`, f), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "w" } as never]);
  book = h.store.itemsIn("ar").find(i => i.form === "كتاب")!.id;
  h.record.kind = "language-learning:ar-lesson" as never;
  h.record.messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "Books?", type: "check", nodeId: "n1", target: [{ id: book }] } }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [], details: null, isError: false, timestamp: 1 },
    user("u1", "كتبا = books, many"), teacher("t1", "أحسنت"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const resolveCalls = h.calls.filter(c => c.definitionId === "resolve-v1");
  return { h, book, resolveCalls, words: () => h.store.itemsIn("ar").map(i => [i.form, i.meaning, h.store.allObservations(i.id).filter(o => o.chat_id === "chat1").map(o => o.used_form)]) };
}

it("the resolver is also shown the words the batch's questions declared, and may put a plural on its declared word: كتبا goes on كتاب and كتب \"he wrote\" is untouched", async t => {
  const { book, resolveCalls, words } = await books(t, (input, book) => ({ decisions: [{ index: input.items[0]!.index, match: book }] }));
  assert.equal(resolveCalls.length, 1);
  assert.deepEqual(whys(resolveCalls[0]!), [[[1, "same letters"]]], "the item's own candidates are as before");
  assert.deepEqual(resolveCalls[0]!.input.listed.map((c: any) => [c.id, c.form, c.why]), [[book, "كتاب", "declared"]]);
  assert.ok(resolveCalls[0]!.prompt.includes('"why": "declared"'), "the prompt shows the listed words");
  assert.deepEqual(words(), [["كتب", "he wrote", []], ["كتاب", "book", ["كتبا"]]]);
});

it("with the declared word listed, a \"new\" answer still saves a new word, and an id that is neither a candidate nor listed is refused", async t => {
  const { words } = await books(t, input => ({ decisions: [{ index: input.items[0]!.index, match: "new" }] }));
  assert.deepEqual(words().map(w => w.slice(0, 2)), [["كتب", "he wrote"], ["كتاب", "book"], ["كتب", "books"]], "the model decides");
  const input: ResolveInput = { language: "ar", items: [{ index: 0, kind: "word", form: "كتب", meaning: "books", quote: "كتبا", candidates: [{ id: 1, form: "كتب", kind: "word", meaning: "he wrote", why: "same letters" }] }],
    listed: [{ id: 2, form: "كتاب", kind: "word", meaning: "book", why: "declared" }] };
  assert.doesNotThrow(() => validateResolve({ decisions: [{ index: 0, match: 2 }] }, input), "a listed id");
  assert.throws(() => validateResolve({ decisions: [{ index: 0, match: 3 }] }, input), /index 0: 3 is not one of its candidate ids/);
});

it("a new form with no saved word of its letters and no look-alike is saved with no call, even when the declared word is its dictionary form", async t => {
  const { resolveCalls, words } = await books(t, () => { throw new Error("no call"); }, "كتب", [["كتاب", "book"]]);
  assert.equal(resolveCalls.length, 0);
  assert.deepEqual(words().map(w => w.slice(0, 2)), [["كتاب", "book"], ["كتب", "books"]]);
});

const whys = (call: { input: any }) => call.input.items.map((i: any) => i.candidates.map((c: any) => [c.id, c.why]));

it("ذهب \"gold\" goes to the resolver with ذهب \"went\" as same letters; \"new\" saves a second word with the answer, an id links to the saved one", async t => {
  const bg1 = await backgroundCheck(t, "ar", [["ذهب", "went"]], [tested("ذهب", "gold")], answerNew);
  assert.deepEqual(whys(bg1.resolveCalls[0]!), [[[1, "same letters"]]]);
  assert.deepEqual(bg1.words(), [[1, "ذهب", "went", 0], [2, "ذهب", "gold", 1]]);
  const bg2 = await backgroundCheck(t, "ar", [["ذهب", "went"]], [tested("ذهب", "gold")], input => ({ decisions: [{ index: input.items[0]!.index, match: 1 }] }));
  assert.deepEqual(bg2.words(), [[1, "ذهب", "went", 1]]);
});

it("كتب meaning \"books\" given as كتاب is a new word with no resolver call, its answer keeps the used form, and كتب \"to write\" is untouched", async t => {
  const { resolveCalls, words, h } = await backgroundCheck(t, "ar", [["كتب", "to write (he wrote)"]], [tested("كتاب", "book", "كتب")]);
  assert.equal(resolveCalls.length, 0);
  assert.deepEqual(words(), [[1, "كتب", "to write (he wrote)", 0], [2, "كتاب", "book", 1]]);
  assert.equal(h.store.allObservations(2)[0]!.used_form, "كتب");
});

it("a form that differs only by optional marks or stress goes to the resolver as same letters, never as an accent look-alike; \"new\" saves замо́к under its own key", async t => {
  const bg4 = await backgroundCheck(t, "ar", [["ذَهَبَ", "went"]], [tested("ذهب", "went")]);
  assert.deepEqual(whys(bg4.resolveCalls[0]!), [[[1, "same letters"]]]);
  assert.deepEqual(bg4.words(), [[1, "ذَهَبَ", "went", 1]]);
  const bg6 = await backgroundCheck(t, "ru", [["за́мок", "castle"]], [tested("замо́к", "lock")], answerNew);
  assert.deepEqual(whys(bg6.resolveCalls[0]!), [[[1, "same letters"]]]);
  assert.deepEqual(bg6.h.store.itemsIn("ru").map(i => [i.form_key, i.meaning]), [["за́мок", "castle"], ["замо́к", "lock"]]);
});

it("Schloss \"lock\" is a second word on \"new\"; fue still goes with its two known spellings; 月 \"month\" links to 月 \"moon\" when the resolver says so", async t => {
  const bg5 = await backgroundCheck(t, "de", [["Schloss", "castle"]], [tested("Schloss", "lock")], answerNew);
  assert.deepEqual(bg5.words().map(w => w[2]), ["castle", "lock"]);
  const bg7 = await backgroundCheck(t, "es", [], [tested("fue", "went")], answerNew);
  assert.equal(bg7.resolveCalls.length, 0, "nothing saved: no call");
  const fue = await harness([user("u1", "fue"), teacher("a1", "Bien.")], (def, given) => {
    if (def === "extract-v1") return { items: [tested("fue", "went")] };
    if (def === "resolve-v1") return { decisions: [{ index: 0, match: 1 }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(fue.dispose);
  for (const [i, form] of ["ir", "ser"].entries()) await fue.store.saveBatch("old", `y${i}`, [{ ref: "w", language: "es", kind: "word", form, form_key: form, meaning: form }],
    [{ ...freeRecall(`y${i}`, "fue"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "w" } as never]);
  await fue.deliver();
  assert.deepEqual(whys(fue.calls.find(c => c.definitionId === "resolve-v1")!), [[[1, "known spelling"], [2, "known spelling"]]], "no same letters");
  const bg9 = await backgroundCheck(t, "ja", [["月", "moon"]], [tested("月", "month")]);
  assert.equal(bg9.resolveCalls.length, 1);
  assert.deepEqual(bg9.words(), [[1, "月", "moon", 1]]);
});

it("Mandarin: an answer by id makes no call; a saved form now goes to the resolver and links on its id; one new form twice in a batch is one word", async t => {
  const bg10 = await harness([user("u1", "碗"), teacher("a1", "好。")], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: 1, basis: "tested", observations: [freeRecall("u1", "碗")] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["zh"] });
  t.after(bg10.dispose);
  bg10.record.kind = "language-learning:zh-lesson" as never;
  bg10.record.messages.unshift({ id: "q0", role: "assistant", content: [{ type: "toolCall", id: "c0", name: "quiz", arguments: { question: "?", target: [{ id: 1 }] } }], stopReason: "toolUse", timestamp: 1 } as never);
  await bg10.store.saveBatch("old", "x0", [{ ref: "w", language: "zh", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" }], []);
  await bg10.deliver();
  assert.equal(bg10.pipeline.status.lastError, null);
  assert.ok(!bg10.calls.some(c => c.definitionId === "resolve-v1"));
  const bg11 = await backgroundCheck(t, "zh", [["碗", "bowl"]], [tested("碗", "bowl")]);
  assert.deepEqual(whys(bg11.resolveCalls[0]!), [[[1, "same letters"]]], "one more model call");
  assert.deepEqual(bg11.words(), [[1, "碗", "bowl", 1]]);
  const twice = { kind: "word", form: "行", meaning: "to walk", basis: "tested", observations: [freeRecall("u1", "行")] };
  const bg12 = await backgroundCheck(t, "zh", [], [twice, { ...twice, observations: [{ ...freeRecall("u1", "行"), quote: "行走" }] }]);
  assert.equal(bg12.resolveCalls.length, 0);
  assert.deepEqual(bg12.words(), [[1, "行", "to walk", 1]]);
});

it("two new forms in one batch that differ only by optional marks are one word, with the first entry's form and meaning", async t => {
  const { resolveCalls, words } = await backgroundCheck(t, "ar", [], [tested("ذهب", "went"), tested("ذَهَبَ", "he went")]);
  assert.equal(resolveCalls.length, 0, "nothing saved: no call");
  assert.deepEqual(words(), [[1, "ذهب", "went", 1]]);
});

it("a resolver candidate carries its fetched pronunciations as a hint, and one without any has none", async t => {
  const { resolveCalls } = await backgroundCheck(t, "zh", [["行", "to walk; row, trade"], ["行人", "pedestrian"]], [tested("行", "row")], input => ({ decisions: [{ index: input.items[0]!.index, match: 1 }] }));
  const candidates = resolveCalls[0]!.input.items[0].candidates;
  assert.deepEqual(candidates, [{ id: 1, form: "行", kind: "word", meaning: "to walk; row, trade", why: "same letters" }]);
  const hinted = await harness([user("u1", "行"), teacher("a1", "好。")], (def, given) => {
    if (def === "extract-v1") return { items: [tested("行", "row")] };
    if (def === "resolve-v1") return resolveSame(given);
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["zh"] });
  t.after(hinted.dispose);
  hinted.record.kind = "language-learning:zh-lesson" as never;
  await hinted.store.saveBatch("old", "x0", [{ ref: "w", language: "zh", kind: "word", form: "行", form_key: "行", meaning: "to walk; row, trade" }], []);
  await hinted.store.replacePronunciations(1, [{ pronunciation: "xíng", notation: "pinyin", meaning: "to walk" }, { pronunciation: "háng", notation: "pinyin", meaning: "row, trade" }], "2026-11-28T10:00:00.000Z");
  await hinted.deliver();
  assert.deepEqual(hinted.calls.find(c => c.definitionId === "resolve-v1")!.input.items[0].candidates[0].pronunciations,
    [{ pronunciation: "xíng", meaning: "to walk" }, { pronunciation: "háng", meaning: "row, trade" }]);
});

it("the resolver runs on the strong slot when it is set, else on the auditor; the extractor and the assessor keep their models", async t => {
  const run = async (slots: unknown) => {
    const extractor = { model: { provider: "fake", id: "extractor" } }, auditor = { model: { provider: "fake", id: "auditor" }, thinkingLevel: "low" };
    const h = await harness([user("u1", "el banco"), teacher("a1", "Bien.")], (def, given) => {
      if (def === "extract-v1") return { items: [tested("banco", "bank")] };
      if (def === "resolve-v1") return resolveSame(given);
      return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
    }, { catalog: async () => ({ rolePins: { extractor, auditor }, ...(slots === undefined ? {} : { slots }) }) as unknown as ModelCatalogResponse });
    t.after(h.dispose);
    await h.store.saveBatch("old", "x0", [{ ref: "w", language: "es", kind: "word", form: "banco", form_key: "banco", meaning: "bench" }],
      [{ ...freeRecall("x0", "banco"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "w" } as never]);
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    return Object.fromEntries(h.calls.map(c => [c.definitionId, c.model]));
  };
  assert.deepEqual(await run({ strong: { model: { provider: "fake", id: "strong" }, thinkingLevel: "high" }, cheap: null, vision: null }), {
    "extract-v1": { provider: "fake", id: "extractor" }, "resolve-v1": { provider: "fake", id: "strong", thinkingLevel: "high" }, "assess-v1": { provider: "fake", id: "auditor", thinkingLevel: "low" },
  });
  for (const slots of [undefined, { strong: null, cheap: null, vision: null }])
    assert.deepEqual((await run(slots))["resolve-v1"], { provider: "fake", id: "auditor", thinkingLevel: "low" }, `${JSON.stringify(slots)}`);
});
