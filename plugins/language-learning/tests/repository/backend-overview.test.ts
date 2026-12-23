// Overview, item-detail, ladder and the two-types rule.
import assert from "node:assert/strict";
import { StatementSync } from "node:sqlite";
import { it } from "node:test";
import { ALL, filterCounts, initialState, visibleWords } from "../../src/repository/page/words-model.ts";
import { tileTags } from "../../src/repository/page/words-view.ts";
import { TAGS } from "../../src/repository/page/words-text.ts";
import { HINGE_TAP_QUOTE } from "../../src/repository/db/schema.ts";
import { LESSON, closedChat, ev, flush, harness } from "./backend-harness.ts";

it("shows each item's due date and a due-today count in the overview", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T17:00:00Z") });
  const h = harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"] });
  await flush();
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const empty = await call("overview", {});
  assert.equal(empty.dueToday, 0);
  assert.deepEqual(empty.items, []);
  h.db().saveBatch("c1", "a1", [
    { ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" },
    { ref: "b", language: "es", kind: "word", form: "perro", form_key: "perro", meaning: "dog" },
  ], [
    { modality: "wrote", task: "free_recall", help: "none", outcome: "wrong", claim: null, used_form: "caza", quote: "caza", fix: "casa", chat_id: "c1", message_id: "u1", occurred_at: "2026-11-18T16:00:00.000Z", item_ref: "a" },
    { modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: "perro", quote: "perro", fix: null, chat_id: "c1", message_id: "u2", occurred_at: "2026-11-18T16:00:00.000Z", item_ref: "b" },
  ]);
  h.db().db.prepare("UPDATE item_schedule SET due = '2026-11-20T09:00:00.000Z' WHERE item_id = (SELECT id FROM symbol_item WHERE form = 'perro')").run();
  const data = await call("overview", {});
  const byForm = Object.fromEntries(data.items.map((i: any) => [i.form, i]));
  assert.equal(byForm.casa.due, "2026-11-18T16:01:00.000Z");
  assert.equal(byForm.casa.dueState, "today");
  assert.equal(byForm.perro.dueState, "later");
  assert.equal(data.dueToday, 1);
  assert.deepEqual(data.languages, [{ code: "es", name: "Spanish", dueToday: 1, chats: 1, items: 2, skipped: 0 }]);
  const detail = await call("item-detail", { itemId: byForm.casa.id });
  assert.equal(detail.schedule.due, "2026-11-18T16:01:00.000Z");
  assert.equal(detail.schedule.last_review, "2026-11-18T16:00:00.000Z");
  assert.deepEqual(detail.aliases, []);
  assert.deepEqual((await call("item-detail", { itemId: byForm.perro.id })).aliases, [], "a right answer in the form itself is no new spelling");
});

it("lists a word the learner only said they do not know with said_unknown, and leaves it out of the due-today count, as due_items does", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T17:00:00Z") });
  const h = harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"] });
  await flush();
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const claim = (form: string, kind: string, message: string) => h.db().saveBatch("c1", message, [{ ref: "x", language: "es", kind: "word", form, form_key: form, meaning: form }],
    [{ modality: null, task: null, help: null, outcome: null, claim: kind, used_form: null, quote: "no sé", fix: null, chat_id: "c1", message_id: message, occurred_at: "2026-11-18T16:00:00.000Z", item_ref: "x" }]);
  claim("cuenta", "dont_know", "u1");
  claim("hola", "knows", "u2");
  h.db().db.prepare("UPDATE item_schedule SET due = '2026-11-18T16:01:00.000Z' WHERE item_id = (SELECT id FROM symbol_item WHERE form = 'hola')").run();
  const data = await call("overview", {});
  const byForm = Object.fromEntries(data.items.map((i: any) => [i.form, i]));
  assert.equal(byForm.cuenta.said_unknown, true);
  assert.equal(byForm.hola.said_unknown, false, "a 'knows' claim is no 'does not know'");
  assert.deepEqual([byForm.cuenta.dueState, byForm.hola.dueState], ["today", "today"], "both are scheduled for today");
  assert.equal(data.dueToday, 1, "only the 'knows' word counts as due today");
  assert.equal(data.languages[0].dueToday, 1);
});

