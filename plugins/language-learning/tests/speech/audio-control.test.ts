/** The listening cards' player: a large Play, a waveform from the decoded clip, the time, a "1× | Slower" switch and
 * one status line. Open cards ask for their clip as they appear, once per question. */
import type { MountContext } from "../../src/speech/question-props.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { mountAudioControl, type PlayerEnvironment } from "../../src/speech/audio-control.ts";
import { clock, LOCKED_TEXT, playerStatus, UNAVAILABLE_TEXT } from "../../src/speech/audio-control-state.ts";
import type { DialoguePayload } from "../../src/speech/dialogue-contract.ts";
import { mountDialogueAnswered, mountDialogueQuestion } from "../../src/speech/dialogue-views.ts";
import { mountDrillEditor, mountDrillSubmitted } from "../../src/speech/drill-editor.ts";
import { answeredRows, answerWidgets, optionWidgets } from "../option-widgets.ts";
import { answerState } from "../../src/speech/editor.ts";
import type { ListeningAnswer, ListeningPayload } from "../../src/speech/contract.ts";
import { cardLoader, createPlaybackStore, DIALOGUE_CLIPS, KEPT_CLIPS } from "../../src/speech/playback-state.ts";
import type { LoadedAudio } from "../../src/speech/player.ts";
import { mountAnswered, mountQuestion, type AnsweredContext } from "../../src/speech/views.ts";
import { mountSummary } from "../../src/repository/cards/summary-view.ts";
import { flush } from "../repository/words-dom.ts";
import { click, clip, counted, document, environment, Event, parts, seekAt } from "./audio-fakes.ts";
import type { DrillPayload } from "../../src/repository/questions/drill.ts";

const ui = { ...optionWidgets, ...answerWidgets, mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; }, mountBadge: () => ({ update() {}, dispose() {} }), mountConfidenceReadout: () => ({ update() {}, dispose() {} }) } as never;
const payload: ListeningPayload = { target: [], audio: { text: "¿Dónde está la estación?", language: "es" }, format: "choice", options: [{ label: "Where is the station?" }, { label: "Where is the beach?" }], correctAnswer: "Where is the station?" };
const mountProps = (questionId = "q1") => ({ input: { question: "Listen. What is the person asking?", payload }, chatId: "c", questionId, contractVersion: 1, variant: "teach", signal: new AbortController().signal }) as unknown as MountContext<ListeningPayload>;

test("open cards share the transport and only a slow load shows Preparing in the Regenerate slot", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: (value: LoadedAudio) => void;
  const load = counted(() => new Promise(resolve => { finish = resolve; }));
  const { env } = environment();
  const container = document.createElement("div");
  const dispose = mountQuestion(container, mountProps(), { ui, load: load.load, store: createPlaybackStore(), environment: env });
  const before = parts(container);
  assert.equal(load.calls(), 1, "the clip is asked for as the card appears");
  assert.equal(before.play.getAttribute("aria-label"), "Play");
  assert.equal(before.play.getAttribute("aria-disabled"), null, "Play stays usable while the clip preloads");
  assert.equal(container.querySelector(".lh-player__speed")!.getAttribute("role"), "group");
  assert.equal(container.querySelector(".lh-player__speed")!.getAttribute("aria-label"), "Speed");
  assert.deepEqual([before.normal.textContent, before.normal.getAttribute("aria-pressed"), before.slow.textContent, before.slow.getAttribute("aria-pressed"), before.slow.title],
    ["1×", "true", "Slower", "false", "0.75 times normal speed"]);
  assert.equal(before.wave.dataset.mode, "empty");
  assert.equal(before.bars, 44, "the empty waveform has the same number of bars as decoded audio");
  assert.equal(before.wave.hasAttribute("tabindex"), false, "the waveform is not a Tab stop");
  const status = container.querySelector(".lh-player__status")!;
  const time = container.querySelector(".lh-player__time")!;
  assert.equal(before.play.parentElement, before.wave.parentElement, "Play sits beside the waveform");
  assert.equal(container.firstElementChild?.className, "lh-listening-prompt");
  assert.ok(container.firstElementChild?.nextElementSibling?.contains(before.play), "the open question precedes its player");
  assert.ok(!container.textContent!.includes(payload.audio.text), "the open question never renders the spoken text");
  assert.equal(status.parentElement?.className, "lh-player__row");
  assert.ok(time.parentElement === status.parentElement && time === status.parentElement?.firstElementChild, "the metadata row starts with the time");
  assert.deepEqual([...before.play.parentElement!.querySelectorAll<HTMLButtonElement>("button")].filter(button => !button.hidden).map(button => button.dataset.testid),
    ["listening-play", "listening-rate-normal", "listening-slow", "listening-regenerate"], "Tab still reaches the player buttons in order");
  assert.equal(before.hint, LOCKED_TEXT, "the reminder is separate from the inline status");
  assert.equal(before.status, "");
  t.mock.timers.tick(299);
  assert.equal(parts(container).status, "");
  t.mock.timers.tick(1);
  assert.equal(parts(container).status, "Preparing audio…");
  assert.equal(status.hasAttribute("data-replacing"), true);
  assert.equal(container.querySelector(".lh-listening-audio__label"), null, "no Listen label");
  assert.equal(container.querySelector("[data-testid=listening-pause]"), null, "Play itself pauses");
  assert.equal(container.querySelector("[data-testid=listening-stop]"), null);
  finish(clip());
  await flush();
  const ready = parts(container);
  assert.equal(ready.wave.dataset.mode, "bars");
  assert.equal(ready.bars, 44);
  assert.equal(ready.status, "");
  assert.equal(ready.hint, LOCKED_TEXT);
  assert.equal(status.hasAttribute("data-replacing"), false);
  assert.equal(ready.time, "0:00 / 0:02");
  assert.equal(ready.regenerateShown, true, "Regenerate does not wait for a full listen");
  assert.equal(ready.wave, before.wave, "only the bars change; the transport slot stays mounted");
  dispose();
});

test("the waveform's bars come from the decoded clip and fill as currentTime moves; the time follows", async () => {
  const { env, medias, tick, watching, end } = environment();
  const store = createPlaybackStore();
  const container = document.createElement("div");
  mountQuestion(container, mountProps(), { ui, load: counted().load, store, environment: env });
  await flush();
  const heights = [...container.querySelectorAll(".lh-player__wave i")].map(bar => (bar as HTMLElement).style.height);
  assert.equal(heights[0], "100%", "loud start");
  assert.equal(heights.at(-1), "10%", "quiet end, still drawn");
  const reservedRegenerate = container.querySelector(".lh-listening-regenerate");
  const reservedStatus = container.querySelector(".lh-player__status") as HTMLElement;
  assert.ok(reservedRegenerate && !reservedRegenerate.hasAttribute("hidden"));
  click(parts(container).play);
  await flush();
  assert.equal(parts(container).play.getAttribute("aria-label"), "Pause");
  assert.ok(watching(), "the fill is followed while it plays");
  medias[0]!.currentTime = 1;
  tick();
  assert.equal(parts(container).lit, 22, "half the bars at half the clip");
  assert.equal(parts(container).time, "0:01 / 0:02");
  click(parts(container).play);
  assert.equal(parts(container).play.getAttribute("aria-label"), "Resume");
  assert.equal(watching(), false);
  click(parts(container).play);
  await flush();
  medias[0]!.currentTime = 2;
  end();
  assert.equal(parts(container).lit, 44);
  assert.equal(store.get("q1").completed, true);
  assert.equal(parts(container).status, "");
  assert.equal(parts(container).regenerateShown, true, "Regenerate is still available after listening");
  assert.equal(parts(container).hint, "", "the reserved gate reminder no longer shows");
  const regenerate = container.querySelector(".lh-listening-regenerate")!;
  assert.equal(regenerate.textContent, "Regenerate audio");
  assert.equal(regenerate, reservedRegenerate, "the button's slot is already present before Play");
  assert.ok(regenerate.parentElement === reservedStatus, "the action and status occupy the same inline slot");
  assert.equal(container.querySelector(".lh-player__status"), reservedStatus);
});

