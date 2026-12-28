import assert from "node:assert/strict";
import { test } from "node:test";
import { REGENERATE_NOTE } from "../../src/speech/audio-control-parts.ts";
import { takeAfter, takeStatus } from "../../src/speech/audio-control-state.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import { createSpeechPlayer, lineAt, readableError, type LineRange, type LoadedAudio, type LoadOptions, type PlayerMedia, type PlayerState } from "../../src/speech/player.ts";
import type { PlaybackRate } from "../../src/speech/engine/limits.ts";
import type { SpeechCache } from "../../src/speech/engine/cache.ts";
import { createElevenLabsProvider } from "../../src/speech/engine/elevenlabs.ts";
import type { ModelInfo, SpeechAudio, TtsProvider } from "../../src/speech/engine/provider.ts";
import { createSpeechService } from "../../src/speech/engine/service.ts";

// One activation's store: every fixture player shares its slot, as in the app.
const store = createPlaybackStore();

function fixture(load: () => Promise<LoadedAudio>) {
  let plays = 0, pauses = 0, revoked = 0;
  let state: PlayerState = { phase: "idle" };
  const transitions: PlayerState[] = [];
  const startedRates: PlaybackRate[] = [];
  const endedRates: PlaybackRate[] = [];
  const media: PlayerMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => { plays++; }, pause: () => { pauses++; }, load: () => {} };
  const player = createSpeechPlayer({
    load, audio: () => media, createURL: () => "blob:test", revokeURL: () => { revoked++; }, slot: store,
    changed: next => { state = next; transitions.push(next); },
    started: rate => startedRates.push(rate), ended: rate => endedRates.push(rate),
  });
  const end = () => media.onended!.call(media as HTMLAudioElement, new Event("ended"));
  return { player, media, end, state: () => state, transitions, startedRates, endedRates, plays: () => plays, pauses: () => pauses, revoked: () => revoked };
}
const loaded = async (): Promise<LoadedAudio> => ({ blob: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/mpeg" }) });

test("replay reuses audio; stop and disposal release playback resources", async () => {
  let requests = 0;
  const f = fixture(async () => { requests++; return loaded(); });
  await f.player.play();
  assert.equal(f.state().phase, "playing");
  f.player.stop();
  assert.equal(f.state().phase, "ready");
  await f.player.play();
  assert.equal(requests, 1);
  assert.equal(f.plays(), 2);
  f.player.dispose();
  assert.equal(f.revoked(), 1);
  assert.equal(store.stopPlayback(), false);
});

test("pause keeps the attempt: resuming and reaching the end completes one full playback", async () => {
  const f = fixture(loaded);
  await f.player.play(0.75);
  f.media.currentTime = 1.5;
  f.player.pause();
  assert.equal(f.state().phase, "paused");
  await f.player.resume();
  assert.equal(f.state().phase, "playing");
  assert.equal(f.media.currentTime, 1.5, "resume does not seek");
  assert.deepEqual(f.startedRates, [0.75], "resuming is not a new start");
  f.end();
  assert.deepEqual(f.endedRates, [0.75]);
  assert.equal(f.state().phase, "ready");
  f.player.dispose();
});

test("stopping while paused abandons the attempt; its end cannot complete it", async () => {
  const f = fixture(loaded);
  await f.player.play();
  const staleEnd = f.media.onended!;
  f.player.pause();
  assert.equal(store.stopPlayback(), true);
  assert.equal(f.state().phase, "ready");
  staleEnd.call(f.media as HTMLAudioElement, new Event("ended"));
  assert.deepEqual(f.endedRates, []);
  await f.player.resume();
  assert.equal(f.state().phase, "ready", "nothing to resume after Stop");
  f.player.dispose();
});

test("late response after Stop cannot start playback", async () => {
  let finish!: (value: LoadedAudio) => void;
  const f = fixture(() => new Promise(resolve => { finish = resolve; }));
  const run = f.player.play();
  assert.equal(store.stopPlayback(), true);
  finish(await loaded());
  await run;
  assert.equal(f.plays(), 0);
  f.player.dispose();
});

test("Stop during a pending play permission prevents late playback", async () => {
  const f = fixture(loaded);
  let finish!: () => void;
  f.media.play = () => new Promise<void>(resolve => { finish = resolve; });
  const playing = f.player.play();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(store.stopPlayback(), true);
  finish();
  await playing;
  assert.equal(f.state().phase, "ready");
  assert.ok(f.pauses() > 0);
  f.player.dispose();
});

test("only a current natural end completes; stopped and disposed callbacks cannot", async () => {
  const f = fixture(loaded);
  await f.player.play();
  const oldEnd = f.media.onended!;
  f.player.stop();
  oldEnd.call(f.media as HTMLAudioElement, new Event("ended"));
  assert.equal(f.endedRates.length, 0);
  await f.player.play();
  f.end();
  assert.equal(f.endedRates.length, 1);
  const lastEnd = f.media.onended!;
  f.player.dispose();
  lastEnd.call(f.media as HTMLAudioElement, new Event("ended"));
  assert.equal(f.endedRates.length, 1);
});

test("starting another player stops the active one; idle players do not steal ownership", async () => {
  const first = fixture(loaded);
  const second = fixture(loaded);
  await first.player.play();
  await second.player.play();
  assert.equal(first.state().phase, "ready");
  assert.equal(second.state().phase, "playing");
  const unused = fixture(loaded);
  assert.equal(second.state().phase, "playing", "creating a player must not interrupt audio");
  assert.equal(store.stopPlayback(), true);
  assert.equal(second.state().phase, "ready");
  unused.player.dispose(); first.player.dispose(); second.player.dispose();
});

test("play permission failure is retryable and never completes", async () => {
  const f = fixture(loaded);
  f.media.play = async () => { throw new Error("permission denied"); };
  await f.player.play();
  assert.equal(f.state().phase, "error");
  assert.equal(f.state().message, "Audio could not start. Press Play to try again.", "question playback keeps its message");
  assert.deepEqual(f.endedRates, []);
  f.player.dispose();
});

test("decoder error plus rejected play reports one failure per attempt", async () => {
  const f = fixture(loaded);
  f.media.play = async () => {
    f.media.onerror!.call(f.media as HTMLAudioElement, new Event("error"));
    throw new Error("decoder failed");
  };
  await f.player.play();
  assert.equal(f.transitions.filter(s => s.phase === "error").length, 1);
  await f.player.play();
  assert.equal(f.transitions.filter(s => s.phase === "error").length, 2);
  assert.deepEqual(f.endedRates, []);
  f.player.dispose();
});

test("switching speeds restarts the same recording with pitch preservation and rejects the old end", async () => {
  let requests = 0;
  const f = fixture(async () => { requests++; return loaded(); });
  await f.player.play();
  const oldEnd = f.media.onended!;
  f.media.currentTime = 0.5;
  await f.player.play(0.75);
  assert.equal(requests, 1);
  assert.equal(f.media.currentTime, 0);
  assert.equal(f.media.playbackRate, 0.75);
  assert.equal(f.media.preservesPitch, true);
  oldEnd.call(f.media as HTMLAudioElement, new Event("ended"));
  assert.deepEqual(f.endedRates, []);
  f.end();
  assert.deepEqual(f.endedRates, [0.75]);
  await f.player.play();
  assert.equal(f.media.playbackRate, 1);
  assert.deepEqual(f.startedRates, [1, 0.75, 1]);
  f.player.dispose();
});

test("choosing slow speed while audio loads reuses the pending request", async () => {
  let requests = 0, finish!: (value: LoadedAudio) => void;
  const f = fixture(() => { requests++; return new Promise(resolve => { finish = resolve; }); });
  const normal = f.player.play();
  await f.player.play(0.75);
  finish(await loaded());
  await normal;
  assert.equal(requests, 1);
  assert.equal(f.media.playbackRate, 0.75);
  assert.deepEqual(f.startedRates, [0.75]);
  f.player.dispose();
});

test("a superseded play promise cannot pause a newer speed on the same media", async () => {
  const f = fixture(loaded);
  const finish: Array<() => void> = [];
  f.media.play = () => new Promise<void>(resolve => { finish.push(resolve); });
  const old = f.player.play();
  await new Promise(resolve => setTimeout(resolve, 0));
  const slow = f.player.play(0.75);
  finish[1]!();
  await slow;
  const pauses = f.pauses();
  finish[0]!();
  await old;
  assert.equal(f.pauses(), pauses);
  assert.equal(f.state().phase, "playing");
  assert.deepEqual(f.startedRates, [0.75]);
  f.player.dispose();
});

test("failed loading reports the readable message and records no started speed", async () => {
  const f = fixture(async () => { throw new Error("Add your ElevenLabs API key in Language Learning settings."); });
  await f.player.play(0.75);
  assert.deepEqual(f.startedRates, []);
  assert.deepEqual(f.state(), { phase: "error", message: "Add your ElevenLabs API key in Language Learning settings." });
  f.player.dispose();
});

test("each activation has its own slot, and clearing the store stops its player", async () => {
  const other = createPlaybackStore();
  const mine = fixture(loaded);
  const theirs = createSpeechPlayer({ load: loaded, audio: () => ({ ...fixture(loaded).media }), createURL: () => "blob:other", revokeURL: () => {}, changed: () => {}, slot: other });
  await mine.player.play();
  await theirs.play();
  assert.equal(mine.state().phase, "playing", "another activation's player doesn't stop this one");
  other.clear();
  assert.equal(theirs.state().phase, "ready", "clear() stops the active player");
  assert.equal(mine.state().phase, "playing");
  store.clear();
  assert.equal(mine.state().phase, "ready");
  mine.player.dispose(); theirs.dispose();
});

// ── single dialogue lines (v0.2.0) ────────────────────────────────────────────

function lineFixture(ranges: Record<number, { start: number; end: number }>) {
  let tick: (() => void) | undefined;
  let watching = 0;
  const lineStarts: [number, PlaybackRate][] = [];
  let state: PlayerState = { phase: "idle" };
  const endedRates: PlaybackRate[] = [];
  const media: PlayerMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => {}, pause: () => {}, load: () => {} };
  const player = createSpeechPlayer({
    load: loaded, audio: () => media, createURL: () => "blob:test", revokeURL: () => {},
    changed: next => { state = next; },
    ended: rate => endedRates.push(rate),
    lineRange: line => ranges[line],
    lineStarted: (line, rate) => lineStarts.push([line, rate]),
    watch: fn => { tick = fn; watching++; return () => { watching--; tick = undefined; }; },
    slot: createPlaybackStore(),
  });
  return { player, media, state: () => state, endedRates, lineStarts, tick: () => tick?.(), watching: () => watching, end: () => media.onended!.call(media as HTMLAudioElement, new Event("ended")) };
}

test("a line plays from its start and stops at its end without counting as a full playback", async () => {
  const f = lineFixture({ 2: { start: 1.5, end: 3 } });
  await f.player.play(0.75, 2);
  assert.equal(f.media.currentTime, 1.5);
  assert.deepEqual(f.state(), { phase: "playing", rate: 0.75, line: 2 });
  assert.deepEqual(f.lineStarts, [[2, 0.75]]);
  f.media.currentTime = 2.9; f.tick();
  assert.equal(f.state().phase, "playing");
  f.media.currentTime = 3.01; f.tick();
  assert.deepEqual(f.state(), { phase: "ready", rate: 0.75 });
  assert.deepEqual(f.endedRates, [], "a line never completes the gate");
  assert.equal(f.watching(), 0, "watching stops with the line");
  f.player.dispose();
});

test("the last line reaching the natural end is still only a line; a whole playback afterwards counts", async () => {
  const f = lineFixture({ 3: { start: 4, end: 9 } });
  await f.player.play(1, 3);
  f.end();
  assert.equal(f.state().phase, "ready");
  assert.deepEqual(f.endedRates, []);
  await f.player.play(1);
  assert.equal(f.media.currentTime, 0, "a whole playback starts at the beginning");
  assert.equal(f.state().line, undefined);
  f.end();
  assert.deepEqual(f.endedRates, [1]);
  f.player.dispose();
});

test("pausing a line keeps it; stop abandons it; an unknown line explains itself", async () => {
  const f = lineFixture({ 1: { start: 0, end: 2 } });
  await f.player.play(1, 1);
  f.player.pause();
  assert.equal(f.watching(), 0);
  await f.player.resume();
  assert.deepEqual(f.state(), { phase: "playing", rate: 1, line: 1 });
  assert.equal(f.watching(), 1);
  f.player.stop();
  assert.equal(f.watching(), 0);
  f.media.currentTime = 5; f.tick();
  assert.equal(f.state().phase, "ready");
  await f.player.play(1, 7);
  assert.equal(f.state().phase, "ready");
  assert.match(f.state().message ?? "", /can't be replayed/);
  assert.deepEqual(f.lineStarts, [[1, 1]], "resuming is not a new start");
  f.player.dispose();
});

// ── who is speaking (v0.2.0) ──────────────────────────────────────────────────

test("lineAt finds the line whose range holds the time, holds the last one in gaps, and never guesses", () => {
  const ranges: (LineRange | null)[] = [{ start: 0.5, end: 2 }, null, { start: 3, end: 4 }];
  assert.equal(lineAt(0, ranges, undefined), undefined, "before the first line");
  assert.equal(lineAt(0.5, ranges, undefined), 1, "exactly at a start");
  assert.equal(lineAt(1.99, ranges, undefined), 1);
  assert.equal(lineAt(2, ranges, 1), undefined, "exactly at an end, with an untimed line next: no one is marked");
  assert.equal(lineAt(2.5, ranges, 1), undefined, "while the untimed line plays, no one is marked");
  assert.equal(lineAt(3, ranges, 1), 3, "the next line starts");
  assert.equal(lineAt(9, ranges, 3), 3, "after the last line it holds");
  assert.equal(lineAt(0.2, ranges, 3), undefined, "before the first line even after playing");
  assert.equal(lineAt(1, [{ start: 0, end: 1 }, { start: 1, end: 2 }], 1), 2, "touching ranges: the later line starts at the boundary");
  assert.equal(lineAt(1, [], undefined), undefined);
  const adjacent = [{ start: 0, end: 1 }, { start: 1.4, end: 2 }, null, undefined, { start: 3, end: 4 }];
  assert.equal(lineAt(1.2, adjacent, 1), 1, "a gap between two timed lines holds the previous speaker");
  assert.equal(lineAt(2.5, adjacent, 2), undefined, "untimed lines between: no one, null or missing");
  assert.equal(lineAt(3.5, adjacent, undefined), 5);
  assert.equal(lineAt(2.5, [{ start: 0, end: 1 }, { start: 1.4, end: 2 }, null], 2), undefined, "an untimed last line: no one");
});

function speakingFixture(ranges: Record<number, LineRange>, lineCount: number) {
  let tick: (() => void) | undefined;
  let watching = 0;
  let state: PlayerState = { phase: "idle" };
  const speaking: (number | undefined)[] = [];
  const media: PlayerMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => {}, pause: () => {}, load: () => {} };
  const player = createSpeechPlayer({
    load: loaded, audio: () => media, createURL: () => "blob:test", revokeURL: () => {},
    changed: next => { state = next; },
    lineRange: line => ranges[line],
    lineCount,
    speakingChanged: line => speaking.push(line),
    watch: fn => { tick = fn; watching++; return () => { watching--; tick = undefined; }; },
    slot: createPlaybackStore(),
  });
  const at = (time: number) => { media.currentTime = time; tick?.(); };
  return { player, media, state: () => state, speaking, at, watching: () => watching, end: () => media.onended!.call(media as HTMLAudioElement, new Event("ended")), error: () => media.onerror!.call(media as HTMLAudioElement, new Event("error")) };
}
const threeLines = { 1: { start: 0.2, end: 1 }, 2: { start: 1.4, end: 2 }, 3: { start: 2.4, end: 3 } };

test("whole playback reports each speaker change once, holds through gaps, and clears at the end", async () => {
  const f = speakingFixture(threeLines, 3);
  await f.player.play();
  assert.equal(f.watching(), 1, "whole playback is watched when someone listens");
  f.at(0.1); f.at(0.3); f.at(0.6); f.at(1.2); f.at(1.5); f.at(2.2); f.at(2.5);
  assert.deepEqual(f.speaking, [1, 2, 3], "no duplicates; the gaps keep the last speaker");
  f.end();
  assert.deepEqual(f.speaking, [1, 2, 3, undefined]);
  assert.equal(f.watching(), 0);
  f.player.dispose();
});

test("pause keeps the speaker; resume goes on from there; stop clears it", async () => {
  const f = speakingFixture(threeLines, 3);
  await f.player.play(0.75);
  f.at(1.5);
  f.player.pause();
  assert.equal(f.watching(), 0);
  assert.deepEqual(f.speaking, [2], "paused: no event, the view dims the current speaker");
  await f.player.resume();
  f.at(1.8); f.at(2.5);
  assert.deepEqual(f.speaking, [2, 3]);
  f.player.stop();
  assert.deepEqual(f.speaking, [2, 3, undefined]);
  f.player.stop();
  assert.deepEqual(f.speaking, [2, 3, undefined], "nothing to clear twice");
  f.player.dispose();
});

test("errors and disposal clear the speaker", async () => {
  const f = speakingFixture(threeLines, 3);
  await f.player.play();
  f.at(0.5);
  f.error();
  assert.deepEqual(f.speaking, [1, undefined]);
  await f.player.play();
  f.at(2.5);
  f.player.dispose();
  assert.deepEqual(f.speaking, [1, undefined, 3, undefined]);
});

test("a line playback reports its line while it plays, then clears", async () => {
  const f = speakingFixture(threeLines, 3);
  await f.player.play(1, 2);
  assert.deepEqual(f.speaking, [2]);
  f.at(1.6); f.at(2.01);
  assert.equal(f.state().phase, "ready");
  assert.deepEqual(f.speaking, [2, undefined]);
  await f.player.play();
  f.at(0.5);
  await f.player.play(1, 3);
  assert.deepEqual(f.speaking, [2, undefined, 1, undefined, 3], "a new playback clears the old speaker first");
  f.player.dispose();
});

test("whole playback is not watched without a listener or lines", async () => {
  const f = lineFixture({ 1: { start: 0, end: 1 } });
  await f.player.play();
  assert.equal(f.watching(), 0);
  f.player.dispose();
  const none = speakingFixture({}, 0);
  await none.player.play();
  assert.equal(none.watching(), 0);
  none.player.dispose();
});

test("a new take's status: making it, ready (with the gate only while pending), or why it failed", () => {
  assert.equal(takeStatus({ phase: "none" }, "pending"), undefined, "the usual status");
  assert.equal(takeStatus({ phase: "loading" }, "pending"), "Making a new take…");
  assert.equal(takeStatus({ phase: "ready" }, "pending"), "New take ready. Listen all the way through once before submitting.");
  assert.equal(takeStatus({ phase: "ready" }, "replay"), "New take ready.");
  assert.equal(takeStatus({ phase: "failed", message: "Add your ElevenLabs API key in Language Learning settings." }, "replay"), "Add your ElevenLabs API key in Language Learning settings.");
  assert.equal(REGENERATE_NOTE, "Speech models are non-deterministic, so each take sounds a little different. If this one sounds off, make a new one.");
});

test("a ready new take on a pending dialogue asks for the whole dialogue; answered cards never mention the gate", () => {
  assert.equal(takeStatus({ phase: "ready" }, "pending", "dialogue"), "New take ready. Listen to the whole dialogue once before submitting.");
  assert.equal(takeStatus({ phase: "ready" }, "pending", "listening"), "New take ready. Listen all the way through once before submitting.");
  assert.equal(takeStatus({ phase: "ready" }, "replay", "dialogue"), "New take ready.");
});

test("Submit locks only when the new take is ready; a failed or superseded one changes nothing", () => {
  let locks = 0;
  const lock = () => { locks++; };
  assert.deepEqual(takeAfter({ outcome: "failed", message: "No key." }, lock), { phase: "failed", message: "No key." });
  assert.deepEqual(takeAfter({ outcome: "superseded" }, lock), { phase: "none" });
  assert.equal(locks, 0, "a failed take neither locks Submit nor counts as a failure");
  assert.deepEqual(takeAfter({ outcome: "ready" }, lock), { phase: "ready" });
  assert.equal(locks, 1);
});

test("readable errors keep the message, anything else gets the generic one", () => {
  assert.equal(readableError(new Error("Add your key.")), "Add your key.");
  assert.equal(readableError(new Error("")), "Text-to-speech is unavailable. Try again.");
  assert.equal(readableError("boom"), "Text-to-speech is unavailable. Try again.");
});

// ── regenerate in the player ─────────────────────────────────────────────────

function takeFixture() {
  const calls: (LoadOptions | undefined)[] = [];
  const pending: { resolve(value: LoadedAudio): void; reject(error: Error): void }[] = [];
  let state: PlayerState = { phase: "idle" };
  let plays = 0, created = 0, failNextPlay = false;
  const ranges: LoadedAudio[] = [];
  const media: PlayerMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null,
    play: async () => { plays++; if (failNextPlay) { failNextPlay = false; throw new Error("NotAllowedError"); } }, pause: () => {}, load: () => {} };
  const player = createSpeechPlayer({
    load: options => { calls.push(options); return new Promise((resolve, reject) => pending.push({ resolve, reject })); },
    audio: () => { created++; return media; }, createURL: () => "blob:test", revokeURL: () => {}, slot: createPlaybackStore(),
    changed: next => { state = next; },
    lineRange: (_line, clip) => { ranges.push(clip); return { start: 0, end: 1 }; },
  });
  const clip = (tag: string): LoadedAudio => ({ blob: new Blob([tag], { type: "audio/mpeg" }) });
  return { player, calls, pending, ranges, clip, state: () => state, plays: () => plays, created: () => created, failNextPlay: () => { failNextPlay = true; } };
}

