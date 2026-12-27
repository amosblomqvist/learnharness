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

it("saves a lesson answer of \"I don't know\" as a dont_know claim whatever the extractor scores", async t => {
  const h = await harness([], (def, given) => {
    if (def !== "extract-v1") return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
    return { items: given.candidateIds.map((id: number) => ({ id, basis: "tested", observations: [scored("r1")] })) };
  });
  t.after(h.dispose);
  const [rice, bowl] = await words(h);
  h.record.messages = [
    { id: "a-c1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "typed_question", arguments: {} }], stopReason: "toolUse", timestamp: 1,
      lhQuestions: { "0": { questionId: "q-c1", pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach",
        input: { question: "rice?", type: "check", nodeId: "n1", payload: { kind: "recall", target: [{ id: rice }], correctAnswer: "米饭", explanation: "." } } } } },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "typed_question", content: [], isError: false, timestamp: 1_763_200_000_000,
      details: { kind: "plugin-question", questionId: "q-c1", pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer: { dontKnow: true } } },
    teacher("t1", "米饭。"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const saved = (item: number) => h.store.allObservations(item).filter(o => o.message_id === "r1");
  assert.deepEqual(saved(rice!).map(o => [o.claim, o.outcome, o.used_form, o.question_form]), [["dont_know", null, null, "recall"]]);
  assert.deepEqual(saved(bowl!), []);
});
