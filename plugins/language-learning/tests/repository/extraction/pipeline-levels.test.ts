// Levels, bounds and what models see.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { lookup, dueItems } from "../../../src/repository/tools.ts";
import { lookAlikes } from "../../../src/repository/extraction/candidates.ts";
import { harness, resolveSame, user, teacher, freeRecall } from "./pipeline-harness.ts";
import { datedFrom, twoTypesFrom, markForReview, addMeaning, setDue } from "../helpers.ts";

it("moves the auditor's level into the range the ladders allow: produces on only right picks is saved understands, unknown on a pass is saved recognizes", async t => {
  const pick = (message_id: string, used_form: string) => ({ message_id, modality: "read", task: "options", help: "none", outcome: "right", used_form, quote: used_form });
  const h = await harness([teacher("a1", "¿Qué es casa? ¿Y perro?"), user("u1", "casa: house"), user("u2", "perro: dog"), teacher("a2", "¡Bien!")], (def, input) => {
    if (def === "extract-v1") return { items: [
      { kind: "word", form: "casa", meaning: "house", basis: "tested", observations: [pick("u1", "casa")] },
      { kind: "word", form: "perro", meaning: "dog", basis: "tested", observations: [pick("u2", "perro")] },
    ] };
    return { level: input.item.form === "casa" ? "produces" : "unknown", reason: "ok", cited_observation_ids: input.shownIds };
  });
  t.after(h.dispose);
  await h.store.saveSettings({ ...h.store.settings(), threshold: 1 }); // one answer is enough to assess
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const level = (form: string) => h.store.currentAssessment(h.store.itemByKey("es", form)!.id)!.level;
  assert.equal(level("casa"), "understands", "only picks: never asked to recall it");
  assert.equal(level("perro"), "recognizes", "a pass: at least recognizes");
});

it("shows the auditor each ability's state on both ladders and the level range they allow: a March own_sentence pass and an October write_cued miss give every written ability passed and understands to produces", async t => {
  const h = await harness([], (def, input) => {
    if (def === "assess-v1") return { level: "produces", reason: "ok", cited_observation_ids: input.shownIds };
    throw new Error(def);
  });
  t.after(h.dispose);
  datedFrom(h.store, "2026-01-01T00:00:00.000Z");
  const answer = (message_id: string, form: "own_sentence" | "write_cued", task: string, outcome: string, occurred_at: string) =>
    ({ modality: "wrote", task, question_form: form, question_type: "drill", help: "none", outcome, claim: null, used_form: "banco", usage: null,
      quote: "banco", fix: null, chat_id: "old", message_id, occurred_at, item_ref: "b" });
  await h.store.saveBatch("old", "x1", [{ ref: "b", language: "es", kind: "word", form: "banco", form_key: "banco", meaning: "bank" }],
    [answer("m1", "own_sentence", "free_recall", "right", "2026-03-15T10:00:00.000Z"), answer("m2", "write_cued", "cued_recall", "wrong", "2026-10-15T10:00:00.000Z")] as never);
  const banco = h.store.itemByKey("es", "banco")!.id;
  markForReview(h.store, [banco]);
  await h.pipeline.assessNow();
  const assess = h.calls.find(c => c.definitionId === "assess-v1")!;
  assert.deepEqual(assess.input.abilities, { read_pick: "passed", write_cued: "passed", write_free: "passed", own_sentence: "passed", hear_pick: "not_tested", hear_type: "not_tested" });
  assert.deepEqual(Object.keys(assess.input.abilities), ["read_pick", "write_cued", "write_free", "own_sentence", "hear_pick", "hear_type"], "both ladders, easiest first");
  assert.deepEqual(assess.input.level_range, { lowest: "understands", highest: "produces" });
  assert.match(assess.prompt, /"abilities"/);
  assert.match(assess.prompt, /"level_range"/);
});