it("a word saved only by a hinge tap is not 'said don't know': no tag, not due, not counted due today, and it waits for an answer; a lesson's 'asked the meaning' still is", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T17:00:00Z") });
  const h = harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"] });
  await flush();
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const claim = (form: string, quote: string, message: string) => h.db().saveBatch("c1", message, [{ ref: "x", language: "es", kind: "word", form, form_key: form, meaning: form }],
    [{ modality: null, task: null, help: null, outcome: null, claim: "asked_meaning", used_form: null, quote, fix: null, chat_id: "c1", message_id: message, occurred_at: "2026-11-18T16:00:00.000Z", item_ref: "x" }]);
  claim("amigo", HINGE_TAP_QUOTE, "u1");
  claim("perro", "qué es perro", "u2");
  h.db().db.prepare("UPDATE item_schedule SET due = '2026-11-18T16:01:00.000Z'").run();
  const data = await call("overview", {});
  const byForm = Object.fromEntries(data.items.map((i: any) => [i.form, i]));
  assert.deepEqual([byForm.amigo.said_unknown, byForm.amigo.waits_for_answer, byForm.amigo.dueNow], [false, true, false], "a tap says nothing about knowing it, and it is not due");
  assert.deepEqual([byForm.perro.said_unknown, byForm.perro.waits_for_answer, byForm.perro.dueNow], [true, true, false], "a lesson's 'what does it mean' still says they don't know it");
  assert.deepEqual(tileTags(byForm.amigo), [], "no 'said don't know' tag and no due tag");
  assert.deepEqual(tileTags(byForm.perro).map(tag => tag.text), [TAGS.saidUnknown]);
  assert.equal(data.dueToday, 0);
  const detail = await call("item-detail", { itemId: byForm.amigo.id });
  assert.deepEqual([detail.said_unknown, detail.waits_for_answer, detail.dueNow], [false, true, false]);
  assert.equal(h.db().claimedUnknown(byForm.amigo.id), false);
  assert.equal(h.db().claimedUnknown(byForm.perro.id), true);
  assert.deepEqual(h.db().scheduledItems("es"), [], "neither is in due_items");
});