test("regenerate asks for a new take, never plays it, and the next play uses it without loading again", async () => {
  const f = takeFixture();
  const outcome = f.player.regenerate();
  assert.deepEqual(f.calls, [{ regenerate: true }]);
  f.pending[0]!.resolve(f.clip("new"));
  assert.deepEqual(await outcome, { outcome: "ready" });
  assert.equal(f.state().phase, "ready");
  assert.equal(f.plays(), 0, "no auto-play");
  await f.player.play();
  assert.equal(f.calls.length, 1, "the new take is used, not loaded again");
  assert.equal(f.state().phase, "playing");
  f.player.dispose();
});

test("a failed regenerate shows its error without an error state, and Play loads the saved clip as usual", async () => {
  const f = takeFixture();
  const outcome = f.player.regenerate();
  f.pending[0]!.reject(new Error("Add your ElevenLabs API key in Language Learning settings."));
  assert.deepEqual(await outcome, { outcome: "failed", message: "Add your ElevenLabs API key in Language Learning settings." });
  assert.equal(f.state().phase, "idle", "not an audio failure");
  const playing = f.player.play();
  assert.deepEqual(f.calls, [{ regenerate: true }, undefined], "a normal load: the cached clip");
  f.pending[1]!.resolve(f.clip("old"));
  await playing;
  assert.equal(f.state().phase, "playing");
  f.player.dispose();
});

