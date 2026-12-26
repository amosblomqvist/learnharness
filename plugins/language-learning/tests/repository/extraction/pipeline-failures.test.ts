// Failure counting, run status and assessment retries.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ModelCatalogResponse } from "learnharness-plugin-api";
import { type ErrorCode, pin, catalog, harness, resolveSame, user, teacher, freeRecall, dontKnow } from "./pipeline-harness.ts";
import { markForReview } from "../helpers.ts";

// The count is kept by the batch's first message, so it is read with batchStrikes.
it("counts rejected answers by the batch's first message, rejects the batch twice and skips it on the third failure", async t => {
  const h = await harness([user("u1", "hola"), teacher("a1", "¡Hola!")], () => { throw new Error("boom"); });
  t.after(h.dispose);
  await assert.rejects(h.deliver(), /boom/);
  assert.deepEqual(h.store.batchStrikes("chat1", "u1"), { failures: 1, crashes: 0 });
  assert.match(h.pipeline.status.lastError!, /retried/);
  await assert.rejects(h.deliver(), /boom/);
  await h.deliver(); // the third failure resolves, so the host marks the batch covered and goes on
  assert.equal(h.store.batchState("chat1", "u1,a1")?.outcome, "skipped");
  assert.deepEqual(h.store.batchStrikes("chat1", "u1"), { failures: 3, crashes: 0 });
  assert.match(h.pipeline.status.lastError!, /Skipped a batch after 3 failures/);
  await h.deliver();
  assert.equal(h.calls.length, 3, "a skipped batch delivered again costs no call");
  assert.equal(new Set(h.calls.map(c => c.requestId)).size, 3);
});

it("waits for models without counting a failure", async t => {
  const h = await harness([user("u1", "hola"), teacher("a1", "¡Hola!")], () => ({ items: [] }), { catalog: catalog(null, pin) });
  t.after(h.dispose);
  await assert.rejects(h.deliver(), /models/, "the batch stays uncovered");
  assert.equal(h.calls.length, 0);
  assert.equal(h.pipeline.status.waitingForModels, true);
  assert.equal(h.store.batchState("chat1", "u1,a1"), undefined);
});

it("retries a failed assessment on the next run", async t => {
  let fail = true;
  const h = await harness([user("u1", "no sé qué es perro"), user("u2", "y qué es perro?"), teacher("a1", "Perro is dog.")], (def, input) => {
    if (def === "extract-v1") return { items: [{ kind: "word", form: "perro", meaning: "dog", basis: "self_report", observations: [
      { message_id: "u1", claim: "dont_know", quote: "no sé qué es perro" }, { message_id: "u2", claim: "asked_meaning", quote: "qué es perro" }] }] };
    if (def === "assess-v1") { if (fail) throw new Error("nope"); return { level: "unknown", reason: "Said they don't know it.", cited_observation_ids: input.shownIds, meaning_addition: "pet" }; }
    throw new Error(def);
  });
  t.after(h.dispose);
  await h.deliver();
  const [item] = h.store.itemSummaries("es");
  assert.equal(h.store.currentAssessment(item!.id), undefined);
  assert.match(h.pipeline.status.lastError ?? "", /Assessing "perro" failed/);
  fail = false;
  await h.pipeline.assessNow();
  assert.equal(h.store.currentAssessment(item!.id)!.trigger, "threshold");
  assert.equal(h.pipeline.status.lastError, null, "the stale assessment error is gone");
  assert.equal(h.store.item(item!.id)!.meaning, "dog; pet");
});

it("status keeps the first error of a run even when a later batch in the same run succeeds", async t => {
  const h = await harness([user("u1", "hola"), teacher("a1", "¡Hola!"), user("u2", "adiós"), teacher("a2", "¡Adiós!")], (def, input) => {
    if (def === "extract-v1" && input.evidence.u1) throw new Error("boom");
    return { items: [] };
  });
  t.after(h.dispose);
  await h.pipeline.run(async () => {
    await assert.rejects(h.deliver(["u1", "a1"]));
    await h.deliver(["u2", "a2"]);
  });
  assert.equal(h.store.batchState("chat1", "u2,a2")?.outcome, "saved");
  assert.match(h.pipeline.status.lastError ?? "", /boom/);
  await h.deliver(["u2", "a2"], { batchId: "again" });
  assert.equal(h.pipeline.status.lastError, null, "a batch outside a run is a run of its own");
});

