import { acceptedTranscript } from "../../../src/repository/extraction/transcript.ts";
import { closed, dismissed, occurrence, posed } from "../practice-messages.ts";
// Batch selection, the open tail, dedupe and the processed record.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { lookup, createTools } from "../../../src/repository/tools.ts";
import { validateExtract, type ExtractInput } from "../../../src/repository/extraction/workers/extract.ts";
import { tempStore } from "../helpers.ts";
import { harness, resolveSame, user, teacher, freeRecall, acceptedConclusions } from "./pipeline-harness.ts";

it("extracts, saves and assesses on contradiction", async t => {
  const h = await harness([teacher("a1", "¿Cómo se dice house?"), user("u1", "Es casa"), user("u2", "Y voy al mercado"), teacher("a2", "¡Bien!")], (def, input) => {
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "Casa", meaning: "house", basis: "tested", observations: [freeRecall("u1", "casa", "Es casa")] },
      { kind: "word", form: "mercado", meaning: "market", basis: "incidental", observations: [freeRecall("u2", "mercado", "al mercado")] },
    ] };
    if (def === "assess-v1") return { level: "produces", reason: "Produced it unaided.", cited_observation_ids: input.shownIds };
    throw new Error(`unexpected ${def}`);
  });
  t.after(h.dispose);
  await h.deliver();
  const items = h.store.itemSummaries("es");
  assert.deepEqual(items.map(i => i.form), ["Casa"]); // incidental + new → dropped
  assert.equal(h.store.batchState("chat1", "a1,u1,u2,a2")?.outcome, "saved");
  const current = h.store.currentAssessment(items[0]!.id)!;
  assert.equal(current.level, "produces");
  assert.equal(current.trigger, "contradiction");
  assert.equal(current.model, "fake/cheap");
  assert.deepEqual(h.store.citations(current.id), [1]);
  assert.equal(h.store.allObservations(items[0]!.id)[0]!.occurred_at, new Date(1_763_200_000_000).toISOString());
  assert.equal(h.calls[0]!.input.evidence.a1, undefined); // teacher lines are never evidence
});

it("returns validation errors to the model", () => {
  const input: ExtractInput = { language: "es", languageName: "Spanish", candidateIds: [], evidence: { u1: "Es casa" } };
  assert.throws(() => validateExtract({ items: [{ kind: "word", form: "casa", meaning: "house", basis: "tested", observations: [freeRecall("a1", "casa")] }] }, input), /not a learner line/);
  assert.throws(() => validateExtract({ items: [{ kind: "expression", form: "ser + adjective", meaning: "be", basis: "tested", observations: [freeRecall("u1", "Es", "Es casa")] }] }, input),
    /form has a slot \("\+"\)/);
  assert.throws(() => validateExtract({ items: [{ kind: "word", form: "casa", meaning: "h", basis: "tested", observations: [freeRecall("u1", "cosa", "Es cosa")] }] }, input), /copied exactly/);
  assert.throws(() => validateExtract({ items: [{ kind: "grammar", form: "ser", meaning: "h", basis: "tested",
    observations: [{ message_id: "u1", claim: "knows", task: "options", quote: "casa" }] }] }, input), /word or expression[\s\S]*claim has no/);
  validateExtract({ items: [{ kind: "word", form: "casa", meaning: "h", basis: "self_report", observations: [{ message_id: "u1", claim: "asked_meaning", quote: "casa" }] }] }, input);
});

it("extracts a batch of any size and makes no call for an evidence-free batch", async t => {
  const h = await harness([teacher("a1", "Hola, ¿qué tal?"), user("u1", "bien"), teacher("a2", "¡Qué bien!")], () => ({ items: [] }));
  t.after(h.dispose);
  await h.deliver(["a1"]);
  assert.equal(h.calls.length, 0);
  assert.equal(h.store.batchState("chat1", "a1")?.outcome, "saved");
  await h.deliver(["u1", "a2"]);
  assert.equal(h.calls.length, 1);
});