test("the new take survives a failed playback start: Retry plays it, not the old clip", async () => {
  const f = takeFixture();
  const outcome = f.player.regenerate();
  f.pending[0]!.resolve(f.clip("new"));
  await outcome;
  f.failNextPlay();
  await f.player.play();
  assert.equal(f.state().phase, "error");
  await f.player.play();
  assert.equal(f.calls.length, 1, "no load: the new take is reused");
  assert.equal(f.state().phase, "playing");
  f.player.dispose();
});

test("line ranges come from the clip the player uses, never from a load it discarded", async () => {
  const f = takeFixture();
  const stale = f.player.play();
  // Asking for a new take stops the player, so the first load is discarded when it arrives.
  const outcome = f.player.regenerate();
  const fresh = f.clip("new"), old = f.clip("old");
  f.pending[1]!.resolve(fresh);
  await outcome;
  f.pending[0]!.resolve(old);
  await stale;
  await f.player.play(1, 1);
  assert.deepEqual(f.ranges, [fresh]);
  f.player.dispose();
});

test("Stop or another player's start doesn't cancel a regenerate; Play waits; disposal does cancel", async () => {
  const f = takeFixture();
  const outcome = f.player.regenerate();
  f.player.stop();
  await f.player.play();
  assert.equal(f.calls.length, 1, "Play is ignored while a new take is being made");
  f.pending[0]!.resolve(f.clip("new"));
  assert.deepEqual(await outcome, { outcome: "ready" });
  const last = f.player.regenerate();
  f.player.dispose();
  f.pending[1]!.resolve(f.clip("late"));
  assert.deepEqual(await last, { outcome: "superseded" });
  assert.equal(f.created(), 0, "no media was ever made");
});