it("status clears an old error when the next run has none, including a catalog error", async t => {
  let catalogFails = true;
  const h = await harness([user("u1", "hola"), teacher("a1", "¡Hola!")], () => ({ items: [] }), {
    catalog: async () => { if (catalogFails) throw new Error("catalog down"); return { rolePins: { extractor: pin, auditor: pin } } as unknown as ModelCatalogResponse; },
  });
  t.after(h.dispose);
  await assert.rejects(h.deliver(), /catalog down/);
  assert.match(h.pipeline.status.lastError ?? "", /catalog down/);
  assert.equal(h.store.batchState("chat1", "u1,a1"), undefined, "a catalog error is not a failed try");
  const first = h.pipeline.status.lastRunAt;
  assert.ok(first, "a run that ended in an error still finished");
  catalogFails = false;
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  await h.deliver(); // already saved
  assert.equal(h.pipeline.status.lastError, null);
  assert.ok(h.pipeline.status.lastRunAt);
});

it("status does not count a run as finished while waiting for models", async t => {
  const h = await harness([user("u1", "hola"), teacher("a1", "¡Hola!")], () => ({ items: [] }), { catalog: catalog(null, pin) });
  t.after(h.dispose);
  await assert.rejects(h.deliver());
  assert.equal(h.pipeline.status.lastRunAt, null);
  assert.equal(h.pipeline.status.waitingForModels, true);
});

it("keeps a growing batch's count and counts no local fault and no failed model call: a run_error is retried at every try and never skips the batch", async t => {
  let mode: "reject" | "crash" | "storage" = "reject";
  const h = await harness([user("u1", "hola"), teacher("a1", "¡Hola!"), user("u2", "adiós"), teacher("a2", "¡Adiós!")], () => {
    if (mode === "reject") throw new Error("bad answer");
    throw Object.assign(new Error(mode === "crash" ? "worker crashed" : "disk full"), { code: mode === "crash" ? "run_error" : "storage_error" });
  });
  t.after(h.dispose);
  await assert.rejects(h.deliver(["u1", "a1"]), /bad answer/);
  await assert.rejects(h.deliver(["u1", "a1", "u2", "a2"]), /bad answer/, "the batch grew: a new batchId");
  assert.deepEqual(h.store.batchStrikes("chat1", "u1"), { failures: 2, crashes: 0 }, "the count follows the first message");
  mode = "storage";
  await assert.rejects(h.deliver(["u1", "a1", "u2", "a2"]), /disk full/);
  assert.deepEqual(h.store.batchStrikes("chat1", "u1"), { failures: 2, crashes: 0 }, "a storage error is not counted");
  mode = "crash";
  for (let i = 0; i < 4; i++) await assert.rejects(h.deliver(["u1", "a1", "u2", "a2"]), /worker crashed/);
  assert.equal(h.store.batchState("chat1", "u1,a1,u2,a2")?.outcome ?? null, null, "four failed model calls in a row do not skip it");
  assert.deepEqual(h.store.batchStrikes("chat1", "u1"), { failures: 2, crashes: 0 }, "a failed model call is not counted");
  assert.match(h.pipeline.status.lastError!, /A batch could not be processed and will be retried: .*worker crashed/);
  assert.deepEqual([...h.store.skippedBatches()], []);
  mode = "reject";
  await h.deliver(["u1", "a1", "u2", "a2"]);
  assert.equal(h.store.batchState("chat1", "u1,a1,u2,a2")?.outcome, "skipped", "a third rejected answer still skips it");
  assert.match(h.pipeline.status.lastError!, /Skipped a batch after 3 failures/);
});

const outage = (code: ErrorCode) => Object.assign(new Error(`provider ${code}`), { code });

it("does not count an outage, a timeout or a cancelled call toward the three failures", async t => {
  let down: ErrorCode | null = "run_error";
  const h = await harness([user("u1", "我把书放在桌子上"), teacher("a1", "很好！")], () => { if (down) throw outage(down); return { items: [] }; });
  t.after(h.dispose);
  for (const code of ["run_error", "timeout", "storage_error", "interrupted", "cancelled"] as const) {
    down = code;
    await assert.rejects(h.deliver(), new RegExp(code));
  }
  console.log("after five outages:", h.store.batchState("chat1", "u1,a1"));
  assert.equal(h.store.batchState("chat1", "u1,a1"), undefined, "no failed try counted, the batch is still waiting");
  assert.match(h.pipeline.status.lastError!, /will be retried/);
  down = null;
  await h.deliver();
  assert.equal(h.store.batchState("chat1", "u1,a1")?.outcome, "saved");
});