test("the waveform grows and shrinks with its container, including before decode and while following playback", async () => {
  const { env, medias } = environment();
  let resize!: (width: number) => void;
  let disconnected = false;
  let decodes = 0;
  const container = document.createElement("div");
  const dispose = mountAudioControl(container, { mode: "replay", load: async () => clip(), slot: createPlaybackStore(),
    signal: new AbortController().signal, environment: { ...env,
      decode: blob => { decodes++; return env.decode(blob); },
      observeWidth: (_wave, resized) => { resize = resized; return () => { disconnected = true; }; },
    } });
  assert.equal(typeof resize, "function", "the waveform observes its available width");
  resize(80);
  assert.equal(parts(container).bars, 20);
  click(parts(container).play);
  await flush();
  assert.equal(parts(container).bars, 20, "empty and decoded bars use the same width");
  medias[0]!.currentTime = 1;
  resize(400);
  assert.equal(parts(container).bars, 100);
  assert.equal(parts(container).lit, 50, "resizing preserves playback progress");
  resize(48);
  assert.equal(parts(container).bars, 12);
  assert.equal(decodes, 1, "resizing uses the peaks, not the audio decoder");
  dispose();
  assert.equal(disconnected, true);
});

test("waveform clicks stay inside the heard prefix until a whole listen, then can seek anywhere", async () => {
  const { env, medias, end } = environment();
  const store = createPlaybackStore();
  const container = document.createElement("div");
  const dispose = mountQuestion(container, mountProps(), { ui, load: counted().load, store, environment: env });
  await flush();
  const { wave, play } = parts(container);
  seekAt(wave, 0.9);
  click(play);
  await flush();
  const audio = medias[0]!;
  assert.equal(audio.currentTime, 0, "clicking ahead before Play cannot skip the beginning");
  audio.currentTime = 0.75;
  seekAt(wave, 0.95);
  assert.equal(audio.currentTime, 0.75, "an unheard part is not reachable");
  click(play);
  seekAt(wave, 0.125);
  assert.equal(audio.currentTime, 0.25, "rewind while paused");
  seekAt(wave, 0.3);
  assert.equal(audio.currentTime, 0.6, "jump forward within what was heard");
  assert.equal(answerState("choice", { choice: "a", confidence: 50 }, store.get("q1")).status, "unready");
  click(play);
  await flush();
  assert.equal(audio.currentTime, 0.6, "Resume keeps the seek");
  audio.currentTime = audio.duration;
  end();
  assert.equal(answerState("choice", { choice: "a", confidence: 50 }, store.get("q1")).status, "ready");
  seekAt(wave, 0.95);
  click(play);
  await flush();
  assert.equal(audio.currentTime, 1.9);
  dispose();
});

test("a slot interruption discards a pending listen; ready cannot seek before another whole play", async () => {
  const { env, medias, end } = environment();
  const store = createPlaybackStore();
  const container = document.createElement("div");
  const dispose = mountQuestion(container, mountProps(), { ui, load: counted().load, store, environment: env });
  await flush();
  const { wave, play } = parts(container);
  click(play);
  await flush();
  const audio = medias[0]!;
  audio.currentTime = 1;
  const interruptedEnd = audio.onended!;
  store.claimPlayback(() => false);
  const readySeekable = wave.dataset.seekable;
  seekAt(wave, 0.5);
  interruptedEnd.call(audio as unknown as HTMLAudioElement, new Event("ended"));
  assert.equal(store.get("q1").completed, false);
  click(play);
  await flush();
  assert.equal(audio.currentTime, 0, "a real stop forces the next Play to start at zero");
  assert.equal(readySeekable, undefined, "the ready waveform doesn't advertise seeking");
  assert.equal(store.get("q1").completed, false);
  audio.currentTime = audio.duration;
  end();
  assert.equal(store.get("q1").completed, true);
  seekAt(wave, 0.5);
  store.stopPlayback(); // A second stop can clear a cursor even when already ready.
  click(play);
  await flush();
  assert.equal(audio.currentTime, 0, "Stop forgets any earlier cursor, even when seeking is unrestricted");
  dispose();
});

test("a restarted Play can't jump to what only the interrupted one reached", async () => {
  const { env, medias, end } = environment();
  const store = createPlaybackStore();
  const container = document.createElement("div");
  const dispose = mountQuestion(container, mountProps(), { ui, load: counted().load, store, environment: env });
  await flush();
  const { wave, play } = parts(container);
  click(play);
  await flush();
  const audio = medias[0]!;
  audio.currentTime = 1;
  store.claimPlayback(() => false);
  click(play);
  await flush();
  assert.equal(audio.currentTime, 0);
  seekAt(wave, 0.5);
  assert.equal(audio.currentTime, 0, "nothing of this play has been heard yet");
  audio.currentTime = 0.5;
  seekAt(wave, 0.9);
  assert.equal(audio.currentTime, 0.5, "only this play's own prefix can be sought");
  click(play); // Pause, go back, and resume: still the same play.
  seekAt(wave, 0.1);
  assert.equal(audio.currentTime, 0.2);
  click(play);
  await flush();
  seekAt(wave, 0.9);
  assert.equal(audio.currentTime, 0.5, "resuming keeps the prefix heard before the pause");
  assert.equal(store.get("q1").completed, false);
  audio.currentTime = audio.duration;
  end();
  assert.equal(store.get("q1").completed, true);
  dispose();
});

function offscreenReplay() {
  const { env, medias } = environment();
  const container = document.createElement("div");
  const signal = new AbortController();
  const load = counted();
  let lookups = 0;
  let disconnects = 0;
  let near!: () => void;
  const dispose = mountAudioControl(container, {
    load: load.load, loadCached: async () => { lookups++; return clip(); }, environment: {
      ...env,
      observeNear: (target, reveal) => {
        assert.equal(target, container.firstElementChild, "observe the mounted player");
        near = reveal;
        return () => { disconnects++; };
      },
    },
    mode: "replay", slot: createPlaybackStore(), signal: signal.signal,
  });
  return { container, signal, load, medias, lookups: () => lookups, disconnects: () => disconnects, near, dispose };
}

test("an off-screen replay holds an empty waveform, then checks the cache exactly once when near", async () => {
  const replay = offscreenReplay();
  await flush();
  assert.equal(replay.lookups(), 0);
  assert.equal(replay.load.calls(), 0);
  assert.equal(parts(replay.container).wave.dataset.mode, "empty");
  replay.near();
  assert.equal(replay.disconnects(), 1, "don't observe the card again");
  await flush();
  replay.near(); // A second notification already queued before disconnection.
  assert.equal(replay.lookups(), 1);
  assert.equal(replay.load.calls(), 0);
  assert.equal(parts(replay.container).wave.dataset.mode, "bars");
  assert.equal(replay.medias.length, 0, "a visibility-triggered preview does not create media");
  replay.dispose();
  assert.equal(replay.disconnects(), 1);
});

test("Play before a replay nears the screen loads once and cancels its preview", async () => {
  const replay = offscreenReplay();
  click(parts(replay.container).play);
  assert.equal(replay.disconnects(), 1);
  replay.near();
  await flush();
  assert.equal(replay.load.calls(), 1);
  assert.equal(replay.lookups(), 0);
  assert.equal(replay.medias[0]!.plays, 1);
  replay.dispose();
});

