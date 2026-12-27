// A picked option is the tutor's text: a score that quotes only it counts for the words the question tests.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { PRACTICE, harness, teacher, freeRecall } from "./pipeline-harness.ts";
import { posed, concluded } from "../practice-messages.ts";

const LABEL = "El banco de madera en el parque";
const FORMS = ["banco", "banco", "madera"], MEANINGS = ["bank", "bench", "wood"];

type Shape = "quiz" | "probe" | "multiple-choice" | "listening" | "dialogue" | "read_pick drill" | "hear_pick drill" | "ask_user_question";
type Given = { right?: boolean; target?: "bank" | "none" | "[]"; other?: string; typed?: string; thinking?: string; resolved?: "bench" | "new" };

/** A question on "banco" (bank) whose picked option also holds other words, scored from it by the extractor: each saved
 * word's rows from the answer, and whether a word was saved from the option. */
async function answered(t: { after(fn: () => void): void }, shape: Shape, given: Given = {}, quoted: [string, string][] = [["banco", "bank"], ["madera", "wood"], ["parque", "park"]]) {
  let ids: number[] = [];
  const answerId = shape.endsWith("drill") ? "s1" : "r1";
  const h = await harness([], (def, input) => {
    if (def === "resolve-v1") return { decisions: input.items.map((i: { index: number; form: string; candidates: { id: number }[] }) =>
      ({ index: i.index, match: i.form !== "banco" ? i.candidates[0]!.id : given.resolved === "new" ? "new" : given.resolved === "bench" ? ids[1]! : ids[0]! })) };
    if (def !== "extract-v1") return { level: "understands", reason: "ok", cited_observation_ids: input.shownIds };
    return { items: quoted.map(([form, meaning]) => ({ kind: "word", form, meaning, basis: "tested",
      observations: [{ message_id: answerId, modality: "read", task: "options", help: "none", outcome: given.right === false ? "wrong" : "right", used_form: form, quote: form, ...(given.right === false ? { fix: form } : {}) }] })) };
  });
  t.after(h.dispose);
  const words = FORMS.map((form, i) => ({ ref: String(i), language: "es", kind: "word" as const, form, form_key: form, meaning: MEANINGS[i]! }));
  ids = (await h.store.saveBatch("old", "x1", words, words.map((w, i) =>
    ({ ...freeRecall(`x${i}`, w.form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: w.ref }) as never))).itemIds;
  const target = given.target === "none" ? undefined : given.target === "[]" ? [] : [{ id: ids[0]! }];
  const options = [{ label: LABEL }, { label: "Nada" }];
  const thinking = given.thinking ?? "";
  if (shape.endsWith("drill")) {
    const form = shape.split(" ")[0]!;
    const input = { statement: "Pick.", payload: { form, target, options, correctAnswer: "Nada", modelSolution: "Nada", ...(form === "hear_pick" ? { audio: { text: "banco", language: "es" } } : {}) } };
    const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1,
      submission: { status: "answered", choice: LABEL }, thinking, submittedAt: "2026-11-18T00:00:00Z" };
    h.record.kind = PRACTICE as never;
    h.record.messages = [
      { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: 1 },
      { id: "r0", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: 1, ...posed({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Q", contractVersion: 1, input }) },
      { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 },
      ...concluded("pp1", { outcome: "movedOn" }, { call: "a2", result: "r2", toolCall: "k1" }, 2), teacher("a3", "Done."),
    ] as unknown as ChatRecord["messages"];
  } else {
    const native = shape === "quiz" || shape === "probe" || shape === "ask_user_question";
    const asked = shape === "multiple-choice" ? { typeId: "choice", payload: { target, options }, answer: { choices: [LABEL] } }
      : shape === "listening" ? { typeId: "listening", payload: { target, format: "choice", options }, answer: { status: "answered", choice: LABEL, playbackRates: [1] } }
      : { typeId: "listening-dialogue", payload: { target, questions: [{ format: "choice", options }, { format: "recall" }] },
          answer: { status: "answered", answers: [{ choice: LABEL }, { text: given.typed ?? "nada" }], playback: { playbackRates: [1], lineReplays: [] } } };
    const name = native ? shape : `${asked.typeId}_question`;
    h.record.messages = [
      native ? { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name, arguments: { question: "?", ...(target ? { target } : {}), options } }], stopReason: "toolUse", timestamp: 1 }
        : { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name, arguments: {} }], stopReason: "toolUse", timestamp: 1,
          lhQuestions: { "0": { questionId: "q1", pluginId: "language-learning", typeId: asked.typeId, label: "Q", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: asked.payload } } } },
      { id: "r1", role: "toolResult", toolCallId: "c1", toolName: name, content: [], isError: false, timestamp: 1_763_200_000_000,
        details: native ? { kind: "quiz", answers: [{ label: LABEL }], ...(given.other ? { other: given.other } : {}), thinking, correct: given.right !== false }
          : { kind: "plugin-question", questionId: "q1", pluginId: "language-learning", typeId: asked.typeId, contractVersion: 1, answer: asked.answer, thinking } },
      teacher("t1", "Done."),
    ] as unknown as ChatRecord["messages"];
  }
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const rows = (id: number) => h.store.allObservations(id).filter(o => o.message_id === answerId).map(o => [o.task, o.outcome]);
  return { bank: rows(ids[0]!), bench: rows(ids[1]!), wood: rows(ids[2]!), saved: h.store.itemsIn("es").length - 3 };
}