it("tools: none outside the language kinds; lookup shows newer observations", async t => {
  const { store, dispose } = await tempStore(); t.after(dispose);
  assert.deepEqual(createTools(store, null, "teacher"), []);
  assert.deepEqual(createTools(store, { language: "es", shape: "lesson" }, "teacher").map(tool => tool.name), ["lookup_items"]);
  const ev = (message_id: string, outcome: string, used: string) => ({ modality: "wrote", task: "cued_recall", help: "none", outcome, claim: null, used_form: used, quote: used,
    fix: outcome === "right" ? null : "x", chat_id: "c1", message_id, occurred_at: `2026-11-1${message_id.slice(1)}T00:00:00.000Z` });
  const mk = (ref: string, form: string) => ({ ref, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  await store.saveBatch("c1", "m1", [mk("a", "casa"), mk("b", "perro"), mk("c", "gato")],
    [{ ...ev("m1", "right", "casa"), item_ref: "a" }, { ...ev("m2", "right", "perro"), item_ref: "b" }, { ...ev("m3", "right", "gato"), item_ref: "c" }]);
  const casa = store.itemByKey("es", "casa");
  await store.saveAssessment({ item_id: casa!.id, level: "produces", reason: "ok", weak_points: null, trigger: "threshold", model: "m", last_observation_id: 1, created_at: "2026-11-15T00:00:00.000Z" }, [1], undefined);
  await store.saveBatch("c1", "m4", [], [{ ...ev("m4", "wrong", "caza"), item_id: casa!.id }]);
  const looked = lookup(store, "es", ["Casa", "mesa"]);
  assert.equal(looked.items[0]!.level, "produces");
  assert.equal((looked.items[0] as any).observations_since_assessment.length, 1);
  assert.deepEqual(looked.not_found, ["mesa"]);
});

it("carries a batch's open tail into the next batch", async t => {
  const h = await harness([teacher("a1", "¿Cómo se dice house?"), user("u1", "Es casa")], (def, input) => {
    if (def === "extract-v1") return { items: [] };
    throw new Error(def);
  });
  t.after(h.dispose);
  await h.deliver();
  assert.equal(h.calls.length, 0); // a1 alone has no evidence; u1 waits for the reply
  assert.equal(h.store.batchState("chat1", "a1,u1")?.outcome, "saved", "the host may mark the batch covered");
  h.record.messages = [...h.record.messages, teacher("a2", "¡Muy bien!")] as unknown as ChatRecord["messages"];
  await h.deliver(["a2"]);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(Object.keys(h.calls[0]!.input.evidence), ["u1"]);
  assert.match(String(h.calls[0]!.input.evidence.u1), /Es casa/);
  assert.match(h.calls[0]!.prompt, /TEACHER \[a1\] ¿Cómo se dice house\?/, "the message before the tail is context");
});

it("renders a batch against the whole session: a question posed in an earlier batch reaches its answer", async t => {
  const h = await harness([
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "¿Cómo se dice house?", target: [{ form: "casa" }] } }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [], details: { kind: "quiz", text: "casa" }, isError: false, timestamp: 2 },
    teacher("a2", "¡Bien!"),
  ], def => {
    if (def === "extract-v1") return { items: [] };
    throw new Error(def);
  });
  t.after(h.dispose);
  await h.deliver(["a1"]);
  assert.equal(h.calls.length, 0, "a question alone is an open position");
  await h.deliver(["r1", "a2"]);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0]!.input.evidence, { r1: "casa" });
  assert.match(h.calls[0]!.prompt, /QUESTION \[q1\] \(quiz\)/);
  assert.match(h.calls[0]!.prompt, /ANSWER \[r1\] to \[q1\] casa/);
});

it("reads the language from the session kind", async t => {
  const h = await harness([user("u1", "我的碗"), teacher("a1", "很好！")], def => {
    if (def === "extract-v1") return { items: [{ kind: "word", form: "碗", meaning: "bowl", basis: "tested", observations: [freeRecall("u1", "碗", "我的碗")] }] };
    return { level: "produces", reason: "ok", cited_observation_ids: [1] };
  });
  t.after(h.dispose);
  await h.deliver(undefined, { sessionKindId: "language-learning:zh-lesson" });
  assert.equal(h.calls[0]!.input.language, "zh");
  assert.deepEqual(h.store.itemSummaries("zh").map(i => i.form), ["碗"]);
  assert.deepEqual(h.store.itemSummaries("es"), []);
});