it("after a batch moves a touched word's stored level that its new answers put outside its bounds and marks it, by the first start's code, and leaves an untouched word alone", async t => {
  const pick = (message_id: string, used_form: string) => ({ message_id, modality: "read", task: "options", help: "none", outcome: "right", used_form, quote: used_form });
  const h = await harness([teacher("a1", "¿Qué es casa?"), user("u1", "casa: house"), teacher("a2", "¡Bien!")], (def, given) => {
    if (def === "resolve-v1") return resolveSame(given);
    if (def === "extract-v1") return { items: [{ kind: "word", form: "casa", meaning: "house", basis: "tested", observations: [pick("u1", "casa")] }] };
    throw new Error("the auditor rejects every answer here");
  });
  t.after(h.dispose);
  const claim = (form: string, message_id: string) => ({ modality: null, task: null, question_form: null, question_type: null, help: null, outcome: null,
    claim: "dont_know", used_form: null, usage: null, quote: `what is ${form}?`, fix: null, chat_id: "old", message_id, occurred_at: "2026-11-01T00:00:00.000Z", item_ref: form });
  await h.store.saveBatch("old", "x1", ["casa", "perro"].map(form => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: form })),
    [claim("casa", "x1"), claim("perro", "x2")] as never);
  for (const form of ["casa", "perro"]) {
    const id = h.store.itemByKey("es", form)!.id;
    await h.store.saveAssessment({ item_id: id, level: "unknown", reason: "Said they don't know it.", weak_points: null, trigger: "threshold", model: "fake/m",
      last_observation_id: Math.max(...h.store.allObservations(id).map(o => o.id)), created_at: "2026-11-02T00:00:00.000Z" }, [], undefined);
  }
  await h.deliver();
  const current = (form: string) => h.store.currentAssessment(h.store.itemByKey("es", form)!.id)!;
  assert.deepEqual([current("casa").level, current("casa").model, current("casa").trigger, current("casa").reason],
    ["recognizes", "code", "contradiction", "Moved by the app into the range its ladders allow. A fresh assessment follows."], "a right pick lifts the floor to recognizes");
  assert.deepEqual(h.store.markedForReview(), [h.store.itemByKey("es", "casa")!.id], "marked for a fresh assessment");
  assert.equal(current("perro").level, "unknown", "a word the batch did not touch is left alone");
});

it("no model or agent sees a word's pronunciations: the extractor's input and candidate lines, the auditor's input, lookup_items and due_items keep their keys", async t => {
  const h = await harness([user("u1", "Me siento en el banco"), teacher("a1", "¡Bien!")], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [freeRecall("u1", "banco", "el banco")] }] };
    return { level: "produces", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [{ ref: "b", language: "es", kind: "word", form: "banco", form_key: "banco", meaning: "bank" }],
    [{ ...freeRecall("x1", "banco", "banco", "wrong"), claim: null, fix: "banco", chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "b" } as never]);
  const [banco] = h.store.itemSummaries("es");
  await h.store.replacePronunciations(banco!.id, [{ pronunciation: "ˈbaŋko", notation: "IPA-MARK", meaning: "bank" }], "2026-11-02T00:00:00.000Z");
  await addMeaning(h.store, banco!.id, "river bank");
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const leaks = (value: unknown) => /pronunciation|ˈbaŋko|IPA-MARK/.test(typeof value === "string" ? value : JSON.stringify(value));
  const extract = h.calls.find(c => c.definitionId === "extract-v1")!;
  assert.deepEqual(Object.keys(extract.input).sort(), ["candidateIds", "evidence", "language", "languageName"]);
  assert.ok(!leaks(extract.input) && !leaks(extract.prompt), "the extractor's input and its candidate lines");
  const assess = h.calls.find(c => c.definitionId === "assess-v1")!;
  assert.deepEqual(Object.keys(assess.input).sort(), ["abilities", "current", "item", "language", "level_range", "observations", "shownIds"]);
  assert.deepEqual(Object.keys(assess.input.item).sort(), ["form", "id", "kind", "meaning"]);
  assert.ok(!leaks(assess.input) && !leaks(assess.prompt), "the auditor's input");
  assert.deepEqual(lookAlikes(h.store, "es", "bancó").map(c => Object.keys(c).sort()), [["form", "id", "kind", "meaning", "why"]], "the auditor's look-alike candidates");
  const found = lookup(h.store, "es", ["banco"]);
  assert.deepEqual(Object.keys(found.items[0]!).sort(), ["assessed_at", "form", "id", "kind", "level", "meaning", "observations_since_assessment", "reason", "weak_points"]);
  assert.ok(!leaks(found), "lookup_items");
  setDue(h.store, "2026-01-01T00:00:00.000Z");
  const due = dueItems(h.store, "es", {});
  assert.deepEqual(Object.keys(due.items[0]!).sort(), ["abilities", "due", "form", "id", "kind", "level", "meaning", "next_heard", "next_test", "weak_points"]);
  assert.ok(!leaks(due), "due_items");
});

