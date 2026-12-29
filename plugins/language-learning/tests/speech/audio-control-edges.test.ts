/** The audio control at its awkward moments: a speed chosen while the clip loads, Regenerate pressed twice or answered
 * after the card closed, a pause on the last frame, a failure once the kept clip was let go, a line replayed during a
 * whole playback, and a waveform that fails after playback started. */
import type { MountContext } from "../../src/speech/question-props.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { mountAudioControl, type AudioControlOptions } from "../../src/speech/audio-control.ts";
import type { ListeningPayload } from "../../src/speech/contract.ts";
import type { PcmAudio } from "../../src/speech/dialogue-audio.ts";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import type { LoadedAudio, LoadOptions } from "../../src/speech/player.ts";
import { mountQuestion } from "../../src/speech/views.ts";
import { flush, trackFocus } from "../repository/words-dom.ts";
import { click, clip, document, environment, parts } from "./audio-fakes.ts";

/** A loader whose requests the test settles one by one, in order. */
function pendingLoads() {
  const requests: { options: LoadOptions | undefined; resolve(clip: LoadedAudio): void; reject(error: Error): void }[] = [];
  return {
    load: (options?: LoadOptions) => new Promise<LoadedAudio>((resolve, reject) => { requests.push({ options, resolve, reject }); }),
    requests,
    next: () => { const request = requests.find(entry => !("done" in entry)); assert.ok(request, "a request is waiting"); Object.assign(request, { done: true }); return request; },
  };
}
/** The callbacks a pending card passes, recorded in order. */
function recorded() {
  const calls: string[] = [];
  const gate = { completed: false };
  const options: Partial<AudioControlOptions> = {
    completed: () => gate.completed,
    onStarted: rate => calls.push(`started ${rate}`),
    onEnded: rate => { calls.push(`ended ${rate}`); gate.completed = true; },
    onFailed: () => calls.push("failed"),
    onRegenerated: () => { calls.push("regenerated"); gate.completed = false; },
  };
  return { calls, options };
}
function mount(options: Partial<AudioControlOptions> & Pick<AudioControlOptions, "load" | "mode">, decode?: () => Promise<PcmAudio | undefined>) {
  const fake = environment(decode);
  const container = document.createElement("div");
  const controller = new AbortController();
  const dispose = mountAudioControl(container, { signal: controller.signal, slot: createPlaybackStore(), environment: fake.env, ...options });
  return { ...fake, container, dispose, controller };
}

test("Slower pressed while the clip the learner asked for loads: it plays slower when it arrives, and only that speed is recorded", async () => {
  const loads = pendingLoads();
  const { calls, options } = recorded();
  const player = mount({ ...options, load: loads.load, mode: "replay" });
  click(parts(player.container).play);
  click(parts(player.container).slow);
  assert.equal(parts(player.container).slow.getAttribute("aria-pressed"), "true");
  assert.equal(parts(player.container).play.getAttribute("aria-disabled"), "true", "still waiting");
  loads.next().resolve(clip());
  await flush();
  assert.equal(player.medias[0]!.playbackRate, 0.75);
  assert.equal(parts(player.container).play.getAttribute("aria-label"), "Pause");
  assert.deepEqual(calls, ["started 0.75"]);
  assert.equal(loads.requests.length, 1, "no second request for a speed");
});

test("Slower pressed while an open card preloads, then Play: one request, played slower", async () => {
  const loads = pendingLoads();
  const { calls, options } = recorded();
  const player = mount({ ...options, load: loads.load, mode: "pending", preload: true });
  click(parts(player.container).slow);
  click(parts(player.container).play);
  loads.next().resolve(clip());
  await flush();
  assert.equal(loads.requests.length, 1);
  assert.equal(player.medias[0]!.playbackRate, 0.75);
  assert.deepEqual(calls, ["started 0.75"]);
});