it("overview gives each word its two ladder bars with open-miss marks, spellings, pronunciations and their state, a due-now flag by the practice tutor's rule, and the page counts", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T17:00:00Z") });
  const zh = "language-learning:zh-lesson";
  const h = harness(t, [
    { id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON },
    { id: "c2", updatedAt: "2026-11-18T13:00:00Z", messages: closedChat, kind: zh },
    { id: "other", updatedAt: "2026-11-18T16:00:00Z", messages: closedChat, kind: "teach" },
  ], { languages: ["es", "zh"] });
  await flush();
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const db = h.db();
  const word = (ref: string, form: string, language = "es") => ({ ref, language, kind: "word" as const, form, form_key: form, meaning: `${form} meaning` });
  db.saveBatch("c1", "b1", [word("casa", "casa"), word("perro", "perro"), word("cuenta", "cuenta"), word("hola", "hola"), { ...word("xing", "行", "zh"), kind: "expression" as const }], [
    { ...ev("u1", { question_form: "read_pick", modality: "read", task: "options", used_form: "casa" }), item_ref: "casa" },
    { ...ev("u2", { used_form: "Casas", quote: "Casas" }), item_ref: "casa" },
    { ...ev("u1"), item_ref: "perro" },
    { ...ev("u2", { outcome: "wrong", fix: "perro" }), item_ref: "perro" },
    { ...ev("u1", { modality: null, task: null, help: null, outcome: null, claim: "dont_know", used_form: null, question_form: null }), item_ref: "cuenta" },
    { ...ev("u1", { question_form: "hear_pick", modality: "heard", task: "options" }), item_ref: "hola" },
    { ...ev("u1", { question_form: null, chat_id: "c2" }), item_ref: "xing" },
  ]);
  const ids = Object.fromEntries(db.itemSummaries(null).map(i => [i.form, i.id]));
  db.db.prepare("UPDATE item_schedule SET due = '2026-11-18T16:00:00.000Z'").run();
  db.db.prepare("UPDATE item_schedule SET due = '2026-11-18T20:00:00.000Z' WHERE item_id = ?").run(ids.casa!);
  db.replacePronunciations(ids["行"]!, [{ pronunciation: "xíng", notation: "pinyin", meaning: "行 meaning" }], "2026-11-18T11:00:00.000Z");
  db.replacePronunciations(ids.perro!, [{ pronunciation: "ˈpero", notation: "IPA", meaning: "perro meaning" }], "2026-11-18T11:00:00.000Z");
  db.appendMeaning(ids.perro!, "a hound");

  const data = await call("overview", {});
  const byForm = Object.fromEntries(data.items.map((i: any) => [i.form, i]));
  assert.equal(data.recentLanguage, "zh", "the language of the most recent language session; other sessions do not count");
  // A bar carries each ability's state, easiest first, in place of a count of steps.
  assert.deepEqual(byForm.casa.bars, { written: { steps: [{ form: "read_pick", state: "passed" }, { form: "write_cued", state: "passed" }, { form: "write_free", state: "not_tested" }, { form: "own_sentence", state: "not_tested" }], tested: true, openMiss: false }, heard: { steps: [{ form: "hear_pick", state: "not_tested" }, { form: "hear_type", state: "not_tested" }], tested: false, openMiss: false } }, "reads, not yet heard: never tested by ear");
  // Changed with the ladder rework: a miss cancels nothing.
  assert.deepEqual(byForm.perro.bars.written, { steps: [{ form: "read_pick", state: "passed" }, { form: "write_cued", state: "passed" }, { form: "write_free", state: "not_tested" }, { form: "own_sentence", state: "not_tested" }], tested: true, openMiss: true }, "the pass stands and the miss is open");
  assert.deepEqual(byForm.hola.bars.heard, { steps: [{ form: "hear_pick", state: "passed" }, { form: "hear_type", state: "not_tested" }], tested: true, openMiss: false });
  assert.deepEqual(byForm.cuenta.bars.written, { steps: [{ form: "read_pick", state: "not_tested" }, { form: "write_cued", state: "not_tested" }, { form: "write_free", state: "not_tested" }, { form: "own_sentence", state: "not_tested" }], tested: false, openMiss: false }, "said don't know: empty bars");
  assert.equal(byForm.cuenta.said_unknown, true);
  assert.deepEqual(byForm.casa.spellings, ["Casas"], "other spellings, for the search");
  assert.equal(byForm["行"].kind, "expression");
  assert.deepEqual(byForm["行"].pronunciations, [{ pronunciation: "xíng", notation: "pinyin", meaning: "行 meaning" }]);
  assert.deepEqual([byForm["行"].pronunciationsFetchedAt, byForm["行"].pronunciationsStale], ["2026-11-18T11:00:00.000Z", false]);
  assert.deepEqual([byForm.perro.pronunciationsStale, byForm.casa.pronunciationsFetchedAt, byForm.casa.pronunciations], [true, null, []]);
  assert.equal(byForm.casa.level, null, "never assessed");
  assert.deepEqual([byForm.casa.dueState, byForm.casa.dueNow], ["today", false], "due later today is not due now");
  assert.deepEqual([byForm.hola.dueNow, byForm.cuenta.dueNow], [true, false], "said don't know is never due");
  assert.equal(data.dueToday, 4, "the old count is kept for the current page: due any time today");
  assert.equal(data.pronunciationsNeeded, 4, "missing or out of date: casa, hola, cuenta missing, perro out of date");
  assert.equal((await call("overview", { language: "zh" })).pronunciationsNeeded, 0, "the count follows the language filter");
  assert.equal("pronunciations_stale" in byForm.casa, false, "the raw columns stay out of the page data");
});

