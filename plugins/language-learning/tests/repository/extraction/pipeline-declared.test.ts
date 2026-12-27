// The declared-word rule.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { declaredIds } from "../../../src/repository/extraction/pipeline.ts";
import { itemOf } from "../../../src/repository/words/word-match.ts";
import { tempStore } from "../helpers.ts";
import { lessonTargetProblems } from "../../../src/repository/questions/declare.ts";
import { dictoglossConclude, dictoglossPayload, dictoglossPose, dictoglossSubmit } from "../questions/dictogloss-fixtures.ts";
import { PRACTICE, harness, freeRecall, dhahab, phraseChat, phraseRow } from "./pipeline-harness.ts";
import { posed, concluded } from "../practice-messages.ts";

it("finds a declared word's saved items by the declared-word rule, as the batch save does: by id, by key, by a mark variant and by a known spelling, and not by an accent variant", async t => {
  const temp = await tempStore();
  t.after(temp.dispose);
  const { store } = temp;
  const saved = (form: string) => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  await store.saveBatch("old", "x1", ["café", "vecino", "mesa"].map(saved), [
    { ...freeRecall("x1", "café"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "café" },
    { ...freeRecall("x2", "vezino"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "vecino" },
  ] as never);
  const id = (form: string) => store.itemByKey("es", form)!.id;
  const ids = (target: unknown) => [...declaredIds(store, "es", target).ids].sort((a, b) => a - b);
  assert.deepEqual(ids([{ id: id("mesa") }]), [id("mesa")], "by id");
  assert.deepEqual(ids([{ form: "Café" }]), [id("café")], "by key");
  assert.deepEqual(ids([{ form: "cafe" }]), [], "an accent variant is another word");
  assert.deepEqual(ids([{ form: "ca\u00ADfé" }]), [id("café")], "by a mark variant (a soft hyphen)");
  assert.deepEqual(ids([{ form: "vezino" }]), [id("vecino")], "by a known spelling");
  assert.deepEqual(ids([{ form: "perro" }]), [], "a word that isn't saved");
  assert.deepEqual([...declaredIds(store, "es", [{ form: "Café" }, { form: "perro" }]).keys], ["café", "perro"], "the declared forms' keys");
});

it("a declared form also declares the saved word it is a mark variant of (a stress mark dropped), and never one it differs from by a letter mark", async t => {
  const temp = await tempStore();
  t.after(temp.dispose);
  const { store } = temp;
  await store.saveBatch("old", "x1", [{ ref: "z", language: "ru", kind: "word", form: "замок", form_key: "замок", meaning: "castle" }, { ref: "m", language: "ru", kind: "word", form: "мой", form_key: "мой", meaning: "my" }], []);
  const ids = (form: string) => [...declaredIds(store, "ru", [{ form }]).ids];
  assert.deepEqual(ids("за́мок"), [store.itemByKey("ru", "замок")!.id]);
  assert.deepEqual(ids("мои"), []);
});

it("the extractor's rebuild keys hold each judged word's named form, after its keys, so said_another_way may name the word as it stood", async t => {
  const h = await harness([], (def, given) => (def === "extract-v1" ? { items: [] } : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }), { languages: ["de"] });
  t.after(h.dispose);
  h.record.kind = "language-learning:de-practice" as never;
  const target = [{ form: "essen", meaning: "to eat", appears_as: "Esse" }, { form: "einkaufen", meaning: "to shop", appears_as: "kaufe … ein" }];
  h.record.messages = [
    ...dictoglossPose(1, dictoglossPayload(target, "Ich esse ihn jetzt. Dann kaufe ich ein.", "de")),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild: "Ich esse ihn jetzt.", listens: 2 }), ...dictoglossConclude(1, "movedOn"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.calls[0]!.input.rebuilds.g1, { ids: [], keys: ["essen", "einkaufen", "esse", "kaufe…ein"] });
});