test("disposal and abort disconnect an off-screen replay and ignore late visibility notifications", async () => {
  for (const abort of [true, false]) {
    const replay = offscreenReplay();
    if (abort) replay.signal.abort(); else replay.dispose();
    assert.equal(replay.disconnects(), 1);
    replay.near();
    await flush();
    assert.equal(replay.lookups(), 0);
    assert.equal(replay.load.calls(), 0);
    assert.equal(replay.container.firstElementChild, null);
  }
});

test("a replay cache miss is silent, including when Play is pressed during the lookup", async () => {
  for (const pressEarly of [false, true]) {
    const { env } = environment();
    const container = document.createElement("div");
    const load = counted();
    let missing!: () => void;
    const loadCached = () => new Promise<undefined>(resolve => { missing = () => resolve(undefined); });
    const dispose = mountAudioControl(container, { load: load.load, loadCached, mode: "replay", slot: createPlaybackStore(), signal: new AbortController().signal, environment: env });
    const { play, wave } = parts(container);
    assert.equal(parts(container).status, "", "a quiet lookup never announces preparing audio");
    assert.equal(wave.dataset.mode, "empty");
    assert.equal(load.calls(), 0);
    if (pressEarly) click(play);
    missing();
    await flush();
    if (!pressEarly) {
      assert.equal(load.calls(), 0, "a missed prefetch does not request speech");
      assert.equal(parts(container).status, "");
      assert.equal(wave.dataset.mode, "empty");
      click(play);
      await flush();
    }
    assert.equal(load.calls(), 1, "only the explicit Play authorizes the fallback load");
    assert.equal(parts(container).play.getAttribute("aria-label"), "Pause");
    assert.equal(wave.dataset.mode, "bars");
    dispose();
  }
});

test("Play during a saved hit starts immediately, and a late preview never replaces the played waveform", async () => {
  const urls: Blob[] = [];
  const { env, medias } = environment();
  const decoded: Blob[] = [];
  const playable = clip();
  const saved = clip();
  const load = counted(async () => playable);
  const container = document.createElement("div");
  let finish!: (value: LoadedAudio) => void;
  const dispose = mountAudioControl(container, {
    load: load.load, loadCached: () => new Promise(resolve => { finish = resolve; }), mode: "replay",
    signal: new AbortController().signal, slot: createPlaybackStore(), environment: {
      ...env, createURL: blob => { urls.push(blob); return "blob:active"; },
      decode: blob => { decoded.push(blob); return env.decode(blob); },
    },
  });
  click(parts(container).play);
  assert.equal(load.calls(), 1, "Play doesn't wait for the lookup");
  await flush();
  finish(saved);
  await flush();
  assert.deepEqual(urls, [playable.blob]);
  assert.deepEqual(decoded, [playable.blob]);
  assert.equal(medias[0]!.plays, 1);
  dispose();
});

test("where the browser can't decode the clip, a plain progress line stands in and playback still works", async () => {
  for (const decode of [async () => undefined, async () => { throw new Error("EncodingError"); }, () => { throw new Error("sync"); }] as PlayerEnvironment["decode"][]) {
    const { env, medias, tick } = environment(decode);
    const store = createPlaybackStore();
    const container = document.createElement("div");
    mountQuestion(container, mountProps(), { ui, load: counted().load, store, environment: env });
    await flush();
    assert.equal(parts(container).wave.dataset.mode, "line");
    click(parts(container).play);
    await flush();
    medias[0]!.currentTime = 0.5;
    tick();
    assert.equal((container.querySelector(".lh-player__fill") as HTMLElement).style.width, "25.00%");
    assert.equal(parts(container).time, "0:00 / 0:02", "the media's own length");
    assert.equal(store.get("q1").rates.length, 1);
  }
});

test("an open card asks for its clip once: a remount, even while the first request runs, plays the same clip", async () => {
  let finish!: (value: LoadedAudio) => void;
  const load = counted(() => new Promise(resolve => { finish = resolve; }));
  const store = createPlaybackStore();
  const { env } = environment();
  const first = document.createElement("div");
  const disposeFirst = mountQuestion(first, mountProps(), { ui, load: load.load, store, environment: env });
  disposeFirst();
  const second = document.createElement("div");
  const disposeSecond = mountQuestion(second, mountProps(), { ui, load: load.load, store, environment: env });
  finish(clip());
  await flush();
  assert.equal(parts(second).wave.dataset.mode, "bars");
  disposeSecond();
  const third = document.createElement("div");
  mountQuestion(third, mountProps(), { ui, load: load.load, store, environment: env });
  await flush();
  click(parts(third).play);
  await flush();
  assert.equal(load.calls(), 1, "one request for every mount of the same open card");
  assert.equal(parts(third).play.getAttribute("aria-label"), "Pause");
});

test("row 33: a failed preload is quiet and isn't a learner's try; two failed tries of the learner offer Continue another way", async () => {
  const load = counted(async () => { throw new Error("Speech is unavailable. Try again."); });
  const store = createPlaybackStore();
  const { env } = environment();
  const container = document.createElement("div");
  mountQuestion(container, mountProps(), { ui, load: load.load, store, environment: env });
  await flush();
  assert.equal(load.calls(), 1);
  assert.equal(parts(container).status, "", "no error after a failed preload");
  assert.equal(parts(container).hint, LOCKED_TEXT);
  assert.equal(parts(container).play.getAttribute("aria-label"), "Play");
  assert.equal(store.get("q1").failures, 0);
  click(parts(container).play);
  await flush();
  assert.equal(load.calls(), 2, "Play asks again");
  assert.equal(store.get("q1").failures, 1);
  assert.equal(parts(container).status, "Speech is unavailable. Try again.");
  assert.equal(parts(container).tone, "error");
  assert.equal(parts(container).play.getAttribute("aria-label"), "Retry");
  assert.equal(parts(container).continueShown, false);
  click(parts(container).play);
  await flush();
  assert.equal(store.get("q1").failures, 2);
  assert.equal(parts(container).continueShown, true);
  click(container.querySelector("[data-testid=listening-regenerate]"));
  await flush();
  assert.equal(load.calls(), 4, "Regenerate actually asked for a take");
  assert.equal(store.get("q1").failures, 2, "that failed take was not a Play attempt");
  assert.equal(parts(container).continueShown, true, "the already earned option remains available");
  click(container.querySelector("[data-testid=listening-continue]"));
  assert.equal(store.get("q1").audioUnavailable, true);
  assert.equal(parts(container).hint, UNAVAILABLE_TEXT);
  assert.equal(parts(container).status, "");
  assert.equal(parts(container).continueShown, false);
  assert.equal(parts(container).regenerateShown, false);
});

test("row 33: after two failed Plays and a failed regenerate, a successful Play removes Continue another way", async t => {
  const store = createPlaybackStore();
  const { env, end } = environment();
  const container = document.createElement("div");
  let available = false;
  t.after(mountQuestion(container, mountProps(), {
    ui, store, environment: env,
    load: async () => { if (!available) throw new Error("Unavailable."); return clip(); },
  }));
  await flush();
  for (let attempt = 0; attempt < 2; attempt++) { click(parts(container).play); await flush(); }
  click(container.querySelector("[data-testid=listening-regenerate]"));
  await flush();
  assert.equal(parts(container).continueShown, true);
  available = true;
  click(parts(container).play);
  await flush();
  assert.equal(parts(container).play.getAttribute("aria-label"), "Pause");
  assert.equal(parts(container).continueShown, false);
  end();
  assert.equal(store.get("q1").completed, true);
  assert.equal(parts(container).continueShown, false, "a finished listen can't be given up by mistake");
});

