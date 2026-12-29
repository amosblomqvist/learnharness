// "I don't know" is never a score.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { DONT_KNOW_MARKER } from "../../../src/repository/questions/practice-types.ts";
import { PRACTICE, harness, teacher, freeRecall } from "./pipeline-harness.ts";
import { posed, concluded } from "../practice-messages.ts";

/** An extractor that wrongly reads the press as a right answer. */
const scored = (message_id: string) => ({ message_id, modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: "know", quote: DONT_KNOW_MARKER });

const words = async (h: Awaited<ReturnType<typeof harness>>) => (await h.store.saveBatch("old", "x1", ["米饭", "碗"].map((form, i) =>
  ({ ref: String(i), language: "es", kind: "word" as const, form, form_key: form, meaning: form })), ["米饭", "碗"].map((form, i) =>
  ({ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: String(i) }) as never))).itemIds;

for (const typeId of ["drill", "story_relay"] as const) for (const extracted of ["a score", "nothing"] as const) {
  it(`saves "I don't know" on a one-word ${typeId} as the word's dont_know claim when the extractor returns ${extracted}`, async t => {
    const h = await harness([], (def, given) => {
      if (def !== "extract-v1") return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
      return { items: extracted === "nothing" ? [] : given.candidateIds.map((id: number) => ({ id, basis: "tested", observations: [scored("s1")] })) };
    });
    t.after(h.dispose);
    const [rice, bowl] = await words(h);
    const input = { statement: "Write the word.", payload: { form: "write_cued", target: [{ id: rice }], cue: "rice", line: "…", modelSolution: "米饭" } };
    const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId, contractVersion: 1,
      submission: { status: "answered", dontKnow: true }, thinking: "碗?", submittedAt: "2026-11-18T00:00:00Z" };
    h.record.kind = PRACTICE as never;
    h.record.messages = [
      { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: typeId, arguments: input }], stopReason: "toolUse", timestamp: 1 },
      { id: "r1", role: "toolResult", toolCallId: "c1", toolName: typeId, content: [], isError: false, timestamp: 1,
        ...posed({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId, label: "Q", contractVersion: 1, input }) },
      { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: 1_763_200_000_000 },
      ...concluded("pp1", { outcome: "movedOn", verdict: "米饭.", rung: null, missClass: null }, { call: "a2", result: "r2", toolCall: "k1" }, 2),
      teacher("a3", "米饭。"),
    ] as unknown as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    const saved = (item: number) => h.store.allObservations(item).filter(o => o.message_id === "s1");
    assert.deepEqual(saved(rice!).map(o => [o.claim, o.outcome, o.task]), [["dont_know", null, null]]);
    assert.deepEqual(saved(bowl!), [], "no score on a word the question did not ask");
  });
}

type Lesson = "typed" | "scene" | "listening" | "dialogue" | "multiple-choice" | "quiz";