it("item-detail gives the ladder view, the unprompted count, dated claims, pronunciations, each quote's session title and date, and whether an extractor model is pinned", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-18T17:00:00Z") });
  let pinned = true;
  const h = harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"],
    catalog: async () => ({ rolePins: { extractor: pinned ? { model: { provider: "fake", id: "m" } } : null, auditor: null } }) });
  await flush();
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const db = h.db();
  db.saveBatch("c1", "b1", [{ ref: "casa", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }], [
    { ...ev("u1", { occurred_at: "2026-11-17T10:00:00.000Z" }), item_ref: "casa" },
    { ...ev("u2", { outcome: "wrong", fix: "casa", occurred_at: "2026-11-18T10:00:00.000Z" }), item_ref: "casa" },
    { ...ev("u3", { task: "unprompted", question_form: null, occurred_at: "2026-11-18T11:00:00.000Z" }), item_ref: "casa" },
    { ...ev("u4", { modality: null, task: null, help: null, outcome: null, claim: "knows", used_form: null, question_form: null, quote: "ya sé casa", chat_id: "gone", occurred_at: "2026-11-18T12:00:00.000Z" }), item_ref: "casa" },
  ]);
  const [casa] = db.itemSummaries("es");
  db.replacePronunciations(casa!.id, [{ pronunciation: "ˈkasa", notation: "IPA", meaning: "house" }], "2026-11-18T13:00:00.000Z");
  db.db.prepare("UPDATE item_schedule SET due = '2026-11-18T16:00:00.000Z', state = 1").run();
  const detail = await call("item-detail", { itemId: casa!.id });
  assert.equal(detail.ladder.written.openMiss, true);
  assert.equal(detail.ladder.written.steps.find((s: any) => s.form === "write_cued").openMiss.at, "2026-11-18T10:00:00.000Z");
  assert.deepEqual(detail.ladder.next_test, { modality: "wrote", task: "cued_recall", form: "write_cued" });
  assert.equal(detail.ladder.unprompted, 1);
  assert.equal(detail.unprompted, 1);
  assert.deepEqual(detail.claims, [{ claim: "knows", quote: "ya sé casa", occurred_at: "2026-11-18T12:00:00.000Z", chat_id: "gone", chatTitle: null, chatCreatedAt: null }]);
  assert.deepEqual(detail.pronunciations, [{ pronunciation: "ˈkasa", notation: "IPA", meaning: "house" }]);
  assert.deepEqual([detail.pronunciationsFetchedAt, detail.pronunciationsStale], ["2026-11-18T13:00:00.000Z", false]);
  const quote = detail.observations.find((o: any) => o.message_id === "u1");
  assert.deepEqual([quote.chatTitle, quote.chatCreatedAt], ["c1", "2026-11-15T00:00:00Z"]);
  assert.equal(detail.extractorPinned, true);
  assert.deepEqual([detail.said_unknown, detail.dueNow], [false, true]);
  assert.ok(detail.item && detail.aliases && detail.assessments && "schedule" in detail, "the fields the current page reads stay");
  pinned = false;
  assert.equal((await call("item-detail", { itemId: casa!.id })).extractorPinned, false);
});