test("Slower while it plays slows the same clip at once, and both speeds are saved; the next question starts at 1×", async () => {
  const load = counted();
  const store = createPlaybackStore();
  const { env, medias, end } = environment();
  const container = document.createElement("div");
  mountQuestion(container, mountProps(), { ui, load: load.load, store, environment: env });
  await flush();
  click(parts(container).play);
  await flush();
  click(parts(container).slow);
  assert.equal(medias[0]!.playbackRate, 0.75, "at once, on the same clip");
  assert.equal(medias[0]!.preservesPitch, true);
  assert.equal(load.calls(), 1, "no new request for a speed");
  assert.equal(parts(container).slow.getAttribute("aria-pressed"), "true");
  assert.deepEqual(store.get("q1").rates, [1, 0.75]);
  assert.deepEqual(answerState("choice", { choice: "a", confidence: 50 }, store.get("q1")), { status: "unready", value: { status: "answered", choice: "a", confidence: 50, playbackRates: [1, 0.75] } }, "Submit still waits");
  end();
  assert.deepEqual(answerState("choice", { choice: "a", confidence: 50 }, store.get("q1")), { status: "ready", value: { status: "answered", choice: "a", confidence: 50, playbackRates: [1, 0.75] } });
  click(parts(container).play);
  await flush();
  assert.equal(medias[0]!.playbackRate, 0.75, "the next Play keeps the switch");

  const next = document.createElement("div");
  mountQuestion(next, mountProps("q2"), { ui, load: counted().load, store, environment: env });
  await flush();
  assert.equal(parts(next).normal.getAttribute("aria-pressed"), "true", "every question starts at 1×");
  click(parts(next).slow);
  click(parts(next).play);
  await flush();
  assert.deepEqual(store.get("q2").rates, [0.75], "chosen before Play: only the slow speed was used");
});

test("the player's status: the gate, Preparing audio, errors, the unavailable note, a new take, and when the quiet links show", () => {
  const base = { take: { phase: "none" } as const, mode: "pending" as const, completed: false, unavailable: false, continueAvailable: false, loadedOnce: false };
  const idle = playerStatus({ ...base, state: { phase: "idle" } });
  assert.deepEqual([idle.hint, idle.text, idle.offerRegenerate], [LOCKED_TEXT, "", true]);
  const loading = playerStatus({ ...base, state: { phase: "loading", preload: true }, preparing: true });
  assert.deepEqual([loading.text, loading.replaceRegenerate, loading.blockRegenerate], ["Preparing audio…", true, true]);
  const failed = playerStatus({ ...base, state: { phase: "error", message: "No key." }, continueAvailable: true });
  assert.deepEqual([failed.text, failed.error, failed.offerContinue, failed.offerRegenerate], ["No key.", true, true, true]);
  const unavailable = playerStatus({ ...base, state: { phase: "error", message: "No key." }, unavailable: true });
  assert.deepEqual([unavailable.hint, unavailable.text, unavailable.offerRegenerate], [UNAVAILABLE_TEXT, "", false]);
  assert.equal(playerStatus({ ...base, state: { phase: "ready" }, completed: true }).hint, "");
  assert.equal(playerStatus({ ...base, state: { phase: "playing", rate: 1 }, lockedText: "Submit unlocks after you listen to the whole dialogue once." }).hint, "Submit unlocks after you listen to the whole dialogue once.");
  const take = playerStatus({ ...base, take: { phase: "ready" }, state: { phase: "ready" } });
  assert.equal(take.announceOnly, true);
  assert.equal(take.offerRegenerate, true);
  assert.equal(playerStatus({ ...base, take: { phase: "loading" }, state: { phase: "ready" } }).text, "Making a new take…");
  const replay = playerStatus({ ...base, mode: "replay", state: { phase: "idle" } });
  assert.deepEqual([replay.hint, replay.text, replay.offerRegenerate], ["", "", true]);
  assert.equal(playerStatus({ ...base, mode: "replay", compact: true, state: { phase: "idle" } }).offerRegenerate, false);
  assert.equal(clock(65.9), "1:05");
});

test("Regenerate audio locks Submit and bounds seeking again until the new take is heard all the way through", async () => {
  const store = createPlaybackStore();
  const { env, end, medias } = environment();
  const container = document.createElement("div");
  mountQuestion(container, mountProps(), { ui, load: counted().load, store, environment: env });
  await flush();
  click(parts(container).play);
  await flush();
  end();
  assert.equal(store.get("q1").completed, true);
  click(container.querySelector("[data-testid=listening-regenerate]"));
  await flush();
  assert.equal(store.get("q1").completed, false);
  assert.equal(parts(container).status, "New take ready. Listen all the way through once before submitting.");
  seekAt(parts(container).wave, 1);
  click(parts(container).play);
  await flush();
  assert.equal(medias.at(-1)!.currentTime, 0, "regenerating does not carry the old take's heard prefix");
});

test("a slow normal load of a known saved clip never shows Preparing; the Play button still waits", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { env } = environment();
  const container = document.createElement("div");
  let finish!: (value: LoadedAudio) => void;
  const dispose = mountAudioControl(container, {
    load: () => new Promise(resolve => { finish = resolve; }), loadCached: async () => clip(), environment: env,
    mode: "replay", slot: createPlaybackStore(), signal: new AbortController().signal,
  });
  t.after(dispose);
  await flush();
  assert.equal(parts(container).wave.dataset.mode, "bars");
  assert.equal(container.querySelector(".lh-player__hint"), null);
  click(parts(container).play);
  assert.equal(parts(container).play.getAttribute("aria-disabled"), "true");
  assert.equal(parts(container).status, "");
  t.mock.timers.tick(1000);
  assert.equal(parts(container).play.getAttribute("aria-busy"), "true");
  assert.equal(parts(container).status, "");
  assert.equal(container.querySelector(".lh-player__status")!.hasAttribute("data-replacing"), false);
  finish(clip());
  await flush();
  assert.equal(parts(container).play.getAttribute("aria-label"), "Pause");
});

test("without a visibility observer, an answered card immediately draws the saved waveform without creating media or an object URL", async () => {
  const load = counted();
  const { env, medias } = environment();
  const urls: Blob[] = [];
  const container = document.createElement("div");
  const footer = document.createElement("div");
  const looked: string[][] = [];
  const dispose = mountAnswered(container, { ...mountProps(), answer: { status: "answered", choice: "Where is the station?", playbackRates: [1] }, footerContainer: footer } as unknown as AnsweredContext<ListeningPayload, ListeningAnswer>,
    { ui, load: load.load, loadCached: async (...source) => { looked.push(source); return clip(); }, store: createPlaybackStore(),
      environment: { ...env, createURL: blob => { urls.push(blob); return "blob:test"; } } });
  await flush();
  assert.deepEqual(looked, [[payload.audio.text, payload.audio.language]]);
  assert.equal(load.calls(), 0);
  assert.ok(container.querySelector(".lh-player--small"));
  assert.equal(footer.querySelector(".lh-player"), null);
  assert.equal(parts(container).status, "");
  assert.equal(parts(container).wave.dataset.mode, "bars");
  assert.deepEqual([medias.length, urls.length], [0, 0]);
  assert.deepEqual(answeredRows(container).filter(row => row.getAttribute("data-selected") === "true").map(row => row.textContent), ["Where is the station?"]);
  assert.ok(!container.textContent!.includes("your answer"));
  dispose();
});

