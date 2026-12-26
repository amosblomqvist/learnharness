import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import { Store } from "../../src/repository/store/store.ts";
import { HEARD, WRITTEN } from "../../src/repository/ladder/abilities.ts";
import { HEARD_DONE, createTools, dueItems, dueState, fixedSince, hardestPassed, ladderView, lookup, nextHeard, nextTest } from "../../src/repository/tools.ts";
import { DUE_DESCRIPTION, PRACTICE_NOTE, PROBER_NOTE, TOOL_NOTE } from "../../src/repository/sessions/instructions.ts";
import { dayBounds, studyDay } from "../../src/repository/ladder/scheduler.ts";
import { TARGET_DESCRIPTION, validateDeclared } from "../../src/repository/questions/declare.ts";
import { abilityStates, wordStates } from "../../src/repository/ladder/abilities.ts";
import { tempDir, tempStore, datedFrom, twoTypesFrom } from "./helpers.ts";
import { formKey } from "../../src/repository/words/normalize.ts";
import { fakeConclude, fakePose, fakeSubmit, withFakeType } from "./questions/fake-practice-type.ts";
import { storyConclude, storyPayload, storyPose, storySubmit } from "./questions/story-fixtures.ts";
import { hingeConclude, hingePayload, hingePose, hingeSubmit } from "./questions/hinge-fixtures.ts";
import { dictoglossConclude, dictoglossPayload, dictoglossPose, dictoglossSubmit } from "./questions/dictogloss-fixtures.ts";
import { BILL_RELIABLE_SINCE, BILL_TWO_TYPES_SINCE, billDetail } from "./page/word-panel-fixtures.ts";
import { concluded, posed } from "./practice-messages.ts";

const NOW = Date.parse("2026-11-18T12:00:00Z");
let message = 0;

/** Schedules are worked out from the answers, so a test that needs an exact one says what the store shows. */
function setSchedule(store: Store, itemId: number, schedule: { due: string; state?: number; due_day?: string | null } | null) {
  const read = store.schedule.bind(store);
  store.schedule = id => (id !== itemId ? read(id) : schedule === null ? undefined
    : { ...read(id)!, due: schedule.due, due_day: schedule.due_day ?? null, state: (schedule.state ?? 1) as 1, last_review: null });
}

/** Adds an item with one observation, then sets its schedule. */
async function addItem(store: Store, form: string, schedule: { due: string; state?: number; due_day?: string | null } | null, opts: { language?: string; level?: string } = {}) {
  const language = opts.language ?? "es";
  const id = `m${++message}`;
  const { itemIds } = await store.saveBatch("c1", id, [{ ref: "x", language, kind: "word", form, form_key: form, meaning: `${form} meaning` }],
    [{ modality: "read", task: "options", help: "hinted", outcome: "right", claim: null, used_form: form, quote: form, fix: null, chat_id: "c1", message_id: id, occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "x" }]);
  const itemId = itemIds[0]!;
  setSchedule(store, itemId, schedule);
  if (opts.level) await store.saveAssessment({ item_id: itemId, level: opts.level as never, reason: "r", weak_points: "gender", trigger: "threshold", model: "m",
    last_observation_id: 1_000_000, created_at: "2026-11-02T00:00:00.000Z" }, [], undefined);
  return itemId;
}