it("adds no second observation or rating when an edited message comes back under a new batchId", async t => {
  const h = await harness([user("u1", "Es casa"), teacher("a1", "¡Bien!")], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [{ kind: "word", form: "casa", meaning: "house", basis: "tested", observations: [freeRecall("u1", "casa", "Es casa")] }] };
    return { level: "produces", reason: "ok", cited_observation_ids: [1] };
  });
  t.after(h.dispose);
  await h.deliver();
  const [item] = h.store.itemSummaries("es");
  const schedule = { ...h.store.schedule(item!.id)! };
  await h.deliver(undefined, { batchId: "edited" });
  await h.deliver(); // and the first batch delivered again
  assert.equal(h.calls.filter(c => c.definitionId === "extract-v1").length, 1, "a message a saved batch read is not read again, whatever batch it comes back in");
  assert.equal(h.store.allObservations(item!.id).length, 1);
  assert.deepEqual({ ...h.store.schedule(item!.id)! }, schedule);
});

it("rejects two observations of one item from the same message", () => {
  const input: ExtractInput = { language: "es", languageName: "Spanish", candidateIds: [], evidence: { u1: "no sé qué es perro", u2: "perro" } };
  assert.throws(() => validateExtract({ items: [{ kind: "word", form: "perro", meaning: "dog", basis: "self_report", observations: [
    { message_id: "u1", claim: "dont_know", quote: "no sé qué es perro" }, { message_id: "u1", claim: "asked_meaning", quote: "qué es perro" }] }] }, input),
  /two observations from message u1/);
  validateExtract({ items: [{ kind: "word", form: "perro", meaning: "dog", basis: "self_report", observations: [
    { message_id: "u1", claim: "dont_know", quote: "no sé qué es perro" }, freeRecall("u2", "perro")] }] }, input);
});

it("keeps one observation per item and message when two entries land on the same item", async t => {
  const h = await harness([user("u1", "Es casa, la casa"), teacher("a1", "¡Bien!")], def => {
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "casa", meaning: "house", basis: "tested", observations: [freeRecall("u1", "casa", "Es casa")] },
      { kind: "word", form: "Casa", meaning: "home", basis: "tested", observations: [freeRecall("u1", "casa", "la casa")] },
    ] };
    return { level: "produces", reason: "ok", cited_observation_ids: [1] };
  });
  t.after(h.dispose);
  await h.deliver();
  const items = h.store.itemSummaries("es");
  assert.equal(items.length, 1);
  assert.deepEqual(h.store.allObservations(items[0]!.id).map(o => o.quote), ["Es casa"]);
});

// A local fault is not the extractor's rejection, so it is retried and never counted.
it("retries a batch from a session kind that is not a language kind without counting it", async t => {
  const h = await harness([user("u1", "hola"), teacher("a1", "Hola.")], () => ({ items: [] }));
  t.after(h.dispose);
  for (const kind of ["teach", "language-learning:notes", "other-plugin:es-lesson", "teach", "teach"])
    await assert.rejects(h.deliver(undefined, { sessionKindId: kind }), /not a language session kind/, kind);
  assert.equal(h.store.batchState("chat1", "u1,a1"), undefined, "never skipped");
  assert.deepEqual(h.store.batchStrikes("chat1", "u1"), { failures: 0, crashes: 0 });
  assert.equal(h.calls.length, 0);
});

it("extracts nothing for a language that is not on the languages list, and counts nothing", async t => {
  const h = await harness([user("u1", "hola"), teacher("a1", "¡Hola!")], () => ({ items: [] }), { languages: ["fr"] });
  t.after(h.dispose);
  await assert.rejects(h.deliver(), /es is not on the languages list/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.pipeline.status.lastError, null, "a paused language is not an error");
  assert.deepEqual(h.store.batchStrikes("chat1", "u1"), { failures: 0, crashes: 0 });
  await h.store.saveSettings({ ...h.store.settings(), languages: ["fr", "es"] });
  await h.deliver();
  assert.equal(h.store.batchState("chat1", "u1,a1")?.outcome, "saved", "putting the language back resumes");
});

it("treats a dismissed question as no evidence and makes no extract call for it", async t => {
  // Host shape: dismissedAnswer (src/core/question-core.ts:773) saved by newAnswerResult (src/core/native-messages.ts:251):
  // content is the compact JSON, details the full answer.
  const h = await harness([
    { id: "a1", role: "assistant", content: [{ type: "text", text: "Una pregunta." }, { type: "toolCall", id: "q1", name: "quiz", arguments: { question: "house?" } }], stopReason: "toolUse", timestamp: 1 },
    { id: "r1", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: JSON.stringify({ kind: "quiz", dismissed: true }) }],
      details: { kind: "quiz", questionText: "house?", dontKnow: false, answers: [], dismissed: true, answeredAt: "2026-11-18T00:00:00Z" }, isError: false, timestamp: 2 },
    teacher("a2", "No pasa nada, seguimos."),
  ], () => ({ items: [] }));
  t.after(h.dispose);
  await h.deliver();
  console.log("worker calls:", h.calls.map(c => c.definitionId), "evidence sent:", JSON.stringify(h.calls[0]?.input.evidence));
  assert.equal(h.calls.length, 0);
});

