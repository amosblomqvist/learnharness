/** The correction scene's audio, with a fake load and a fake Audio element carrying synthetic line timings. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { PluginQuestionMountContext } from "learnharness-plugin-api";
import type { ScenePayload } from "../../../src/repository/questions/correction-scene.ts";
import { sceneVoicing, type SceneSetup } from "../../../src/repository/cards/scene-audio.ts";
import { mountSceneAnswered, mountSceneQuestion, type SceneAudioDeps } from "../../../src/repository/cards/scene-views.ts";
import type { PlayerMedia } from "../../../src/speech/player.ts";

// linkedom (the app's DOM for tests) is loaded untyped: its declarations do not check under this plugin's settings.
const { document } = (createRequire(import.meta.url)("linkedom") as { parseHTML(html: string): { document: Document } }).parseHTML("<html><body></body></html>");
type ButtonProps = { label: string; title?: string; icon?: string; iconOnly?: boolean; disabled?: boolean; variant?: string; size?: string; onClick(): void };
/** Like the host's button: the label is its accessible name only when it is icon-only, else its text. */
function mountButton(root: HTMLElement, first: ButtonProps) {
  let props = first;
  const node = root.ownerDocument.createElement("button");
  node.type = "button";
  node.addEventListener("click", () => { if (!props.disabled) props.onClick(); });
  const draw = () => {
    node.textContent = props.iconOnly ? "" : props.label;
    if (props.iconOnly) node.setAttribute("aria-label", props.label); else node.removeAttribute("aria-label");
    if (props.title) node.setAttribute("title", props.title); else node.removeAttribute("title");
    node.dataset.variant = props.variant ?? "default";
    node.dataset.icon = props.icon ? "true" : "false";
    node.disabled = !!props.disabled;
  };
  draw();
  root.append(node);
  return { update(next: Partial<ButtonProps>) { props = { ...props, ...next }; draw(); }, dispose() { node.remove(); } };
}
const ui = { mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; }, mountBadge: () => ({ update() {}, dispose() {} }), mountButton } as never;

const payload: ScenePayload = {
  moment: "unnatural", target: [{ form: "Verzögerung" }], language: "de", setting: "You work at a garage.",
  learnerLine: { kind: "wrote", text: "Die Reparatur hatte eine Verzögerung.", awkwardPart: "hatte eine Verzögerung" },
  learnerLineAt: 1,
  speakers: [{ role: "Chefin", voiceId: "v1" }, { role: "Mechaniker", voiceId: "v2" }],
  lines: [
    { speaker: "Chefin", text: "Und, ist der Wagen fertig?" },
    { speaker: "Mechaniker", text: "Ja, es kommt zu einer Verzögerung.", naturalPart: "es kommt zu einer Verzögerung", why: "." },
    { speaker: "Chefin", text: "Und beim Kombi?" },
  ],
  naturalForms: ["es kommt zu einer Verzögerung"], turn: "Antworte.", correctAnswer: "Auch beim Kombi kommt es zu einer Verzögerung.", explanation: ".",
};
const THREE: SceneSetup = { ready: true, voices: [{ voiceId: "v1" }, { voiceId: "v2" }, { voiceId: "you" }] };
const TWO: SceneSetup = { ready: true, voices: [{ voiceId: "v1" }, { voiceId: "v2" }] };