it("item-detail places each answer on its ladder step by the ladder's own rule, for the word page's mistakes and quotes", async t => {
  const h = harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"] });
  await flush();
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const db = h.db();
  db.saveBatch("c1", "b1", [{ ref: "casa", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" }], [
    { ...ev("u1"), item_ref: "casa" },
    { ...ev("u2", { question_form: "hear_pick", modality: "heard", task: "options" }), item_ref: "casa" },
    { ...ev("u3", { question_form: "recall", modality: "read" }), item_ref: "casa" },
    { ...ev("u4", { question_form: null, task: "free_recall" }), item_ref: "casa" },
    { ...ev("u5", { task: "unprompted", question_form: null }), item_ref: "casa" },
    { ...ev("u6", { modality: null, task: null, help: null, outcome: null, claim: "dont_know", used_form: null, question_form: null }), item_ref: "casa" },
  ]);
  const [casa] = db.itemSummaries("es");
  const detail = await call("item-detail", { itemId: casa!.id });
  const placed = Object.fromEntries(detail.observations.map((o: any) => [o.message_id, o.step]));
  assert.deepEqual(placed, {
    u1: { track: "written", form: "write_cued" }, u2: { track: "heard", form: "hear_pick" }, u3: { track: "written", form: "read_pick" },
    u4: { track: "written", form: "own_sentence" }, u5: null, u6: null,
  }, "a reading recall sits at read_pick, an old free recall reads as own_sentence, unprompted use and claims sit on no step");
});

it("a later pass at a harder step clears the open miss: the tile loses its red mark, the word leaves Missed, not fixed, and the mistake reads fixed since", async t => {
  const h = harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"] });
  await flush();
  const call = async (name: string, input?: unknown) => await h.handlers.get(name)!(input) as any;
  const db = h.db();
  const word = (form: string) => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  const day = (d: number) => `2026-11-${d}T10:00:00.000Z`;
  db.saveBatch("c1", "b1", [word("casa"), word("perro"), word("gato")], [
    // casa: missed "type it from a cue", later passed "type it in a sentence".
    { ...ev("u1", { occurred_at: day(10) }), item_ref: "casa" },
    { ...ev("u2", { outcome: "wrong", fix: "casa", occurred_at: day(11) }), item_ref: "casa" },
    { ...ev("u3", { question_form: "write_free", task: "free_recall", occurred_at: day(12) }), item_ref: "casa" },
    // perro: the same miss, later passed only at the easier read_pick.
    { ...ev("u1", { occurred_at: day(10) }), item_ref: "perro" },
    { ...ev("u2", { outcome: "wrong", fix: "perro", occurred_at: day(11) }), item_ref: "perro" },
    { ...ev("u3", { question_form: "read_pick", modality: "read", task: "options", occurred_at: day(12) }), item_ref: "perro" },
    // gato: the same miss, later passed only on the Heard track.
    { ...ev("u2", { outcome: "wrong", fix: "gato", occurred_at: day(11) }), item_ref: "gato" },
    { ...ev("u3", { question_form: "hear_type", modality: "heard", occurred_at: day(12) }), item_ref: "gato" },
  ]);
  const data = await call("overview", {});
  const byForm = Object.fromEntries(data.items.map((i: any) => [i.form, i]));
  assert.deepEqual(byForm.casa.bars.written, { steps: [{ form: "read_pick", state: "passed" }, { form: "write_cued", state: "passed" }, { form: "write_free", state: "passed" }, { form: "own_sentence", state: "not_tested" }], tested: true, openMiss: false }, "cleared by the harder pass");
  // Changed with the ladder rework: the write_cued pass before the miss stands.
  assert.deepEqual(byForm.perro.bars.written, { steps: [{ form: "read_pick", state: "passed" }, { form: "write_cued", state: "passed" }, { form: "write_free", state: "not_tested" }, { form: "own_sentence", state: "not_tested" }], tested: true, openMiss: true }, "an easier pass clears nothing");
  assert.deepEqual([byForm.gato.bars.written.openMiss, byForm.gato.bars.heard.openMiss], [true, false], "a pass on the other track clears nothing");
  const missed = { ...initialState(ALL), filters: { ...initialState(ALL).filters, missed: true } };
  assert.deepEqual(visibleWords(data.items, missed).map((w: any) => w.form).sort(), ["gato", "perro"], "Missed, not fixed");
  assert.equal(filterCounts(data.items, initialState(ALL)).filters.missed, 2);

  const detail = await call("item-detail", { itemId: byForm.casa.id });
  assert.equal(detail.ladder.written.steps.find((s: any) => s.form === "write_cued").openMiss, null, "no open miss on its step");
  const fixed = Object.fromEntries(detail.observations.map((o: any) => [o.message_id, o.fixed]));
  assert.deepEqual(fixed, { u1: false, u2: true, u3: false }, "the miss is fixed since; right answers are no mistakes");
  const perro = await call("item-detail", { itemId: byForm.perro.id });
  assert.equal(perro.observations.find((o: any) => o.message_id === "u2").fixed, false);
});

it("overview stays quick for 3,000 words of one language and reads them in a bounded number of queries, not one per word (risk table)", async t => {
  const h = harness(t, [{ id: "c1", updatedAt: "2026-11-18T12:00:00Z", messages: closedChat, kind: LESSON }], { languages: ["es"] });
  await flush();
  const db = h.db();
  const WORDS = 3_000;
  const forms = Array.from({ length: WORDS }, (_, i) => `palabra${i}`);
  const answers = [
    { question_form: "read_pick", modality: "read", task: "options" }, {}, { outcome: "wrong", fix: "x" },
    { question_form: "write_free", task: "free_recall" }, { question_form: "hear_pick", modality: "heard", task: "options" },
  ];
  db.saveBatch("c1", "b1", forms.map(form => ({ ref: form, language: "es", kind: "word" as const, form, form_key: form, meaning: `${form} meaning` })),
    forms.flatMap((form, i) => answers.slice(0, 1 + (i % answers.length)).map((extra, n) =>
      ({ ...ev(`u${n}`, { used_form: form, quote: form, occurred_at: `2026-11-${10 + n}T10:00:00.000Z`, ...extra }), item_ref: form }))));
  const ids = db.itemSummaries("es").map(i => i.id);
  for (const id of ids.filter((_, i) => i % 3 === 0)) db.replacePronunciations(id, [{ pronunciation: "paˈlaβɾa", notation: "IPA", meaning: "word" }], "2026-11-18T11:00:00.000Z");

  let queries = 0;
  const proto = StatementSync.prototype as unknown as Record<"all" | "get" | "run" | "iterate", (...args: unknown[]) => unknown>;
  const originals = (["all", "get", "run", "iterate"] as const).map(name => [name, proto[name]] as const);
  for (const [name, original] of originals) proto[name] = function (this: unknown, ...args: unknown[]) { queries++; return original.apply(this, args); };
  const started = performance.now();
  let data: any;
  try { data = await h.handlers.get("overview")!({ language: "es" }); }
  finally { for (const [name, original] of originals) proto[name] = original; }
  const elapsed = performance.now() - started;

  assert.equal(data.items.length, WORDS);
  assert.equal(data.items.filter((i: any) => i.pronunciations.length).length, WORDS / 3);
  assert.ok(data.items.some((i: any) => i.bars.written.openMiss) && data.items.some((i: any) => i.bars.heard.steps[0].state === "passed"), "the answers are read");
  assert.ok(queries <= 20, `a bounded number of queries, not one per word: ${queries}`);
  assert.ok(elapsed < 5_000, `overview took ${Math.round(elapsed)} ms for ${WORDS} words`);
});

it("the first start with the two-types rule on writes two_types_since once; a database that already has it keeps it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 10, 30, 10).getTime() });
  const fresh = harness(t, [], { languages: ["zh"] });
  await flush();
  assert.equal(fresh.db().twoTypesSince(), new Date(2026, 10, 30, 10).toISOString(), "a new database: the first start's time");
  const reopened = harness(t, [], { languages: ["zh"], seed: store => store.setMeta("two_types_since", "2026-11-20T09:00:00.000Z") });
  await flush();
  assert.equal(reopened.db().twoTypesSince(), "2026-11-20T09:00:00.000Z", "a database re-opened later keeps the time it was first written");
});