for (const same of [true, false]) {
  test(`first Play ${same ? "keeps a preview cursor for the same bytes" : "drops a preview cursor for a different voice's clip"}`, { timeout: 2000 }, async () => {
    const { env, medias } = environment();
    const container = document.createElement("div");
    // Distinct Blobs, with deliberately equal size, MIME type and decoded duration even when the voice changes.
    let voice = "old";
    const selected = () => ({ blob: new Blob([voice], { type: "audio/mpeg" }) });
    const load = counted(async () => selected());
    let requestedURL!: (blob: Blob) => void;
    const url = new Promise<Blob>(resolve => { requestedURL = resolve; });
    const dispose = mountAudioControl(container, {
      load: load.load, loadCached: async () => selected(), mode: "replay", slot: createPlaybackStore(), signal: new AbortController().signal,
      environment: { ...env, createURL: blob => { requestedURL(blob); return "blob:active"; } },
    });
    await flush();
    assert.equal(parts(container).wave.dataset.seekable, "true");
    seekAt(parts(container).wave, 0.75);
    assert.equal(parts(container).lit, 33, "the click shows a cursor before the first Play");
    if (!same) voice = "new";
    click(parts(container).play);
    assert.equal(load.calls(), 1, "Play asks using the current voice selection, not the saved preview");
    assert.equal(await (await url).text(), voice);
    await flush();
    assert.equal(medias[0]!.plays, 1);
    assert.equal(medias[0]!.currentTime, same ? 1.5 : 0);
    dispose();
  });
}

test("if the clip digest fails, the first Play still runs from the beginning", async t => {
  const { env, medias } = environment();
  const container = document.createElement("div");
  let calls = 0;
  t.mock.method(crypto.subtle, "digest", async () => {
    if (++calls === 2) throw new Error("cannot read this clip");
    return new ArrayBuffer(32);
  });
  const load = counted();
  const dispose = mountAudioControl(container, { load: load.load, loadCached: async () => clip(), mode: "replay", slot: createPlaybackStore(),
    signal: new AbortController().signal, environment: env });
  await flush();
  seekAt(parts(container).wave, 0.75);
  click(parts(container).play);
  await flush();
  assert.equal(load.calls(), 1);
  assert.equal(calls, 2);
  assert.equal(medias[0]!.plays, 1);
  assert.equal(medias[0]!.currentTime, 0);
  dispose();
});

for (const cancel of ["stop", "dispose", "supersede"] as const) {
  test(`${cancel} during digest comparison prevents the stale first Play`, { timeout: 2000 }, async t => {
    const { env, medias } = environment();
    const container = document.createElement("div");
    const slot = createPlaybackStore();
    let inComparison!: () => void;
    const comparing = new Promise<void>(resolve => { inComparison = resolve; });
    let finish!: (digest: ArrayBuffer) => void;
    let calls = 0;
    t.mock.method(crypto.subtle, "digest", () => {
      if (++calls === 1) return Promise.resolve(new ArrayBuffer(32));
      return new Promise<ArrayBuffer>(resolve => { finish = resolve; inComparison(); });
    });
    const load = counted();
    const dispose = mountAudioControl(container, { load: load.load, loadCached: async () => clip(), mode: "replay", slot,
      signal: new AbortController().signal, environment: env });
    t.after(dispose);
    await flush();
    seekAt(parts(container).wave, 0.75);
    click(parts(container).play);
    assert.equal(load.calls(), 1);
    await comparing;
    if (cancel === "dispose") dispose();
    else if (cancel === "stop") assert.equal(slot.stopPlayback(), true);
    else slot.claimPlayback(() => false);
    finish(new ArrayBuffer(32));
    await flush();
    assert.equal(medias.length, 0, "stale digest must not start playback or allocate media");
  });
}

test("keep the preview's bars until the first Play's waveform finishes decoding", async t => {
  const saved = clip();
  const playable = clip();
  const { env } = environment();
  let finish!: (pcm: Awaited<ReturnType<PlayerEnvironment["decode"]>>) => void;
  const container = document.createElement("div");
  const dispose = mountAudioControl(container, {
    load: async () => playable, loadCached: async () => saved, mode: "replay", slot: createPlaybackStore(), signal: new AbortController().signal,
    environment: { ...env, decode: blob => blob === saved.blob ? env.decode(blob) : new Promise(resolve => { finish = resolve; }) },
  });
  t.after(dispose);
  await flush();
  const { wave, play } = parts(container);
  const firstBar = wave.firstElementChild as HTMLElement;
  click(play);
  await flush();
  assert.equal(typeof finish, "function", "the played clip starts its own decode");
  assert.ok(wave.firstElementChild === firstBar, "the preview is still drawn while decoding");
  finish({ sampleRate: 4, channels: [Float32Array.from([0.25, 0.25, 1, 1])] });
  await flush();
  assert.equal(wave.dataset.mode, "bars");
  assert.equal((wave.firstElementChild as HTMLElement).style.height, "25%", "the new bars replaced the preview");
});

test("the hear drill gets the new player, preloaded on the open drill and small on the submitted one", async () => {
  const load = counted();
  const { env } = environment();
  const store = createPlaybackStore();
  const hear: DrillPayload = { form: "hear_pick", target: [{ id: 1 }], audio: { text: "碗", language: "zh" }, options: [{ label: "bowl" }, { label: "cup" }], correctAnswer: "bowl" };
  const deps = { ui, load: load.load, loadDialogue: async () => { throw new Error("no dialogue"); }, store, environment: env } as never;
  const container = document.createElement("div");
  mountDrillEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true, submission: { status: "empty" },
    input: { statement: "?", payload: { ...hear, modelSolution: "碗" } }, onChange() {} } as never, deps);
  await flush();
  assert.equal(load.calls(), 1);
  assert.ok(container.querySelector(".lh-player:not(.lh-player--small)"));
  assert.equal(parts(container).hint, LOCKED_TEXT);
  assert.equal(container.querySelector(".lh-listening-editor__hint"), null, "the status line holds the gate");
  const submitted = document.createElement("div"), footer = document.createElement("div");
  const props = { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, footerContainer: footer,
    input: { statement: "?", payload: { ...hear, modelSolution: "碗" } } };
  mountDrillSubmitted(submitted, { ...props, submission: { status: "answered", choice: "bowl", playbackRates: [1] } } as never, deps);
  await flush();
  assert.equal(load.calls(), 1, "the submitted card loads on Play");
  const replay = submitted.querySelector(".lh-player--small")!;
  assert.ok(replay?.nextElementSibling?.contains(answeredRows(submitted)[0]!));
  assert.equal(footer.childElementCount, 0);
  assert.ok(!submitted.textContent!.includes("碗"), "the drill never shows a transcript");
  const unavailable = document.createElement("div");
  mountDrillSubmitted(unavailable, { ...props, submission: { status: "audio_unavailable" } } as never, deps);
  assert.ok(unavailable.querySelector(".lh-player--small")?.nextElementSibling?.classList.contains("lh-listening-note"));
  assert.equal(footer.childElementCount, 0);
});

test("the lesson summary's rows get the dialogue rows' small Play and Slower inline: no waveform, no time, no preload", async () => {
  const { env, medias } = environment();
  const load = counted();
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = mountSummary(container, { state: "output-available", input: { words: [{ form: "estación", meaning: "station" }], patterns: [{ pattern: "¿Dónde está + X?", example: "¿Dónde está la playa?", meaning: "Where is the beach?" }], outcomes: [] }, output: { language: "es" }, signal: new AbortController().signal } as never,
    { load: load.load, store: createPlaybackStore(), speaks: async () => true, environment: env });
  await flush();
  const word = container.querySelector(".lh-summary__word")!;
  const example = container.querySelector(".lh-summary__example")!;
  for (const row of [word, example]) {
    assert.deepEqual([...row.querySelectorAll(".lh-summary__play button")].filter(node => !(node.closest("[hidden]"))).map(node => [node.className, node.textContent]),
      [["lh-listening-button", "Play"], ["lh-listening-button", "Slower"]], "the same buttons as a dialogue's line rows");
    assert.equal(row.querySelector("[data-testid=listening-line-slow]")!.getAttribute("title"), "0.75 times normal speed");
    assert.equal(row.querySelector(".lh-player__wave, .lh-player__time, .lh-player__play, .lh-player__speed"), null);
  }
  assert.equal(example.lastElementChild!.className, "lh-summary__play", "the example's buttons follow its text, on its line");
  assert.equal(load.calls(), 0, "nothing loads before Play");
  click(word.querySelector("[data-testid=listening-line-slow]"));
  await flush();
  assert.equal(load.calls(), 1);
  assert.equal(medias.at(-1)!.playbackRate, 0.75);
  assert.equal(medias.at(-1)!.plays, 1);
  click(word.querySelector("[data-testid=listening-line-play]"));
  await flush();
  assert.equal(load.calls(), 1, "the loaded clip plays again from the start");
  assert.equal(medias.at(-1)!.playbackRate, 1);
  assert.equal(medias.at(-1)!.plays, 2);
  dispose();
  container.remove();
});