test("voices the learner's line in the kept last of three dialogue voices, else a free dialogue voice, else the main listening voice, in its place", () => {
  const three = sceneVoicing(payload, THREE);
  assert.equal(three.mode, "voiced");
  if (three.mode !== "voiced") return;
  assert.deepEqual(three.lines, [
    { text: "Und, ist der Wagen fertig?", voiceId: "v1" }, { text: "Die Reparatur hatte eine Verzögerung.", voiceId: "you" },
    { text: "Ja, es kommt zu einer Verzögerung.", voiceId: "v2" }, { text: "Und beim Kombi?", voiceId: "v1" },
  ]);
  assert.deepEqual(three.clipLines, [1, 2, 3, 4], "each bubble's line in the clip");
  assert.equal(three.learnerSpoken, true);
  const one = sceneVoicing({ ...payload, speakers: [{ role: "Chefin", voiceId: "v1" }, { role: "Mechaniker", voiceId: "v1" }] }, TWO);
  assert.ok(one.mode === "voiced" && one.learnerSpoken && one.lines[1]!.voiceId === "v2", "two voices: the one no speaker uses");
  const main = sceneVoicing(payload, { ...TWO, mainVoiceId: "main" });
  assert.ok(main.mode === "voiced" && main.learnerSpoken && main.lines[1]!.voiceId === "main", "both taken: the main listening voice");
  const two = sceneVoicing(payload, TWO);
  assert.ok(two.mode === "voiced" && !two.learnerSpoken, "no voice free: text only");
  if (two.mode !== "voiced") return;
  assert.deepEqual(two.lines.map(line => line.voiceId), ["v1", "v2", "v1"], "the scene still plays without the learner's line");
  assert.deepEqual(two.clipLines, [1, undefined, 2, 3]);
  assert.ok(sceneVoicing(payload, { ...TWO, mainVoiceId: "v2" }).mode === "voiced" && !(sceneVoicing(payload, { ...TWO, mainVoiceId: "v2" }) as { learnerSpoken: boolean }).learnerSpoken, "the main voice is a speaker's");
  assert.deepEqual(sceneVoicing(payload, { ready: false, voices: THREE.voices }), { mode: "none" }, "no speech: text only");
  assert.deepEqual(sceneVoicing({ ...payload, speakers: [{ role: "Chefin" }, { role: "Mechaniker" }] }, THREE), { mode: "none" }, "posed as text only");
  const taken = sceneVoicing({ ...payload, speakers: [{ role: "Chefin", voiceId: "v1" }, { role: "Mechaniker", voiceId: "you" }] }, THREE);
  assert.ok(taken.mode === "voiced" && taken.learnerSpoken && taken.lines[1]!.voiceId === "v2", "a speaker has the kept voice: a free one is used");
});

/** A mounted scene with a fake player: the load's requests, the media, and a tick that moves the clock. Answered when
 * `reply` is given. */
function scene(setup: SceneSetup | Error, options: { load?: SceneAudioDeps["load"]; reply?: { text: string } | { dontKnow: true }; segments?: ({ start: number; end: number } | null)[] } = {}) {
  const requests: { lines: unknown; language: string }[] = [];
  const replies: { text: string; language: string; voiceId: string }[] = [];
  const media: PlayerMedia & { paused: number } = { paused: 0, src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => {}, pause() { this.paused++; }, load: () => {} };
  let tick: (() => void) | undefined;
  const claims: unknown[] = [];
  const segments = options.segments ?? [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }, { start: 3, end: 4 }];
  const deps: SceneAudioDeps = {
    setup: async () => { if (setup instanceof Error) throw setup; return setup; },
    load: options.load ?? (async (lines, language) => { requests.push({ lines, language }); return { blob: new Blob([new Uint8Array([1])], { type: "audio/wav" }), segments }; }),
    loadReply: async (text, language, voiceId) => { replies.push({ text, language, voiceId }); return { blob: new Blob([new Uint8Array([2])], { type: "audio/wav" }) }; },
    slot: { claimPlayback: stop => claims.push(stop), releasePlayback() {} },
    media: () => media, createURL: () => "blob:scene", revokeURL() {},
    watch: next => { tick = next; return () => { tick = undefined; }; },
  };
  const root = document.createElement("div");
  const controller = new AbortController();
  const props = { input: { question: "In der Werkstatt", payload }, chatId: "c", questionId: "q1", contractVersion: 1, variant: "teach", signal: controller.signal } as PluginQuestionMountContext<ScenePayload>;
  const dispose = options.reply ? mountSceneAnswered(root, { ...props, answer: options.reply } as never, { ui, audio: deps }) : mountSceneQuestion(root, props, { ui, audio: deps });
  return { root, media, requests, replies, claims, dispose, controller, tick: () => tick?.() };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const bubbles = (root: HTMLElement) => [...root.querySelectorAll(".lh-scene-bubble")] as HTMLElement[];
/** A button by its accessible name: its aria-label, else its text. */
const button = (root: HTMLElement, name: string) => [...root.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent) === name) as HTMLButtonElement;
const main = (root: HTMLElement) => root.querySelector(".lh-scene-audio__main button") as HTMLButtonElement;
const ended = (media: PlayerMedia) => media.onended!.call(media as HTMLAudioElement, new Event("ended"));
const SINGLE = { ready: true, languages: ["de"] };

