import assert from "node:assert/strict";
import { it } from "node:test";
import { applyRatings, ratingOf, type RatedObservation } from "../../../src/repository/ladder/rating.ts";
import { createSchedule, dayBounds, rate } from "../../../src/repository/ladder/scheduler.ts";
import { tempStore } from "../helpers.ts";

const at = (local: string) => new Date(local).toISOString(); // local time → ISO, like a message timestamp
const ev = (id: number, occurred: string, outcome: string, help = "none"): RatedObservation =>
  ({ id, occurred_at: at(occurred), outcome, help, claim: null });
const claim = (id: number, occurred: string, c: string): RatedObservation => ({ id, occurred_at: at(occurred), outcome: null, help: null, claim: c });

it("rates only unaided evidence and two claims, never Easy", () => {
  const rows: [Partial<RatedObservation>, number | null][] = [
    [{ claim: "dont_know" }, 1], [{ claim: "asked_meaning" }, 1], [{ claim: "knows" }, null],
    [{ help: "hinted", outcome: "right" }, null], [{ help: "after_correction", outcome: "wrong" }, null], [{ help: "primed", outcome: "partial" }, null],
    [{ help: "none", outcome: "right" }, 3], [{ help: "none", outcome: "partial" }, 2], [{ help: "none", outcome: "wrong" }, 1],
  ];
  for (const [o, expected] of rows) assert.equal(ratingOf({ claim: null, help: null, outcome: null, ...o }), expected, JSON.stringify(o));
});

it("never rates a right unprompted use; a wrong or partial one still rates, and so does any other task", () => {
  assert.equal(ratingOf({ task: "unprompted", outcome: "right", help: "none", claim: null }), null);
  assert.equal(ratingOf({ task: "unprompted", outcome: "wrong", help: "none", claim: null }), 1, "a wrong unprompted use is still Again");
  assert.equal(ratingOf({ task: "unprompted", outcome: "partial", help: "none", claim: null }), 2);
  assert.equal(ratingOf({ task: "free_recall", outcome: "right", help: "none", claim: null }), 3);
  assert.equal(ratingOf({ task: null, outcome: "right", help: "none", claim: null }), 3, "an old row with no task rates as today");
  const t0 = Date.parse(at("2026-11-18T14:00:00"));
  const current = rate(createSchedule(t0), 3, t0);
  assert.deepEqual(applyRatings(current, [{ ...ev(2, "2026-11-19T14:00:00", "right"), task: "unprompted" }], { retention: 0.9 }), current, "the review date does not move");
});

it("ir: wrong unaided then right with a hint gives one Again, due ten minutes later", () => {
  // A due item in review, as in a drill: Again moves it to relearning (10 minutes).
  const reviewed = Date.parse(at("2026-10-01T10:00:00"));
  const ir = { ...createSchedule(reviewed), state: 2 as const, stability: 40, difficulty: 5, reps: 4, scheduled_days: 40, last_review: reviewed };
  const next = applyRatings(ir, [ev(1, "2026-11-18T14:02:00", "wrong"), ev(2, "2026-11-18T14:04:00", "right", "hinted")], { retention: 0.9 })!;
  assert.equal(next.reps, 5);
  assert.equal(next.lapses, 1);
  assert.equal(next.due, Date.parse(at("2026-11-18T14:12:00")));
  assert.equal(next.last_review, Date.parse(at("2026-11-18T14:02:00")));
  // A brand-new item takes the first learning step (1 minute) instead.
  const fresh = applyRatings(null, [ev(1, "2026-11-18T14:02:00", "wrong"), ev(2, "2026-11-18T14:04:00", "right", "hinted")], { retention: 0.9 })!;
  assert.equal(fresh.reps, 1);
  assert.equal(fresh.due, Date.parse(at("2026-11-18T14:03:00")));
});

it("applies ratings in time order at the message time", () => {
  const input = [ev(5, "2026-11-18T14:20:00", "right"), ev(4, "2026-11-18T14:00:00", "right")];
  const t0 = Date.parse(at("2026-11-18T14:00:00")), t1 = Date.parse(at("2026-11-18T14:20:00"));
  const expected = rate(rate(createSchedule(t0), 3, t0), 3, t1);
  assert.deepEqual(applyRatings(null, input, { retention: 0.9 }), expected);
  // Same time: lower id first.
  const tie = [ev(9, "2026-11-18T14:00:00", "wrong"), ev(8, "2026-11-18T14:00:00", "right")];
  assert.deepEqual(applyRatings(null, tie, { retention: 0.9 }), rate(createSchedule(t0), 3, t0));
});

it("skips a rating older than the last review", () => {
  const t0 = Date.parse(at("2026-11-18T14:00:00"));
  const current = rate(createSchedule(t0), 3, t0);
  assert.deepEqual(applyRatings(current, [ev(2, "2026-11-18T13:00:00", "wrong"), ev(3, "2026-11-18T14:00:00", "wrong")], { retention: 0.9 }), current);
});

it("gives an item whose first observations don't rate a row due at the start of the next study day", () => {
  const first = "2026-11-18T14:00:00";
  const next = applyRatings(null, [ev(2, "2026-11-18T15:00:00", "right", "hinted"), claim(1, first, "knows")], { retention: 0.9 })!;
  assert.equal(next.state, 0);
  assert.equal(next.last_review, null);
  assert.equal(next.due, dayBounds(Date.parse(at(first))).end);
  assert.equal(new Date(next.due).getHours(), 4);
  const existing = createSchedule(1);
  assert.equal(applyRatings(existing, [claim(3, first, "knows")], { retention: 0.9 }), existing);
});

it("saves schedules in the batch transaction and rolls them back with it", t => {
  const { store, dispose } = tempStore(); t.after(dispose);
  const obs = (message_id: string, occurred_at: string, outcome: string) => ({ modality: "wrote", task: "free_recall", help: "none", outcome, claim: null,
    used_form: "casa", quote: "casa", fix: outcome === "right" ? null : "casa", chat_id: "c1", message_id, occurred_at });
  const item = (ref: string, form: string) => ({ ref, language: "es", kind: "word" as const, form, form_key: form, meaning: form });
  assert.throws(() => store.saveBatch("c1", "m2", [item("a", "casa"), item("b", "perro")],
    [{ ...obs("m1", at("2026-11-18T14:02:00"), "wrong"), item_ref: "a" }, { ...obs("m2", "not a date", "right"), item_ref: "b" }]));
  assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM item_schedule").get() as { n: number }).n, 0);
  assert.equal(store.itemSummaries(null).length, 0);

  const { itemIds } = store.saveBatch("c1", "m1", [item("a", "casa")], [{ ...obs("m1", at("2026-11-18T14:02:00"), "wrong"), item_ref: "a" }]);
  const saved = store.schedule(itemIds[0]!)!;
  assert.equal(saved.due, at("2026-11-18T14:03:00")); // new item: first learning step
  assert.equal(saved.last_review, at("2026-11-18T14:02:00"));
  assert.equal(saved.due_day, null);
  store.saveBatch("c1", "m3", [], [{ ...obs("m3", at("2026-11-18T14:30:00"), "right"), item_id: itemIds[0]! }]);
  assert.equal(store.schedule(itemIds[0]!)!.reps, 2);
});