const NONE = { bank: [], bench: [], wood: [], saved: 0 };

for (const shape of ["quiz", "probe", "multiple-choice", "listening", "dialogue", "read_pick drill", "hear_pick drill"] as const) {
  for (const right of [true, false]) {
    it(`${shape}: a score quoting only a ${right ? "right" : "wrong"} pick counts for the tested word and for no other word in the option`, async t => {
      const got = await answered(t, shape, { right });
      assert.equal(got.bank.length, 1, "the tested word keeps its score");
      assert.equal(got.bank[0]![1], right ? "right" : "wrong");
      assert.deepEqual({ ...got, bank: [] }, NONE);
    });
  }
  it(`${shape}: when the resolver puts the tested word on the other word with its letters, or on a new one, the score is dropped`, async t => {
    assert.deepEqual(await answered(t, shape, { resolved: "bench" }), NONE);
    assert.deepEqual(await answered(t, shape, { resolved: "new" }), NONE);
  });
}

for (const target of ["none", "[]"] as const) for (const shape of ["quiz", "multiple-choice", "read_pick drill"] as const) {
  it(`${shape} with ${target === "[]" ? "an empty target" : "no target"}: a score quoting only the pick counts for nothing`, async t => {
    assert.deepEqual(await answered(t, shape, { target }), NONE);
  });
}

it("ask_user_question tests nothing: a score quoting only the pick counts for nothing", async t => {
  assert.deepEqual(await answered(t, "ask_user_question", { target: "none" }), NONE);
});

for (const [shape, where] of [["quiz", "other"], ["quiz", "thinking"], ["multiple-choice", "thinking"], ["listening", "thinking"], ["dialogue", "typed"], ["read_pick drill", "thinking"]] as const) {
  it(`${shape}: a word the learner wrote themselves in ${where === "other" ? "the Other text" : where === "typed" ? "a typed part of a dialogue answer" : "their thinking"} still counts as their own`, async t => {
    const got = await answered(t, shape, { [where]: "la madera", target: "none" });
    assert.equal(got.wood.length, 1);
    assert.equal(got.wood[0]![1], "right");
    assert.deepEqual({ ...got, wood: [] }, NONE);
  });
}

it("keeps a claim that quotes only a pick", async t => {
  const h = await harness([], (def, input) => (def === "resolve-v1" ? { decisions: input.items.map((i: { index: number; candidates: { id: number }[] }) => ({ index: i.index, match: i.candidates[0]!.id })) }
    : def === "extract-v1" ? { items: [{ kind: "word", form: "madera", meaning: "wood", basis: "self_report", observations: [{ message_id: "r1", claim: "dont_know", quote: "madera" }] }] }
    : { level: "unknown", reason: "ok", cited_observation_ids: input.shownIds }));
  t.after(h.dispose);
  const { itemIds: [wood] } = await h.store.saveBatch("old", "x1", [{ ref: "w", language: "es", kind: "word", form: "madera", form_key: "madera", meaning: "wood" }],
    [{ ...freeRecall("x1", "madera"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "w" }] as never);
  h.record.messages = [
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "ask_user_question", arguments: { question: "Which is new?" } }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "ask_user_question", content: [], isError: false, timestamp: 1_763_200_000_000, details: { kind: "ask", answers: [{ label: "madera is new to me" }] } },
    teacher("t1", "Done."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(wood!).filter(o => o.message_id === "r1").map(o => o.claim), ["dont_know"]);
});
