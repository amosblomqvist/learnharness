// The phrase rule.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { FAKE_MISS_QUOTE, fakeConclude, fakePose, fakeSubmit, withFakeType } from "../questions/fake-practice-type.ts";
import { formKey } from "../../../src/repository/words/normalize.ts";
import { harness, teacher, phraseChat, phraseRow } from "./pipeline-harness.ts";

const savedRows = (h: Awaited<ReturnType<typeof harness>>, language: string, form: string) => {
  const item = h.store.itemByKey(language, formKey(form, language));
  return item ? h.store.allObservations(item.id).filter(o => o.message_id === "r1").map(o => o.outcome) : [];
};

it("in one answer with rows on 두, 명 and the expression 두 명, which the question targeted, only 두 명 keeps its row", async t => {
  const rows = [phraseRow("word", "두", "two", "두", "두명"), phraseRow("word", "명", "people (counter)", "명", "두명", "partial"), phraseRow("expression", "두 명", "two people", "두명", "두명", "partial")];
  const h = await phraseChat("ko", [{ form: "두 명", meaning: "two people" }], "두명이에요.", rows);
  t.after(h.dispose);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual([savedRows(h, "ko", "두 명"), savedRows(h, "ko", "두"), savedRows(h, "ko", "명")], [["partial"], [], []]);
});

it("when the question targeted 두 and 명, all three rows stay", async t => {
  const rows = [phraseRow("word", "두", "two", "두", "두명"), phraseRow("word", "명", "people (counter)", "명", "두명", "partial"), phraseRow("expression", "두 명", "two people", "두명", "두명", "partial")];
  const h = await phraseChat("ko", [{ form: "두", meaning: "two" }, { form: "명", meaning: "people (counter)" }], "두명이에요.", rows);
  t.after(h.dispose);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual([savedRows(h, "ko", "두 명"), savedRows(h, "ko", "두"), savedRows(h, "ko", "명")], [["partial"], ["right"], ["partial"]]);
});

it("in a script written without spaces, a row on 多少 inside the expression 多少钱 from the same answer is dropped when not targeted", async t => {
  const rows = [phraseRow("expression", "多少钱", "how much", "多少钱", "多少钱"), phraseRow("word", "多少", "how many", "多少", "多少钱"), phraseRow("word", "这个", "this", "这个", "这个")];
  const h = await phraseChat("zh", [{ form: "多少钱", meaning: "how much" }], "这个多少钱？", rows);
  t.after(h.dispose);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual([savedRows(h, "zh", "多少钱"), savedRows(h, "zh", "多少"), savedRows(h, "zh", "这个")], [["right"], [], ["right"]], "a word outside the expression stays");
});

it("a row on ganas inside tener ganas de from the same answer is dropped", async t => {
  const rows = [phraseRow("expression", "tener ganas de", "to feel like", "Tengo ganas de", "Tengo ganas de"), phraseRow("word", "ganas", "desire", "ganas", "ganas")];
  const h = await phraseChat("es", [{ form: "tener ganas de", meaning: "to feel like" }], "Tengo ganas de comer.", rows);
  t.after(h.dispose);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual([savedRows(h, "es", "tener ganas de"), savedRows(h, "es", "ganas")], [["right"], []]);
});

it("a phrase scored from nothing but a picked option is not saved, so it drops no row on a word inside it that the learner typed", async t => {
  const word = { kind: "word", form: "ganas", meaning: "desire", basis: "tested", observations: [{ message_id: "r1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "ganas", quote: "ganas" }] };
  const expression = { kind: "expression", form: "tener ganas de", meaning: "to feel like", basis: "tested", observations: [{ message_id: "r1", modality: "read", task: "options", help: "none", outcome: "right", used_form: "tengo ganas de", quote: "tengo ganas de" }] };
  const h = await harness([], (def, given) => def === "extract-v1" ? { items: [expression, word] } : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }, { languages: ["es"] });
  t.after(h.dispose);
  h.record.messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "quiz", arguments: { question: "?", target: [{ form: "comer", meaning: "to eat" }], options: [{ label: "tengo ganas de comer" }] } }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "quiz", content: [], isError: false, timestamp: 1_763_200_000_000,
      details: { kind: "quiz", answers: [{ label: "tengo ganas de comer" }], thinking: "ganas means wanting, I think", correct: true } },
    teacher("t1", "Done."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual([savedRows(h, "es", "tener ganas de"), savedRows(h, "es", "ganas")], [[], ["right"]]);
});

it("the rows a practice type's code writes are left alone by the phrase rule", async t => {
  withFakeType(t);
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      { kind: "expression", form: "두 명", meaning: "two people", basis: "tested", observations: [{ message_id: "s1", modality: "read", task: "options", help: "none", outcome: "right", used_form: "Two people", quote: "Two people" }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["ko"] });
  t.after(h.dispose);
  h.record.kind = "language-learning:ko-practice" as never;
  h.record.messages = [
    ...fakePose(1, { target: [{ form: "두 명" }], questions: ["How many?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "Two people", missed: [{ form: "명", meaning: "people (counter)" }] }),
    ...fakeConclude(1),
    teacher("t1", "Done."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const counter = h.store.itemByKey("ko", "명")!;
  assert.deepEqual(h.store.allObservations(counter.id).filter(o => o.message_id === "s1").map(o => [o.quote, o.outcome]), [[FAKE_MISS_QUOTE, "wrong"]]);
});

it("the phrase rule looks within one answer: an expression in one answer and its inner word, not targeted, in another answer of the same batch both keep their rows", async t => {
  const expression = { kind: "expression", form: "tener ganas de", meaning: "to feel like", basis: "tested", observations: [{ message_id: "r1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "Tengo ganas de", quote: "Tengo ganas de" }] };
  const word = { kind: "word", form: "ganas", meaning: "desire", basis: "tested", observations: [{ message_id: "r2", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "ganas", quote: "ganas" }] };
  const h = await phraseChat("es", [{ form: "tener ganas de", meaning: "to feel like" }], "Tengo ganas de comer.", [expression, word]);
  t.after(h.dispose);
  h.record.messages = [...h.record.messages,
    { id: "a-c2", role: "assistant", content: [{ type: "toolCall", id: "c2", name: "typed_question", arguments: {} }], stopReason: "toolUse", timestamp: 2,
      lhQuestions: { "0": { questionId: "q-c2", pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: { kind: "construction", target: [{ form: "hambre", meaning: "hunger" }], correctAnswer: "Tengo hambre y ganas.", explanation: "." } } } } },
    { id: "r2", role: "toolResult", toolCallId: "c2", toolName: "typed_question", content: [], isError: false, timestamp: 1_763_200_000_001,
      details: { kind: "plugin-question", questionId: "q-c2", pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer: { text: "Tengo hambre y ganas." } } },
    teacher("t2", "Right."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const rows = (form: string) => { const item = h.store.itemByKey("es", formKey(form, "es")); return item ? h.store.allObservations(item.id).map(o => [o.message_id, o.outcome]) : []; };
  assert.deepEqual([rows("tener ganas de"), rows("ganas")], [[["r1", "right"]], [["r2", "right"]]]);
});
