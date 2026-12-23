import assert from "node:assert/strict";
import { it } from "node:test";
import { planObservation, type AcceptedObservation } from "../../../src/repository/extraction/accepted-observation.ts";

function answer() {
  return {
    occurrenceId: "attempt-17",
    revision: "saved-revision-3",
    observationId: "observation-8",
    itemId: "word-42",
    evidence: { quote: "Me senté en el banco.", occurredAt: "2026-11-30T12:00:00Z" },
    interpretation: { modality: "wrote", task: "cued_recall", outcome: "right", help: "hinted", spelling: false },
    provenance: { source: { chatId: "chat-1", messageId: "message-7" }, decisions: ["extract-task-13", "code-override"] },
  } satisfies AcceptedObservation;
}

function fixture() {
  const observations = new Map<string, AcceptedObservation>();
  const find = (id: string) => observations.get(id);
  return {
    find,
    plan(input: AcceptedObservation) {
      const plan = planObservation(input, find);
      if (plan.outcome === "append") observations.set(input.occurrenceId, plan.observation);
      return plan;
    },
    get count() { return observations.size; },
  };
}

it("plans the accepted evidence, interpretation and provenance as supplied, and makes exact replay a no-op", () => {
  const repo = fixture();
  const input = answer();
  assert.deepEqual(repo.plan(input), { outcome: "append", observation: input });
  const { quote, occurredAt } = input.evidence;
  assert.deepEqual(repo.plan({ ...answer(), evidence: { occurredAt, quote } }), { outcome: "duplicate" });
  assert.equal(repo.count, 1);
});

it("accepts a canonical replay but conflicts if the stored record has an extra field", () => {
  const plan = planObservation(answer(), () => undefined);
  assert.ok(plan.outcome === "append");
  assert.deepEqual(planObservation(answer(), () => plan.observation), { outcome: "duplicate" });

  const storedRow = { ...plan.observation, storageColumn: true };
  assert.deepEqual(planObservation(answer(), () => storedRow), { outcome: "conflict", observationId: plan.observation.observationId });
});

it("takes an independent snapshot of nested accepted content", () => {
  const repo = fixture();
  const input = answer();
  repo.plan(input);
  input.evidence.quote = "A different answer.";
  input.interpretation.help = "none";
  input.provenance.source.messageId = "message-9";
  input.provenance.decisions.push("unrelated-task");
  assert.deepEqual(repo.find(input.occurrenceId), answer());
});

it("refuses each change at an already bound occurrence", async t => {
  const original = answer();
  const variants = [
    ["source revision", { ...original, revision: "saved-revision-4" }],
    ["observation ID", { ...original, observationId: "observation-9" }],
    ["canonical item", { ...original, itemId: "word-43" }],
    ["evidence", { ...original, evidence: { ...original.evidence, quote: "Vi el banco." } }],
    ["interpretation", { ...original, interpretation: { ...original.interpretation, help: "none" } }],
    ["provenance", { ...original, provenance: { ...original.provenance, decisions: ["extract-task-14", "code-override"] } }],
  ] as const;
  for (const [changed, input] of variants) {
    await t.test(changed, () => {
      const repo = fixture();
      repo.plan(original);
      assert.deepEqual(repo.plan(input), { outcome: "conflict", observationId: original.observationId });
      assert.deepEqual(repo.find(original.occurrenceId), original);
      assert.equal(repo.count, 1);
    });
  }
});

it("keeps distinct authorized occurrences even when they cite the same evidence", () => {
  const repo = fixture();
  const first = answer();
  const second = { ...answer(), occurrenceId: "attempt-18", observationId: "observation-9", itemId: "word-43" };
  assert.equal(repo.plan(first).outcome, "append");
  assert.equal(repo.plan(second).outcome, "append");
  assert.deepEqual(repo.find(first.occurrenceId), first);
  assert.deepEqual(repo.find(second.occurrenceId), second);
  assert.equal(repo.count, 2);
});