test("the dialogue keeps its per-line Play and Slower rows; a line plays at its own speed and counts as a line replay", async () => {
  const dialogue = { target: [], language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "Hola" }, { speaker: "B", text: "Adiós" }],
    questions: [{ format: "recall", prompt: "Two?", correctAnswer: "z" }] } as DialoguePayload;
  const store = createPlaybackStore();
  const { env, medias, end } = environment();
  let calls = 0;
  const loadDialogue = async () => { calls++; return { ...clip(), segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }] }; };
  const container = document.createElement("div");
  const controller = new AbortController();
  mountDialogueQuestion(container, { ...mountProps("d1"), signal: controller.signal, input: { question: "Listen.", payload: dialogue } } as never,
    { ui, load: loadDialogue, store, display: { showQuestions: () => "start", showSpeaker: () => true, subscribe: () => () => {} }, environment: env });
  await flush();
  assert.equal(calls, 1, "the open dialogue preloads too");
  assert.equal(parts(container).hint, "Submit unlocks after you listen to the whole dialogue once.");
  click(parts(container).play);
  await flush();
  end();
  const lines = container.querySelector("[data-testid=listening-lines]") as HTMLElement;
  assert.equal(lines.hidden, false);
  assert.deepEqual([...lines.querySelectorAll("button")].map(node => node.textContent), ["Play", "Slower", "Play", "Slower"]);
  assert.deepEqual([...lines.querySelectorAll("[data-testid=listening-line-slow]")].map(node => [node.getAttribute("title"), node.getAttribute("aria-label")]),
    [["0.75 times normal speed", "Play Line 1 · A at 0.75 times normal speed"], ["0.75 times normal speed", "Play Line 2 · B at 0.75 times normal speed"]]);
  click(lines.querySelectorAll("[data-testid=listening-line-slow]")[1]!);
  await flush();
  assert.equal(medias[0]!.playbackRate, 0.75);
  assert.equal(medias[0]!.currentTime, 1);
  click(parts(container).normal);
  assert.equal(medias[0]!.playbackRate, 0.75, "a line keeps the speed it was started at");
  assert.deepEqual(store.get("d1").lineReplays, [{ line: 2, count: 1, rates: [0.75] }]);
  assert.deepEqual(store.get("d1").rates, [1]);
  assert.equal(calls, 1);
  controller.abort();
});

test("the player's buttons keep Space from the host and leave Enter to it; Play is kept focusable while it waits", async () => {
  let finish!: (value: LoadedAudio) => void;
  const { env } = environment();
  const container = document.createElement("div");
  mountAudioControl(container, { load: () => new Promise(resolve => { finish = resolve; }), signal: new AbortController().signal, slot: createPlaybackStore(), mode: "replay", environment: env });
  click(parts(container).play);
  assert.equal(parts(container).play.getAttribute("aria-disabled"), "true");
  assert.equal(parts(container).play.disabled, false);
  assert.ok(parts(container).play.classList.contains("lh-player__play--loading"));
  let reached = false;
  container.addEventListener("keydown", () => { reached = true; });
  const KeyboardEvent = document.defaultView!.KeyboardEvent ?? Event;
  const press = (key: string) => parts(container).slow.dispatchEvent(Object.assign(new KeyboardEvent("keydown", { bubbles: true }), { key }));
  press(" ");
  assert.equal(reached, false);
  press("Enter");
  assert.equal(reached, true);
  finish(clip());
  await flush();
});

test("a new \"Pause between lines\" applies the next time an open dialogue's audio loads, even for a dialogue already heard", async () => {
  const { createDisplaySettings } = await import("../../src/speech/main.ts");
  const dialogue = { target: [], language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }], lines: [{ speaker: "A", text: "Hola" }, { speaker: "B", text: "Adiós" }],
    questions: [{ format: "recall", prompt: "Two?", correctAnswer: "z" }] } as DialoguePayload;
  const store = createPlaybackStore();
  let notify!: (event: { topic: string; data: unknown }) => void;
  const ctx = { call: async () => ({ dialogue: { showQuestions: "start", pauseSeconds: 0.4 } }), onNotification: (listener: typeof notify) => { notify = listener; return () => {}; } };
  const display = createDisplaySettings(ctx as never, () => store.forgetClips(DIALOGUE_CLIPS));
  let loads = 0;
  // Like main.ts: the spacing is read from the saved setting each time the dialogue loads.
  const loadDialogue = async () => { loads++; return { blob: new Blob([`pause ${await display.pauseSeconds()}`], { type: "audio/wav" }), segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }] }; };
  const mount = () => {
    const urls: Blob[] = [];
    const { env } = environment();
    const container = document.createElement("div");
    const controller = new AbortController();
    mountDialogueQuestion(container, { ...mountProps("d1"), signal: controller.signal, input: { question: "Listen.", payload: dialogue } } as never,
      { ui, load: loadDialogue, store, display, environment: { ...env, createURL: (blob: Blob) => { urls.push(blob); return "blob:x"; } } } as never);
    return { container, urls, dispose: () => controller.abort() };
  };
  const first = mount();
  await flush();
  first.dispose();
  const again = mount();
  await flush();
  again.dispose();
  assert.equal(loads, 1, "a remount with the same pause plays the kept clip");
  notify({ topic: "status-changed", data: { dialogue: { showQuestions: "start", pauseSeconds: 0.4 } } });
  assert.equal(loads, 1);
  notify({ topic: "status-changed", data: { dialogue: { showQuestions: "start", pauseSeconds: 1.2 } } }); // the learner moves "Pause between lines"
  const second = mount();
  await flush();
  click(parts(second.container).play);
  await flush();
  assert.equal(await second.urls.at(-1)!.text(), "pause 1.2", "the reopened card plays the dialogue with the new pause");
  second.dispose();
  display.dispose();
});

test("display settings published during the first read win over it, whether it succeeds or fails", async () => {
  const { createDisplaySettings } = await import("../../src/speech/main.ts");
  for (const fails of [false, true]) {
    let notify!: (event: { topic: string; data: unknown }) => void;
    let resolve!: (value: unknown) => void, reject!: (error: Error) => void;
    const read = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
    const display = createDisplaySettings({ call: () => read, onNotification: (listener: typeof notify) => { notify = listener; return () => {}; } } as never);
    const seen: unknown[] = [];
    display.subscribe(() => seen.push([display.showSpeaker(), display.showQuestions()]));
    let pause: number | undefined;
    void display.pauseSeconds().then(value => { pause = value; });
    notify({ topic: "status-changed", data: { dialogue: { showQuestions: "after_playback", pauseSeconds: 1.2, showSpeaker: false } } });
    await flush();
    assert.equal(pause, undefined, "loads still wait for the first read");
    if (fails) reject(new Error("offline")); else resolve({ dialogue: { showQuestions: "start", pauseSeconds: 0.4, showSpeaker: true } });
    await flush();
    assert.equal(pause, 1.2);
    assert.deepEqual(seen, [[false, "after_playback"]], "the older read changes nothing, not even for a moment");
    notify({ topic: "status-changed", data: { dialogue: { showQuestions: "start", pauseSeconds: 1.2, showSpeaker: true } } });
    assert.deepEqual(seen.at(-1), [true, "start"], "later changes still apply");
    display.dispose();
  }
});