it("a bare form declares every word it fits; a form marked new declares only its newest fit", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  assert.deepEqual(await dhahab(store), [1, 2]);
  assert.deepEqual([...declaredIds(store, "ar", [{ form: "ذهب" }]).ids], [1, 2]);
  assert.deepEqual([...declaredIds(store, "ar", [{ form: "ذهب", meaning: "gold", new: true }]).ids], [2]);
  assert.deepEqual([...declaredIds(store, "ar", [{ form: "ذهب", meaning: "gold", new: true }]).keys], [], "it declares no key");
});

it("a lesson target with a bare form and the same form marked new declares every fit for the bare entry and only its own word for the new one", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  const [went] = await dhahab(store, true);
  const target = [{ form: "ذهب" }, { form: "ذهب", meaning: "gold", new: true }];
  assert.deepEqual(lessonTargetProblems(store, "ar", target), [], "the quiz is accepted");
  const [gold] = await store.saveBroughtWords("ar", [{ form: "ذهب", meaning: "gold", new: true }], "c1"); // the settle save
  assert.deepEqual([...declaredIds(store, "ar", target).ids].sort(), [went, gold].sort());
  assert.deepEqual([...declaredIds(store, "ar", target).keys], ["ذهب"], "the bare entry keeps its key");
});

/** The question the saved uses below name. */
const c1 = { messageId: "a-c1", question: "c1" };

it("a resolver cannot make another same-letter word the answer to a question that recorded its word", async t => {
  const h = await phraseChat("es", [{ form: "banco" }], "banco", [phraseRow("word", "banco", "bench", "banco", "banco")],
    input => ({ decisions: input.items.map(i => ({ index: i.index, match: i.candidates.at(-1)!.id })) }));
  t.after(h.dispose);
  const add = async (meaning: string) => (await h.store.saveBroughtWords("es", [{ form: "banco", meaning, new: true }], "old"))[0]!;
  const bank = await add("bank");
  await h.store.saveQuestions("es", [], "chat1", () => [{ itemId: bank, messageId: "a-c1", question: "c1" }]);
  const bench = await add("bench");
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(bench).map(o => [o.task, o.question_form, o.question_type]), [["unprompted", null, null]]);
  assert.deepEqual(h.store.allObservations(bank), []);
});

it("a question that recorded a word does not take a later one once the spelling that led to it is gone", async t => {
  const h = await phraseChat("es", [{ form: "bancu" }], "bancu", [phraseRow("word", "bancu", "bench", "bancu", "bancu")]);
  t.after(h.dispose);
  const [bank] = await h.store.saveBroughtWords("es", [{ form: "banco", meaning: "bank", new: true }], "old");
  await h.store.saveQuestions("es", [], "chat1", () => [{ itemId: bank!, messageId: "a-c1", question: "c1" }]);
  const [bench] = await h.store.saveBroughtWords("es", [{ form: "bancu", meaning: "bench", new: true }], "old");
  assert.equal(itemOf(h.store, "es", { form: "bancu" }, "chat1", c1), null);
  assert.deepEqual([...declaredIds(h.store, "es", [{ form: "bancu" }], "chat1", c1).ids], []);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(bench!).map(o => [o.task, o.question_form, o.question_type]), [["unprompted", null, null]]);
});