test("Regenerate works before Play and keeps the focused action in the live status slot until it comes back", async t => {
  const loads = pendingLoads();
  const { calls, options } = recorded();
  const player = mount({ ...options, load: loads.load, mode: "pending" });
  const focused = trackFocus(document);
  document.body.append(player.container);
  t.after(() => { player.dispose(); player.container.remove(); });
  const button = player.container.querySelector<HTMLButtonElement>("[data-testid=listening-regenerate]")!;
  const slot = player.container.querySelector(".lh-player__row .lh-player__status")!;
  const status = slot?.querySelector("[role=status]");
  assert.equal(button.hidden, false);
  assert.ok(status, "the status is already live in the row");
  button.focus();
  click(button);
  assert.equal(slot.hasAttribute("data-replacing"), true);
  assert.equal(status.textContent, "Making a new take…");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.equal(button.hidden, false, "not hidden or replaced while focused");
  assert.ok(focused() === button);
  const request = loads.next();
  assert.deepEqual(request.options, { regenerate: true });
  request.resolve(clip());
  await flush();
  assert.equal(status.hasAttribute("data-announce-only"), true, "completion is announced without taking away the action");
  assert.equal(slot.hasAttribute("data-replacing"), false);
  assert.equal(button.getAttribute("aria-disabled"), null);
  assert.ok(focused() === button);
  assert.equal(player.medias.length, 0, "making a take does not play it");
  click(parts(player.container).play);
  await flush();
  assert.equal(loads.requests.length, 1, "Play uses the new take");
  assert.deepEqual(calls, ["regenerated", "started 1"]);
});

test("Regenerate pressed twice asks for one new take; Play does nothing until it is ready", async () => {
  const loads = pendingLoads();
  const { calls, options } = recorded();
  const player = mount({ ...options, load: loads.load, mode: "replay" });
  click(parts(player.container).play);
  loads.next().resolve(clip());
  await flush();
  player.end();
  const regenerate = player.container.querySelector("[data-testid=listening-regenerate]");
  click(regenerate);
  click(regenerate);
  assert.equal(loads.requests.filter(request => request.options?.regenerate).length, 1);
  assert.equal(parts(player.container).status, "Making a new take…");
  const plays = player.medias[0]!.plays;
  click(parts(player.container).play);
  await flush();
  assert.equal(player.medias[0]!.plays, plays, "the old take does not play while the new one is made");
  loads.next().resolve(clip());
  await flush();
  assert.equal(parts(player.container).status, "New take ready.");
  assert.deepEqual(calls, ["started 1", "ended 1", "regenerated"]);
});

test("a new take that arrives after the player was disposed changes nothing and makes no audio", async () => {
  const loads = pendingLoads();
  const { calls, options } = recorded();
  const player = mount({ ...options, load: loads.load, mode: "replay" });
  click(parts(player.container).play);
  loads.next().resolve(clip());
  await flush();
  player.end();
  click(player.container.querySelector("[data-testid=listening-regenerate]"));
  const root = player.container.querySelector(".lh-player")!;
  player.dispose();
  const after = root.outerHTML;
  loads.next().resolve(clip());
  await flush();
  assert.equal(root.outerHTML, after);
  assert.equal(player.medias.length, 1, "no audio element for the late take");
  assert.deepEqual(calls, ["started 1", "ended 1"], "the late take does not lock Submit");
});

test("paused on the last frame, then resumed: the playback still ends as one full playback", async () => {
  const { calls, options } = recorded();
  const player = mount({ ...options, load: async () => clip(), mode: "pending", preload: true });
  await flush();
  click(parts(player.container).play);
  await flush();
  player.medias[0]!.currentTime = 2;
  player.tick();
  assert.equal(parts(player.container).time, "0:02 / 0:02");
  click(parts(player.container).play);
  assert.equal(parts(player.container).play.getAttribute("aria-label"), "Resume");
  assert.equal(parts(player.container).lit, 44, "every bar lit");
  click(parts(player.container).play);
  await flush();
  player.end();
  assert.deepEqual(calls, ["started 1", "started 1", "ended 1"], "a resume reports its speed again; one end");
  assert.equal(parts(player.container).status, "");
});