// ── A failed regenerate keeps the old clip ────────────────────────────

/** A player wired to a real speech service, as main.ts and backend.ts do over ctx.call. */
function wiredPlayer(service: (input: unknown) => Promise<SpeechAudio>) {
  let state: PlayerState = { phase: "idle" };
  const blobs = new Map<string, Blob>();
  const media: PlayerMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => {}, pause: () => {}, load: () => {} };
  let urls = 0;
  const player = createSpeechPlayer({
    load: async options => {
      const result = await service({ text: "hello", language: "en", ...(options?.regenerate ? { regenerate: true } : {}) });
      return { blob: new Blob([new Uint8Array(result.audio)], { type: result.mimeType }) } satisfies LoadedAudio;
    },
    audio: () => media,
    createURL: blob => { const url = `blob:${++urls}`; blobs.set(url, blob); return url; },
    revokeURL: () => {},
    changed: next => { state = next; },
    slot: createPlaybackStore(),
  });
  /** The take byte of the clip that is playing now. */
  const playing = async () => { const blob = blobs.get(media.src); return blob ? new Uint8Array(await blob.arrayBuffer())[2] : undefined; };
  return { player, state: () => state, playing };
}

test("after a failed Regenerate, Play replays the old clip without a load, even when the cache could not keep it", async () => {
  const model: ModelInfo = { id: "eleven_flash_v2_5", label: "Flash v2.5", maxTextLength: 400, languages: ["en"] };
  let generations = 0;
  const tts: TtsProvider = {
    ...createElevenLabsProvider({ fetch: async () => { throw new Error("no network"); } }),
    synthesize: async () => {
      generations++;
      if (generations === 2) throw new Error("provider hiccup");
      return { audio: new Uint8Array([0xff, 0xfb, generations]), mimeType: "audio/mpeg" };
    },
  };
  const service = createSpeechService({
    // The cache can't save (disk full, permissions).
    cache: { get: async () => null, put: async () => { throw new Error("ENOSPC"); } } satisfies SpeechCache,
    selection: () => ({ provider: tts, voiceId: "voice", modelId: model.id, model }),
    key: () => "k",
  });
  const f = wiredPlayer(service);
  await f.player.play();
  assert.equal(await f.playing(), 1);
  f.player.stop();
  assert.equal((await f.player.regenerate()).outcome, "failed");
  await f.player.play();
  assert.equal(await f.playing(), 1, "Play plays the old clip after a failed Regenerate");
  assert.equal(generations, 2, "no third paid generation just to replay the old clip");
  f.player.dispose();
});

