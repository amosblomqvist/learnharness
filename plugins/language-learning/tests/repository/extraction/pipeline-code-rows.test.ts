// Rows the code writes on bare or new forms.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { type ResolveInput } from "../../../src/repository/extraction/workers/resolve.ts";
import { FAKE_MISS_QUOTE, fakeConclude, fakePose, fakeSubmit, withFakeType } from "../questions/fake-practice-type.ts";
import { PRACTICE, harness, freeRecall, dhahab, backgroundCheck, tested, answerNew } from "./pipeline-harness.ts";

it("a code row on a bare form that fits two words writes nothing, one marked new goes on the newest fit, and one marked new beside a single saved word writes nothing and saves no word", async t => {
  withFakeType(t);
  const h = await harness([], (def, given) => (def === "extract-v1" ? { items: [] } : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }), { languages: ["ar"] });
  t.after(h.dispose);
  const [went, gold] = await dhahab(h.store);
  h.record.kind = "language-learning:ar-practice" as never;
  h.record.messages = [
    ...fakePose(1, { target: [{ id: went! }], questions: ["Where?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "x", missed: [{ form: "ذهب" }] }),
    fakeSubmit("s2", "fp1", { status: "answered", question: 0, choice: "y", missed: [{ form: "ذهب", meaning: "gold" }] }),
    fakeSubmit("s3", "fp1", { status: "answered", question: 0, choice: "z", missed: [{ form: "ذهب", meaning: "gold", new: true }] }),
    ...fakeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const rows = (itemId: number) => h.store.allObservations(itemId).filter(o => o.chat_id === "chat1").map(o => [o.message_id, o.quote]);
  assert.deepEqual(rows(went!), [], "no row on the first fit");
  assert.deepEqual(rows(gold!), [["s3", FAKE_MISS_QUOTE]], "the row marked new goes on the newest fit");
  assert.equal(h.store.itemsIn("ar").length, 2, "no word is created");

  const one = await harness([], (def, given) => (def === "extract-v1" ? { items: [] } : { level: "understands", reason: "ok", cited_observation_ids: given.shownIds }), { languages: ["ar"] });
  t.after(one.dispose);
  const [only] = await dhahab(one.store, true);
  one.record.kind = "language-learning:ar-practice" as never;
  one.record.messages = [
    ...fakePose(1, { target: [{ id: only! }], questions: ["Where?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "x", missed: [{ form: "ذهب", meaning: "gold", new: true }] }),
    ...fakeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await one.deliver();
  assert.equal(one.pipeline.status.lastError, null);
  assert.deepEqual(one.store.itemsIn("ar").map(i => i.meaning), ["went"], "only the settle save creates a new word");
  assert.deepEqual(one.store.allObservations(only!).filter(o => o.chat_id === "chat1"), [], "and no row goes on the one saved word");
});

/** A practice chat with ذهب "went" [1], ذهب "gold" [2] and كتاب "book" [3]: a fake card on `target`, whose submission s1
 * records `missed` code rows. The extractor reads ذهب "went" from s1 by its form, or by its id when `byId`; the resolver
 * links the form to [1]. */
async function wentFromAnswer(t: { after(fn: () => void): void }, target: object[], missed: object[] = [], byId = false) {
  withFakeType(t);
  const observations = [freeRecall("s1", "ذهب")];
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [byId ? { id: 1, basis: "tested", observations } : { kind: "word", form: "ذهب", meaning: "went", basis: "tested", observations }] };
    if (def === "resolve-v1") return { decisions: (given as ResolveInput).items.map(i => ({ index: i.index, match: 1 })) };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["ar"] });
  t.after(h.dispose);
  const [went, gold] = await dhahab(h.store);
  const [book] = (await h.store.saveBatch("old", "x3", [{ ref: "w", language: "ar", kind: "word", form: "كتاب", form_key: "كتاب", meaning: "book" }], [])).itemIds;
  h.record.kind = "language-learning:ar-practice" as never;
  h.record.messages = [
    ...fakePose(1, { target: target.map(entry => ("book" in entry ? { id: book! } : entry)) as never, questions: ["Which?", "And?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "ذهب", missed: missed as never }),
    ...fakeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const rows = (id: number) => h.store.allObservations(id).filter(o => o.chat_id === "chat1");
  return { went: went!, gold: gold!, rows };
}

it("on a question about ذهب \"gold\" marked new, a use of ذهب \"went\" that the extractor gives by its form is unprompted use, not the question's answer", async t => {
  const { went, rows } = await wentFromAnswer(t, [{ form: "ذهب", meaning: "gold", new: true }]);
  assert.deepEqual(rows(went).map(o => [o.task, o.question_form, o.question_type]), [["unprompted", null, null]]);
});

it("a code row on ذهب \"gold\" marked new is written although the extractor recorded ذهب \"went\" by its form from the same message", async t => {
  const { gold, rows } = await wentFromAnswer(t, [{ book: true }], [{ form: "ذهب", meaning: "gold", new: true }]);
  assert.deepEqual(rows(gold).map(o => [o.message_id, o.quote]), [["s1", FAKE_MISS_QUOTE]]);
});

it("a code row on ذهب \"gold\" marked new is written when the extractor recorded ذهب \"went\" by its id from the same message", async t => {
  const { gold, rows } = await wentFromAnswer(t, [{ book: true }, { id: 1 }], [{ form: "ذهب", meaning: "gold", new: true }], true);
  assert.deepEqual(rows(gold).map(o => [o.message_id, o.quote]), [["s1", FAKE_MISS_QUOTE]]);
});

it("a code row on a form that fits no saved word goes on the batch's new word with the same letters, optional marks aside, and saves no second word", async t => {
  withFakeType(t);
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ kind: "word", form: "ذهب", meaning: "went", basis: "tested", observations: [freeRecall("s1", "ذهب")] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  }, { languages: ["ar"] });
  t.after(h.dispose);
  const [book] = (await h.store.saveBatch("old", "x0", [{ ref: "w", language: "ar", kind: "word", form: "كتاب", form_key: "كتاب", meaning: "book" }],
    [{ ...freeRecall("x0", "كتاب"), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "w" } as never])).itemIds;
  h.record.kind = "language-learning:ar-practice" as never;
  h.record.messages = [
    ...fakePose(1, { target: [{ id: book! }], questions: ["Which?", "And?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "ذهب" }),
    fakeSubmit("s2", "fp1", { status: "answered", question: 0, choice: "x", missed: [{ form: "ذَهَبَ", meaning: "went" }] }),
    ...fakeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const words = h.store.itemsIn("ar").filter(i => i.id !== book);
  assert.deepEqual(words.map(i => [i.form, i.meaning]), [["ذهب", "went"]]);
  assert.deepEqual(h.store.allObservations(words[0]!.id).map(o => [o.message_id, o.quote]).sort(), [["s1", "ذهب"], ["s2", FAKE_MISS_QUOTE]]);
});

/** A Spanish practice chat with café [1], `others` after it, and casa (the card's word): the extractor gives "cafe"
 * "coffee" from s1 (and from s3 when `twice`), the resolver answers each entry with `matches` in order, and a code row
 * from s2 is on {form: "cafe", meaning: "coffee"}. */
async function cafeCodeRow(t: { after(fn: () => void): void }, others: string[], matches: (number | "new")[], twice = false) {
  withFakeType(t);
  const entry = (id: string) => ({ kind: "word", form: "cafe", meaning: "coffee", basis: "tested", observations: [freeRecall(id, "cafe")] });
  const h = await harness([], (def, given) => {
    if (def === "extract-v1") return { items: twice ? [entry("s1"), entry("s3")] : [entry("s1")] };
    if (def === "resolve-v1") return { decisions: (given as ResolveInput).items.map((i, n) => ({ index: i.index, match: matches[n]! })) };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  for (const [i, form] of ["café", ...others].entries()) await h.store.saveBatch("old", `x${i}`, [{ ref: "w", language: "es", kind: "word", form, form_key: form, meaning: "coffee" }],
    [{ ...freeRecall(`x${i}`, form), claim: null, fix: null, chat_id: "old", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "w" } as never]);
  const [casa] = (await h.store.saveBatch("old", "xc", [{ ref: "w", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }], [])).itemIds;
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...fakePose(1, { target: [{ id: casa! }], questions: ["Which?", "And?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "cafe" }),
    fakeSubmit("s2", "fp1", { status: "answered", question: 0, choice: "x", missed: [{ form: "cafe", meaning: "coffee" }] }),
    ...(twice ? [fakeSubmit("s3", "fp1", { status: "answered", question: 1, choice: "cafe" })] : []),
    ...fakeConclude(1),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const resolveCalls = h.calls.filter(c => c.definitionId === "resolve-v1");
  const rows = (id: number) => h.store.allObservations(id).filter(o => o.chat_id === "chat1").map(o => [o.message_id, o.quote]).sort();
  return { h, resolveCalls, rows, forms: () => h.store.itemsIn("es").map(i => i.form) };
}

it("a code row on a form that fits no saved word goes on the saved look-alike the resolver linked that form to in the same batch, and saves no second word", async t => {
  const { resolveCalls, rows, forms } = await cafeCodeRow(t, [], [1]);
  assert.deepEqual(resolveCalls.map(c => c.input.items.map((i: any) => i.candidates.map((x: any) => [x.id, x.why]))), [[[[1, "accent"]]]]);
  assert.deepEqual(forms(), ["café", "casa"], "no second word");
  assert.deepEqual(rows(1), [["s1", "cafe"], ["s2", FAKE_MISS_QUOTE]]);
});

it("a code row on a form that fits no saved word writes nothing when the resolver linked entries with its letters to two different saved words, and saves no word", async t => {
  const { resolveCalls, rows, forms } = await cafeCodeRow(t, ["cafè"], [1, 2], true);
  assert.equal(resolveCalls.length, 1);
  assert.deepEqual(forms(), ["café", "cafè", "casa"], "no word is saved");
  assert.deepEqual(rows(1), [["s1", "cafe"]], "code does not pick one of them");
  assert.deepEqual(rows(2), [["s3", "cafe"]]);
});

it("a code row on a form that fits no saved word goes on the batch's new word when the resolver answered \"new\" for that form", async t => {
  const { rows, forms, h } = await cafeCodeRow(t, [], ["new"]);
  assert.deepEqual(forms(), ["café", "casa", "cafe"]);
  assert.deepEqual(rows(1), []);
  assert.deepEqual(rows(h.store.itemsIn("es").find(i => i.form === "cafe")!.id), [["s1", "cafe"], ["s2", FAKE_MISS_QUOTE]]);
});

it("an unprompted use of a saved form goes to the resolver; an id links it, \"new\" saves nothing", async t => {
  const linked = await backgroundCheck(t, "es", [["casa", "house"]], [tested("casa", "house", "casa", "incidental")]);
  assert.equal(linked.resolveCalls.length, 1);
  assert.deepEqual(linked.words(), [[1, "casa", "house", 1]]);
  const dropped = await backgroundCheck(t, "es", [["casa", "house"]], [tested("casa", "home", "casa", "incidental")], answerNew);
  assert.equal(dropped.resolveCalls.length, 1);
  assert.deepEqual(dropped.words(), [[1, "casa", "house", 0]], "nothing saved");
});