test("an answered dialogue keeps the newer \"Show who's speaking\" when an older first read arrives after it", async () => {
  const { createDisplaySettings } = await import("../../src/speech/main.ts");
  const dialogue: DialoguePayload = { target: [], language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }],
    lines: [{ speaker: "A", text: "Hola" }, { speaker: "B", text: "Adiós" }], questions: [{ format: "recall", prompt: "Two?", correctAnswer: "z" }] };
  let notify!: (event: { topic: string; data: unknown }) => void;
  let resolve!: (value: unknown) => void;
  const read = new Promise<unknown>(yes => { resolve = yes; });
  const display = createDisplaySettings({ call: () => read, onNotification: (listener: typeof notify) => { notify = listener; return () => {}; } } as never);
  const container = document.createElement("div");
  const load = async () => ({ blob: new Blob(["x"], { type: "audio/wav" }), segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }] });
  const dispose = mountDialogueAnswered(container, {
    ...mountProps("d1"), input: { question: "Listen.", payload: dialogue },
    answer: { status: "answered", answers: [{ text: "z" }], playback: { playbackRates: [1], lineReplays: [] } },
  }, { ui, load, store: createPlaybackStore(), display, environment: environment().env });
  const marked = () => container.querySelector(".lh-listening-dialogue-speakers")?.getAttribute("data-marked");
  notify({ topic: "status-changed", data: { dialogue: { showSpeaker: false } } });
  assert.equal(marked(), "false");
  resolve({ dialogue: { showQuestions: "start", pauseSeconds: 0.4, showSpeaker: true } });
  await flush();
  assert.equal(marked(), "false");
  assert.equal(display.showQuestions(), "start", "what was not published still comes from the read");
  notify({ topic: "status-changed", data: { dialogue: { showSpeaker: true } } });
  assert.equal(marked(), "true");
  dispose();
  display.dispose();
});

test("first Play of an answered dialogue applies the current pause, and line replay uses the played clip's ranges", async () => {
  const { createDisplaySettings } = await import("../../src/speech/main.ts");
  const dialogue: DialoguePayload = { target: [], language: "es", speakers: [{ role: "A", voiceId: "v1" }, { role: "B", voiceId: "v2" }],
    lines: [{ speaker: "A", text: "Hola" }, { speaker: "B", text: "Adiós" }], questions: [{ format: "recall", prompt: "Two?", correctAnswer: "z" }] };
  let notify!: (event: { topic: string; data: unknown }) => void;
  const display = createDisplaySettings({ call: async () => ({ dialogue: { pauseSeconds: 0.4, showSpeaker: true } }),
    onNotification: (listener: typeof notify) => { notify = listener; return () => {}; } } as never);
  const spaced = async () => {
    const pause = await display.pauseSeconds();
    return { blob: new Blob([`pause ${pause}`], { type: "audio/wav" }), segments: [{ start: 0, end: 0.5 }, { start: 0.5 + pause, end: 2 }] };
  };
  const { env, medias } = environment();
  const urls: Blob[] = [];
  const container = document.createElement("div");
  const dispose = mountDialogueAnswered(container, {
    ...mountProps("d1"), input: { question: "Listen.", payload: dialogue },
    answer: { status: "answered", answers: [{ text: "z" }], playback: { playbackRates: [1], lineReplays: [] } },
  }, { ui, load: spaced, loadCached: spaced, store: createPlaybackStore(), display, environment: { ...env, createURL: blob => { urls.push(blob); return "blob:test"; } } });
  await flush();
  assert.equal(parts(container).wave.dataset.mode, "bars");
  assert.equal(container.querySelector(".lh-listening-dialogue-speakers")?.getAttribute("data-marked"), "true");
  notify({ topic: "status-changed", data: { dialogue: { pauseSeconds: 1.2, showSpeaker: true } } });
  click(parts(container).play);
  await flush();
  assert.equal(await urls.at(-1)?.text(), "pause 1.2");
  click(container.querySelectorAll("[data-testid=listening-line-play]")[1]!);
  await flush();
  assert.equal(medias.at(-1)!.currentTime, 1.7, "line two starts after the current pause, not the preview's pause");
  assert.equal(container.querySelector(".lh-listening-speaker[aria-current=true]")?.textContent, "B");
  notify({ topic: "status-changed", data: { dialogue: { pauseSeconds: 1.2, showSpeaker: false } } });
  assert.equal(container.querySelector(".lh-listening-dialogue-speakers")?.getAttribute("data-marked"), "false");
  assert.equal(container.querySelector(".lh-listening-speaker[aria-current=true]"), null);
  dispose();
  display.dispose();
});

test("only dialogue clips are let go when the pause changes", async () => {
  const store = createPlaybackStore();
  let loads = 0;
  const load = async () => { loads++; return clip(); };
  await cardLoader(store, "single", load)();
  await cardLoader(store, "dialogue", load, "dialogue")();
  store.forgetClips("dialogue");
  await cardLoader(store, "single", load)();
  assert.equal(loads, 2, "the single clip is still kept");
  await cardLoader(store, "dialogue", load, "dialogue")();
  assert.equal(loads, 3, "the dialogue clip is asked for again");
});

test("reopening a card joins an outstanding take without preloading or buying another clip, and a failed take can be retried", async t => {
  const store = createPlaybackStore();
  const calls: string[] = [];
  let finish!: (value: LoadedAudio) => void, fail!: (error: Error) => void;
  const testClip = { blob: new Blob(["take 2"]) };
  const load = async (_text: string, _language: string, options?: { regenerate?: boolean }) => {
    calls.push(options?.regenerate ? "take" : "normal");
    if (!options?.regenerate) {
      if (calls.length === 1) throw new Error("Not saved yet.");
      return { blob: new Blob(["unexpected normal load"]) };
    }
    return new Promise<LoadedAudio>((resolve, reject) => { finish = resolve; fail = reject; });
  };
  const mount = () => {
    const { env, medias, end } = environment();
    const container = document.createElement("div");
    const urls: Blob[] = [];
    const close = mountQuestion(container, mountProps(), { ui, load, store, environment: { ...env, createURL: blob => { urls.push(blob); return "blob:x"; } } });
    t.after(close);
    return { container, close, medias, end, urls };
  };
  const first = mount();
  await flush();
  click(first.container.querySelector("[data-testid=listening-regenerate]"));
  first.close();
  const second = mount();
  await flush();
  click(parts(second.container).play);
  click(second.container.querySelector("[data-testid=listening-regenerate]"));
  assert.deepEqual(calls, ["normal", "take"]);
  assert.equal(parts(second.container).status, "Making a new take…");
  assert.equal(second.medias.length, 0);
  fail(new Error("New take failed."));
  await flush();
  assert.equal(parts(second.container).status, "New take failed.");
  click(second.container.querySelector("[data-testid=listening-regenerate]"));
  finish(testClip);
  await flush();
  assert.equal(store.get("q1").completed, false);
  click(parts(second.container).play);
  await flush();
  assert.equal(await second.urls.at(-1)?.text(), "take 2");
  assert.equal(store.get("q1").completed, false);
  assert.deepEqual(calls, ["normal", "take", "take"]);
  second.end();
  assert.equal(store.get("q1").completed, true);
});