it("a question that lost the spelling of its word takes no other, saved since or new, while an unsaved word beside a saved one is still tested", async t => {
  const h = await phraseChat("es", [{ form: "bancu" }], "bancu", [phraseRow("word", "bancu", "bench", "bancu", "bancu")],
    input => ({ decisions: input.items.map(i => ({ index: i.index, match: "new" as const })) }));
  t.after(h.dispose);
  const [bank] = await h.store.saveBroughtWords("es", [{ form: "banco", meaning: "bank", new: true }], "old");
  await h.store.saveQuestions("es", [], "chat1", () => [{ itemId: bank!, messageId: "a-c1", question: "c1" }]);
  // No spelling of the saved word is "bancu" any more, and nothing else is.
  assert.equal(declaredIds(h.store, "es", [{ form: "bancu" }], "chat1", c1).bound.has("bancu"), true);
  assert.equal(declaredIds(h.store, "es", [{ form: "banco" }, { form: "mesa" }], "chat1", c1).bound.has("mesa"), false);
  assert.equal(declaredIds(h.store, "es", [{ id: bank }, { form: "mesa" }], "chat1", c1).bound.has("mesa"), false);
  await h.store.saveBroughtWords("es", [{ form: "mesa", meaning: "table", new: true }], "old");
  assert.equal(declaredIds(h.store, "es", [{ form: "banco" }, { form: "mesa" }], "chat1", c1).ids.size, 2, "a word saved since is still the unrecorded entry's");
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const bench = h.store.itemsIn("es").find(item => item.meaning === "bench")!;
  assert.deepEqual(h.store.allObservations(bench.id).map(o => [o.task, o.question_form, o.question_type]), [["unprompted", null, null]], "a new word, and no pass");
});

it("does not ask the resolver with a list read before a removal was asked for", async t => {
  const h = await phraseChat("es", [], "banco", [phraseRow("word", "banco", "bench", "banco", "banco")]);
  t.after(h.dispose);
  await h.store.saveBroughtWords("es", [{ form: "banco", meaning: "secret bank", new: true }], "old");
  await h.store.saveBroughtWords("es", [{ form: "banco", meaning: "secret den", new: true }], "gone");
  const wait = h.pipeline["deps"].workers.wait;
  // The removal is asked for while the extractor is working.
  h.pipeline["deps"].workers.wait = async (...args: Parameters<typeof wait>) => { await h.store.markRemoving("gone"); return wait(...args); };
  await assert.rejects(h.deliver(), /removed while/);
  assert.deepEqual(h.calls.map(c => c.definitionId), ["extract-v1"]);
});

it("keeps two practice questions apart when a saved chat repeats a call id: the later word cannot pass the earlier question", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: given.evidence.s1 ? [{ kind: "word", form: "banco", meaning: "shoal", basis: "tested", observations: [freeRecall("s1", "banco")] }] : [] };
    if (def === "resolve-v1") return { decisions: (given as { items: { index: number; candidates: { id: number }[] }[] }).items.map(i => ({ index: i.index, match: i.candidates.at(-1)!.id })) };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const add = async (meaning: string) => (await h.store.saveBroughtWords("es", [{ form: "banco", meaning, new: true }], "old"))[0]!;
  await add("bank");
  const bench = await add("bench"), shoal = await add("shoal");
  const drill = (problemId: string, meaning: string) => {
    const input = { statement: `Write ${meaning}.`, payload: { form: "write_cued", target: [{ form: "banco", meaning, new: true }], modelSolution: "banco" } };
    return [
      { id: `a-${problemId}`, role: "assistant", content: [{ type: "toolCall", id: "same", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
      { id: `r-${problemId}`, role: "toolResult", toolCallId: "same", toolName: "drill", content: [], isError: false, timestamp: 1,
        ...posed({ protocolVersion: 1, problemId, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    ];
  };
  const envelope = { kind: "plugin-problem-submission", problemId: "p1", pluginId: "language-learning", typeId: "drill", contractVersion: 1,
    submission: { status: "answered", text: "banco" }, thinking: "", submittedAt: "2026-11-18T00:00:00Z" };
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...drill("p1", "bench"),
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: "banco", display: true, details: envelope, timestamp: 1_763_200_000_000 },
    ...concluded("p1", { outcome: "solved" }, { call: "k1", result: "kr1", toolCall: "kc1" }),
    ...drill("p2", "shoal"),
  ] as unknown as ChatRecord["messages"];
  await h.store.saveQuestions("es", [], "chat1", () => [{ itemId: bench, messageId: "r-p1", question: "same" }, { itemId: shoal, messageId: "r-p2", question: "same" }]);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(shoal).map(o => [o.task, o.question_form, o.question_type]), [["unprompted", null, null]]);
  assert.deepEqual(h.store.allObservations(bench), []);
});