it("does not count text made only of invisible characters as content", async t => {
  const invisible = "\u200B\u2060\uFEFF\u3164";
  let error = "accepted";
  try {
    validateExtract({ items: [{ kind: "word", form: invisible, meaning: invisible, basis: "tested", observations: [freeRecall("u1", "casa", "Es casa")] }] },
      { language: "es", languageName: "Spanish", candidateIds: [], evidence: { u1: "Es casa" } });
  } catch (e) { error = (e as Error).message; }
  console.log("validator said:", error);
  assert.match(error, /form is empty/);
  assert.match(error, /meaning is empty/);
  // A learner message with nothing to read is not evidence, so the batch costs no extract call.
  const h = await harness([teacher("a1", "Hola."), user("u1", invisible), teacher("a2", "¿Sigues ahí?")], () => ({ items: [] }));
  t.after(h.dispose);
  await h.deliver();
  console.log("worker calls:", h.calls.length);
  assert.equal(h.calls.length, 0);
});

it("records every message of a saved batch as processed", async t => {
  const h = await harness([teacher("a1", "¿Cómo se dice house?"), user("u1", "Es casa"), teacher("a2", "¡Bien!")], (def, input) => {
    if (def === "extract-v1") return { items: [{ kind: "word", form: "casa", meaning: "house", basis: "tested", observations: [freeRecall("u1", "casa", "Es casa")] }] };
    return { level: "produces", reason: "ok", cited_observation_ids: input.shownIds };
  });
  t.after(h.dispose);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(h.store.itemSummaries("es").length, 1, "the batch is saved");
  for (const id of ["a1", "u1", "a2"]) assert.equal(h.store.processedMessage("chat1", id), true, id);
});

it("finishes a save that stopped part way before asking the extractor anything", async t => {
  let fail = true;
  const h = await harness([user("u1", "Es casa"), teacher("a1", "¡Bien!")], (def, given) => (def === "extract-v1"
    ? { items: [{ kind: "word", form: "casa", meaning: "house", basis: "tested", observations: [freeRecall("u1", "casa", "Es casa")] }] }
    : def === "resolve-v1" ? resolveSame(given) : { level: "produces", reason: "ok", cited_observation_ids: given.shownIds }), {
    storage: real => ({ withWriteScope: (write, options) => real.withWriteScope(scope => write({ ...scope,
      appendJsonl(target, rows) {
        if (fail && target === "repository/observations.jsonl") { fail = false; throw new Error("disk trouble"); }
        scope.appendJsonl(target, rows);
      } }), options) }),
  });
  t.after(h.dispose);
  await assert.rejects(h.deliver());
  // The host sends it again, grown by what was said since, so under another batchId.
  h.record.messages = [...h.record.messages, user("u2", "gracias") as never];
  await h.deliver();
  const extracts = h.calls.filter(c => c.definitionId === "extract-v1");
  assert.equal(extracts.length, 1, "nothing left to ask about: u2 is an open tail");
  const [item] = h.store.itemSummaries("es");
  assert.equal(h.store.allObservations(item!.id).length, 1);
});

it("reads the end of a practice question only when the host accepted it", async t => {
  const verdict = { outcome: "correct", rung: "none", missClass: "none" } as const;
  const messages = [
    { id: "p1", role: "toolResult", toolCallId: "p", toolName: "problem", content: [], isError: false, timestamp: 1, ...posed({ problemId: "g1", pluginId: "language-learning", typeId: "drill", input: {} }) },
    { id: "c1", role: "toolResult", toolCallId: "c", toolName: "conclude_problem", content: [], isError: false, timestamp: 1, ...closed("g1", verdict) },
    teacher("t1", "Bien."),
  ];
  const accepted = acceptedTranscript({ messages: messages as never, context: { messages: messages as never, batchMessageIndexes: [], batchMessageFingerprints: [], practiceConclusions: [] } });
  assert.equal("lhPracticeClose" in accepted[1]!, false, "a close the host did not name is dropped");
  const named = acceptedTranscript({ messages: messages as never, context: { messages: messages as never, batchMessageIndexes: [], batchMessageFingerprints: [], practiceConclusions: acceptedConclusions(messages) } });
  assert.equal("lhPracticeClose" in named[1]!, true);
});