/** One after another, so ids follow the list. */
async function inTurn<T, R>(list: readonly T[], run: (value: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (const value of list) out.push(await run(value));
  return out;
}

async function setup(t: { after(fn: () => void): void }) {
  const temp = await tempStore(); t.after(temp.dispose);
  return temp.store;
}

it("gives due_items to the practice agent and the prober, lookup_items to every agent, no known_items, and nothing outside the language kinds", async t => {
  const store = await setup(t);
  const names = (kind: Parameters<typeof createTools>[1], agent: Parameters<typeof createTools>[2]) => createTools(store, kind, agent).map(tool => tool.name);
  assert.deepEqual(names({ language: "es", shape: "practice" }, "practice"), ["lookup_items", "due_items"]);
  assert.deepEqual(names({ language: "es", shape: "lesson" }, "prober"), ["lookup_items", "due_items"]);
  assert.deepEqual(names({ language: "es", shape: "lesson" }, "teacher"), ["lookup_items"]);
  for (const agent of ["prober", "teacher", "practice"] as const) assert.deepEqual(names(null, agent), []);
  const due = createTools(store, { language: "es", shape: "practice" }, "practice")[1] as unknown as { parameters: { properties: { limit: { maximum: number } } } };
  assert.equal(due.parameters.properties.limit.maximum, 50);
});

it("lists due items most overdue first, then lowest level, then id", async t => {
  const store = await setup(t);
  await addItem(store, "later", { due: "2026-11-18T11:59:00.000Z" });
  const produces = await addItem(store, "tie-produces", { due: "2026-11-10T00:00:00.000Z" }, { level: "produces" });
  await addItem(store, "tie-unknown", { due: "2026-11-10T00:00:00.000Z" }, { level: "unknown" });
  await addItem(store, "tie-unassessed", { due: "2026-11-10T00:00:00.000Z" });
  await addItem(store, "oldest", { due: "2026-11-01T00:00:00.000Z" });
  await addItem(store, "future", { due: "2026-11-19T00:00:00.000Z" });
  await addItem(store, "review-today", { due: "2026-11-25T09:00:00.000Z", state: 2, due_day: "2026-11-18" });
  await addItem(store, "unscheduled", null);
  await addItem(store, "french", { due: "2026-11-01T00:00:00.000Z" }, { language: "fr" });
  const result = dueItems(store, "es", {}, NOW);
  assert.deepEqual(result.items.map(i => i.form), ["oldest", "tie-unknown", "tie-unassessed", "tie-produces", "later", "review-today"]);
  assert.equal(result.due_total, 6);
  assert.equal(result.nothing_due, undefined);
  const first = result.items.find(i => i.form === "tie-produces")!;
  assert.equal(first.level, "produces");
  assert.equal(first.weak_points, "gender");
  assert.equal(first.meaning, "tie-produces meaning");
  assert.ok(produces > 0);
});

it("clamps limit to the ceiling and uses the default limit", async t => {
  const store = await setup(t);
  for (let i = 0; i < 14; i++) await addItem(store, `w${i}`, { due: `2026-11-0${(i % 9) + 1}T00:00:00.000Z` });
  assert.equal(dueItems(store, "es", {}, NOW).items.length, 10);
  assert.equal(dueItems(store, "es", { limit: 3 }, NOW).items.length, 3);
  await store.saveSettings({ ...store.settings(), dueCeiling: 12, dueLimit: 2 });
  assert.equal(dueItems(store, "es", { limit: 100 }, NOW).items.length, 12);
  assert.equal(dueItems(store, "es", {}, NOW).items.length, 2);
  assert.equal(dueItems(store, "es", { limit: 0 }, NOW).items.length, 1);
  assert.equal(dueItems(store, "es", {}, NOW).due_total, 14);
});

it("says when nothing is due and offers the soonest items only when asked", async t => {
  const store = await setup(t);
  await addItem(store, "far", { due: "2026-12-30T00:00:00.000Z" });
  await addItem(store, "soon", { due: "2026-11-20T00:00:00.000Z" });
  assert.deepEqual(dueItems(store, "es", {}, NOW), { items: [], due_total: 0, nothing_due: true });
  const early = dueItems(store, "es", { early: true }, NOW);
  assert.equal(early.early, true);
  assert.deepEqual(early.items.map(i => i.form), ["soon", "far"]);
  await addItem(store, "now", { due: "2026-11-18T00:00:00.000Z" });
  const due = dueItems(store, "es", { early: true }, NOW);
  assert.equal(due.early, undefined);
  assert.deepEqual(due.items.map(i => i.form), ["now"]);
});

type Attempt = { modality: string | null; task: string | null; outcome: string | null; help: string | null; question_form?: string | null };
const pass = (modality: string, task: string): Attempt => ({ modality, task, outcome: "right", help: "none" });
const step = (modality: string, task: string, form: string) => ({ modality, task, form });
const READ_PICK = pass("read", "options"), WRITE_CUED = pass("wrote", "cued_recall"), WRITE_FREE = pass("wrote", "free_recall");
const HEAR_PICK = pass("heard", "options"), HEAR_TYPE = pass("heard", "cued_recall");
const PICK = step("read", "options", "read_pick"), CUED = step("wrote", "cued_recall", "write_cued"), FREE = step("wrote", "free_recall", "write_free"), TYPE = step("heard", "cued_recall", "hear_type");
const OWN = { modality: "wrote", task: "free_recall", form: "own_sentence", note: "own sentence in a new context, or against a near-twin" };

it("starts the written track one form above the hardest written form passed unaided, at write_cued with none", () => {
  const rows: [string, Attempt[], object][] = [
    ["no history", [], CUED],
    ["read_pick passed", [READ_PICK], CUED],
    ["write_cued passed", [WRITE_CUED], FREE],
    ["write_cued passed skips read_pick", [READ_PICK, WRITE_CUED], FREE],
    // write_free and own_sentence share wrote/free_recall: a pass there is a pass on own_sentence, the hardest form.
    ["wrote/free_recall passed", [WRITE_FREE], OWN],
    ["a hard pass counts for the easier forms", [WRITE_FREE, { ...READ_PICK, outcome: "right" }], OWN],
    // Changed with the ladder rework: after a miss the next test stays at the missed form until it is passed again.
    ["a later miss at an easier form keeps the next test there", [WRITE_FREE, { ...READ_PICK, outcome: "wrong" }], PICK],
    ["helped answers never count", [{ ...WRITE_CUED, help: "hinted" }, { ...WRITE_FREE, help: "primed" }], CUED],
    ["wrong answers never count", [{ ...WRITE_CUED, outcome: "wrong" }, { ...WRITE_FREE, outcome: "partial" }], CUED],
    ["heard passes say nothing about writing", [HEAR_PICK, HEAR_TYPE], CUED],
    ["spoken answers are on no track", [pass("spoke", "free_recall")], CUED],
    ["an observation with no modality", [{ modality: null, task: null, outcome: null, help: null }], CUED],
  ];
  for (const [name, attempts, expected] of rows) assert.deepEqual(nextTest(attempts), expected, name);
});

it("the heard next test stays at hear_type until every heard ability is reliable, then reads heard forms reliable; after a heard miss it stays at the missed ability until it is passed again", () => {
  const since = new Date(2026, 10, 1).toISOString();
  let n = 0;
  const on = (d: number, a: Attempt, question_form: string | null) => ({ ...a, question_form, question_type: question_form ? "drill" : null, occurred_at: new Date(2026, 10, 1 + d, 10).toISOString(), id: ++n });
  const type = (d: number) => on(d, HEAR_TYPE, "hear_type"), pick = (d: number) => on(d, HEAR_PICK, "hear_pick");
  const wrong = <A extends Attempt>(a: A) => ({ ...a, outcome: "wrong" });
  const HEARD_PICK = step("heard", "options", "hear_pick");
  const reliable = [type(1), type(2), type(3)];
  const rows: [string, (Attempt & { occurred_at: string; id: number })[], object | undefined][] = [
    ["no history", [], TYPE],
    ["hear_pick passed", [pick(1)], TYPE],
    ["hear_type passed once: it stays at hear_type", [type(1)], TYPE],
    ["hear_type passed three times on one study day: not reliable yet", [type(1), { ...type(1), id: ++n }, { ...type(1), id: ++n }], TYPE],
    ["hear_type reliable: done", reliable, undefined],
    ["hear_type reliable, then a miss there: back to hear_type", [...reliable, wrong(type(4))], TYPE],
    ["a hear_pick miss after a hear_type pass stays at hear_pick", [type(1), wrong(pick(2))], HEARD_PICK],
    ["a hear_pick miss with hear_type reliable stays at hear_pick", [...reliable, wrong(pick(4))], HEARD_PICK],
    ["a right hear_pick clears the miss and the ladder climbs", [type(1), wrong(pick(2)), pick(3)], TYPE],
    // Changed with the fix for "heard forms reliable": it is said only when every heard ability is reliable.
    ["a right hear_type clears a hear_pick miss; hear_type is still reliable but hear_pick is only passed: it stays at hear_type", [...reliable, wrong(pick(4)), type(5)], TYPE],
    ["right hear_type answers on two more days make hear_pick reliable again: done", [...reliable, wrong(pick(4)), type(5), type(6), type(7)], undefined],
    ["a helped miss opens nothing", [type(1), { ...wrong(pick(2)), help: "hinted" }], TYPE],
    ["helped passes never count", [{ ...type(1), help: "hinted" }, { ...type(2), help: "hinted" }, { ...type(3), help: "hinted" }], TYPE],
    ["passes from before the upgrade never make it reliable", [on(-3, HEAR_TYPE, "hear_type"), on(-2, HEAR_TYPE, "hear_type"), on(-1, HEAR_TYPE, "hear_type")], TYPE],
    ["model-labelled passes never make it reliable", [on(1, HEAR_TYPE, null), on(2, HEAR_TYPE, null), on(3, HEAR_TYPE, null)], TYPE],
    ["a written miss leaves the heard track alone", [...reliable, wrong(on(4, WRITE_CUED, "write_cued"))], undefined],
  ];
  // These answers were given before the two-types rule turned on, so the rule without types decides them.
  const ruleOn = new Date(2026, 10, 30).toISOString();
  for (const [name, attempts, expected] of rows) assert.deepEqual(nextHeard(attempts, since, ruleOn), expected, name);
  assert.deepEqual(nextHeard(reliable, since), TYPE, "with the two-types rule on since before them, one question type is not reliable");
  assert.deepEqual(nextHeard(reliable), TYPE, "with no upgrade time nothing counts toward reliable");
  assert.equal(HEARD_DONE, "heard forms reliable");
});

it("gives each due item next_test and, only while speech is ready for the session's language, next_heard", async t => {
  const store = await setup(t);
  datedFrom(store, "2026-11-01T00:00:00.000Z");
  const casa = await addItem(store, "casa", { due: "2026-11-10T00:00:00.000Z" });
  const observe = (id: string, modality: string, task: string, question_form: string | null = null, occurred_at = "2026-11-02T00:00:00.000Z") => store.saveBatch("c1", id, [], [{ modality, task, help: "none", outcome: "right", claim: null, used_form: "casa", quote: "casa", fix: null,
    chat_id: "c1", message_id: id, occurred_at, item_id: casa, question_form }]);
  const first = (heard: boolean) => dueItems(store, "es", {}, NOW, undefined, heard).items[0]!;
  assert.deepEqual(first(true).next_test, CUED, "the seed observation is helped: no written pass");
  assert.deepEqual(first(true).next_heard, TYPE);
  assert.ok(!("next_heard" in first(false)), "speech not ready: no next_heard");
  await observe("o1", "wrote", "cued_recall");
  await observe("o2", "heard", "options");
  assert.deepEqual(first(true).next_test, FREE);
  assert.deepEqual(first(true).next_heard, TYPE);
  await observe("o3", "heard", "cued_recall");
  // Changed with the ladder rework: a hear_type pass keeps next_heard at hear_type until hear_type is
  // reliable; only then does next_heard say so instead of being missing.
  assert.deepEqual(first(true).next_heard, TYPE, "hear_type passed, labelled by the model: not reliable");
  for (const [i, at] of ["2026-11-03T12:00:00.000Z", "2026-11-04T12:00:00.000Z", "2026-11-05T12:00:00.000Z"].entries()) await observe(`h${i}`, "heard", "cued_recall", "hear_type", at);
  assert.deepEqual(first(true).next_heard, TYPE, "no question type: not reliable");
  twoTypesFrom(store, "2026-11-06T00:00:00.000Z");
  assert.equal(first(true).next_heard, "heard forms reliable", "hear_type reliable when the two-types rule turned on");
  assert.ok(!("next_heard" in first(false)), "still missing while speech is not ready");
  await observe("o4", "wrote", "free_recall");
  assert.deepEqual(first(true).next_test, OWN, "every written form passed: the note");

  let ready = (_language: string) => false;
  const due = (agent: "practice" | "prober", shape: "practice" | "lesson") => createTools(store, { language: "es", shape }, agent, () => ({ chatId: "c1", messages: [] }), language => ready(language)).find(tool => tool.name === "due_items") as unknown as
    { execute(id: string, params: object): Promise<{ details: { items: { next_test: object; next_heard?: object }[] } }> };
  const fresh = await addItem(store, "perro", { due: "2026-11-01T00:00:00.000Z" });
  assert.ok(fresh > 0);
  const item = async (agent: "practice" | "prober", shape: "practice" | "lesson") => (await due(agent, shape).execute("call", {})).details.items[0]!;
  for (const [agent, shape] of [["practice", "practice"], ["prober", "lesson"]] as const) {
    ready = () => false;
    assert.deepEqual((await item(agent, shape)).next_test, CUED, `${agent}: perro has no unaided pass`);
    assert.ok(!("next_heard" in await item(agent, shape)), `${agent}: speech not ready`);
    ready = language => language === "zh";
    assert.ok(!("next_heard" in await item(agent, shape)), `${agent}: the voice does not speak es`);
    ready = language => language === "es";
    assert.deepEqual((await item(agent, shape)).next_heard, TYPE, `${agent}: readiness is read at call time`);
  }
});

it("gives each due item the state of each ability, written always and heard only while speech is ready, with the question types of its counted answers for a passed or reliable one", async t => {
  const store = await setup(t);
  datedFrom(store, "2026-11-01T00:00:00.000Z");
  const casa = await addItem(store, "casa", { due: "2026-11-10T00:00:00.000Z" });
  let n = 0;
  const save = (shape: { modality: string; task: string; question_form: string | null; question_type: string | null }, occurred_at: string, outcome = "right") =>
    store.saveBatch("c1", `g${++n}`, [], [{ ...shape, help: "none", outcome, claim: null, used_form: "casa", quote: "casa", fix: null, chat_id: "c1", message_id: `g${n}`, occurred_at, item_id: casa }]);
  const listenPick = { modality: "heard", task: "options", question_form: "hear_pick", question_type: "lesson" };
  await save(listenPick, "2026-11-05T12:00:00.000Z");
  await save(listenPick, "2026-11-06T12:00:00.000Z");
  await save({ ...listenPick, question_type: "drill" }, "2026-11-07T12:00:00.000Z");
  await save({ modality: "read", task: "options", question_form: null, question_type: null }, "2026-11-07T13:00:00.000Z");
  await save({ modality: "wrote", task: "cued_recall", question_form: "write_cued", question_type: "drill" }, "2026-11-08T12:00:00.000Z", "wrong");
  const first = (heard: boolean) => dueItems(store, "es", {}, NOW, undefined, heard).items[0]!;
  assert.deepEqual(first(true).abilities, {
    read_pick: { state: "passed", types: [] },
    write_cued: { state: "not_passed_yet" },
    write_free: { state: "not_tested" },
    own_sentence: { state: "not_tested" },
    hear_pick: { state: "reliable", types: ["lesson", "drill"] },
    hear_type: { state: "not_tested" },
  });
  assert.deepEqual(Object.keys(first(true).abilities), ["read_pick", "write_cued", "write_free", "own_sentence", "hear_pick", "hear_type"], "easiest first, written then heard");
  assert.deepEqual(Object.keys(first(false).abilities), ["read_pick", "write_cued", "write_free", "own_sentence"], "speech not ready: no heard abilities");
});

it("labels due dates as overdue, today or later", () => {
  const { start, end } = dayBounds(NOW);
  const NOW_ = start + 6 * 3_600_000; // mid study day, whatever the local time zone
  const iso = (ms: number) => new Date(ms).toISOString();
  assert.equal(dueState({ due: iso(start - 60_000), due_day: null, state: 1 }, NOW_), "overdue");
  assert.equal(dueState({ due: iso(NOW_ - 60_000), due_day: null, state: 1 }, NOW_), "today");
  assert.equal(dueState({ due: iso(end - 60_000), due_day: null, state: 1 }, NOW_), "today");
  assert.equal(dueState({ due: iso(end + 60_000), due_day: null, state: 1 }, NOW_), "later");
  const yesterday = studyDay(start - 60_000), today = studyDay(NOW_);
  assert.equal(dueState({ due: iso(start), due_day: yesterday, state: 2 }, NOW_), "overdue");
  assert.equal(dueState({ due: iso(end + 5 * 86_400_000), due_day: today, state: 2 }, NOW_), "today");
});

it("looks up an item by a spelling the learner got right", async t => {
  const store = await setup(t);
  const { itemIds: [ir] } = await store.saveBatch("c1", "x1", [{ ref: "ir", language: "es", kind: "word", form: "ir", form_key: "ir", meaning: "to go" }],
    [{ modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: "fui", quote: "fui", fix: null, chat_id: "c1", message_id: "x1", occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "ir" }]);
  const byForm = lookup(store, "es", ["IR"]);
  assert.deepEqual(byForm.items.map(i => [i.form, "matched_spelling" in i]), [["ir", false]]);
  const bySpelling = lookup(store, "es", ["Fui", "mesa"]);
  assert.deepEqual(bySpelling.items.map(i => [i.form, (i as { matched_spelling?: string }).matched_spelling]), [["ir", "Fui"]]);
  assert.deepEqual(bySpelling.not_found, ["mesa"]);
  assert.deepEqual(lookup(store, "es", ["ir", "fui"]).items.map(i => [i.form, "matched_spelling" in i]), [["ir", false]], "one entry per item");
  assert.ok(ir);
});

it("lookup_items gives a form it does not find the saved words that hold it as a whole word, in shares_a_word", async t => {
  const store = await setup(t);
  const saved = async (language: string, form: string, meaning: string) => (await store.saveBatch("c1", `x-${form}`, [{ ref: "x", language, kind: "word", form, form_key: formKey(form, language), meaning }],
    [{ modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: form, quote: form, fix: null, chat_id: "c1", message_id: `x-${form}`, occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "x" }])).itemIds[0]!;
  const eau = await saved("fr", "l'eau", "water");
  const casa = await saved("pt", "a casa", "the house");
  await saved("pt", "chamar-se", "to be called");
  await saved("zh", "猫咪", "kitty");
  const water = lookup(store, "fr", ["eau"]);
  assert.deepEqual(water.not_found, ["eau"]);
  assert.deepEqual(water.shares_a_word, { eau: [{ id: eau, form: "l'eau", kind: "word", meaning: "water" }] });
  assert.deepEqual(lookup(store, "pt", ["casa"]).shares_a_word, { casa: [{ id: casa, form: "a casa", kind: "word", meaning: "the house" }] });
  assert.equal("shares_a_word" in lookup(store, "pt", ["chamar"]), false, "nothing shared: no field");
  assert.equal("shares_a_word" in lookup(store, "zh", ["猫"]), false);
  assert.equal("shares_a_word" in lookup(store, "pt", ["a casa"]), false, "a found form has none");
});

it("returns each item's id from lookup_items and due_items", async t => {
  const store = await setup(t);
  const casa = await addItem(store, "casa", { due: "2026-11-10T00:00:00.000Z" });
  assert.deepEqual(lookup(store, "es", ["casa"]).items.map(i => [i.id, i.form]), [[casa, "casa"]]);
  assert.deepEqual(dueItems(store, "es", {}, NOW).items.map(i => [i.id, i.form]), [[casa, "casa"]]);
});

it("checks the declared items when a question is posed", async t => {
  const store = await setup(t);
  const casa = await addItem(store, "casa", null);
  const fr = await addItem(store, "maison", null, { language: "fr" });
  const rows: [unknown, string[]][] = [
    [[], []],
    [[{ id: casa }, { form: "ir" }, { form: "casa" }, { form: "一…就" }], []],
    [[{ id: 99 }], ["id 99 is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form."]],
    [[{ id: fr }], [`id ${fr} is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form.`]],
    [[{ form: "把 + O + V" }], ['"把 + O + V" is a pattern. Declare the fixed word or phrase it tests, and join the fixed words of a paired phrase with … ("一…就").']],
    [[{ id: casa, form: "casa" }, {}], ["target entry 1 needs exactly one of id and form.", "target entry 2 needs exactly one of id and form."]],
    [[{ form: " " }], ["target entry 1 has an empty form."]],
    ["casa", ["target must be a list of entries."]],
  ];
  for (const [value, problems] of rows) assert.deepEqual(validateDeclared(store, "es", value), problems, JSON.stringify(value));
});

it("the notes and the target field never name known_items", () => {
  assert.match(PROBER_NOTE, /^If you have the `due_items` tool while probing, use it only to see/);
  assert.match(TARGET_DESCRIPTION, /ids come from lookup_items and due_items/);
  for (const text of [TOOL_NOTE, PROBER_NOTE, PRACTICE_NOTE, DUE_DESCRIPTION, TARGET_DESCRIPTION]) assert.doesNotMatch(text, /known_items/);
});

const progressCall = (id: string, callId: string, name: string, args: object) => ({ id, role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }], stopReason: "toolUse", timestamp: 1 });
const progressResult = (id: string, callId: string, name: string, details: unknown, isError = false) => ({ id, role: "toolResult", toolCallId: callId, toolName: name, content: [], details, isError, timestamp: 1 });
const progressDrill = (n: number, target: object[]) => {
  const input = { statement: "?", payload: { form: "write_free", target, modelSolution: "x" } };
  return [progressCall(`a${n}`, `d${n}`, "drill", input), { ...progressResult(`r${n}`, `d${n}`, "drill", null), ...posed({ problemId: `p${n}`, typeId: "drill", input }) }];
};
const progressConclude = (n: number, outcome: string, isError = false) => {
  const messages = concluded(`p${n}`, { outcome }, { call: `c${n}`, result: `cr${n}`, toolCall: `k${n}` });
  return isError ? [messages[0]!, { ...progressResult(`cr${n}`, `k${n}`, "conclude_question", null, true) }] : messages;
};
const handedOut = (ids: number[]) => [progressCall("a0", "due", "due_items", {}), progressResult("r0", "due", "due_items", { items: ids.map(id => ({ id })) })];
/** The learner's submission in drill `n`, message `s<n>` (a later one in the same drill: `s<n>b`). */
const progressSubmit = (n: number, submission: object = { status: "answered", text: "x" }, id = `s${n}`) => ({ id, role: "custom", customType: "plugin-problem-submission", display: true, content: "", timestamp: 1,
  details: { kind: "plugin-problem-submission", problemId: `p${n}`, pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission, thinking: "" } });