it("stops assessing an item after three rejected answers and tries again when it gets a new observation", async t => {
  let mode: "reject" | "outage" | "ok" = "reject";
  const messages: unknown[] = [user("u1", "我不知道“把”怎么用"), user("u1b", "真的不知道"), teacher("a1", "“把”把宾语放在动词前面。")];
  const h = await harness(messages, (def, input) => {
    if (def === "resolve-v1") return resolveSame(input);
    if (def === "extract-v1") return dontKnow(Object.keys(input.evidence));
    if (def === "assess-v1") {
      if (mode === "reject") throw new Error("nope");
      if (mode === "outage") throw outage("run_error");
      return { level: "unknown", reason: "Said they don't know it.", cited_observation_ids: input.shownIds };
    }
    throw new Error(def);
  });
  t.after(h.dispose);
  const assessCalls = () => h.calls.filter(c => c.definitionId === "assess-v1").length;
  await h.deliver();
  await h.pipeline.assessNow();
  assert.match(h.pipeline.status.lastError!, /will be retried/);
  await h.pipeline.assessNow();
  assert.equal(assessCalls(), 3);
  assert.match(h.pipeline.status.lastError!, /waits for new evidence/);
  await h.pipeline.assessNow();
  await h.pipeline.assessNow();
  console.log("assess calls after five runs:", assessCalls());
  assert.equal(assessCalls(), 3, "no fourth try without new evidence");
  assert.equal(h.pipeline.status.lastError, null, "a waiting item is not an error of the run");

  // A new observation gives the item three fresh tries; an outage uses none of them.
  messages.push(user("u2", "还是不知道"), teacher("a2", "再看一个例子。"));
  mode = "outage";
  await h.deliver(["u2", "a2"]);
  for (let i = 0; i < 3; i++) await h.pipeline.assessNow();
  assert.equal(assessCalls(), 7, "tried on every run during the outage");
  mode = "ok";
  await h.pipeline.assessNow();
  const [item] = h.store.itemSummaries("es");
  assert.equal(h.store.currentAssessment(item!.id)!.level, "unknown");
});

it("assesses a word marked for a fresh assessment once with no new evidence, as a contradiction, clears its mark, and stops after three rejected answers", async t => {
  let reject = false;
  const h = await harness([teacher("a1", "¿Cómo se dice house? ¿Y dog?"), user("u1", "casa"), user("u2", "perro"), teacher("a2", "¡Bien!")], (def, input) => {
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "casa", meaning: "house", basis: "tested", observations: [freeRecall("u1", "casa")] },
      { kind: "word", form: "perro", meaning: "dog", basis: "tested", observations: [freeRecall("u2", "perro")] },
    ] };
    if (def === "assess-v1") { if (reject) throw new Error("nope"); return { level: "produces", reason: "Produced it unaided.", cited_observation_ids: input.shownIds }; }
    throw new Error(def);
  });
  t.after(h.dispose);
  await h.store.saveSettings({ ...h.store.settings(), threshold: 1 });
  await h.deliver();
  const id = (form: string) => h.store.itemByKey("es", form)!.id;
  const assessed = (form: string) => h.calls.filter(c => c.definitionId === "assess-v1" && c.input.item.form === form).length;
  assert.deepEqual([assessed("casa"), assessed("perro"), h.store.assessments(id("casa")).length], [1, 1, 1]);

  markForReview(h.store, [id("casa")]);
  await h.pipeline.assessNow();
  assert.equal(assessed("casa"), 2, "the marked word is assessed with no new evidence");
  assert.equal(assessed("perro"), 1, "an unmarked word with no new evidence is not");
  const fresh = h.store.currentAssessment(id("casa"))!;
  assert.equal(fresh.trigger, "contradiction");
  assert.equal(fresh.last_observation_id, h.store.assessments(id("casa"))[1]!.last_observation_id, "the same evidence as before");
  assert.deepEqual(h.store.markedForReview(), [], "the mark is cleared");
  await h.pipeline.assessNow();
  assert.equal(assessed("casa"), 2, "once only");

  reject = true;
  markForReview(h.store, [id("perro")]);
  for (let i = 0; i < 5; i++) await h.pipeline.assessNow();
  assert.equal(assessed("perro"), 4, "three rejected tries, then it waits");
  assert.deepEqual(h.store.markedForReview(), [id("perro")], "a mark stays until an assessment is saved");
});

it("commits nothing from a batch the host revoked while the extractor was at work", async t => {
  const revoke = new AbortController();
  const h = await harness([user("u1", "Bebo té."), teacher("a1", "Bien.")], () => {
    revoke.abort();
    return { items: [{ kind: "word", form: "beber", meaning: "to drink", basis: "tested", observations: [freeRecall("u1", "Bebo")] }] };
  });
  t.after(h.dispose);
  await assert.rejects(h.deliver(undefined, { signal: revoke.signal }), { name: "AbortError" });
  assert.equal(h.store.batchState("chat1", "u1,a1"), undefined);
  assert.deepEqual(h.store.itemsIn("es"), []);
});