test("a ready new take replaces the old clip: playback of the old one is stopped and the speaker clears", async () => {
  const pending: ((value: LoadedAudio) => void)[] = [];
  let tick: (() => void) | undefined;
  const speaking: (number | undefined)[] = [];
  let state: PlayerState = { phase: "idle" };
  let revoked = 0;
  const media: PlayerMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => {}, pause: () => {}, load: () => {} };
  const player = createSpeechPlayer({
    load: options => options?.regenerate ? new Promise(resolve => pending.push(resolve)) : loaded(),
    audio: () => media, createURL: () => "blob:test", revokeURL: () => { revoked++; }, slot: createPlaybackStore(),
    changed: next => { state = next; },
    lineRange: line => ({ 1: { start: 0, end: 1 }, 2: { start: 1.4, end: 2 } } as Record<number, LineRange>)[line],
    lineCount: 2, speakingChanged: line => speaking.push(line),
    watch: fn => { tick = fn; return () => { tick = undefined; }; },
  });
  await player.play();
  media.currentTime = 1.5; tick?.();
  assert.deepEqual(speaking, [1, 2]);
  const outcome = player.regenerate();
  assert.equal(state.phase, "ready", "the old playback stops when the new take is asked for");
  assert.deepEqual(speaking, [1, 2, undefined], "and the speaker clears");
  assert.equal(revoked, 0, "the old clip is kept while the new take is being made");
  pending[0]!(await loaded());
  assert.deepEqual(await outcome, { outcome: "ready" });
  assert.equal(revoked, 1, "the old clip is released once the new take is ready");
  assert.equal(state.phase, "ready");
  player.dispose();
});