const CHAT = "chat1";
/** A read batch of the chat: these messages are processed, with these answers saved from them. */
async function readAnswers(store: Store, messageIds: string[], answers: { item: number; message: string; outcome?: string; help?: string; claim?: string }[] = []) {
  await store.saveBatch(CHAT, `batch:${messageIds.join(",")}`, [], answers.map(a => (a.claim
    ? { modality: null, task: null, help: null, outcome: null, claim: a.claim, used_form: null, quote: "?", fix: null, chat_id: CHAT, message_id: a.message, occurred_at: "2026-11-18T10:00:00.000Z", item_id: a.item }
    : { modality: "wrote", task: "free_recall", help: a.help ?? "none", outcome: a.outcome ?? "right", claim: null, used_form: "x", quote: "x", fix: a.outcome && a.outcome !== "right" ? "y" : null,
      chat_id: CHAT, message_id: a.message, occurred_at: "2026-11-18T10:00:00.000Z", question_form: "write_free", question_type: "drill", item_id: a.item })), [], messageIds);
}
const session = (messages: unknown[]) => ({ chatId: CHAT, messages: messages as never });

it("reliability never makes a word due: a word with every ability reliable and one with none reliable, given the same answers, are due on the same date", async t => {
  const { store, dispose } = await tempStore(() => Date.parse("2026-11-01T00:00:00.000Z")); t.after(dispose);
  // The same answers on three study days; only the first word's carry the form the code set, so only they count toward reliable.
  const answers = (ref: string, labelled: boolean) => [2, 3, 4].flatMap(day => [
    { modality: "wrote", task: "free_recall", question_form: labelled ? "own_sentence" : null, at: 10 },
    { modality: "heard", task: "cued_recall", question_form: labelled ? "hear_type" : null, at: 11 },
  ].map(a => ({ modality: a.modality, task: a.task, help: "none", outcome: "right", claim: null, used_form: "x", quote: "x", fix: null, chat_id: "c1",
    message_id: `${ref}-${day}-${a.at}`, occurred_at: `2026-11-0${day}T${a.at}:00:00.000Z`, question_form: a.question_form, question_type: a.question_form ? "drill" : null, item_ref: ref })));
  const { itemIds: [labelled, unlabelled] } = await store.saveBatch("c1", "b1", [
    { ref: "a", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" },
    { ref: "b", language: "es", kind: "word", form: "perro", form_key: "perro", meaning: "dog" },
  ], [...answers("a", true), ...answers("b", false)] as never);
  // The two-types rule turned on after these answers, so the labelled word keeps the reliable it had.
  twoTypesFrom(store, "2026-11-05T00:00:00.000Z");
  const states = (id: number) => { const s = wordStates(store.datedAttempts(id), store.reliableSince(), store.twoTypesSince()); return [...s.written, ...s.heard].map(a => a.state); };
  assert.deepEqual(states(labelled!), ["reliable", "reliable", "reliable", "reliable", "reliable", "reliable"]);
  assert.deepEqual(states(unlabelled!), ["passed", "passed", "passed", "passed", "passed", "passed"]);
  const due = store.schedule(labelled!)!.due;
  assert.equal(store.schedule(unlabelled!)!.due, due, "one review date, the same for both");
  const listed = (now: number) => dueItems(store, "es", {}, now).items.map(i => i.id).sort();
  assert.deepEqual(listed(Date.parse(due) + 86_400_000), [labelled, unlabelled].sort(), "both are due once the date comes");
  assert.deepEqual(listed(Date.parse("2026-11-04T12:00:00.000Z")), [], "neither is due before it");
});

it("due_items reports this practice session's progress: done, missed and owed a retest, and still to do", async t => {
  const store = await setup(t);
  const [casa, perro, gato, mesa] = await inTurn(["casa", "perro", "gato", "mesa"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const [call, result, drill, conclude, submit] = [progressCall, progressResult, progressDrill, progressConclude, progressSubmit];
  const messages = [
    call("a0", "due", "due_items", {}), result("r0", "due", "due_items", { items: [casa, perro, gato, mesa].map(id => ({ id })) }),
    ...drill(1, [{ id: casa }]), submit(1), ...conclude(1, "solved"),
    ...drill(2, [{ id: perro }, { form: "árbol" }]), submit(2), ...conclude(2, "movedOn"),
    ...drill(3, [{ id: gato }]), submit(3), ...conclude(3, "solvedWithHints"),
    ...drill(4, [{ id: gato }]), submit(4), ...conclude(4, "solved"),
    ...drill(5, [{ id: casa }]), submit(5), ...conclude(5, "surrendered", true), // a refused conclude closes nothing
    ...drill(6, [{ id: mesa }]), // still open
  ];
  await readAnswers(store, ["s1", "s2", "s3", "s4", "s5"], [
    { item: casa!, message: "s1" }, { item: perro!, message: "s2", outcome: "wrong" }, { item: gato!, message: "s3", outcome: "partial" }, { item: gato!, message: "s4" },
  ]);
  const progress = dueItems(store, "es", {}, NOW, session(messages)).session;
  assert.deepEqual(progress, {
    done: [{ id: casa, form: "casa" }, { id: gato, form: "gato" }],
    retest: [{ id: perro, form: "perro" }, { form: "árbol" }],
    to_do: [{ id: mesa, form: "mesa" }],
  });
  assert.equal(dueItems(store, "es", {}, NOW).session, undefined, "no session outside a practice chat");
  const tool = createTools(store, { language: "es", shape: "practice" }, "practice", () => session(messages)).find(tool => tool.name === "due_items") as unknown as { execute(id: string, params: object): Promise<{ details: { session?: unknown } }> };
  assert.deepEqual((await tool.execute("call", {})).details.session, progress);
  const prober = createTools(store, { language: "es", shape: "lesson" }, "prober", () => session(messages)).find(tool => tool.name === "due_items") as unknown as typeof tool;
  assert.equal((await prober.execute("call", {})).details.session, undefined, "the prober reads due items only");
  assert.match(DUE_DESCRIPTION, /it also returns session: .*done.*retest.*to_do/);
});

it("lists the new question types in an ability's types: a dialogue and a story turn count as types of their own", async t => {
  const store = await setup(t);
  datedFrom(store, "2026-11-01T00:00:00.000Z");
  const casa = await addItem(store, "casa", { due: "2026-11-10T00:00:00.000Z" });
  let n = 0;
  const save = (shape: { modality: string; task: string; question_form: string; question_type: string }, occurred_at: string) =>
    store.saveBatch("c1", `t${++n}`, [], [{ ...shape, help: "none", outcome: "right", claim: null, used_form: "casa", quote: "casa", fix: null, chat_id: "c1", message_id: `t${n}`, occurred_at, item_id: casa }]);
  await save({ modality: "heard", task: "options", question_form: "hear_pick", question_type: "dialogue" }, "2026-11-05T12:00:00.000Z");
  await save({ modality: "wrote", task: "free_recall", question_form: "own_sentence", question_type: "story_relay" }, "2026-11-06T12:00:00.000Z");
  const abilities = dueItems(store, "es", {}, NOW).items[0]!.abilities;
  assert.deepEqual(abilities.hear_pick, { state: "passed", types: ["dialogue"] });
  assert.deepEqual(abilities.own_sentence, { state: "passed", types: ["story_relay"] });
});

it("describes due_items with its two tracks and the ability states, in the drafted wording", () => {
  assert.equal(DUE_DESCRIPTION, "List the items in this chat's language that are due for practice, most overdue first. Each has an id, the state of each of its abilities (abilities), and the drill form to test it with next: next_test for writing and next_heard for hearing. The abilities, easiest first. In writing: read_pick (recognise it), write_cued (recall it with a cue), write_free (recall it without a cue), own_sentence (use it in a sentence of their own). By ear: hear_pick (recognise it by ear), hear_type (write down what they heard). Each state is not_tested (never asked), not_passed_yet (asked, never right without help), passed (right without help at least once) or reliable (right without help three times, on at least two days and in at least two question types, since the last miss at that ability, counting only answers given since this rule was added whose ability the app set; an ability that was reliable when the two-types rule began stays reliable until its next miss there). types lists the question types of the answers that count toward reliable: drill, dialogue, dictogloss, hinge_reading, story_relay or lesson. A right answer at a harder ability counts for the easier ones. A miss never removes a pass. The states never make an item due; they show where it stands. next_test is one step above the hardest written ability passed: write_cued when none is passed, or only read_pick. After a miss it stays at the missed ability until the learner passes it again. Once own_sentence is passed, next_test carries a note: have the learner use it in a sentence of their own in a new context, or test it against a near-twin (a word or phrase the learner could confuse it with; you choose the twin). next_heard follows the same rule by ear: hear_type when hear_pick at most is passed. It stays at hear_type until every heard ability is reliable, then reads \"heard forms reliable\". next_heard and the heard abilities are missing while audio cannot speak this language. In a practice session it also returns session: the items whose first answer in a question of this session was right without help (done), the ones whose first answer was wrong, partial, helped, \"I don't know\" or not read yet, and dictogloss words said another way, which still owe a retest (retest), and the ones handed out that no question has tested yet (to_do). A later question on an item replaces its earlier result. A question the learner dismissed without answering it, a dictogloss whose text they chose to see, and a hinge question left unanswered are not misses: their items stay due and owe no retest. Answers given before a dismissal count like any others. Pass `limit` when the learner asks for a number of items. Pass `early` only when nothing is due and the learner asks to practise anyway.");
});

it("the practice note sends every question through its tool, the words a question tests in payload.target and a brought word by form and meaning, and names the session's retests as plain drills", () => {
  assert.equal(PRACTICE_NOTE, "If you have the `due_items` tool, this is a tracked language practice session. Call it before the first question and again when you run out of items. Pose every question with its tool: `drill`, `story_relay`, `hinge_reading` or `dictogloss`; the `problem` tool is not available here. Commit each question's solution in `payload.modelSolution`, and close the question with `conclude_question`. Put the words a question tests in `payload.target`: a due item by its id, a word the learner brings by its form and meaning, and a second word with the letters of a saved one by its form, its meaning and \"new\": true. Test each item with the form in its `next_test` or `next_heard` (a hinge reading tests `read_pick`), and use a new context every time. `due_items` also reports the items of this session that still owe a retest: bring each one back later in a new sentence, as a plain drill. If nothing is due, say so. Offer early practice only if the learner asks for it. Don't mention the tools or their records unless the learner asks.");
  assert.doesNotMatch(PRACTICE_NOTE, /usual `problem` tool/);
});

// Changed: the tutor's outcome no longer decides. Each word is done when its first answer in
// the drill is saved unaided and right, else it owes a retest; a dismissed drill's answers count too.
it("the tutor's outcome no longer decides: a word is done when its first answer in the drill is saved unaided and right, whatever the outcome, a dismissal too", async t => {
  const store = await setup(t);
  const outcomes = ["solved", "solvedWithHints", "surrendered", "dismissed", "movedOn"];
  const ids = await inTurn(outcomes, outcome => addItem(store, outcome, { due: "2026-11-10T00:00:00.000Z" }));
  const messages = [...handedOut(ids), ...outcomes.flatMap((outcome, i) => [...progressDrill(i + 1, [{ id: ids[i]! }]), progressSubmit(i + 1), ...progressConclude(i + 1, outcome)])];
  await readAnswers(store, outcomes.map((_, i) => `s${i + 1}`), ids.map((item, i) => ({ item, message: `s${i + 1}` })));
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, {
    done: outcomes.map((form, i) => ({ id: ids[i]!, form })),
    retest: [],
    to_do: [],
  });
});

it("a drill dismissed with no answer leaves an item's earlier retest in place, and one dismissed after a right answer ends it", async t => {
  const store = await setup(t);
  const casa = await addItem(store, "casa", { due: "2026-11-10T00:00:00.000Z" });
  const before = [...handedOut([casa]), ...progressDrill(1, [{ id: casa }]), progressSubmit(1), ...progressConclude(1, "movedOn"), ...progressDrill(2, [{ id: casa }])];
  await readAnswers(store, ["s1", "s2"], [{ item: casa, message: "s1", outcome: "wrong" }, { item: casa, message: "s2" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session([...before, ...progressConclude(2, "dismissed")])).session, { done: [], retest: [{ id: casa, form: "casa" }], to_do: [] });
  assert.deepEqual(dueItems(store, "es", {}, NOW, session([...before, progressSubmit(2), ...progressConclude(2, "dismissed")])).session, { done: [{ id: casa, form: "casa" }], retest: [], to_do: [] });
});

it("an item handed out by id and drilled by its saved form is one entry in the session progress", async t => {
  const store = await setup(t);
  const [casa, perro] = await inTurn(["casa", "perro"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const arbol = await addItem(store, "árbol", null); // declared by a form not saved when posed; extraction saved it later
  const messages = [...handedOut([casa!, perro!]), ...progressDrill(1, [{ form: "Casa" }, { form: "árbol" }]), progressSubmit(1), ...progressConclude(1, "solved"),
    ...progressDrill(2, [{ id: perro! }]), progressSubmit(2), ...progressConclude(2, "movedOn"), ...progressDrill(3, [{ form: "perro" }]), progressSubmit(3), ...progressConclude(3, "solved")];
  await readAnswers(store, ["s1", "s2", "s3"], [{ item: casa!, message: "s1" }, { item: arbol, message: "s1" }, { item: perro!, message: "s2", outcome: "wrong" }, { item: perro!, message: "s3" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, {
    done: [{ id: casa!, form: "casa" }, { id: arbol, form: "árbol" }, { id: perro!, form: "perro" }],
    retest: [],
    to_do: [],
  });
});

it("an item drilled by a known spelling or a mark variant of its saved form is that item in the session progress (the declared-word rule)", async t => {
  const store = await setup(t);
  const museum = await addItem(store, "博物馆", { due: "2026-11-10T00:00:00.000Z" }, { language: "zh" });
  // A right written answer in another chat taught 博物館 as a known spelling of 博物馆.
  await store.saveBatch("old", "x9", [], [{ modality: "wrote", task: "free_recall", help: "hinted", outcome: "right", claim: null, used_form: "博物館", quote: "博物館", fix: null,
    chat_id: "old", message_id: "x9", occurred_at: "2026-11-01T00:00:00.000Z", item_id: museum }] as never);
  assert.deepEqual(store.aliases(museum), ["博物館"]);
  const cafe = await addItem(store, "café", { due: "2026-11-10T00:00:00.000Z" });
  const zh = [...handedOut([museum]), ...progressDrill(1, [{ form: "博物館" }]), progressSubmit(1), ...progressConclude(1, "solved")];
  const es = [...handedOut([cafe]), ...progressDrill(2, [{ form: "ca\u00ADfé" }]), progressSubmit(2), ...progressConclude(2, "solved")];
  await readAnswers(store, ["s1", "s2"], [{ item: museum, message: "s1" }, { item: cafe, message: "s2" }]);
  assert.deepEqual(dueItems(store, "zh", {}, NOW, session(zh)).session, { done: [{ id: museum, form: "博物馆" }], retest: [], to_do: [] }, "a known spelling");
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(es)).session, { done: [{ id: cafe, form: "café" }], retest: [], to_do: [] }, "a mark variant (a soft hyphen)");
});

it("retests come from each word's saved first answer in the drill: right / wrong / right gives done for two and a retest for one", async t => {
  const store = await setup(t);
  const [a, b, c] = await inTurn(["a", "b", "c"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const messages = [...handedOut([a!, b!, c!]), ...progressDrill(1, [{ id: a! }, { id: b! }, { id: c! }]), progressSubmit(1),
    progressSubmit(1, { status: "answered", text: "y" }, "s1b"), ...progressConclude(1, "movedOn")];
  // The later answer in the drill (s1b) is right for b, but only the first answer counts.
  await readAnswers(store, ["s1", "s1b"], [{ item: a!, message: "s1" }, { item: b!, message: "s1", outcome: "wrong" }, { item: c!, message: "s1" }, { item: b!, message: "s1b", help: "hinted" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, { done: [{ id: a!, form: "a" }, { id: c!, form: "c" }], retest: [{ id: b!, form: "b" }], to_do: [] });
});

it("a word owes a retest when its first answer was wrong in a drill the tutor called solved, was helped, was a claim, or was not saved", async t => {
  const store = await setup(t);
  const [wrong, hinted, claimed, missing] = await inTurn(["wrong", "hinted", "claimed", "missing"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const messages = [...handedOut([wrong!, hinted!, claimed!, missing!]),
    ...progressDrill(1, [{ id: wrong! }]), progressSubmit(1), ...progressConclude(1, "solved"),
    ...progressDrill(2, [{ id: hinted! }, { id: claimed! }, { id: missing! }]), progressSubmit(2), ...progressConclude(2, "solved")];
  await readAnswers(store, ["s1", "s2"], [{ item: wrong!, message: "s1", outcome: "wrong" }, { item: hinted!, message: "s2", help: "hinted" }, { item: claimed!, message: "s2", claim: "dont_know" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session!.retest.map(e => e.form), ["wrong", "hinted", "claimed", "missing"]);
});

it("a drill whose first answer is not read yet owes a retest for all its words; one whose first submission had no audio changes nothing", async t => {
  const store = await setup(t);
  const [casa, perro, gato] = await inTurn(["casa", "perro", "gato"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const messages = [...handedOut([casa!, perro!, gato!]),
    ...progressDrill(1, [{ id: casa! }, { id: perro! }]), progressSubmit(1), ...progressConclude(1, "solved"),
    ...progressDrill(2, [{ id: gato! }]), progressSubmit(2, { status: "audio_unavailable" }), ...progressConclude(2, "movedOn")];
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, {
    done: [], retest: [{ id: casa!, form: "casa" }, { id: perro!, form: "perro" }], to_do: [{ id: gato!, form: "gato" }],
  }, "not read yet: owed, whatever the tutor said");
  await readAnswers(store, ["s1"], [{ item: casa!, message: "s1" }, { item: perro!, message: "s1" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session!.done.map(e => e.form), ["casa", "perro"], "once read, the saved answers decide");
  assert.deepEqual(dueItems(store, "es", {}, NOW, { chatId: "other", messages: messages as never }).session!.retest.map(e => e.form), ["casa", "perro"], "a message read in another chat is not this chat's");
});

it("the drill's first answered submission decides its retest, the one the pipeline counts as the first answer: a submission with no audio before it is skipped, and a drill with no answered submission changes nothing", async t => {
  const store = await setup(t);
  const [casa, perro, gato, mesa] = await inTurn(["casa", "perro", "gato", "mesa"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const unavailable = { status: "audio_unavailable" };
  const messages = [...handedOut([casa!, perro!, gato!, mesa!]),
    ...progressDrill(1, [{ id: casa! }]), progressSubmit(1, unavailable), progressSubmit(1, { status: "answered", text: "x" }, "s1b"), ...progressConclude(1, "solved"),
    ...progressDrill(2, [{ id: perro! }]), progressSubmit(2, unavailable), progressSubmit(2, { status: "answered", text: "x" }, "s2b"), ...progressConclude(2, "movedOn"),
    ...progressDrill(3, [{ id: gato! }]), progressSubmit(3, unavailable), progressSubmit(3, unavailable, "s3b"), ...progressConclude(3, "movedOn"),
    ...progressDrill(4, [{ id: mesa! }]), ...progressConclude(4, "movedOn")];
  await readAnswers(store, ["s1", "s1b", "s2", "s2b", "s3", "s3b"], [{ item: casa!, message: "s1b", outcome: "wrong" }, { item: perro!, message: "s2b" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, {
    done: [{ id: perro!, form: "perro" }], retest: [{ id: casa!, form: "casa" }], to_do: [{ id: gato!, form: "gato" }, { id: mesa!, form: "mesa" }],
  });
});

it("a drill's \"I don't know\" first answer owes a retest for every word it tests, read or not, and one after a submission with no audio decides like an answer", async t => {
  const store = await setup(t);
  const [wan, bei, mifan, dangdi] = await inTurn(["碗", "杯", "米饭", "当地"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const press = { status: "answered", dontKnow: true, playbackRates: [1] };
  const heard = (n: number, target: object[]) => {
    const input = { statement: "?", payload: { form: "hear_type", target, audio: { text: "当地", language: "zh" }, modelSolution: "当地" } };
    return [progressCall(`a${n}`, `d${n}`, "drill", input), { ...progressResult(`r${n}`, `d${n}`, "drill", null), ...posed({ problemId: `p${n}`, typeId: "drill", input }) }];
  };
  const messages = [...handedOut([wan!, bei!, mifan!, dangdi!]),
    ...progressDrill(1, [{ id: wan! }, { id: bei! }, { id: mifan! }]), progressSubmit(1, { status: "answered", dontKnow: true }), ...progressConclude(1, "movedOn"),
    ...heard(2, [{ id: dangdi! }]), progressSubmit(2, { status: "audio_unavailable" }), progressSubmit(2, press, "s2b"), ...progressConclude(2, "movedOn")];
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, {
    done: [], retest: [wan, bei, mifan, dangdi].map((id, i) => ({ id: id!, form: ["碗", "杯", "米饭", "当地"][i]! })), to_do: [],
  }, "not read yet, and still owed");
  // Even a right unaided row saved from the press (an extractor's mistake) does not make it a pass.
  await readAnswers(store, ["s1", "s2", "s2b"], [{ item: wan!, message: "s1" }, { item: dangdi!, message: "s2b", claim: "dont_know" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session!.retest.map(e => e.form), ["碗", "杯", "米饭", "当地"], "read: still owed, without the read check");
});

const form = (attempt: Attempt, question_form: string) => ({ ...attempt, question_form });
const miss = (attempt: Attempt) => ({ ...attempt, outcome: "wrong" });

// Changed with the ladder rework: a miss cancels nothing; it keeps the next test at the missed form.
it("a miss cancels no pass: the hardest unaided pass stands and the next test stays at the missed form, per track", () => {
  const OWN_PASS = form(WRITE_FREE, "own_sentence");
  const keeps: [string, Attempt[], number][] = [
    ["a miss at write_cued keeps the own_sentence pass", [OWN_PASS, form(miss(WRITE_CUED), "write_cued")], 0],
    ["a miss at read_pick keeps the write_cued pass", [form(WRITE_CUED, "write_cued"), form(miss(READ_PICK), "read_pick")], 2],
    ["a helped miss restarts nothing", [OWN_PASS, { ...form(miss(WRITE_CUED), "write_cued"), help: "hinted" }], 0],
    ["a heard miss leaves the written track alone", [OWN_PASS, form(miss(HEAR_PICK), "hear_pick")], 0],
  ];
  for (const [name, attempts, hardest] of keeps) assert.equal(hardestPassed(WRITTEN, attempts), hardest, name);
  assert.equal(hardestPassed(HEARD, [form(HEAR_TYPE, "hear_type"), form(miss(HEAR_PICK), "hear_pick")]), 0, "a hear_pick miss keeps the hear_type pass");
  const rows: [string, Attempt[], object][] = [
    ["the March pass and the October miss: the next test stays at write_cued", [OWN_PASS, form(miss(WRITE_CUED), "write_cued")], CUED],
    // Changed with the ladder rework: the next test stays at the missed own_sentence, as a plain step.
    ["a miss at a harder form keeps the next test at the missed form", [form(WRITE_CUED, "write_cued"), form(miss(WRITE_FREE), "own_sentence")], step("wrote", "free_recall", "own_sentence")],
    ["a pass after the miss clears it: the own_sentence pass stood all along", [OWN_PASS, form(miss(WRITE_CUED), "write_cued"), form(WRITE_CUED, "write_cued")], OWN],
    ["a partial answer is a miss too", [form(WRITE_CUED, "write_cued"), form({ ...WRITE_CUED, outcome: "partial" }, "write_cued")], CUED],
    ["a helped miss restarts nothing", [OWN_PASS, { ...form(miss(WRITE_CUED), "write_cued"), help: "hinted" }], OWN],
    ["a heard miss leaves the written track alone", [OWN_PASS, form(miss(HEAR_PICK), "hear_pick")], OWN],
  ];
  for (const [name, attempts, expected] of rows) assert.deepEqual(nextTest(attempts), expected, name);
  // Changed with the ladder rework: a hear_type pass keeps next_heard at hear_type until it is reliable.
  assert.deepEqual(nextHeard([form(HEAR_TYPE, "hear_type"), form(miss(WRITE_CUED), "write_cued")]), TYPE, "a written miss leaves the heard track alone");
});

it("after an unaided miss the written next test stays at the missed form until a later unaided right answer there or harder clears it, the easiest of several", () => {
  const read = form(READ_PICK, "read_pick"), cued = form(WRITE_CUED, "write_cued"), free = form(WRITE_FREE, "write_free"), own = form(WRITE_FREE, "own_sentence");
  const rows: [string, Attempt[], object][] = [
    ["a miss at read_pick keeps the next test at read_pick", [own, miss(read)], PICK],
    ["a helped right answer at read_pick clears nothing", [own, miss(read), { ...read, help: "hinted" }], PICK],
    ["a right answer on the heard track clears nothing", [own, miss(read), form(HEAR_PICK, "hear_pick")], PICK],
    ["a right answer at read_pick clears it and the ladder climbs again", [miss(read), read], CUED],
    ["a right answer harder than read_pick clears it too", [miss(read), cued], FREE],
    ["two open misses: the easier one first", [free, miss(cued), miss(free)], CUED],
    ["the easier miss cleared: the harder one is next", [free, miss(cued), miss(free), cued], FREE],
    ["a pass at the harder missed form clears both", [free, miss(cued), miss(free), free], step("wrote", "free_recall", "own_sentence")],
    ["a helped miss opens nothing", [cued, { ...miss(read), help: "hinted" }], FREE],
    ["an unprompted miss opens nothing", [cued, { ...miss(WRITE_CUED), task: "unprompted" }], FREE],
  ];
  for (const [name, attempts, expected] of rows) assert.deepEqual(nextTest(attempts), expected, name);
  // Changed with the ladder rework: the heard track follows the same rule; a miss cancels nothing there either.
  assert.deepEqual(nextHeard([form(HEAR_TYPE, "hear_type"), form(miss(HEAR_PICK), "hear_pick")]), step("heard", "options", "hear_pick"));
});

it("tells write_free and own_sentence apart by the saved form, so own_sentence is its own last step; old rows keep today's reading", () => {
  assert.deepEqual(nextTest([form(WRITE_FREE, "write_free")]), step("wrote", "free_recall", "own_sentence"), "write_free passed: own_sentence next, as a plain step");
  assert.deepEqual(nextTest([form(WRITE_FREE, "own_sentence")]), OWN, "own_sentence passed: the note");
  assert.deepEqual(nextTest([WRITE_FREE]), OWN, "an old row with no form reads as own_sentence");
  assert.deepEqual(nextTest([form(WRITE_CUED, "recall")]), FREE, "a typed recall task stands for write_cued");
  assert.deepEqual(nextTest([form(WRITE_FREE, "construction")]), step("wrote", "free_recall", "own_sentence"), "a sentence construction task stands for write_free");
});

it("a typed recall task answered with a meaning is a reading recall: it passes read_pick at most, never write_cued", () => {
  const meaning = form(pass("read", "cued_recall"), "recall");
  assert.deepEqual(nextTest([form(WRITE_CUED, "recall")]), FREE, "typed in the language: a write_cued pass");
  assert.deepEqual(nextTest([meaning]), CUED, "typed what it means: no write_cued pass, write_cued is next");
  assert.deepEqual(nextTest([form(WRITE_FREE, "construction"), meaning]), step("wrote", "free_recall", "own_sentence"), "it lowers no higher pass");
  // Changed with the ladder rework: the next test stays at the missed read_pick.
  assert.deepEqual(nextTest([form(WRITE_CUED, "recall"), miss(meaning)]), PICK, "its miss is a read_pick miss: the next test stays at read_pick");
  assert.deepEqual(nextHeard([meaning]), TYPE, "it is on no heard step");
});

it("due_items reads the answers in the order they happened, not the order they were saved: the March pass and the October miss", async t => {
  const store = await setup(t);
  const casa = await addItem(store, "casa", { due: "2026-11-10T00:00:00.000Z" });
  const save = (id: string, outcome: string, question_form: string, occurred_at: string) => store.saveBatch("c1", id, [], [{ modality: "wrote", task: question_form === "write_cued" ? "cued_recall" : "free_recall",
    help: "none", outcome, claim: null, used_form: "casa", quote: "casa", fix: outcome === "right" ? null : "casa", chat_id: "c1", message_id: id, occurred_at, question_form, item_id: casa }]);
  // The October miss is saved first (an older chat extracted late), then the March pass.
  await save("oct", "wrong", "write_cued", "2026-10-15T00:00:00.000Z");
  await save("mar", "right", "own_sentence", "2026-03-15T00:00:00.000Z");
  // Changed with the ladder rework: the pass stands, and the next test stays at the missed ability.
  assert.deepEqual(dueItems(store, "es", {}, NOW).items[0]!.next_test, CUED, "stays at the missed ability");
  assert.deepEqual(dueItems(store, "es", {}, NOW).items[0]!.next_test, nextTest(store.datedAttempts(casa)), "due_items reads the dated answers");
});

it("lookup_items takes any number of forms in one call: 100 forms", async t => {
  const store = await setup(t);
  const forms = Array.from({ length: 100 }, (_, i) => `palabra${i}`);
  for (const form of forms.slice(0, 60)) await addItem(store, form, null);
  const tool = createTools(store, { language: "es", shape: "lesson" }, "teacher").find(x => x.name === "lookup_items") as unknown as
    { parameters: { properties: { forms: Record<string, unknown> } }; execute(id: string, params: object): Promise<{ details: { items: { form: string }[]; not_found: string[] } }> };
  assert.equal("maxItems" in tool.parameters.properties.forms, false, "no cap in the schema");
  assert.ok(Compile(tool.parameters as never).Check({ forms }));
  const { details } = await tool.execute("call", { forms });
  assert.equal(details.items.length, 60);
  assert.deepEqual(details.not_found, forms.slice(60));
});

it("leaves an item whose record holds only a 'does not know' claim out of due_items, also with early, keeps one with only a 'knows' claim due, and shows a 'does not know' claim in lookup_items", async t => {
  const store = await setup(t);
  const claim = async (form: string, kind: string, id: string) => (await store.saveBatch("c1", id, [{ ref: "x", language: "es", kind: "word", form, form_key: form, meaning: `${form} meaning` }],
    [{ modality: null, task: null, help: null, outcome: null, claim: kind, used_form: null, quote: "no sé", fix: null, chat_id: "c1", message_id: id, occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "x" } as never])).itemIds[0]!;
  const bill = await claim("cuenta", "dont_know", "k1");
  const knows = await claim("hola", "knows", "k2");
  const asked = await claim("mesa", "asked_meaning", "k3");
  assert.ok(store.schedule(bill), "the claim still rates: the item has a schedule");
  const ids = (r: { items: { id: number }[] }) => r.items.map(i => i.id);
  const due = dueItems(store, "es", {}, Date.parse("2027-06-01T12:00:00Z"));
  assert.deepEqual(ids(due), [knows], "a 'does not know' or 'asked meaning' claim alone is never due; a 'knows' claim is");
  assert.equal(due.due_total, 1);
  assert.deepEqual(ids(dueItems(store, "es", { early: true }, NOW)), [knows], "nor offered early");
  const seen = await addItem(store, "casa", { due: "2026-11-17T00:00:00.000Z" });
  assert.ok(ids(dueItems(store, "es", {}, NOW)).includes(seen), "an item with evidence stays due");
  // Once the claimed word is tested, it is due like any other.
  await store.saveBatch("c1", "k4", [], [{ modality: "read", task: "options", help: "none", outcome: "right", claim: null, used_form: "cuenta", quote: "cuenta", fix: null, chat_id: "c1", message_id: "k4", occurred_at: "2026-11-02T00:00:00.000Z", item_id: bill } as never]);
  assert.ok(ids(dueItems(store, "es", {}, Date.parse("2027-06-01T12:00:00Z"))).includes(bill));
  const found = new Map(lookup(store, "es", ["cuenta", "hola", "mesa", "casa"]).items.map(i => [i.form, i as Record<string, unknown>]));
  assert.equal(found.get("mesa")!.said_unknown, true, "asked what it means, nothing else: does not know it");
  assert.equal(found.get("hola")!.said_unknown, undefined, "a 'knows' claim is no 'does not know'");
  assert.equal(found.get("cuenta")!.said_unknown, undefined, "tested since");
  assert.equal(found.get("casa")!.said_unknown, undefined);
  void asked;
});

// ─── The ladder view for the repository page ─────
type Dated = Attempt & { occurred_at: string; id: number };
let clock = 0;
const at = (attempt: Attempt): Dated => { clock++; return { ...attempt, occurred_at: `2026-11-${String(clock % 28 + 1).padStart(2, "0")}T00:00:${String(clock % 60).padStart(2, "0")}.000Z`, id: clock }; };
const seq = (...attempts: Attempt[]) => attempts.map(at);
const stepsBy = (view: ReturnType<typeof ladderView>["written"]) => Object.fromEntries(view.steps.map(s => [s.form, s]));
/** The upgrade's time for the ladder view: before every answer `at` builds. */
const R = "2026-10-01T00:00:00.000Z";

it("ladderView gives each step its ability state, last miss, whether it was reliable before it, and what counts toward reliable, from the upgrade's time", () => {
  const cued = form({ ...WRITE_CUED, question_type: "drill" } as Attempt, "write_cued");
  const on = (a: Attempt, d: number): Dated => ({ ...a, occurred_at: new Date(2026, 10, d, 10).toISOString(), id: d });
  const answers = [on(cued, 1), on(cued, 2), on(cued, 3), on(miss(cued), 4)];
  // The two-types rule turned on after these answers, so read_pick keeps the reliable it had on drills alone.
  const steps = stepsBy(ladderView(answers, R, new Date(2026, 10, 20).toISOString()).written);
  assert.deepEqual([steps.read_pick!.state, steps.write_cued!.state, steps.write_free!.state], ["reliable", "passed", "not_tested"]);
  assert.equal(stepsBy(ladderView(answers, R).written).read_pick!.state, "passed", "with the rule on since before them, one question type is not reliable");
  assert.deepEqual([steps.write_cued!.missedAt, steps.write_cued!.wasReliable, steps.write_cued!.counted], [answers[3]!.occurred_at, true, { answers: 0, days: 0, types: [] }]);
  assert.deepEqual(steps.read_pick!.counted, { answers: 3, days: 3, types: ["drill"] });
  const old = stepsBy(ladderView(answers, new Date(2026, 10, 30).toISOString()).written);
  assert.deepEqual([old.read_pick!.state, old.read_pick!.counted.answers], ["passed", 0], "answers before the upgrade never count");
  assert.equal(stepsBy(ladderView(answers).written).read_pick!.state, "passed", "with no upgrade time, nothing counts");
});

it("ladderView agrees with hardestPassed, nextTest, nextHeard and abilityStates over a table of answer sequences: no rule of its own", () => {
  const pool: Attempt[] = [READ_PICK, WRITE_CUED, WRITE_FREE, HEAR_PICK, HEAR_TYPE, pass("spoke", "free_recall"), { ...WRITE_CUED, task: "unprompted" }];
  const variants = (a: Attempt): Attempt[] => [a, miss(a), { ...a, outcome: "partial" }, { ...a, help: "hinted" }, { ...miss(a), help: "after_correction" }];
  const forms = [undefined, null, "read_pick", "write_cued", "write_free", "own_sentence", "recall", "construction", "hear_pick", "hear_type"];
  const choices = pool.flatMap(variants).flatMap(a => forms.map(f => (f === undefined ? a : form(a, f as string))));
  let seed = 7;
  const random = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
  const table: Attempt[][] = [[], ...choices.map(c => [c])];
  for (let i = 0; i < 600; i++) table.push(Array.from({ length: 1 + Math.floor(random() * 8) }, () => choices[Math.floor(random() * choices.length)]!));
  for (const attempts of table) {
    const dated = attempts.map(at);
    const view = ladderView(dated, R);
    const name = JSON.stringify(attempts);
    assert.deepEqual(view.next_test, nextTest(attempts), name);
    assert.deepEqual(view.next_heard, nextHeard(dated, R) ?? null, name);
    for (const [track, steps, mine] of [["written", WRITTEN, view.written], ["heard", HEARD, view.heard]] as const) {
      const index = hardestPassed(steps, attempts);
      assert.equal(mine.hardest, index < 0 ? null : steps[index]!.form, `${track} ${name}`);
      assert.equal(mine.filled, index < 0 ? 0 : steps.length - index, `${track} ${name}`);
      assert.deepEqual(mine.steps.map(s => s.passed), [...steps].reverse().map((_, i) => index >= 0 && steps.length - 1 - i >= index), `${track} ${name}`);
      assert.equal(mine.openMiss, mine.steps.some(s => s.openMiss !== null), `${track} ${name}`);
      const states = abilityStates(steps, dated, { reliableSince: R }).reverse();
      assert.deepEqual(mine.steps.map(s => [s.state, s.passedAt, s.openMiss?.at ?? null, s.missedAt, s.wasReliable, s.counted]),
        states.map(a => [a.state, a.passedAt, a.openMissAt, a.lastMissAt, a.wasReliable, a.counted]), `${track} ${name}`);
      assert.deepEqual(mine.steps.map(s => s.passed), states.map(a => a.state === "passed" || a.state === "reliable"), `${track} ${name}`);
      assert.ok(mine.steps.every(s => s.openMiss === null || Object.keys(s.openMiss).join() === "at"), `${track} ${name}: an open miss is only its date, it cancels nothing`);
    }
  }
});

it("the word page's 买单 fixture is the ladder ladderView gives for the fixture's own answers, so the two cannot drift", () => {
  const detail = billDetail(1);
  const answers = detail.observations.filter(o => o.claim === null).reverse();
  assert.deepEqual(ladderView(answers, BILL_RELIABLE_SINCE, BILL_TWO_TYPES_SINCE), detail.ladder);
  assert.deepEqual(detail.ladder.written.steps.map(s => s.state), ["reliable", "passed", "passed", "not_passed"], "all four states in one word");
});

it("ladderView lists each track's steps easiest first, with the date of the pass that still stands", () => {
  const view = ladderView(seq(READ_PICK, form(WRITE_CUED, "write_cued"), form(HEAR_PICK, "hear_pick")));
  assert.deepEqual(view.written.steps.map(s => s.form), ["read_pick", "write_cued", "write_free", "own_sentence"]);
  assert.deepEqual(view.heard.steps.map(s => s.form), ["hear_pick", "hear_type"]);
  const written = stepsBy(view.written);
  assert.equal(view.written.hardest, "write_cued");
  assert.equal(view.written.filled, 2);
  assert.ok(written.read_pick!.passed && written.read_pick!.passedAt, "an easier step passed on its own keeps its date");
  assert.ok(written.write_cued!.passed && written.write_cued!.passedAt);
  assert.equal(written.write_free!.passed, false);
  assert.equal(view.heard.hardest, "hear_pick");
  assert.equal(view.heard.tested, true);
  const onlyHarder = stepsBy(ladderView(seq(form(WRITE_FREE, "write_free"))).written);
  assert.deepEqual([onlyHarder.read_pick!.passed, onlyHarder.read_pick!.passedAt], [true, null], "a harder pass counts for the easier steps, which have no date of their own");
  const never = ladderView(seq(READ_PICK));
  assert.deepEqual([never.heard.tested, never.heard.filled, never.heard.openMiss], [false, 0, false], "a word never tested by ear");
});

// Changed with the ladder rework: a miss cancels nothing, so an open miss carries only its date (the list of
// cancelled passes is gone).
it("an open miss clears by a later unaided right answer at that step, and cancels nothing", () => {
  const cued = form(WRITE_CUED, "write_cued"), own = form(WRITE_FREE, "own_sentence");
  const attempts = seq(READ_PICK, cued, own, miss(cued));
  const view = ladderView(attempts);
  const steps = stepsBy(view.written);
  assert.equal(view.written.openMiss, true);
  assert.equal(steps.write_cued!.openMiss!.at, attempts[3]!.occurred_at);
  assert.deepEqual(steps.write_cued!.openMiss, { at: attempts[3]!.occurred_at }, "only its date: nothing cancelled");
  assert.deepEqual([steps.write_cued!.passed, steps.write_cued!.passedAt, steps.write_cued!.missedAt], [true, attempts[1]!.occurred_at, attempts[3]!.occurred_at], "the pass stands beside the miss");
  assert.equal(view.written.hardest, "own_sentence", "every pass stands");
  assert.equal(stepsBy(ladderView([...attempts, ...seq({ ...cued, help: "hinted" })]).written).write_cued!.openMiss !== null, true, "a helped right answer clears nothing");
  assert.equal(ladderView([...attempts, ...seq(READ_PICK)]).written.openMiss, true, "an easier pass does not clear it either");
  const fixed = ladderView([...attempts, ...seq(cued)]);
  assert.equal(fixed.written.openMiss, false, "an unaided right answer at that step clears it");
  assert.equal(stepsBy(fixed.written).write_cued!.openMiss, null);
  assert.equal(stepsBy(fixed.written).write_cued!.missedAt, attempts[3]!.occurred_at, "the last miss is still dated");
  const partialAnswers = seq({ ...form(HEAR_TYPE, "hear_type"), outcome: "partial" });
  const partial = ladderView(partialAnswers);
  assert.equal(partial.heard.openMiss, true, "a partial answer is a miss too");
  assert.deepEqual(stepsBy(partial.heard).hear_type!.openMiss, { at: partialAnswers[0]!.occurred_at }, "it cancelled nothing");
  const twice = seq(cued, miss(cued), miss(cued));
  assert.deepEqual(stepsBy(ladderView(twice).written).write_cued!.openMiss, { at: twice[2]!.occurred_at }, "the newest miss");
});

it("a later unaided right answer at a harder step of the same ladder clears an open miss too; the other track, a helped answer, an easier step or an earlier answer clear nothing", () => {
  const read = form(READ_PICK, "read_pick"), cued = form(WRITE_CUED, "write_cued"), free = form(WRITE_FREE, "write_free"), own = form(WRITE_FREE, "own_sentence");
  const hearPick = form(HEAR_PICK, "hear_pick"), hearType = form(HEAR_TYPE, "hear_type");
  const missed = seq(read, cued, miss(cued));
  for (const harder of [free, own]) {
    const view = ladderView([...missed, ...seq(harder)]);
    assert.equal(view.written.openMiss, false, `${harder.question_form} is harder than write_cued`);
    assert.equal(stepsBy(view.written).write_cued!.openMiss, null);
  }
  const full = ladderView([...missed, ...seq(own)]);
  assert.deepEqual([full.written.filled, full.written.openMiss], [4, false], "a full bar carries no red mark");
  assert.equal(ladderView([...missed, ...seq(hearType)]).written.openMiss, true, "a right answer on the Heard track clears no written miss");
  assert.equal(ladderView([...missed, ...seq({ ...free, help: "hinted" })]).written.openMiss, true, "a helped harder answer clears nothing");
  assert.equal(ladderView([...missed, ...seq(read)]).written.openMiss, true, "an easier pass clears nothing");
  assert.equal(ladderView(seq(own, miss(cued))).written.openMiss, true, "a harder pass before the miss clears nothing");
  assert.equal(ladderView(seq(miss(hearPick), hearType)).heard.openMiss, false, "on the Heard track, hear_type clears a hear_pick miss");
  assert.equal(ladderView(seq(miss(hearType), hearPick)).heard.openMiss, true, "and hear_pick, easier, does not clear a hear_type miss");
  assert.equal(ladderView(seq(miss(hearPick), own)).heard.openMiss, true, "a written pass clears no heard miss");
  const below = stepsBy(ladderView(seq(miss(free), miss(cued), cued)).written);
  assert.deepEqual([below.write_free!.openMiss !== null, below.write_cued!.openMiss], [true, null], "a pass clears its step and the easier ones, not a harder one");
  const both = stepsBy(ladderView(seq(miss(free), miss(cued), free)).written);
  assert.deepEqual([both.write_free!.openMiss, both.write_cued!.openMiss], [null, null]);
  assert.equal(ladderView([...missed, ...seq(free, miss(cued))]).written.openMiss, true, "a newer miss opens again");
});

it("a mistake is fixed since by a later unaided right answer at its step or a harder one on its track, helped mistake or not", () => {
  const read = form(READ_PICK, "read_pick"), cued = form(WRITE_CUED, "write_cued"), free = form(WRITE_FREE, "write_free"), own = form(WRITE_FREE, "own_sentence");
  const hearPick = form(HEAR_PICK, "hear_pick"), hearType = form(HEAR_TYPE, "hear_type");
  const on = (a: Attempt, day: number, id = day): Dated => ({ ...a, occurred_at: `2026-11-${String(day).padStart(2, "0")}T10:00:00.000Z`, id });
  const mistake = on(miss(cued), 10);
  const fixedBy = (a: Attempt, day = 11) => fixedSince(mistake, [on(cued, 9), mistake, on(a, day)]);
  assert.deepEqual([fixedBy(cued), fixedBy(free), fixedBy(own)], [true, true, true], "at that step or a harder one");
  assert.equal(fixedBy(read), false, "an easier step");
  assert.equal(fixedBy(hearType), false, "the other track");
  assert.equal(fixedBy({ ...free, help: "hinted" }), false, "a helped answer");
  assert.equal(fixedBy(miss(free)), false, "a wrong answer");
  assert.equal(fixedBy({ ...free, task: "unprompted", question_form: null }), false, "an unprompted use sits on no step");
  assert.equal(fixedBy(own, 9), false, "an answer before the mistake");
  assert.equal(fixedSince(mistake, [mistake, on(free, 10, 11)]), true, "the same date, saved after it");
  assert.equal(fixedSince(mistake, [on(free, 10, 9), mistake]), false, "the same date, saved before it");
  assert.equal(fixedSince({ ...mistake, help: "after_correction" }, [on(free, 11)]), true, "a helped mistake is fixed by the same rule");
  assert.equal(fixedSince(on(miss(hearPick), 10), [on(hearType, 11)]), true);
  assert.equal(fixedSince(on(miss(hearType), 10), [on(hearPick, 11)]), false);
  assert.equal(fixedSince(on({ ...miss(cued), task: "unprompted", question_form: null }, 10), [on(own, 11)]), false, "a mistake on no step is never fixed");
});

it("helped answers fill nothing and show their date; a step that stands keeps its pass with the helped date beside it", () => {
  const cued = form(WRITE_CUED, "write_cued");
  const helped = ladderView(seq({ ...cued, help: "hinted" }, { ...miss(cued), help: "after_correction" }));
  const step = stepsBy(helped.written).write_cued!;
  assert.deepEqual([helped.written.filled, step.passed, step.openMiss, helped.written.tested, step.state], [0, false, null, true, "not_passed"]);
  assert.ok(step.helpedAt);
  const both = seq(cued, { ...cued, help: "primed" });
  const later = stepsBy(ladderView(both).written).write_cued!;
  assert.deepEqual([later.passed, later.passedAt, later.helpedAt], [true, both[0]!.occurred_at, both[1]!.occurred_at]);
});

it("unprompted use sits on no step and is counted apart; old answers with no form are still placed", () => {
  const unprompted = { ...WRITE_FREE, task: "unprompted" };
  const view = ladderView(seq(unprompted, unprompted, miss(unprompted), READ_PICK, WRITE_FREE));
  assert.equal(view.unprompted, 2, "right unprompted uses only");
  assert.equal(view.written.hardest, "own_sentence", "an old wrote/free_recall row with no form reads as own_sentence");
  assert.equal(stepsBy(view.written).own_sentence!.passedAt !== null, true);
  assert.equal(ladderView(seq(unprompted)).written.tested, false, "an unprompted use is no test");
});

it("reads every word's answers of a language, oldest first, claims left out", async t => {
  const store = await setup(t);
  const casa = await addItem(store, "casa", null);
  const perro = await addItem(store, "perro", null);
  const chat = await addItem(store, "chat", null, { language: "fr" });
  await store.saveBatch("c1", "claim", [], [{ modality: null, task: null, help: null, outcome: null, claim: "dont_know", used_form: null, quote: "?", fix: null, chat_id: "c1", message_id: "claim", occurred_at: "2026-11-02T00:00:00.000Z", item_id: casa }]);
  await store.saveBatch("c1", "later", [], [{ modality: "wrote", task: "cued_recall", help: "none", outcome: "wrong", claim: null, used_form: "kasa", quote: "kasa", fix: "casa", chat_id: "c1", message_id: "later", occurred_at: "2026-10-01T00:00:00.000Z", item_id: casa }]);
  const es = store.attemptsByItem("es");
  assert.deepEqual([...es.keys()].sort(), [casa, perro].sort());
  assert.deepEqual(es.get(casa)!.map(a => a.occurred_at), ["2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"], "oldest first, by when it happened");
  assert.deepEqual(es.get(casa), store.datedAttempts(casa), "the same answers as datedAttempts()");
  assert.deepEqual([...store.attemptsByItem(null).keys()].sort(), [casa, perro, chat].sort());
});

// ─── The retest per judged word ─────────────────────────────────────
it("decides each word of a practice problem by its own key's first answer: a card concluded after one of its two questions decides that word only, and the other changes nothing", async t => {
  withFakeType(t);
  const store = await setup(t);
  const [museo, menu, pan, sal] = await inTurn(["museo", "menú", "pan", "sal"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const messages = [...handedOut([museo!, menu!, pan!, sal!]),
    ...fakePose(1, { target: [{ id: museo! }, { id: menu! }], questions: ["?", "?"] }),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "A museum" }), fakeSubmit("s1b", "fp1", { status: "answered", question: 0, choice: "A shop" }),
    ...fakeConclude(1),
    ...fakePose(2, { target: [{ id: pan! }, { form: "sal" }], questions: ["?", "?"] }),
    fakeSubmit("s2", "fp2", { status: "answered", question: 1, choice: "Salt" }),
    ...fakeConclude(2)];
  await readAnswers(store, ["s1", "s1b", "s2"], [{ item: museo!, message: "s1" }, { item: museo!, message: "s1b", outcome: "wrong" }, { item: sal!, message: "s2", outcome: "wrong" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, {
    done: [{ id: museo!, form: "museo" }], retest: [{ id: sal!, form: "sal" }], to_do: [{ id: menu!, form: "menú" }, { id: pan!, form: "pan" }],
  }, "only the first answer of each key decides; an unanswered question's word stays to do");
});

it("a key's first submission with no audio is skipped and its first answered one decides; a first submission with the text shown changes nothing; an \"I don't know\" first answer owes a retest", async t => {
  withFakeType(t);
  const store = await setup(t);
  const [museo, menu, pan] = await inTurn(["museo", "menú", "pan"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const messages = [...handedOut([museo!, menu!, pan!]),
    ...fakePose(1, { target: [{ id: museo! }, { id: menu! }, { id: pan! }], questions: ["?", "?", "?"] }),
    fakeSubmit("s1", "fp1", { status: "audio_unavailable" }), fakeSubmit("s1b", "fp1", { status: "answered", question: 0, choice: "A museum" }),
    fakeSubmit("s2", "fp1", { status: "text_shown" }),
    fakeSubmit("s3", "fp1", { status: "answered", question: 2, dontKnow: true }),
    ...fakeConclude(1)];
  await readAnswers(store, ["s1", "s1b", "s2", "s3"], [{ item: museo!, message: "s1b" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, {
    done: [{ id: museo!, form: "museo" }], retest: [{ id: pan!, form: "pan" }], to_do: [{ id: menu!, form: "menú" }],
  });
  const unread = [...handedOut([pan!]), ...fakePose(2, { target: [{ id: pan! }], questions: ["?"] }), fakeSubmit("s4", "fp2", { status: "answered", question: 0, dontKnow: true }), ...fakeConclude(2)];
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(unread)).session!.retest, [{ id: pan!, form: "pan" }], "owed whether or not it is read yet");
});

it("decides each story turn's word by the turn's first answer: right and unaided is done; after a start, wrong, or \"I don't know\" (read or not) it owes a retest; a dismissed turn counts its answer", async t => {
  const store = await setup(t);
  const [guang, tuijian, started, missed, unknown, dismissed] = await inTurn(["逛", "推荐", "面条", "当地", "参观", "博物馆"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const sentence = (text: string, startShown = false) => ({ status: "answered", text, startShown });
  const turn = (n: number, id: number, submission: object, outcome = "solved") => [...storyPose(n, storyPayload([{ id }], "own_sentence", "x")), storySubmit(`s${n}`, n, submission), ...storyConclude(n, outcome)];
  const messages = [...handedOut([guang!, tuijian!, started!, missed!, unknown!, dismissed!]),
    ...turn(1, guang!, sentence("下午他去逛了公园。")),
    ...storyPose(2, storyPayload([{ id: tuijian! }], "write_cued", "to recommend")), storySubmit("s2", 2, sentence("朋友给他推荐了一家饭馆。")), ...storyConclude(2),
    ...turn(3, started!, sentence("他吃了一碗面条。", true)),
    ...turn(4, missed!, sentence("他是当地。"), "movedOn"),
    ...turn(5, unknown!, { status: "answered", dontKnow: true, startShown: false }, "movedOn"),
    ...turn(6, dismissed!, sentence("他去了博物馆。"), "dismissed")];
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session!.retest.map(e => e.form), ["逛", "推荐", "面条", "当地", "参观", "博物馆"], "not read yet: every answered turn owes");
  await readAnswers(store, ["s1", "s2", "s3", "s4", "s5", "s6"], [{ item: guang!, message: "s1" }, { item: tuijian!, message: "s2" }, { item: started!, message: "s3", help: "hinted" },
    { item: missed!, message: "s4", outcome: "wrong" }, { item: unknown!, message: "s5", claim: "dont_know" }, { item: dismissed!, message: "s6" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(messages)).session, {
    done: [{ id: guang!, form: "逛" }, { id: tuijian!, form: "推荐" }, { id: dismissed!, form: "博物馆" }],
    retest: [{ id: started!, form: "面条" }, { id: missed!, form: "当地" }, { id: unknown!, form: "参观" }],
    to_do: [],
  });
});

it("decides each hinge question's word by that question's first answer: right and unaided is done; wrong, looked up or \"I don't know\" owes a retest; a card concluded early leaves the words of unanswered questions unchanged", async t => {
  const store = await setup(t);
  const [museum, menu, soldOut, lamb, cilantro] = await inTurn(["博物馆", "菜单", "卖完", "羊肉面", "香菜"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const target = [museum!, menu!, soldOut!, lamb!, cilantro!].map(id => ({ id }));
  const early = [...handedOut([museum!, menu!, soldOut!, lamb!, cilantro!]), ...hingePose(1, hingePayload(target)),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A museum", tapped: [] }),
    hingeSubmit("q2", 1, { status: "answered", question: 2, choice: "The bill", tapped: [] }),
    hingeSubmit("q3", 1, { status: "answered", question: 3, choice: "They were sold out", tapped: [] }), ...hingeConclude(1)];
  await readAnswers(store, ["q1", "q2", "q3"], [{ item: museum!, message: "q1" }, { item: menu!, message: "q2", outcome: "wrong" }, { item: soldOut!, message: "q3" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(early)).session, {
    done: [{ id: museum!, form: "博物馆" }, { id: soldOut!, form: "卖完" }],
    retest: [{ id: menu!, form: "菜单" }],
    to_do: [{ id: lamb!, form: "羊肉面" }, { id: cilantro!, form: "香菜" }],
  }, "羊肉面 and 香菜 had no answer, so they change nothing");
  const all = [...early.slice(0, -2),
    hingeSubmit("q4", 1, { status: "answered", question: 4, choice: "Two bowls of lamb noodles", tapped: ["羊肉面"] }),
    hingeSubmit("q5", 1, { status: "answered", question: 5, dontKnow: true, tapped: ["羊肉面"] }), ...hingeConclude(1)];
  await readAnswers(store, ["q4", "q5"], [{ item: lamb!, message: "q4", help: "hinted" }, { item: cilantro!, message: "q5", claim: "dont_know" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(all)).session, {
    done: [{ id: museum!, form: "博物馆" }, { id: soldOut!, form: "卖完" }],
    retest: [{ id: menu!, form: "菜单" }, { id: lamb!, form: "羊肉面" }, { id: cilantro!, form: "香菜" }],
    to_do: [],
  }, "looked up, so helped; \"I don't know\"");
});

it("decides each judged word of a dictogloss by the rebuild, the first answered submission: right and unaided is done, anything else owes a retest; \"I don't know\" owes a retest on every word; the text shown or no audio changes nothing", async t => {
  const store = await setup(t);
  const [museum, visit, cilantro] = await inTurn(["博物馆", "参观", "香菜"], form => addItem(store, form, { due: "2026-11-10T00:00:00.000Z" }));
  const target = [museum!, visit!, cilantro!].map(id => ({ id }));
  const rebuild = { status: "answered", rebuild: "我们参观了博物馆。", listens: 2 };
  const shown = [...handedOut([museum!, visit!, cilantro!]), ...dictoglossPose(1, dictoglossPayload(target)), dictoglossSubmit("g1", 1, { status: "text_shown", listens: 1 }), ...dictoglossConclude(1, "movedOn")];
  const untouched = { done: [], retest: [], to_do: [{ id: museum!, form: "博物馆" }, { id: visit!, form: "参观" }, { id: cilantro!, form: "香菜" }] };
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(shown)).session, untouched, "\"Show text\" ends the passage, no retest owed");
  const silent = [...handedOut([museum!, visit!, cilantro!]), ...dictoglossPose(1, dictoglossPayload(target)), dictoglossSubmit("g1", 1, { status: "audio_unavailable" }), ...dictoglossConclude(1, "movedOn")];
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(silent)).session, untouched, "no audio, nothing changes");
  const late = [...silent.slice(0, -2), dictoglossSubmit("g2", 1, rebuild), ...dictoglossConclude(1)];
  await readAnswers(store, ["g2"], [{ item: museum!, message: "g2" }, { item: visit!, message: "g2" }, { item: cilantro!, message: "g2", outcome: "wrong" }]);
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(late)).session, {
    done: [{ id: museum!, form: "博物馆" }, { id: visit!, form: "参观" }], retest: [{ id: cilantro!, form: "香菜" }], to_do: [],
  }, "a rebuild after a submission with no audio decides");
  const pressed = [...handedOut([museum!, visit!, cilantro!]), ...dictoglossPose(2, dictoglossPayload(target)), dictoglossSubmit("g3", 2, { status: "answered", dontKnow: true, listens: 2 }), ...dictoglossConclude(2, "movedOn")];
  assert.deepEqual(dueItems(store, "es", {}, NOW, session(pressed)).session, {
    done: [], retest: [{ id: museum!, form: "博物馆" }, { id: visit!, form: "参观" }, { id: cilantro!, form: "香菜" }], to_do: [],
  }, "\"I don't know\" owes a retest on every judged word, read or not");
});

it("due_items keeps an ability reliable when it was reliable as the two-types rule turned on, and after its next miss there needs two question types", async t => {
  const store = await setup(t);
  datedFrom(store, "2026-11-01T00:00:00.000Z");
  const casa = await addItem(store, "casa", { due: "2026-11-10T00:00:00.000Z" });
  let n = 0;
  const save = (form: "write_cued" | "hear_type", occurred_at: string, outcome = "right", question_type = "drill") =>
    store.saveBatch("c1", `k${++n}`, [], [{ modality: form === "write_cued" ? "wrote" : "heard", task: "cued_recall", question_form: form, question_type, help: "none", outcome,
      claim: null, used_form: "casa", quote: "casa", fix: null, chat_id: "c1", message_id: `k${n}`, occurred_at, item_id: casa }]);
  for (const day of ["02", "03", "04"]) { await save("write_cued", `2026-11-${day}T12:00:00.000Z`); await save("hear_type", `2026-11-${day}T13:00:00.000Z`); }
  const first = () => dueItems(store, "es", {}, NOW).items[0]!;
  twoTypesFrom(store, "2026-11-01T00:00:00.000Z");
  assert.deepEqual(first().abilities.write_cued, { state: "passed", types: ["drill"] }, "on from the start: the full rule");
  assert.deepEqual(first().next_heard, { modality: "heard", task: "cued_recall", form: "hear_type" });
  twoTypesFrom(store, "2026-11-05T00:00:00.000Z");
  assert.deepEqual(first().abilities.write_cued, { state: "reliable", types: ["drill"] }, "reliable when the rule turned on");
  assert.deepEqual(first().abilities.read_pick, { state: "reliable", types: ["drill"] });
  assert.equal(first().next_heard, "heard forms reliable");
  assert.equal(ladderView(store.datedAttempts(casa), store.reliableSince(), store.twoTypesSince()).written.steps[1]!.state, "reliable");
  await save("write_cued", "2026-11-06T12:00:00.000Z", "wrong");
  for (const day of ["07", "08", "09"]) await save("write_cued", `2026-11-${day}T12:00:00.000Z`);
  assert.deepEqual(first().abilities.write_cued, { state: "passed", types: ["drill"] }, "after its next miss: two question types");
  assert.deepEqual(first().abilities.read_pick, { state: "reliable", types: ["drill"] }, "no miss at read_pick: it keeps it");
  await save("write_cued", "2026-11-10T12:00:00.000Z", "right", "story_relay");
  assert.deepEqual(first().abilities.write_cued, { state: "reliable", types: ["drill", "story_relay"] });
});

it("after a drill on a bare form that fits two saved words (an old pose), the retest list keeps the form", async t => {
  const store = await setup(t);
  const went = await addItem(store, "ذهب", { due: "2026-11-10T00:00:00.000Z" }, { language: "ar" });
  await addItem(store, "ذهب", { due: "2026-11-10T00:00:00.000Z" }, { language: "ar" });
  const messages = [...handedOut([went]), ...progressDrill(1, [{ form: "ذهب" }]), progressSubmit(1), ...progressConclude(1, "solved")];
  await readAnswers(store, ["s1"]);
  assert.deepEqual(dueItems(store, "ar", {}, NOW, session(messages)).session!.retest, [{ form: "ذهب" }]);
});

it("lookup_items finds a form's words by their letters with optional marks dropped, every word with those letters, and a Mandarin word as before", async t => {
  const store = await setup(t);
  const saved = async (language: string, form: string, meaning: string) => (await store.saveBatch("c1", `x-${language}-${form}-${meaning}`, [{ ref: "x", language, kind: "word", form, form_key: formKey(form, language), meaning }],
    [{ modality: "wrote", task: "free_recall", help: "none", outcome: "right", claim: null, used_form: form, quote: form, fix: null, chat_id: "c1", message_id: `x-${language}-${form}-${meaning}`, occurred_at: "2026-11-01T00:00:00.000Z", item_ref: "x" }])).itemIds[0]!;
  const marked = await saved("ar", "ذَهَبَ", "went");
  const first = lookup(store, "ar", ["ذهب"]);
  assert.deepEqual([first.items.map(i => i.id), first.not_found], [[marked], []]);
  const gold = await saved("ar", "ذهب", "gold");
  assert.deepEqual(lookup(store, "ar", ["ذهب"]).items.map(i => [i.id, i.meaning]), [[marked, "went"], [gold, "gold"]]);
  const walk = await saved("zh", "行", "to walk");
  await saved("zh", "行人", "pedestrian");
  assert.deepEqual(lookup(store, "zh", ["行"]).items.map(i => i.id), [walk]);
});
