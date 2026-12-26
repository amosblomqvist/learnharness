// Typed tasks and correction scenes.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { nextTest } from "../../../src/repository/tools.ts";
import { harness, teacher, freeRecall, bounds } from "./pipeline-harness.ts";

it("sets a typed task's modality and task from its kind and saves the kind as the question form, for the declared items", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      // The extractor guesses "options" (and "read" on the construction); the declared item takes the kind's task, and
      // "wrote" on the construction. On the recall the extractor's "wrote" stands: the learner typed the language.
      { id: given.candidateIds[0], basis: "tested", observations: [
        { message_id: "r1", modality: "wrote", task: "options", help: "none", outcome: "right", used_form: "米饭", quote: "米饭" },
        { message_id: "r2", modality: "read", task: "options", help: "none", outcome: "partial", used_form: "米饭", quote: "米饭", fix: "一碗米饭" },
      ] },
      { id: given.candidateIds[1], basis: "self_report", observations: [{ message_id: "r3", claim: "dont_know", quote: '(pressed "I don\'t know")' }] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [rice, bowl] } = await h.store.saveBatch("old", "x1", [
    { ref: "a", language: "es", kind: "word", form: "米饭", form_key: "米饭", meaning: "rice" }, { ref: "b", language: "es", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" }], [
    { ...freeRecall("x1", "米饭"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never,
    { ...freeRecall("x2", "碗"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "b" } as never,
  ]);
  const pose = (id: string, kind: string, target: unknown) => ({ id: `a-${id}`, role: "assistant", content: [{ type: "toolCall", id, name: "typed_question", arguments: {} }], stopReason: "toolUse", timestamp: 1,
    lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: { kind, target, correctAnswer: "我要一碗米饭", explanation: "." } } } } });
  const reply = (id: string, call: string, answer: unknown) => ({ id, role: "toolResult", toolCallId: call, toolName: "typed_question", content: [], isError: false, timestamp: 1_763_200_000_000,
    details: { kind: "plugin-question", questionId: `q-${call}`, pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer } });
  h.record.messages = [
    pose("c1", "recall", [{ id: rice }]), reply("r1", "c1", { text: "米饭" }), teacher("t1", "对。"),
    pose("c2", "construction", [{ id: rice }]), reply("r2", "c2", { text: "我要米饭" }), teacher("t2", "差一点。"),
    pose("c3", "recall", [{ id: bowl }]), reply("r3", "c3", { dontKnow: true }), teacher("t3", "碗 = bowl."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const byMessage = (item: number) => new Map(h.store.allObservations(item).map(o => [o.message_id, o]));
  const r = byMessage(rice!);
  assert.deepEqual([r.get("r1")!.modality, r.get("r1")!.task, r.get("r1")!.question_form], ["wrote", "cued_recall", "recall"]);
  assert.deepEqual([r.get("r2")!.modality, r.get("r2")!.task, r.get("r2")!.question_form], ["wrote", "free_recall", "construction"]);
  const b = byMessage(bowl!).get("r3")!;
  assert.deepEqual([b.claim, b.modality, b.task, b.question_form], ["dont_know", null, null, "recall"], "a claim keeps no modality or task, and carries the form");
});

it("takes a typed recall task's modality from the extractor: a meaning typed in English is read, so it neither lifts the level cap nor passes write_cued", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ kind: "word", form: "面", meaning: "noodles", basis: "tested", observations: [
      { message_id: "r1", modality: "read", task: "free_recall", help: "none", outcome: "right", used_form: "I want a bowl of noodles", quote: "I want a bowl of noodles" },
    ] }] };
    return { level: "produces", reason: "Understands the sentence.", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  await h.store.saveSettings({ ...h.store.settings(), threshold: 1 }); // one answer is enough to assess
  h.record.messages = [
    { id: "a-c1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "typed_question", arguments: {} }], stopReason: "toolUse", timestamp: 1,
      lhQuestions: { "0": { questionId: "q-c1", pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach",
        input: { question: "Type what 我要一碗面 means.", type: "check", nodeId: "n1", payload: { kind: "recall", target: [{ form: "面" }], correctAnswer: "I want a bowl of noodles.", explanation: "." } } } } },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "typed_question", content: [], isError: false, timestamp: 1_763_200_000_000,
      details: { kind: "plugin-question", questionId: "q-c1", pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer: { text: "I want a bowl of noodles" } } },
    teacher("t1", "对。"),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const noodles = h.store.itemByKey("es", "面")?.id;
  const saved = h.store.allObservations(noodles!).find(o => o.message_id === "r1")!;
  assert.deepEqual([saved.modality, saved.task, saved.question_form], ["read", "cued_recall", "recall"], "code sets the task and form; the extractor's read stands");
  assert.equal(bounds(h.store, noodles!).highest, "understands", "a meaning typed in English sits at read_pick, so the ceiling is not produces");
  assert.equal(h.store.currentAssessment(noodles!)!.level, "understands", "the cap stops produces at understands");
  assert.equal(nextTest(h.store.datedAttempts(noodles!)).form, "write_cued", "no write_cued pass");
});