it("ends a question on a dismissal only when it names the posed question, and reads only the answers the host admits", () => {
  const contract = { problemId: "g1", pluginId: "language-learning", typeId: "drill", contractVersion: 1 };
  const submissionSchema = { type: "object", properties: { text: { type: "string", pattern: "\\S" } }, required: ["text"], additionalProperties: false };
  const submission = (id: string, changed: object = {}, stamp: object = occurrence("g1")) => ({ id, role: "custom", customType: "plugin-problem-submission", content: "", display: true, timestamp: 1,
    details: { kind: "plugin-problem-submission", ...contract, submission: { text: "x" }, thinking: "", submittedAt: "2026-11-18T00:00:00Z", ...changed }, lhPracticeAttempt: stamp });
  const call = (problemId: string, stopReason = "toolUse") => ({ id: `${problemId}-call`, role: "assistant", stopReason, timestamp: 1,
    content: [{ type: "toolCall", id: `${problemId}-tool`, name: "drill", arguments: {} }] });
  const result = (id: string, problemId: string) => ({ id, role: "toolResult", toolCallId: `${problemId}-tool`, toolName: "drill", content: [], isError: false, timestamp: 1,
    ...posed({ protocolVersion: 2, ...contract, problemId, input: {}, submissionSchema }) });
  const pose = (id: string, problemId: string) => [call(problemId), result(id, problemId)];
  const read = (...saved: (object | object[])[]) => { const messages = saved.flat(); return acceptedTranscript({ messages: messages as never,
    context: { messages: messages as never, batchMessageIndexes: [], batchMessageFingerprints: [], practiceConclusions: [] } })
    .slice(1).map(m => (m as { customType?: string }).customType === "plugin-problem-submission" ? `answer ${m.id}` : (m as { customType?: string }).customType ?? m.id); };
  const refused = [submission("s2", {}, occurrence("g2")), submission("s3", { contractVersion: 2 }), submission("s4", { submission: { text: " " } }),
    submission("s5", { submission: { text: "x", extra: 1 } }), submission("s6", { submittedAt: undefined }),
    submission("s7", { processing: { result: 1, error: "x" } }), submission("s8", { processing: {} }),
    submission("s9", { images: { thinking: [{ type: "image", mimeType: "image/png", data: "not base64" }] } })];
  const graded = submission("s0", { processing: { error: "no grade" }, images: { thinking: [{ type: "image", mimeType: "image/png", data: "aGk=" }] } });
  assert.deepEqual(read(pose("p1", "g1"), graded, submission("s1"), ...refused, dismissed("k1", "g1")),
    ["p1", "answer s0", "answer s1", ...refused.map(() => "unadmitted-submission"), "selected-practice-dismissed"]);
  // A result whose call did not end in a clean tool use is no pose.
  assert.equal(read(call("g1", "aborted"), result("p1", "g1"), dismissed("k1", "g1")).at(-1), "unadmitted-dismissal");
  // Another occurrence, a second pose while one is open, and an id used twice end nothing.
  const wrong = { ...dismissed("k1", "g1"), details: { problemId: "g1", occurrence: occurrence("g2") } };
  assert.equal(read(pose("p1", "g1"), wrong).at(-1), "unadmitted-dismissal");
  assert.equal(read(pose("p1", "g1"), pose("p2", "g2"), dismissed("k2", "g2")).at(-1), "unadmitted-dismissal");
  assert.equal(read(pose("p1", "g1"), dismissed("k1", "g1"), dismissed("k1", "g1")).at(-1), "unadmitted-dismissal");
});

it("keeps the same batch of two chats apart", async t => {
  const h = await harness([], () => ({ items: [] }));
  t.after(h.dispose);
  await h.store.saveBatch("one", "same", [], [], [], ["m1"]);
  await h.store.saveBatch("two", "same", [], [], [], ["m1"]);
  assert.equal(h.store.processedMessage("two", "m1"), true);
});