test("setRate changes the speed of what plays and of a resumed pause, and leaves an idle player idle", async () => {
  const f = fixture(loaded);
  f.player.setRate(0.75);
  assert.equal(f.state().phase, "idle");
  await f.player.play(1);
  f.player.setRate(0.75);
  assert.equal(f.media.playbackRate, 0.75);
  assert.equal(f.state().rate, 0.75);
  f.player.pause();
  f.player.setRate(1);
  await f.player.resume();
  assert.equal(f.media.playbackRate, 1, "a resumed pause plays at the new speed");
  f.player.dispose();
});

test("a load failure can show a fixed sentence in place of the load's error", async () => {
  let state: PlayerState = { phase: "idle" };
  const media: PlayerMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => {}, pause: () => {}, load: () => {} };
  const player = createSpeechPlayer({ load: async () => { throw new Error("raw server text"); }, audio: () => media, createURL: () => "blob:x", revokeURL() {}, slot: store,
    loadFailedMessage: "Audio could not be played. Press Play to try again.", changed: next => { state = next; } });
  await player.play();
  assert.deepEqual(state, { phase: "error", message: "Audio could not be played. Press Play to try again." });
  player.dispose();
});

test("preload loads the clip without playing; Play then starts it with no second request", async () => {
  let requests = 0;
  const clips: LoadedAudio[] = [];
  const f = fixture(async () => { requests++; return loaded(); });
  const player = createSpeechPlayer({ load: async () => { requests++; return loaded(); }, audio: () => f.media, createURL: () => "blob:p", revokeURL() {}, slot: store,
    changed: () => {}, loaded: clip => clips.push(clip) });
  await player.preload();
  assert.equal(requests, 1);
  assert.equal(player.state().phase, "ready");
  assert.equal(f.plays(), 0, "a preload never plays");
  assert.equal(clips.length, 1, "the loaded clip is reported, for the waveform");
  await player.preload();
  await player.play();
  assert.equal(requests, 1, "no second request");
  assert.equal(player.state().phase, "playing");
  player.dispose();
  f.player.dispose();
});