test("one control row: Play all with the speed switch at its right end, then one status line; nothing plays before Play", async () => {
  const s = scene(THREE);
  await settle();
  const row = s.root.querySelector(".lh-scene-audio__row")!;
  assert.equal(row.children.length, 2);
  assert.equal(main(s.root).textContent, "Play all");
  assert.equal(main(s.root).getAttribute("title"), "Play the whole scene");
  assert.equal(main(s.root).dataset.variant, "outline", "the host's own button");
  const speed = row.querySelector(".lh-scene-speed")!;
  assert.equal(speed.getAttribute("role"), "group");
  assert.equal(speed.getAttribute("aria-label"), "Speed");
  assert.deepEqual([...speed.querySelectorAll("button")].map(b => [b.textContent, b.getAttribute("aria-label"), b.getAttribute("aria-pressed")]),
    [["1×", "Normal speed", "true"], ["Slower", "0.75 times normal speed", "false"]]);
  assert.equal(speed.querySelectorAll("button")[1]!.getAttribute("title"), "0.75 times normal speed");
  assert.equal(s.root.querySelectorAll(".lh-scene-audio__status").length, 1);
  assert.equal(s.requests.length, 0, "no autoplay: nothing is made before Play");
  s.dispose();
});

test("Play all plays the scene's lines in order, marks the line being spoken and pulses its mark; it becomes Pause, then Resume", async () => {
  const s = scene(THREE);
  await settle();
  main(s.root).click();
  await settle();
  assert.equal(s.requests.length, 1);
  assert.equal(s.requests[0]!.language, "de");
  assert.deepEqual((s.requests[0]!.lines as { voiceId: string }[]).map(line => line.voiceId), ["v1", "you", "v2", "v1"], "the learner's line in the kept voice, in its place");
  assert.equal(main(s.root).textContent, "Pause");
  s.media.currentTime = 2.5;
  s.tick();
  assert.deepEqual(bubbles(s.root).map(b => b.dataset.speaking === "true"), [false, false, true, false], "the native's line with the natural form is being spoken");
  assert.ok(bubbles(s.root)[2]!.querySelector(".lh-scene-mark--natural"), "its mark is the one that pulses (CSS on the speaking bubble)");
  s.media.currentTime = 1.2;
  s.tick();
  assert.deepEqual(bubbles(s.root).map(b => b.dataset.speaking === "true"), [false, true, false, false], "the learner's own line, in its voice");
  const pausedBefore = s.media.paused;
  main(s.root).click();
  assert.ok(s.media.paused > pausedBefore, "Pause pauses");
  assert.equal(main(s.root).textContent, "Resume");
  main(s.root).click();
  await settle();
  assert.equal(main(s.root).textContent, "Pause");
  assert.equal(s.requests.length, 1, "Resume makes nothing again");
  ended(s.media);
  assert.equal(main(s.root).textContent, "Play all");
  assert.deepEqual(bubbles(s.root).map(b => b.dataset.speaking === "true"), [false, false, false, false]);
  s.dispose();
});

test("each voiced bubble has a small icon Play button in its corner, which plays that line only; Pause pauses it too", async () => {
  const s = scene(THREE);
  await settle();
  const plays = bubbles(s.root).map(b => b.querySelector(".lh-scene-bubble__play button") as HTMLButtonElement | null);
  assert.ok(plays.every(play => play && play.textContent === "" && play.dataset.icon === "true"), "icon only");
  assert.equal(plays[3]!.getAttribute("aria-label"), "Play Und beim Kombi?");
  assert.equal(plays[1]!.getAttribute("aria-label"), "Play Die Reparatur hatte eine Verzögerung.");
  plays[3]!.click();
  await settle();
  assert.equal(s.media.currentTime, 3, "starts at the cue's own timing");
  assert.equal(bubbles(s.root)[3]!.dataset.speaking, "true");
  assert.equal(main(s.root).textContent, "Pause");
  main(s.root).click();
  assert.equal(main(s.root).textContent, "Resume");
  s.dispose();
});

test("the speed switch stays on and applies to what plays now and to every later play, the bubbles' included", async () => {
  const s = scene(THREE);
  await settle();
  main(s.root).click();
  await settle();
  assert.equal(s.media.playbackRate, 1);
  button(s.root, "0.75 times normal speed").click();
  assert.equal(s.media.playbackRate, 0.75, "applied at once, mid-play");
  assert.equal(button(s.root, "0.75 times normal speed").getAttribute("aria-pressed"), "true");
  assert.equal(button(s.root, "Normal speed").getAttribute("aria-pressed"), "false");
  ended(s.media);
  s.media.playbackRate = 1;
  (bubbles(s.root)[0]!.querySelector(".lh-scene-bubble__play button") as HTMLButtonElement).click();
  await settle();
  assert.equal(s.media.playbackRate, 0.75, "a bubble's Play at the switch's speed");
  button(s.root, "Normal speed").click();
  assert.equal(s.media.playbackRate, 1);
  s.dispose();
});