test("a new take that arrives after its card closed must still be heard all the way through before Submit", async () => {
  const store = createPlaybackStore();
  let finishTake!: (clip: LoadedAudio) => void;
  const load = async (options?: { regenerate?: boolean }): Promise<LoadedAudio> => options?.regenerate
    ? new Promise(resolve => { finishTake = resolve; })
    : { blob: new Blob(["take 1"]) };
  const mount = () => {
    const { env, end } = environment();
    const urls: Blob[] = [];
    const container = document.createElement("div");
    const dispose = mountQuestion(container, mountProps(), { ui, load: (_t: string, _l: string, o?: { regenerate?: boolean }) => load(o), store,
      environment: { ...env, createURL: (blob: Blob) => { urls.push(blob); return "blob:x"; } } } as never);
    return { container, dispose, end, urls };
  };
  const first = mount();
  await flush();
  click(parts(first.container).play);
  await flush();
  first.end();
  assert.equal(store.get("q1").completed, true);
  click(first.container.querySelector("[data-testid=listening-regenerate]"));
  first.dispose(); // the learner leaves the chat while the new take is being made
  finishTake({ blob: new Blob(["take 2"]) });
  await flush();
  const second = mount();
  await flush();
  click(parts(second.container).play);
  await flush();
  assert.equal(await second.urls.at(-1)!.text(), "take 2", "the reopened card plays the new take");
  assert.equal(store.get("q1").completed, false, "so Submit waits for one full playback of it");
  second.dispose();
});

test(`at most ${KEPT_CLIPS} open cards keep their clip: the least recently used goes, and is asked for again when it is needed`, async () => {
  const store = createPlaybackStore();
  const asked: string[] = [];
  const open = (id: string) => cardLoader(store, id, async () => { asked.push(id); return clip(); })();
  for (let index = 1; index <= KEPT_CLIPS; index++) await open(`q${index}`);
  await open("q1"); // shown again: now the most recently used
  await open("new");
  assert.deepEqual(asked, [...Array.from({ length: KEPT_CLIPS }, (_, index) => `q${index + 1}`), "new"]);
  await open("q1");
  assert.equal(asked.length, KEPT_CLIPS + 1, "q1 is still kept");
  await open("q2");
  assert.equal(asked.at(-1), "q2", "q2 was the least recently used, so it is asked for again");
});

test("an answered question's clip is let go, and a new take that arrives after the answer isn't kept", async () => {
  const store = createPlaybackStore();
  let loads = 0;
  let finishTake!: (clip: LoadedAudio) => void;
  const load = cardLoader(store, "q1", async options => options?.regenerate ? new Promise(resolve => { finishTake = resolve; }) : (loads++, clip()));
  await load();
  const take = load({ regenerate: true });
  const { env } = environment();
  mountAnswered(document.createElement("div"), { ...mountProps(), answer: { status: "answered", choice: "Where is the station?", playbackRates: [1] }, footerContainer: document.createElement("div") } as never,
    { ui, load: async () => clip(), store, environment: env });
  finishTake(clip());
  await take;
  await load();
  assert.equal(loads, 2, "nothing is kept for the answered question");
});

test("the time reads whole seconds as m:ss, never below zero, and past an hour in minutes", () => {
  assert.equal(clock(-3), "0:00");
  assert.equal(clock(0), "0:00");
  assert.equal(clock(59.4), "0:59");
  assert.equal(clock(3600), "60:00");
});

test("a new take is kept even if the card's clip was let go while it was made: the card plays it without asking again", async () => {
  const store = createPlaybackStore();
  const asked: string[] = [];
  const open = (id: string) => cardLoader(store, id, async () => { asked.push(id); return clip(); })();
  await open("q1");
  for (let n = 2; n <= KEPT_CLIPS + 1; n++) await open(`q${n}`);
  const take = clip();
  store.keepClip("q1", take);
  assert.equal(await open("q1"), take);
  assert.equal(asked.filter(id => id === "q1").length, 1);
});

test("a card shows the question's saved speed once it arrives and plays at it; a switch is saved", async () => {
  const saved: unknown[] = [];
  const store = createPlaybackStore({ load: async () => ({ speed: 0.75, rates: [0.75], lineReplays: [] }), save: async (...args) => { saved.push(args); } });
  const { env, medias } = environment();
  const container = document.createElement("div");
  mountQuestion(container, mountProps(), { ui, load: counted().load, store, environment: env });
  await flush();
  assert.equal(parts(container).slow.getAttribute("aria-pressed"), "true");
  click(parts(container).play);
  await flush();
  assert.equal(medias[0]!.playbackRate, 0.75);
  click(parts(container).normal);
  await flush();
  assert.deepEqual(saved.at(-1), ["q1", "c", { speed: 1, rates: [0.75, 1], lineReplays: [] }]);
});

test("a card reopened during a new take cannot play the old one, and the new one still has to be heard before submitting", async () => {
  const store = createPlaybackStore();
  let finishTake!: (clip: LoadedAudio) => void;
  const load = async (_text: string, _language: string, options?: { regenerate?: boolean }) => (options?.regenerate ? new Promise<LoadedAudio>(resolve => { finishTake = resolve; }) : clip());
  const open = async () => {
    const fake = environment(), container = document.createElement("div"), controller = new AbortController();
    mountQuestion(container, { ...mountProps(), signal: controller.signal }, { ui, load, store, environment: fake.env });
    await flush();
    return { ...fake, container, close: () => controller.abort() };
  };
  const play = async (card: Awaited<ReturnType<typeof open>>) => { click(parts(card.container).play); await flush(); };
  // Regenerate, then the card is closed and shown again while the new take is made.
  const first = await open();
  await play(first);
  first.end();
  assert.equal(store.get("q1").completed, true);
  click(first.container.querySelector("[data-testid=listening-regenerate]"));
  await flush();
  first.close();
  const again = await open();
  await play(again);
  assert.equal(again.medias.length, 0, "Play cannot start the old take while this one is made");
  finishTake(clip());
  await flush();
  assert.equal(store.get("q1").completed, false, "the new take needs its own playback");
  assert.equal(parts(again.container).regenerateShown, true, "the new take can be replaced without having to hear it first");
  assert.equal(parts(again.container).play.getAttribute("aria-label"), "Play", "ready without playing itself");
  await play(again);
  assert.equal(again.medias.length, 1, "Play plays the new take");
  again.end();
  assert.equal(store.get("q1").completed, true);
  assert.equal(parts(again.container).regenerateShown, true);
  again.close();
});

for (const reopened of ["before", "after"]) {
  test(`a card whose clip was let go and that is opened again ${reopened} a new take arrives plays that take, with no request for it`, async () => {
    const store = createPlaybackStore();
    let finishTake!: (clip: LoadedAudio) => void, ordinary = 0;
    const load = async (_text: string, _language: string, options?: { regenerate?: boolean }) =>
      (options?.regenerate ? new Promise<LoadedAudio>(resolve => { finishTake = resolve; }) : (ordinary++, clip()));
    const open = async () => {
      const fake = environment(), container = document.createElement("div"), controller = new AbortController(), played: Blob[] = [];
      fake.env.createURL = blob => { played.push(blob); return "blob:test"; };
      mountQuestion(container, { ...mountProps(), signal: controller.signal }, { ui, load, store, environment: fake.env });
      await flush();
      return { ...fake, container, played, close: () => controller.abort() };
    };
    const first = await open();
    click(parts(first.container).play);
    await flush();
    first.end();
    click(first.container.querySelector("[data-testid=listening-regenerate]"));
    await flush();
    first.close();
    // Other cards are shown meanwhile, so this one's clip is let go.
    for (let n = 0; n < KEPT_CLIPS; n++) await cardLoader(store, `other${n}`, async () => clip())();
    const take = clip();
    let again = reopened === "before" ? await open() : undefined;
    finishTake(take);
    await flush();
    again ??= await open();
    const asked = ordinary;
    click(parts(again.container).play);
    await flush();
    assert.equal(again.played.at(-1), take.blob);
    assert.equal(ordinary, asked, "Play asked for nothing");
    assert.equal(ordinary, 1, "reopening before or after a new take did not start an ordinary load");
    again.end();
    assert.equal(store.get("q1").completed, true);
    again.close();
  });
}