/** A lesson question on `target`, answered "I don't know" with `thinking` beside it (message r1). */
function abstained(shape: Lesson, target: object[], thinking: string) {
  const plugin = (typeId: string, payload: object, answer: object) => ({
    call: { id: "a-c1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: `${typeId}_question`, arguments: {} }], stopReason: "toolUse", timestamp: 1,
      lhQuestions: { "0": { questionId: "q-c1", pluginId: "language-learning", typeId, label: "Q", variant: "teach", input: { question: "rice?", type: "check", nodeId: "n1", payload } } } },
    details: { kind: "plugin-question", questionId: "q-c1", pluginId: "language-learning", typeId, contractVersion: 1, answer, thinking },
  });
  const heard = { status: "answered", playbackRates: [1] };
  const asked = shape === "typed" ? plugin("typed", { kind: "recall", target, correctAnswer: "米饭", explanation: "." }, { dontKnow: true })
    : shape === "scene" ? plugin("correction-scene", { moment: "unknown_word", target, lines: [] }, { dontKnow: true })
    : shape === "listening" ? plugin("listening", { target, format: "recall", audio: { text: "米饭", language: "zh" }, correctAnswer: "rice" }, { ...heard, dontKnow: true })
    : shape === "dialogue" ? plugin("listening-dialogue", { target, questions: [{ format: "recall" }, { format: "recall" }] }, { status: "answered", answers: [{ dontKnow: true }, { dontKnow: true }], playback: { playbackRates: [1], lineReplays: [] } })
    : shape === "multiple-choice" ? plugin("choice", { target, options: [{ label: "米饭" }, { label: "碗" }] }, { dontKnow: true })
    : { call: { id: "a-c1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "quiz", arguments: { question: "rice?", target } }], stopReason: "toolUse", timestamp: 1 },
      details: { kind: "quiz", dontKnow: true, answers: [], thinking } };
  return [asked.call, { id: "r1", role: "toolResult", toolCallId: "c1", toolName: asked.call.content[0]!.name, content: [], isError: false, timestamp: 1_763_200_000_000, details: asked.details }, teacher("t1", "米饭。")];
}

/** An extractor that scores the words of `ids` from the learner's thinking, or returns nothing. */
const lesson = async (t: { after(fn: () => void): void }, shape: Lesson, targets: number, extracted: "a score" | "nothing", thinking: string) => {
  let ids: number[] = [];
  const h = await harness([], (def, given) => {
    if (def !== "extract-v1") return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
    const right = { message_id: "r1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "米饭", quote: "米饭?" };
    return { items: extracted === "nothing" ? [] : [{ id: ids[0], basis: "tested", observations: [right] }] };
  });
  t.after(h.dispose);
  ids = await words(h);
  h.record.messages = abstained(shape, ids.slice(0, targets).map(id => ({ id })), thinking) as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  return ids.map(id => h.store.allObservations(id).filter(o => o.message_id === "r1").map(o => [o.claim, o.outcome, o.task]));
};

for (const shape of ["typed", "scene", "listening", "dialogue", "multiple-choice", "quiz"] as const) for (const extracted of ["a score", "nothing"] as const) {
  it(`saves "I don't know" on a one-word ${shape} lesson question as the word's dont_know claim when the extractor returns ${extracted} from the thinking`, async t => {
    assert.deepEqual(await lesson(t, shape, 1, extracted, "米饭?"), [[["dont_know", null, null]], []]);
  });
}

it("saves no pass from the thinking beside \"I don't know\" on a lesson question about two words", async t => {
  assert.deepEqual(await lesson(t, "typed", 2, "a score", "米饭?"), [[], []]);
});

for (const shape of ["typed", "quiz"] as const) for (const invented of ["claim", "score"] as const) {
  it(`saves nothing for a word a ${shape} lesson question did not ask, from a ${invented} that quotes only the press`, async t => {
    let ids: number[] = [];
    const h = await harness([], (def, given) => {
      if (def !== "extract-v1") return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
      const row = invented === "claim" ? { message_id: "r1", claim: "dont_know", quote: DONT_KNOW_MARKER } : { ...scored("r1"), outcome: "wrong", fix: "碗" };
      return { items: [{ id: ids[1], basis: "self_report", observations: [row] }] };
    });
    t.after(h.dispose);
    ids = await words(h);
    h.record.messages = abstained(shape, [{ id: ids[0] }], "碗?") as unknown as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    // The asked word keeps what the code writes for the press.
    assert.deepEqual(ids.map(id => h.store.allObservations(id).filter(o => o.message_id === "r1").map(o => o.claim)), [["dont_know"], []]);
  });
}

for (const shape of ["listening", "multiple-choice", "quiz"] as const) for (const invented of ["claim", "score"] as const) {
  it(`saves nothing from a ${invented} that quotes only the press on a ${shape} lesson question that tests no particular word`, async t => {
    let ids: number[] = [];
    const h = await harness([], (def, given) => {
      if (def !== "extract-v1") return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
      const row = invented === "claim" ? { message_id: "r1", claim: "dont_know", quote: DONT_KNOW_MARKER } : { ...scored("r1"), outcome: "wrong", fix: "碗" };
      const own = { message_id: "r1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "碗", quote: "碗?" };
      return { items: [{ id: ids[1], basis: "self_report", observations: [row] }, { id: ids[0], basis: "tested", observations: [own] }] };
    });
    t.after(h.dispose);
    ids = await words(h);
    h.record.messages = abstained(shape, [], "米饭 碗?") as unknown as ChatRecord["messages"];
    await h.deliver();
    assert.equal(h.pipeline.status.lastError, null);
    // What the learner typed themselves stays.
    assert.deepEqual(ids.map(id => h.store.allObservations(id).filter(o => o.message_id === "r1").map(o => o.outcome ?? o.claim)), [["right"], []]);
  });
}

it("saves no claim quoting only the press of one part of a dialogue on a word the dialogue does not test", async t => {
  let ids: number[] = [];
  const h = await harness([], (def, given) => def === "extract-v1" ? { items: [{ id: ids[1], basis: "self_report", observations: [{ message_id: "r1", claim: "dont_know", quote: DONT_KNOW_MARKER }] }] }
    : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds });
  t.after(h.dispose);
  ids = await words(h);
  const messages = abstained("dialogue", [{ id: ids[0] }], "碗?") as unknown as { details?: { answer: { answers: unknown[] } } }[];
  messages[1]!.details!.answer.answers = [{ dontKnow: true }, { text: "rice" }];
  h.record.messages = messages as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(ids[1]!).filter(o => o.message_id === "r1"), []);
});