/** A correction scene after an answer, as the host saves it. */
const scenePose = (id: string, moment: string, target: unknown) => ({ id: `a-${id}`, role: "assistant", content: [{ type: "toolCall", id, name: "correction_scene", arguments: {} }], stopReason: "toolUse", timestamp: 1,
  lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId: "correction-scene", label: "Scene", variant: "teach", input: { question: "En el bar", type: "check", nodeId: "n1", payload: {
    moment, target, language: "es",
    learnerLine: moment === "unnatural" ? { kind: "wrote", text: "Quiero un café.", awkwardPart: "Quiero" } : { kind: "written_for", text: "¿Cortado? ¿Qué es?" },
    learnerLineAt: 0, speakers: [{ role: "Camarero" }],
    lines: [{ speaker: "Camarero", text: "¿Me pone un café? Claro.", naturalPart: "¿Me pone", why: "." }, { speaker: "Camarero", text: "¿Y para su amiga?" }],
    naturalForms: ["¿Me pone un café?"], turn: "Pide un té.", correctAnswer: "¿Me pone un té?", explanation: "." } } } } });

const sceneReply = (id: string, call: string, answer: unknown) => ({ id, role: "toolResult", toolCallId: call, toolName: "correction_scene", content: [], isError: false, timestamp: 1_763_300_000_000,
  details: { kind: "plugin-question", questionId: `q-${call}`, pluginId: "language-learning", typeId: "correction-scene", contractVersion: 1, answer } });

it("saves the reply in a correction scene as a helped typed sentence, never a pass, and leaves the unnatural answer's pass standing", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [
      // The unnatural answer is right and unaided; the extractor puts both wordings in usage.
      { message_id: "r1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "café", quote: "Quiero un café", usage: "unnatural: Quiero un café; natural: ¿Me pone un café?" },
      // The extractor calls the scene's reply unaided; the code saves it as after a correction.
      { message_id: "r2", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "café", quote: "¿Me pone un café?" },
    ] }] };
    return { level: "produces", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }], []);
  const cafe = h.store.itemByKey("es", "café")?.id;
  const typedPose = { id: "a-c1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "typed_question", arguments: {} }], stopReason: "toolUse", timestamp: 1,
    lhQuestions: { "0": { questionId: "q-c1", pluginId: "language-learning", typeId: "typed", label: "Typed task", variant: "teach", input: { question: "Pide un café.", type: "check", nodeId: "n1", payload: { kind: "construction", target: [{ id: cafe }], correctAnswer: "¿Me pone un café?", explanation: "." } } } } };
  const typedReply = { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "typed_question", content: [], isError: false, timestamp: 1_763_200_000_000,
    details: { kind: "plugin-question", questionId: "q-c1", pluginId: "language-learning", typeId: "typed", contractVersion: 1, answer: { text: "Quiero un café." } } };
  h.record.messages = [
    typedPose, typedReply, scenePose("c2", "unnatural", [{ id: cafe }]), sceneReply("r2", "c2", { text: "¿Me pone un café?" }), teacher("t2", "¡Bien!"),
  ] as unknown as ChatRecord["messages"];
  const scheduleAfterAnswer = () => h.store.schedule(cafe!);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const saved = new Map(h.store.allObservations(cafe!).map(o => [o.message_id, o]));
  assert.deepEqual([saved.get("r1")!.outcome, saved.get("r1")!.help, saved.get("r1")!.usage], ["right", "none", "unnatural: Quiero un café; natural: ¿Me pone un café?"]);
  const reply = saved.get("r2")!;
  assert.deepEqual([reply.help, reply.modality, reply.task, reply.question_form], ["after_correction", "wrote", "free_recall", "construction"], "help set by code, a typed sentence");
  assert.equal(scheduleAfterAnswer()!.reps, 1, "only the unaided answer rated: the reply moves no schedule");
  assert.deepEqual(h.store.datedAttempts(cafe!).filter(a => a.help === "none").length, 1, "the reply is never a pass; the earlier pass stands");
  assert.equal(nextTest(h.store.datedAttempts(cafe!)).form, nextTest(h.store.datedAttempts(cafe!).filter(a => a.help === "none")).form, "the ladder reads the unaided answer only");
});

it("saves the reply in an unknown-word scene as primed, and I don't know in a scene as the dont_know claim", async t => {
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [
      { message_id: "r2", modality: "wrote", task: "free_recall", help: "hinted", outcome: "right", used_form: "cortado", quote: "un cortado" },
      { message_id: "r3", claim: "dont_know", quote: '(pressed "I don\'t know")' },
    ] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [{ ref: "a", language: "es", kind: "word", form: "cortado", form_key: "cortado", meaning: "coffee with a little milk" }], []);
  const cortado = h.store.itemByKey("es", "cortado")?.id;
  h.record.messages = [
    scenePose("c2", "unknown_word", [{ id: cortado }]), sceneReply("r2", "c2", { text: "Para mí un cortado." }), teacher("t2", "Bien."),
    scenePose("c3", "unknown_word", [{ id: cortado }]), sceneReply("r3", "c3", { dontKnow: true }), teacher("t3", "Un cortado."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const saved = new Map(h.store.allObservations(cortado!).map(o => [o.message_id, o]));
  assert.equal(saved.get("r2")!.help, "primed", "the code's help wins over the extractor's");
  assert.deepEqual([saved.get("r3")!.claim, saved.get("r3")!.help], ["dont_know", null]);
});