it("no model or agent sees an answer's question type:the auditor's observations and lookup_items leave it out", async t => {
  const h = await harness([user("u1", "Me siento en el banco"), teacher("a1", "¡Bien!")], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [freeRecall("u1", "banco", "el banco")] }] };
    return { level: "produces", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [{ ref: "b", language: "es", kind: "word", form: "banco", form_key: "banco", meaning: "bank" }],
    [{ ...freeRecall("x1", "banco", "banco", "wrong"), claim: null, fix: "banco", chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z",
      question_form: "write_free", question_type: "drill", item_ref: "b" } as never]);
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const assess = h.calls.find(c => c.definitionId === "assess-v1")!;
  const shown = assess.input.observations as Record<string, unknown>[];
  assert.ok(shown.some(o => o.question_form === "write_free"), "the drill answer is shown");
  assert.ok(shown.every(o => !("question_type" in o)), "the auditor's observations");
  h.store.currentAssessment = () => undefined; // lookup_items lists the answers of a word with no level
  const found = lookup(h.store, "es", ["banco"]);
  const listed = (found.items[0] as unknown as { latest_observations: Record<string, unknown>[] }).latest_observations;
  assert.ok(listed.some(o => o.question_form === "write_free"));
  assert.ok(listed.every(o => !("question_type" in o)), "lookup_items");
});

it("a meaning the extractor or the auditor adds marks the word's pronunciations out of date", async t => {
  // The addition is a shade of the saved meaning.
  const h = await harness([user("u1", "Tomo un café"), teacher("a1", "¡Bien!")], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], meaning_addition: "café", basis: "tested", observations: [freeRecall("u1", "café", "un café")] }] };
    return { level: "produces", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  await h.store.saveBatch("old", "x1", [{ ref: "b", language: "es", kind: "word", form: "café", form_key: "café", meaning: "coffee" }],
    [{ ...freeRecall("x1", "café"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "b" } as never]);
  const [banco] = h.store.itemSummaries("es");
  await h.store.replacePronunciations(banco!.id, [{ pronunciation: "kaˈfe", notation: "IPA", meaning: "coffee" }], "2026-11-02T00:00:00.000Z");
  await h.deliver();
  assert.equal(h.store.item(banco!.id)!.meaning, "coffee; café");
  assert.equal(h.store.item(banco!.id)!.pronunciations_stale, 1, "the extractor's meaning_addition");

  const a = await harness([user("u1", "no sé qué es perro"), user("u2", "y qué es perro?"), teacher("a1", "Perro is dog.")], (def, input) => {
    if (def === "extract-v1") return { items: [{ kind: "word", form: "perro", meaning: "dog", basis: "self_report", observations: [
      { message_id: "u1", claim: "dont_know", quote: "no sé qué es perro" }, { message_id: "u2", claim: "asked_meaning", quote: "qué es perro" }] }] };
    return { level: "unknown", reason: "Said they don't know it.", cited_observation_ids: input.shownIds, meaning_addition: "pet" };
  });
  t.after(a.dispose);
  const fail = a.store.saveAssessment.bind(a.store);
  let assessed = 0;
  // Fetch the pronunciations between the extract and the assessment, as a click on the page could.
  a.store.saveAssessment = async (...args) => {
    const [perro] = a.store.itemSummaries("es");
    await a.store.replacePronunciations(perro!.id, [{ pronunciation: "ˈpero", notation: "IPA", meaning: "dog" }], "2026-11-15T11:00:00.000Z");
    assessed++;
    return fail(...args);
  };
  await a.deliver();
  const [perro] = a.store.itemSummaries("es");
  assert.equal(assessed, 1);
  assert.equal(a.store.item(perro!.id)!.meaning, "dog; pet");
  assert.equal(a.store.item(perro!.id)!.pronunciations_stale, 1, "the auditor's meaning_addition");
});