test("once the kept clip was let go, a remounted card asks again: its failed preload is quiet, and the learner's failed Play is one try", async () => {
  let asked = 0;
  const store = createPlaybackStore();
  const payload: ListeningPayload = { target: [], audio: { text: "Hola", language: "es" }, format: "recall", correctAnswer: "Hello" };
  const props = { input: { question: "Listen.", payload }, chatId: "c", questionId: "q1", contractVersion: 1, variant: "teach", signal: new AbortController().signal } as unknown as MountContext<ListeningPayload>;
  const ui = { mountMarkdown: () => ({ update() {}, dispose() {} }), mountBadge: () => ({ update() {}, dispose() {} }) } as never;
  const load = async () => { asked++; if (asked > 1) throw new Error("Speech is unavailable. Try again."); return clip(); };
  const first = document.createElement("div");
  const disposeFirst = mountQuestion(first, props, { ui, load, store, environment: environment().env });
  await flush();
  disposeFirst();
  store.forgetClip("q1");
  const second = document.createElement("div");
  mountQuestion(second, props, { ui, load, store, environment: environment().env });
  await flush();
  assert.equal(asked, 2, "asked again");
  assert.equal(store.get("q1").failures, 0);
  assert.equal(parts(second).tone, null);
  click(parts(second).play);
  await flush();
  assert.equal(asked, 3);
  assert.equal(store.get("q1").failures, 1);
  assert.equal(parts(second).status, "Speech is unavailable. Try again.");
  assert.equal(parts(second).play.getAttribute("aria-label"), "Retry");
});

test("a line replayed during a whole playback plays alone at its own speed and never counts as a full playback", async () => {
  const { calls, options } = recorded();
  const lineCalls: string[] = [];
  const segments = [{ start: 0, end: 1 }, { start: 1, end: 2 }];
  const player = mount({
    ...options, load: async () => ({ ...clip(), segments }), mode: "pending", preload: true, subject: "dialogue",
    lines: { labels: ["Line 1 · A", "Line 2 · B"], available: () => true, range: (line, audio) => audio.segments?.[line - 1] ?? undefined, onLineStarted: (line, rate) => lineCalls.push(`line ${line} at ${rate}`) },
  });
  await flush();
  click(parts(player.container).play);
  await flush();
  player.medias[0]!.currentTime = 0.5;
  click(player.container.querySelectorAll("[data-testid=listening-line-slow]")[1]!);
  await flush();
  assert.equal(player.medias[0]!.currentTime, 1, "from the line's start");
  assert.equal(player.medias[0]!.playbackRate, 0.75);
  click(parts(player.container).normal);
  assert.equal(player.medias[0]!.playbackRate, 0.75, "the switch waits for the next whole playback");
  player.end();
  assert.equal(parts(player.container).play.getAttribute("aria-label"), "Play");
  assert.deepEqual(lineCalls, ["line 2 at 0.75"]);
  assert.deepEqual(calls, ["started 1"], "no end of a full playback");
  click(parts(player.container).play);
  await flush();
  assert.equal(player.medias[0]!.playbackRate, 1, "the next whole playback takes the switch");
});

test("a waveform that fails to decode after playback started turns into a progress line; playback goes on", async () => {
  let fail!: (error: Error) => void;
  const player = mount({ load: async () => clip(), mode: "replay" }, () => new Promise((_resolve, reject) => { fail = reject; }));
  click(parts(player.container).play);
  await flush();
  assert.equal(parts(player.container).wave.dataset.mode, "empty");
  assert.equal(parts(player.container).play.getAttribute("aria-label"), "Pause");
  player.medias[0]!.currentTime = 1;
  fail(new Error("EncodingError"));
  await flush();
  assert.equal(parts(player.container).wave.dataset.mode, "line");
  assert.equal((player.container.querySelector(".lh-player__fill") as HTMLElement).style.width, "50.00%");
  assert.equal(parts(player.container).play.getAttribute("aria-label"), "Pause");
  assert.ok(player.watching(), "the fill is still followed");
});