test("a learner's line no voice is free for has no Play button and no note; the rest still plays", async () => {
  const s = scene(TWO);
  await settle();
  const learner = bubbles(s.root)[1]!;
  assert.equal(learner.querySelector("button"), null);
  assert.ok(!/Not spoken/.test(s.root.textContent ?? ""), "no note");
  assert.equal(main(s.root).textContent, "Play all");
  s.dispose();
});

test("without speech the scene is text only and says so; it is still a scene to answer", async () => {
  const s = scene({ ready: false, voices: [] });
  await settle();
  assert.equal(s.root.querySelector(".lh-scene__note")!.textContent, "Text-to-speech isn't set up, so this scene is text only.");
  assert.equal(s.root.querySelectorAll("button").length, 0);
  assert.equal(bubbles(s.root).length, 4);
  s.dispose();
});

test("a load failure shows the approved sentence, never the server's error, and that the scene can still be answered, on one line", async () => {
  const s = scene(THREE, { load: async () => { throw new Error("ElevenLabs said 401: invalid key"); } });
  await settle();
  main(s.root).click();
  await settle();
  const status = s.root.querySelector(".lh-scene-audio__status")!;
  assert.equal(status.getAttribute("role"), "status");
  assert.equal(status.textContent, "Audio could not be played. Press Play to try again. You can still read the scene and answer.");
  assert.equal(main(s.root).textContent, "Play all", "Play tries again");
  s.dispose();
  assert.equal(s.root.children.length, 0);
});

test("a line without timing says to play the whole scene", async () => {
  const s = scene(THREE, { segments: [{ start: 0, end: 1 }, null, { start: 2, end: 3 }, { start: 3, end: 4 }] });
  await settle();
  (bubbles(s.root)[1]!.querySelector(".lh-scene-bubble__play button") as HTMLButtonElement).click();
  await settle();
  assert.equal(s.root.querySelector(".lh-scene-audio__status")!.textContent, "This line can't be replayed on its own. Play the whole scene instead.");
  s.dispose();
});

test("answered: Play all plays the scene's lines only; the reply's own Play speaks it as written in the learner's voice, made on the first press", async () => {
  const reply = "Auch beim Kombi gibt es eine Verzögerung.";
  const s = scene({ ...THREE, single: SINGLE }, { reply: { text: reply } });
  await settle();
  main(s.root).click();
  await settle();
  assert.equal((s.requests[0]!.lines as unknown[]).length, 4, "the reply is not added");
  ended(s.media);
  const replyBubble = bubbles(s.root).at(-1)!;
  const play = replyBubble.querySelector(".lh-scene-bubble__play button") as HTMLButtonElement;
  assert.equal(play.getAttribute("aria-label"), `Play ${reply}`);
  assert.equal(s.replies.length, 0, "nothing made before the press");
  play.click();
  await settle();
  assert.deepEqual(s.replies, [{ text: reply, language: "de", voiceId: "you" }]);
  ended(s.media);
  play.click();
  await settle();
  assert.equal(s.replies.length, 1, "the clip is kept for the next press");
  s.dispose();
});

test("the reply has no Play button for I don't know, or while the listening voice's model can't speak the language", async () => {
  for (const [setup, reply] of [[{ ...THREE, single: SINGLE }, { dontKnow: true }], [{ ...THREE, single: { ready: true, languages: ["es"] } }, { text: "x" }], [{ ...THREE, single: { ready: false, languages: ["de"] } }, { text: "x" }], [THREE, { text: "x" }]] as const) {
    const s = scene(setup, { reply });
    await settle();
    assert.equal(bubbles(s.root).at(-1)!.querySelector("button"), null, JSON.stringify([setup, reply]));
    s.dispose();
  }
});

test("the Text-to-speech settings say, under the dialogue voices, which voice speaks the learner's line in scenes", async () => {
  const { SCENE_VOICE_HINT } = await import("../../../src/speech/settings-view.ts");
  assert.equal(SCENE_VOICE_HINT, "Correction scenes speak your own line in a voice no speaker in the scene uses. With three or more voices, the last one in this list is kept for your line in correction scenes. With two, your line takes the one the scene leaves free, or your listening voice.");
  const source = (await import("node:fs")).readFileSync(new URL("../../../src/speech/settings-view.ts", import.meta.url), "utf8");
  assert.match(source, /voicesLabel, voicesList, addVoiceSlot,\n\s+element\(document, "p", "lh-listening-settings__hint", SCENE_VOICE_HINT\),/, "right under the voices");
});