it("on the Words page an ability reliable on one question type when the rule turned on stays reliable; after its next miss it needs another kind of question", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: new Date(2026, 10, 30, 10).getTime() });
  let wan = 0;
  const h = harness(t, [], { languages: ["zh"], seed: store => {
    store.setMeta("reliable_since", "2026-11-01T00:00:00.000Z");
    const drill = (message_id: string, occurred_at: string, outcome = "right") => ({ ...ev(message_id, { occurred_at, outcome, question_type: "drill", used_form: "碗", quote: "碗" }), item_ref: "w" });
    wan = store.saveBatch("c1", "b1", [{ ref: "w", language: "zh", kind: "word", form: "碗", form_key: "碗", meaning: "bowl" }],
      [drill("d1", "2026-11-10T10:00:00.000Z"), drill("d2", "2026-11-11T10:00:00.000Z"), drill("d3", "2026-11-12T10:00:00.000Z")] as never).itemIds[0]!;
  } });
  await flush();
  const states = async () => (await h.handlers.get("item-detail")!({ itemId: wan }) as any).ladder.written.steps.map((s: any) => s.state);
  assert.deepEqual(await states(), ["reliable", "reliable", "not_tested", "not_tested"]);
  const bars = async () => ((await h.handlers.get("overview")!({}) as any).items.find((i: any) => i.id === wan)).bars.written;
  const before = await bars();
  t.mock.timers.setTime(new Date(2026, 11, 3, 10).getTime());
  const db = h.db();
  const drill = (message_id: string, occurred_at: string, outcome = "right") => ({ ...ev(message_id, { occurred_at, outcome, question_type: "drill", used_form: "碗", quote: "碗" }), item_id: wan });
  db.saveBatch("c1", "b2", [], [drill("d4", "2026-12-01T10:00:00.000Z", "wrong"), drill("d5", "2026-12-01T11:00:00.000Z"), drill("d6", "2026-12-02T10:00:00.000Z"), drill("d7", "2026-12-02T11:00:00.000Z")] as never);
  assert.deepEqual(await states(), ["reliable", "passed", "not_tested", "not_tested"]);
  const cued = (await h.handlers.get("item-detail")!({ itemId: wan }) as any).ladder.written.steps[1];
  assert.deepEqual([cued.wasReliable, cued.counted], [true, { answers: 3, days: 2, types: ["drill"] }]);
  assert.notDeepEqual(await bars(), before, "the overview's bar follows the same rule");
});