it("shows the auditor an ability that was reliable when the two-types rule turned on as reliable, and one reliable on one question type since as passed", async t => {
  const h = await harness([], (def, input) => {
    if (def === "assess-v1") return { level: "produces", reason: "ok", cited_observation_ids: input.shownIds };
    throw new Error(def);
  });
  t.after(h.dispose);
  datedFrom(h.store, "2026-01-01T00:00:00.000Z");
  const answer = (message_id: string, occurred_at: string) =>
    ({ modality: "wrote", task: "cued_recall", question_form: "write_cued", question_type: "drill", help: "none", outcome: "right", claim: null, used_form: "banco", usage: null,
      quote: "banco", fix: null, chat_id: "old", message_id, occurred_at, item_ref: "b" });
  await h.store.saveBatch("old", "x1", [{ ref: "b", language: "es", kind: "word", form: "banco", form_key: "banco", meaning: "bank" }],
    [answer("m1", "2026-11-02T10:00:00.000Z"), answer("m2", "2026-11-03T10:00:00.000Z"), answer("m3", "2026-11-04T10:00:00.000Z")] as never);
  const banco = h.store.itemByKey("es", "banco")!.id;
  const abilities = async () => {
    h.calls.length = 0;
    markForReview(h.store, [banco]);
    await h.pipeline.assessNow();
    return h.calls.find(c => c.definitionId === "assess-v1")!.input.abilities;
  };
  twoTypesFrom(h.store, "2026-11-05T00:00:00.000Z");
  assert.deepEqual([(await abilities()).read_pick, (await abilities()).write_cued], ["reliable", "reliable"]);
  twoTypesFrom(h.store, "2026-11-01T00:00:00.000Z");
  assert.deepEqual([(await abilities()).read_pick, (await abilities()).write_cued], ["passed", "passed"]);
});

it("saves no assessment asked before a removal the word is in, counts no failure, and asks for none while it is pending", async t => {
  let remove = () => {};
  const h = await harness([user("u1", "casa"), teacher("a1", "Bien.")], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [freeRecall("u1", "casa")] }] };
    remove();
    return { level: "understands", reason: "said mi secreto casa", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const { itemIds: [casa] } = await h.store.saveBatch("gone", "x1", [{ ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }],
    [{ ...freeRecall("x1", "casa"), quote: "mi secreto casa", claim: null, fix: null, chat_id: "gone", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never]);
  await h.store.saveSettings({ ...h.store.settings(), threshold: 1 });
  remove = () => { void h.store.markRemoving("gone"); };
  await h.deliver();
  const asked = () => h.calls.filter(c => c.definitionId === "assess-v1").length;
  assert.equal(asked(), 1);
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.assessments(casa!), []);
  h.record.messages = [user("u2", "casa")] as never;
  await h.deliver();
  assert.equal(asked(), 1);
});

it("counts nothing for an assessment that fails after a removal of its word was asked for", async t => {
  let remove = () => {};
  const h = await harness([user("u1", "casa"), teacher("a1", "Bien.")], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [freeRecall("u1", "casa")] }] };
    remove();
    throw new Error("no answer");
  });
  t.after(h.dispose);
  await h.store.saveBatch("gone", "x1", [{ ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }],
    [{ ...freeRecall("x1", "casa"), claim: null, fix: null, chat_id: "gone", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "a" } as never]);
  await h.store.saveSettings({ ...h.store.settings(), threshold: 1 });
  remove = () => { void h.store.markRemoving("gone"); };
  await h.deliver();
  assert.equal(h.calls.filter(c => c.definitionId === "assess-v1").length, 1);
  assert.equal(h.pipeline.status.lastError, null);
  assert.equal(readFileSync(join(h.dir, "repository", "retry.json"), "utf8").includes('"assessments":[]'), true);
});