test("a preload shows as loading; Play pressed during it plays when the clip arrives, with one request", async () => {
  let requests = 0, finish!: (value: LoadedAudio) => void;
  const f = fixture(() => { requests++; return new Promise(resolve => { finish = resolve; }); });
  const preload = f.player.preload();
  assert.deepEqual(f.state(), { phase: "loading", rate: 1, preload: true });
  const play = f.player.play(0.75);
  assert.equal(f.state().phase, "loading");
  assert.equal(f.state().preload, undefined, "the learner is now waiting for it");
  finish(await loaded());
  await preload; await play;
  assert.equal(requests, 1);
  assert.equal(f.state().phase, "playing");
  assert.deepEqual(f.startedRates, [0.75]);
  f.player.dispose();
});

test("a failed preload is quiet: back to idle, no error; Play asks again", async () => {
  let requests = 0;
  const f = fixture(async () => { requests++; if (requests === 1) throw new Error("offline"); return loaded(); });
  await f.player.preload();
  assert.deepEqual(f.state(), { phase: "idle" });
  assert.equal(f.transitions.some(s => s.phase === "error"), false);
  await f.player.play();
  assert.equal(requests, 2);
  assert.equal(f.state().phase, "playing");
  f.player.dispose();
});

test("a preload that fails after the learner pressed Play is the learner's try: it shows the error", async () => {
  let fail!: (error: Error) => void;
  const f = fixture(() => new Promise((_, reject) => { fail = reject; }));
  const preload = f.player.preload();
  const play = f.player.play();
  fail(new Error("Speech is unavailable. Try again."));
  await preload; await play;
  assert.deepEqual(f.state(), { phase: "error", message: "Speech is unavailable. Try again." });
  f.player.dispose();
});

