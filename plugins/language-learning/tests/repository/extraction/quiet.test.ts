import assert from "node:assert/strict";
import { it } from "node:test";
import { QuietTimers } from "../../../src/repository/extraction/quiet.ts";

/** A fake clock: timers run only when advance() passes their time. */
function fakeClock() {
  let now = 0, next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    setTimer(fn: () => void, ms: number) { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer(id: unknown) { timers.delete(id as number); },
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now) { timers.delete(id); t.fn(); }
    },
    get size() { return timers.size; },
  };
}

function setup(delayMs = 1000) {
  const clock = fakeClock();
  const fired: string[] = [];
  let delay = delayMs;
  const timers = new QuietTimers({ delayMs: () => delay, fire: id => fired.push(id), setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { clock, fired, timers, setDelay: (ms: number) => { delay = ms; } };
}

it("fires once the chat has been quiet for the delay", () => {
  const { clock, fired, timers } = setup();
  timers.settled("c1");
  clock.advance(999);
  assert.deepEqual(fired, []);
  clock.advance(1);
  assert.deepEqual(fired, ["c1"]);
});

it("restarts the wait on each settled turn and fires once", () => {
  const { clock, fired, timers } = setup();
  timers.settled("c1");
  clock.advance(600);
  timers.settled("c1");
  clock.advance(600);
  assert.deepEqual(fired, []);
  clock.advance(400);
  assert.deepEqual(fired, ["c1"]);
  clock.advance(5000);
  assert.deepEqual(fired, ["c1"]);
});

it("a started turn cancels the wait", () => {
  const { clock, fired, timers } = setup();
  timers.settled("c1");
  timers.settled("c2");
  timers.started("c1");
  clock.advance(2000);
  assert.deepEqual(fired, ["c2"]);
});

it("startup returns every chat quiet for longer than the delay and waits for the rest", () => {
  const { clock, fired, timers } = setup(1000);
  clock.advance(10_000);
  // What is still uncovered is the host's to know, so every chat counts.
  const due = timers.startup([
    { chatId: "old", updatedAt: new Date(8_000).toISOString() },
    { chatId: "recent", updatedAt: new Date(9_700).toISOString() },
    { chatId: "bad-date", updatedAt: "" },
  ], clock.now());
  assert.deepEqual(due, ["old", "bad-date"]);
  clock.advance(699);
  assert.deepEqual(fired, []);
  clock.advance(1);
  assert.deepEqual(fired, ["recent"]);
});

it("uses the delay current when each wait starts", () => {
  const { clock, fired, timers, setDelay } = setup(1000);
  timers.settled("c1");
  setDelay(5000);
  timers.settled("c2");
  clock.advance(1000);
  assert.deepEqual(fired, ["c1"]);
  clock.advance(4000);
  assert.deepEqual(fired, ["c1", "c2"]);
});

it("dispose clears every timer and ignores later events", () => {
  const { clock, fired, timers } = setup();
  timers.settled("c1");
  timers.settled("c2");
  timers.dispose();
  assert.equal(clock.size, 0);
  timers.settled("c3");
  clock.advance(5000);
  assert.deepEqual(fired, []);
});

it("a quiet retry leaves alone a wait a turn has already started", () => {
  const set: number[] = [];
  const quiet = new QuietTimers({ delayMs: () => 1000, fire() {}, setTimer: (_fn, ms) => { set.push(ms); return set.length; }, clearTimer() {} });
  quiet.settled("c1");
  quiet.retry("c1");
  assert.deepEqual(set, [1000], "no second timer");
  quiet.dispose();
});

