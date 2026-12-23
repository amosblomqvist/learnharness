import assert from "node:assert/strict";
import { it } from "node:test";
import { planPoseBinding, type AuthorizedPoseBinding, type PoseSlot } from "../../../src/repository/words/pose-binding.ts";

const bench = { language: "es", kind: "word", form: "banco", formKey: "banco", meaning: "bench" } as const;
const first = { occurrenceId: "pose-9", slot: "target/0", itemId: "word-17", introduction: bench } as const;

function fixture() {
  const bindings: AuthorizedPoseBinding[] = [];
  const find = ({ occurrenceId, slot }: PoseSlot) => bindings.find(b => b.occurrenceId === occurrenceId && b.slot === slot);
  return {
    find,
    plan(input: AuthorizedPoseBinding) {
      const plan = planPoseBinding(input, find);
      if (plan.outcome === "append") bindings.push(plan.binding);
      return plan;
    },
    get count() { return bindings.length; },
  };
}

it("plans the authorized introduction and exact binding, then treats the same intent as a no-op", () => {
  const repo = fixture();
  assert.deepEqual(repo.plan(first), { outcome: "append", binding: first });
  assert.deepEqual(repo.plan({ ...first, introduction: { ...bench } }), { outcome: "duplicate" });
  assert.equal(repo.count, 1);
});

it("binds an existing item without introducing it and treats slots in one pose separately", () => {
  const repo = fixture();
  const firstSlot = { occurrenceId: "pose-12", slot: "target/0", itemId: "word-17" };
  const anotherSlot = { ...firstSlot, slot: "text/tokens/3", itemId: "word-21" };
  assert.deepEqual(repo.plan(firstSlot), { outcome: "append", binding: firstSlot });
  assert.deepEqual(repo.plan(anotherSlot), { outcome: "append", binding: anotherSlot });
  assert.deepEqual(repo.plan({ ...firstSlot }), { outcome: "duplicate" });
  assert.equal(repo.count, 2);
});

it("keeps distinct authorized homographs and does not retarget an older pose", () => {
  const repo = fixture();
  const second = { ...first, occurrenceId: "pose-10", itemId: "word-18", introduction: { ...bench, meaning: "bank" } };
  assert.equal(repo.plan(first).outcome, "append");
  assert.equal(repo.plan(second).outcome, "append");
  assert.deepEqual(repo.find(first), first);
  assert.deepEqual(repo.find(second), second);
  assert.deepEqual(repo.plan(first), { outcome: "duplicate" });
});

it("keeps same-form words with different IDs in separate slots of one pose", () => {
  const repo = fixture();
  const anotherSlot = { ...first, slot: "target/1", itemId: "word-18", introduction: { ...bench, meaning: "bank" } };
  assert.deepEqual(repo.plan(first), { outcome: "append", binding: first });
  assert.deepEqual(repo.plan(anotherSlot), { outcome: "append", binding: anotherSlot });
  assert.deepEqual(repo.find(first), first);
  assert.deepEqual(repo.find(anotherSlot), anotherSlot);
  assert.equal(repo.count, 2);
});

function assertConflict(original: AuthorizedPoseBinding, changed: AuthorizedPoseBinding) {
  const repo = fixture();
  repo.plan(original);
  assert.deepEqual(repo.plan(changed), { outcome: "conflict", itemId: original.itemId });
  assert.deepEqual(repo.find(original), original);
  assert.equal(repo.count, 1);
}

it("refuses changing the item ID of a bound slot", () => {
  assertConflict(first, { ...first, itemId: "word-18" });
});

it("refuses changing any one introduction field at a bound slot", async t => {
  const variations = [
    ["language", { ...bench, language: "pt" }],
    ["kind", { ...bench, kind: "expression" }],
    ["form", { ...bench, form: "Banco" }], // Same normalized key as banco.
    ["formKey", { ...bench, formKey: "different-key" }],
    ["meaning", { ...bench, meaning: "bank" }],
  ] as const;
  for (const [field, introduction] of variations) {
    await t.test(field, () => assertConflict(first, { ...first, introduction }));
  }
});

it("refuses adding an introduction to an existing reference", () => {
  const reference = { occurrenceId: first.occurrenceId, slot: first.slot, itemId: first.itemId };
  assertConflict(reference, first);
});

it("refuses dropping an introduction from an existing binding", () => {
  const reference = { occurrenceId: first.occurrenceId, slot: first.slot, itemId: first.itemId };
  assertConflict(first, reference);
});

it("copies the accepted introduction so changing the input cannot alter the binding", () => {
  const repo = fixture();
  const input = { ...first, introduction: { ...bench, meaning: "bench" } };
  repo.plan(input);
  input.introduction.meaning = "bank";
  assert.deepEqual(repo.find(first), first);
  assert.equal(repo.plan(input).outcome, "conflict");
});
