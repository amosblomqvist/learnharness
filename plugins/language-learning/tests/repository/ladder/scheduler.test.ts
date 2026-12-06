import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { it } from "node:test";
import { createSchedule, dayBounds, isDue, rate, studyDay, type Rating, type Schedule } from "../../../src/repository/ladder/scheduler.ts";

// Test only: the original Flashcards file, to prove the copy computes the same thing.
const flashcards = createRequire(import.meta.url)("../../../../flashcards/src/scheduler.cjs") as {
  createSchedule(now: number): Schedule; rate(s: Schedule, r: number, now: number, settings?: object): Schedule;
  isDue(s: Schedule, now: number, startHour?: number): boolean; studyDay(now: number, h?: number): string;
  dayBounds(now: number, h?: number): { start: number; end: number };
};

const MIN = 60_000, DAY = 86_400_000;
const start = Date.parse("2026-03-01T09:30:00");
const mature = (now: number): Schedule => ({ due: now, stability: 83, difficulty: 6.5, elapsed_days: 0, scheduled_days: 81,
  reps: 5, lapses: 0, learning_steps: 0, state: 2, last_review: now - 81 * DAY });

/** Each step: [rating, minutes after the previous due (or after start)]. */
const sequences: [Rating, number][][] = [
  [[3, 0], [3, 0], [3, 0], [3, 0]],
  [[1, 0], [1, 0], [3, 0], [3, 0], [2, 60], [1, 0], [3, 0]],
  [[2, 0], [2, 5], [3, 0], [4, 0], [4, 2 * 1440]],
  [[4, 0], [3, 3 * 1440], [1, 0], [2, 0], [3, 0], [3, 30 * 1440]],
  [[3, 0], [3, 0], [1, 10 * 1440], [3, 0], [3, 0]],
];

it("matches the Flashcards scheduler for a table of rating sequences", () => {
  for (const settings of [{}, { retention: 0.85 }, { retention: 0.97 }]) for (const sequence of sequences) {
    let ours = createSchedule(start), theirs = flashcards.createSchedule(start), at = start;
    for (const [rating, wait] of sequence) {
      at = Math.max(at, ours.due) + wait * MIN;
      ours = rate(ours, rating, at, settings);
      theirs = flashcards.rate(theirs, rating, at, settings);
      assert.deepEqual(ours, theirs);
      assert.equal(isDue(ours, at + DAY), flashcards.isDue(theirs, at + DAY));
    }
  }
  for (const now of [start, Date.parse("2026-03-29T03:59:00"), Date.parse("2026-11-01T04:00:00")]) {
    assert.equal(studyDay(now), flashcards.studyDay(now));
    assert.deepEqual(dayBounds(now), flashcards.dayBounds(now));
  }
});

it("gives the figures used in the design for a mature item at an 81-day gap", () => {
  const now = Date.parse("2026-11-18T12:00:00");
  const good = rate(mature(now), 3, now), hard = rate(mature(now), 2, now), again = rate(mature(now), 1, now);
  assert.deepEqual(good, flashcards.rate(mature(now), 3, now));
  assert.equal(good.scheduled_days, 178);
  assert.equal(hard.scheduled_days, 140);
  assert.equal((again.due - now) / MIN, 10);
  assert.ok(Math.abs(again.stability - 3.4) < 0.05, String(again.stability));
  const againHard = rate(again, 2, now + MIN);
  assert.equal((againHard.due - now - MIN) / MIN, 15);
  assert.ok(Math.abs(againHard.stability - 1.9) < 0.05, String(againHard.stability));
});

it("takes a new item through Good → 10 minutes → Good → about 2 days", () => {
  const first = rate(createSchedule(start), 3, start);
  assert.equal((first.due - start) / MIN, 10);
  assert.equal(first.state, 1);
  const second = rate(first, 3, first.due);
  assert.equal(second.state, 2);
  assert.equal(second.scheduled_days, 2);
  assert.equal(second.dueDay, studyDay(second.due));
});
