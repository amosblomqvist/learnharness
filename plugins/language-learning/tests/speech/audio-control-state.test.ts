/** The audio control's own state, with no DOM: how each event moves it and what the large Play, the small buttons
 * and the time show for it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { changesSpeedNow, INITIAL_CONTROL, isNewFailure, playButtonView, playerChanged, playPressed, rateChosen, regenerateStarted, shownRate, smallButtonsDisabled, takeAfter, type ControlState } from "../../src/speech/audio-control-state.ts";
import type { PlayerState } from "../../src/speech/player.ts";

const at = (player: PlayerState, change: Partial<ControlState> = {}): ControlState => ({ ...INITIAL_CONTROL, player, ...change });
const making: Partial<ControlState> = { take: { phase: "loading" } };
const newTake: Partial<ControlState> = { take: { phase: "ready" } };

test("a card starts idle at 1×, with no take and nothing loaded", () => {
  assert.deepEqual(INITIAL_CONTROL, { player: { phase: "idle" }, take: { phase: "none" }, loadedOnce: false, chosen: 1 });
});

test("a clip counts as loaded once the player is ready or playing, and stays so through errors and stops", () => {
  assert.equal(playerChanged(INITIAL_CONTROL, { phase: "loading", rate: 1, preload: true }).loadedOnce, false);
  const ready = playerChanged(INITIAL_CONTROL, { phase: "ready", rate: 1 });
  assert.equal(ready.loadedOnce, true);
  assert.equal(playerChanged(INITIAL_CONTROL, { phase: "playing", rate: 1 }).loadedOnce, true);
  assert.equal(playerChanged(ready, { phase: "error", message: "No key." }).loadedOnce, true);
  assert.equal(playerChanged(ready, { phase: "idle" }).loadedOnce, true);
});

test("a new take's note stays through idle, a preload and its end, and goes when the learner uses the player", () => {
  const preloading: PlayerState = { phase: "loading", rate: 1, preload: true };
  assert.deepEqual(playerChanged(at({ phase: "ready" }, newTake), { phase: "idle" }).take, { phase: "ready" });
  assert.deepEqual(playerChanged(at({ phase: "idle" }, newTake), preloading).take, { phase: "ready" });
  assert.deepEqual(playerChanged(at(preloading, newTake), { phase: "ready", rate: 1 }).take, { phase: "ready" }, "the end of a preload");
  assert.deepEqual(playerChanged(at({ phase: "ready" }, newTake), { phase: "loading", rate: 1 }).take, { phase: "none" }, "Play pressed");
  assert.deepEqual(playerChanged(at({ phase: "loading", rate: 1 }, newTake), { phase: "ready", rate: 1 }).take, { phase: "none" }, "the end of a load the learner asked for");
  assert.deepEqual(playerChanged(at({ phase: "ready" }, { take: { phase: "failed", message: "Quota." } }), { phase: "playing", rate: 1 }).take, { phase: "none" }, "a failed take's error goes too");
});

test("while a take is being made, no player change ends it, not even its own ready", () => {
  for (const next of [{ phase: "ready" }, { phase: "playing", rate: 1 }, { phase: "error", message: "x" }, { phase: "loading", rate: 1 }] as PlayerState[]) {
    assert.deepEqual(playerChanged(at({ phase: "playing", rate: 1 }, making), next).take, { phase: "loading" }, next.phase);
  }
});

test("a player change keeps the speed switch and takes the player's state as it is", () => {
  const next: PlayerState = { phase: "playing", rate: 0.75, line: 2 };
  const changed = playerChanged(at({ phase: "ready" }, { chosen: 0.75 }), next);
  assert.equal(changed.chosen, 0.75);
  assert.equal(changed.player, next);
});

test("only the first error of a run of errors is a new failed try", () => {
  assert.equal(isNewFailure({ phase: "loading", rate: 1 }, { phase: "error", message: "x" }), true);
  assert.equal(isNewFailure({ phase: "playing", rate: 1 }, { phase: "error", message: "x" }), true);
  assert.equal(isNewFailure({ phase: "error", message: "x" }, { phase: "error", message: "y" }), false);
  assert.equal(isNewFailure({ phase: "error", message: "x" }, { phase: "loading", rate: 1 }), false);
});

test("a speed chosen during a whole playback, a pause or a load applies at once; during a line, or idle, only later", () => {
  assert.equal(changesSpeedNow({ phase: "playing", rate: 1 }), true);
  assert.equal(changesSpeedNow({ phase: "paused", rate: 1 }), true);
  assert.equal(changesSpeedNow({ phase: "loading", rate: 1 }), true);
  assert.equal(changesSpeedNow({ phase: "loading", rate: 1, preload: true }), true, "Slower while the clip preloads");
  assert.equal(changesSpeedNow({ phase: "playing", rate: 1, line: 2 }), false);
  assert.equal(changesSpeedNow({ phase: "loading", rate: 1, line: 2 }), false);
  for (const phase of ["idle", "ready", "error"] as const) assert.equal(changesSpeedNow({ phase }), false, phase);
  assert.equal(rateChosen(at({ phase: "playing", rate: 1 }), 0.75).chosen, 0.75);
});

test("the large Play: nothing while a take is made or a clip the learner waits for loads; else pause, resume or play", () => {
  assert.equal(playPressed(at({ phase: "ready" }, making)), "ignore");
  assert.equal(playPressed(at({ phase: "playing", rate: 1 }, making)), "ignore", "not even Pause while a take is made");
  assert.equal(playPressed(at({ phase: "loading", rate: 1 })), "ignore");
  assert.equal(playPressed(at({ phase: "loading", rate: 1, preload: true })), "play", "a press during a preload plays it when it arrives");
  assert.equal(playPressed(at({ phase: "playing", rate: 1 })), "pause");
  assert.equal(playPressed(at({ phase: "paused", rate: 1 })), "resume");
  for (const phase of ["idle", "ready", "error"] as const) assert.equal(playPressed(at({ phase })), "play", phase);
});

test("Regenerate pressed twice makes one take: the second press is ignored until it ends", () => {
  const first = regenerateStarted(at({ phase: "ready" }, { take: { phase: "failed", message: "Quota." } }));
  assert.deepEqual(first?.take, { phase: "loading" });
  assert.equal(regenerateStarted(first!), undefined);
});

test("a finished take: ready locks Submit again once, failed shows its error, superseded leaves nothing", () => {
  let locked = 0;
  assert.deepEqual(takeAfter({ outcome: "ready" }, () => locked++), { phase: "ready" });
  assert.deepEqual(takeAfter({ outcome: "failed", message: "Quota." }, () => locked++), { phase: "failed", message: "Quota." });
  assert.deepEqual(takeAfter({ outcome: "superseded" }, () => locked++), { phase: "none" });
  assert.equal(locked, 1);
});

test("the large Play's label, icon and busy state for each player state", () => {
  const view = (player: PlayerState, change?: Partial<ControlState>) => { const { label, icon, waiting, busy } = playButtonView(at(player, change)); return [label, icon, waiting, busy]; };
  assert.deepEqual(view({ phase: "idle" }), ["Play", "play", false, false]);
  assert.deepEqual(view({ phase: "loading", rate: 1, preload: true }), ["Play", "play", false, false], "a preload keeps Play usable");
  assert.deepEqual(view({ phase: "loading", rate: 1 }), ["Play", "play", true, true]);
  assert.deepEqual(view({ phase: "playing", rate: 1 }), ["Pause", "pause", false, false]);
  assert.deepEqual(view({ phase: "paused", rate: 1 }), ["Resume", "play", false, false]);
  assert.deepEqual(view({ phase: "error", message: "x" }), ["Retry", "retry", false, false]);
  assert.deepEqual(view({ phase: "ready" }, making), ["Play", "play", false, true]);
});

test("the small buttons: both off while a take is made; the pressed one off while its clip loads, for its own line only", () => {
  assert.deepEqual(smallButtonsDisabled(at({ phase: "ready" }, making), 1), { play: true, slow: true });
  assert.deepEqual(smallButtonsDisabled(at({ phase: "loading", rate: 0.75 }), undefined), { play: false, slow: true });
  assert.deepEqual(smallButtonsDisabled(at({ phase: "loading", rate: 0.75 }), 1), { play: false, slow: false }, "a whole-clip load leaves the line rows alone");
  assert.deepEqual(smallButtonsDisabled(at({ phase: "loading", rate: 1, line: 2 }), 2), { play: true, slow: false });
  assert.deepEqual(smallButtonsDisabled(at({ phase: "loading", rate: 1, line: 2 }), 1), { play: false, slow: false });
  assert.deepEqual(smallButtonsDisabled(at({ phase: "loading", rate: 1, line: 2 }), undefined), { play: false, slow: false });
  assert.deepEqual(smallButtonsDisabled(at({ phase: "loading", rate: 1, preload: true }), undefined), { play: false, slow: false }, "a preload is quiet");
  assert.deepEqual(smallButtonsDisabled(at({ phase: "playing", rate: 1 }), undefined), { play: false, slow: false });
});

test("the time counts at the speed playing or paused, else at the switch", () => {
  assert.equal(shownRate(at({ phase: "playing", rate: 0.75 }, { chosen: 1 })), 0.75);
  assert.equal(shownRate(at({ phase: "paused", rate: 0.75 }, { chosen: 1 })), 0.75);
  assert.equal(shownRate(at({ phase: "paused" }, { chosen: 0.75 })), 0.75, "no speed reported");
  assert.equal(shownRate(at({ phase: "ready", rate: 1 }, { chosen: 0.75 })), 0.75);
  assert.equal(shownRate(at({ phase: "loading", rate: 1 }, { chosen: 0.75 })), 0.75);
});