test("speed used: every whole start, a resume and a switch while playing report the rate; lines and idle switches do not", async () => {
  const used: PlaybackRate[] = [];
  const f = fixture(loaded);
  const player = createSpeechPlayer({ load: loaded, audio: () => f.media, createURL: () => "blob:r", revokeURL() {}, slot: store, changed: () => {},
    rateUsed: rate => used.push(rate), lineRange: () => ({ start: 0, end: 1 }) });
  player.setRate(0.75);
  assert.deepEqual(used, [], "an idle switch plays nothing");
  await player.play(1);
  assert.deepEqual(used, [1]);
  player.setRate(0.75);
  assert.deepEqual(used, [1, 0.75], "a switch while playing is used at once");
  assert.equal(f.media.playbackRate, 0.75);
  player.pause();
  player.setRate(1);
  assert.deepEqual(used, [1, 0.75], "a switch while paused is not used yet");
  await player.resume();
  assert.deepEqual(used, [1, 0.75, 1], "the resume plays at it");
  player.stop();
  await player.play(0.75, 1);
  assert.deepEqual(used, [1, 0.75, 1], "a single line is not a whole playback");
  player.dispose();
  f.player.dispose();
});

test("a switch during the start keeps the new speed once playback runs", async () => {
  const f = fixture(loaded);
  await f.player.play(1);
  f.player.stop();
  let release!: () => void;
  f.media.play = () => new Promise<void>(resolve => { release = resolve; });
  const play = f.player.play(1);
  await new Promise(resolve => setTimeout(resolve, 0));
  f.player.setRate(0.75);
  release();
  await play;
  assert.equal(f.state().rate, 0.75);
  assert.equal(f.media.playbackRate, 0.75);
  assert.deepEqual(f.startedRates, [1, 0.75]);
  f.player.dispose();
});

test("position reads the media's time and length; none before a clip is loaded", async () => {
  const f = fixture(loaded);
  assert.equal(f.player.position(), undefined);
  await f.player.play();
  f.media.currentTime = 1.25;
  (f.media as PlayerMedia & { duration: number }).duration = 4;
  assert.deepEqual(f.player.position(), { time: 1.25, duration: 4 });
  (f.media as PlayerMedia & { duration: number }).duration = Number.NaN;
  assert.deepEqual(f.player.position(), { time: 1.25, duration: undefined });
  f.player.dispose();
});

test("a ready new take is reported as the loaded clip", async () => {
  const clips: LoadedAudio[] = [];
  const media: PlayerMedia = { src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => {}, pause: () => {}, load: () => {} };
  const takes = [await loaded(), await loaded()];
  let index = 0;
  const player = createSpeechPlayer({ load: async () => takes[index++]!, audio: () => media, createURL: () => "blob:t", revokeURL() {}, slot: store, changed: () => {}, loaded: clip => clips.push(clip) });
  await player.play();
  await player.regenerate();
  assert.deepEqual(clips, takes);
  await player.play();
  assert.equal(clips.length, 2, "playing the new take reports nothing new");
  player.dispose();
});
