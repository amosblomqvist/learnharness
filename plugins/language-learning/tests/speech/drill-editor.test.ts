import assert from "node:assert/strict";
import { test } from "node:test";
import { drillAudioSource, drillState, mountDrillEditor, mountDrillSubmitted, readDrillDraft } from "../../src/speech/drill-editor.ts";
import { readTyped, typedReader, UNSURE_NOTE } from "../../src/speech/dont-know.ts";
import { newDocument } from "../repository/words-dom.ts";
import { answeredRows, answerWidgets, optionButtons, optionWidgets, pickOption } from "../option-widgets.ts";
import { createPlaybackStore, failed, finished, startedAt } from "../../src/speech/playback-state.ts";
import { audioGate } from "../../src/speech/practice-audio.ts";
import { playerStatus } from "../../src/speech/audio-control-state.ts";
import type { DrillPayload } from "../../src/repository/questions/drill.ts";

const pick = { options: [{ label: "bowl" }, { label: "cup" }], correctAnswer: "bowl" };
const dialogue = { language: "zh", speakers: [{ role: "Waiter", voiceId: "v1" }, { role: "Guest", voiceId: "v2" }], lines: [{ speaker: "Waiter", text: "您要什么？" }, { speaker: "Guest", text: "一碗米饭。" }] };
const read: DrillPayload = { form: "read_pick", target: [{ id: 1 }], ...pick };
const hear: DrillPayload = { form: "hear_pick", target: [{ id: 1 }], audio: { text: "碗", language: "zh" }, ...pick };
const write: DrillPayload = { form: "write_cued", target: [{ id: 1 }] };
const heardDialogue: DrillPayload = { form: "hear_type", target: [{ id: 1 }], dialogue };

test("the audio comes from one voice, a two-voice dialogue, or nothing for read and write drills", () => {
  assert.deepEqual(drillAudioSource(read), null);
  assert.deepEqual(drillAudioSource(write), null);
  assert.deepEqual(drillAudioSource(hear), { kind: "voice", text: "碗", language: "zh" });
  assert.deepEqual(drillAudioSource(heardDialogue), { kind: "dialogue", language: "zh", lines: [{ text: "您要什么？", voiceId: "v1" }, { text: "一碗米饭。", voiceId: "v2" }] });
});

test("read and write drills are ready once answered; hear drills after one full playback, with the speeds", () => {
  const store = createPlaybackStore();
  const record = store.get("p1");
  assert.deepEqual(drillState(read, {}, record), { status: "empty" });
  assert.deepEqual(drillState(read, { choice: "cup" }, record), { status: "ready", value: { status: "answered", choice: "cup" } });
  assert.deepEqual(drillState(write, { text: " " }, record), { status: "unready", value: { status: "answered", text: " " } });
  assert.deepEqual(drillState(write, { text: "一碗" }, record), { status: "ready", value: { status: "answered", text: "一碗" } });
  assert.deepEqual(drillState(hear, { choice: "bowl" }, record), { status: "unready", value: { status: "answered", choice: "bowl", playbackRates: [] } });
  store.update("p1", r => startedAt(r, 0.75));
  store.update("p1", finished);
  assert.deepEqual(drillState(hear, { choice: "bowl" }, store.get("p1")), { status: "ready", value: { status: "answered", choice: "bowl", playbackRates: [0.75] } });
  assert.deepEqual(drillState(heardDialogue, { text: "一碗米饭" }, store.get("p1")), { status: "ready", value: { status: "answered", text: "一碗米饭", playbackRates: [0.75] } });
  store.update("p2", r => ({ ...r, audioUnavailable: true }));
  assert.deepEqual(drillState(hear, {}, store.get("p2")), { status: "ready", value: { status: "audio_unavailable" } });
  assert.deepEqual(drillState(write, { text: "x" }, store.get("p2")), { status: "ready", value: { status: "answered", text: "x" } }, "a text drill has no audio to lose");
});

test("the host's saved value is adopted as the draft, except an echo of audio unavailable", () => {
  assert.deepEqual(readDrillDraft({ status: "ready", value: { status: "answered", choice: "cup" } }, {}), { choice: "cup" });
  assert.deepEqual(readDrillDraft({ status: "ready", value: { status: "audio_unavailable" } }, { text: "kept" }), { text: "kept" });
  assert.deepEqual(readDrillDraft({ status: "empty" }, { text: "kept" }), { text: "kept" });
});

// The gated player's rules, shared by every practice card with audio.
test("the shared audio gate gives the drill's states: waiting until one full playback, then listened with the speeds, and unavailable after Continue another way", () => {
  const store = createPlaybackStore();
  const records = {
    fresh: store.get("g1"),
    started: (store.update("g2", r => startedAt(r, 1)), store.get("g2")),
    completed: (store.update("g3", r => startedAt(r, 0.75)), store.update("g3", finished), store.get("g3")),
    failing: (store.update("g4", failed), store.update("g4", failed), store.get("g4")),
    unavailable: (store.update("g5", r => ({ ...r, audioUnavailable: true })), store.get("g5")),
  };
  assert.deepEqual(audioGate(records.fresh), { unavailable: false, listened: false, playbackRates: [] });
  assert.deepEqual(audioGate(records.started), { unavailable: false, listened: false, playbackRates: [1] });
  assert.deepEqual(audioGate(records.completed), { unavailable: false, listened: true, playbackRates: [0.75] });
  assert.deepEqual(audioGate(records.failing), { unavailable: false, listened: false, playbackRates: [] });
  assert.deepEqual(audioGate(records.unavailable), { unavailable: true });
  for (const [name, record] of Object.entries(records)) {
    const gate = audioGate(record);
    const expected = gate.unavailable ? { status: "ready", value: { status: "audio_unavailable" } }
      : { status: gate.listened ? "ready" : "unready", value: { status: "answered", choice: "bowl", playbackRates: gate.playbackRates } };
    assert.deepEqual(drillState(hear, { choice: "bowl" }, record), expected, name);
  }
});

test("the drill player's status line holds the gate: listen once to unlock Submit, nothing once listened, and the audio unavailable note after Continue another way", () => {
  const store = createPlaybackStore();
  const status = (id: string) => {
    const record = store.get(id);
    return playerStatus({ take: { phase: "none" }, mode: "pending", state: { phase: "idle" }, completed: record.completed, unavailable: record.audioUnavailable, continueAvailable: false, loadedOnce: false }).hint;
  };
  assert.equal(status("h1"), "Submit unlocks after you listen all the way through once.");
  store.update("h2", r => startedAt(r, 1));
  store.update("h2", finished);
  assert.equal(status("h2"), "");
  store.update("h3", r => ({ ...r, audioUnavailable: true }));
  assert.equal(status("h3"), "Audio is unavailable. Submit to continue another way; listening will not be assessed.");
});

// "I don't know" on the drill.
test("\"I don't know\" makes a drill ready with the press: at once on a read or write drill, after one full playback on a hear drill, and never once the audio is unavailable", () => {
  const store = createPlaybackStore();
  assert.deepEqual(drillState(read, { dontKnow: true }, store.get("d1")), { status: "ready", value: { status: "answered", dontKnow: true } });
  assert.deepEqual(drillState(write, { dontKnow: true }, store.get("d1")), { status: "ready", value: { status: "answered", dontKnow: true } });
  assert.deepEqual(drillState(hear, { dontKnow: true }, store.get("d2")), { status: "unready", value: { status: "answered", dontKnow: true, playbackRates: [] } });
  store.update("d2", r => startedAt(r, 1));
  store.update("d2", finished);
  assert.deepEqual(drillState(hear, { dontKnow: true }, store.get("d2")), { status: "ready", value: { status: "answered", dontKnow: true, playbackRates: [1] } });
  store.update("d3", r => ({ ...r, audioUnavailable: true }));
  assert.deepEqual(drillState(hear, { dontKnow: true }, store.get("d3")), { status: "ready", value: { status: "audio_unavailable" } });
  assert.deepEqual(readDrillDraft({ status: "ready", value: { status: "answered", dontKnow: true } }, { text: "x" }), { dontKnow: true }, "the host's saved press is adopted");
});

test("only the bare words count as a typed \"I don't know\", and not when the question is about \"know\"", () => {
  const says = (text: string, question: Parameters<typeof readTyped>[1]) => readTyped(text, question) === "dontKnow";
  const isAnswer = (text: string, question: Parameters<typeof readTyped>[1]) => readTyped(text, question) === "answer";
  for (const text of ["I don't know", "i dont know", " I DON’T KNOW! ", "don't know…", "idk"]) assert.ok(says(text, {}), text);
  for (const text of ["", "I don't know him", "don't", "know", "no sé"]) assert.ok(isAnswer(text, {}), text);
  assert.ok(isAnswer("I don't know", { target: [{ form: "to know" }] }), "the word being tested");
  assert.ok(isAnswer("I don't know", { target: [{ form: "conocer", appears_as: "know" }] }), "the form it takes");
  assert.ok(isAnswer("I don't know", { cue: "know" }), "a story's cue");
  assert.ok(isAnswer("idk", { modelSolution: "I don't know." }), "the answer itself");
  assert.equal(readTyped("I don't know", { target: [{}], modelSolution: "I know him." }), "unsure", "a word named by its id may be \"know\"");
  assert.ok(says("I don't know", { target: [{ form: "museum" }], modelSolution: "I know a good museum." }), "\"know\" beside the word being tested");
  assert.ok(says("I don't know", { target: [{ form: "knowledge" }], modelSolution: "碗" }));
  assert.ok(says("I don't know", { target: [{ id: 42, appears_as: "visited" }], modelSolution: "I know she visited the museum." }), "the form it takes says which word it is");
});

test("a word named only by its id is looked up when the solution holds \"know\"; the words are unsure until the reply, and after a failure the note says so and it asks again", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const asked: unknown[] = [];
  const reader = (target: { id?: number; form?: string; appears_as?: string }[], modelSolution: string, replies: (Record<string, string> | Error)[]) => {
    const it = { changed: 0, ...typedReader(newDocument(), { target, modelSolution }, async (operation, input) => {
      asked.push([operation, input]);
      const forms = replies.shift();
      if (forms instanceof Error) throw forms;
      return { forms };
    }, () => { it.changed++; it.read("I don't know"); }) };
    return it;
  };
  const museum = reader([{ id: 1 }, { id: 2 }], "I know a good museum downtown.", [{ 1: "museum", 2: "downtown" }]);
  assert.deepEqual([museum.read("I don't know"), museum.read("I know a museum"), museum.note.hidden], ["unsure", "answer", true], "nothing failed: no note");
  await settle();
  assert.equal(museum.read("I don't know"), "dontKnow");
  assert.deepEqual(asked, [["word-forms", { itemIds: [1, 2] }]]);

  const lost = reader([{ id: 1 }], "I know him.", [new Error("restarting"), new Error("restarting"), { 1: "to know" }]);
  await settle();
  assert.deepEqual([lost.read("I don't know"), lost.note.hidden, lost.note.textContent], ["unsure", false, UNSURE_NOTE]);
  lost.read("I know");
  assert.equal(lost.note.hidden, true, "other text needs no note");
  t.mock.timers.tick(3000); await settle();
  assert.equal(lost.read("I don't know"), "unsure", "failed again");
  t.mock.timers.tick(3000); await settle();
  assert.deepEqual([lost.read("I don't know"), lost.note.hidden, lost.changed], ["answer", true, 3]);

  const removed = reader([{ id: 1 }, { id: 2 }], "I know a museum.", [{ 2: "museum" }]);
  await settle();
  assert.equal(removed.read("I don't know"), "dontKnow", "a word no longer saved can get no result; the others decide");

  const closed = reader([{ id: 1 }], "I know him.", [new Error("restarting"), { 1: "know" }]);
  await settle();
  const before = asked.length;
  closed.dispose();
  t.mock.timers.tick(3000); await settle();
  assert.equal(asked.length, before, "a card that is gone asks no more");

  assert.equal(reader([{ id: 1 }], "碗", []).read("I don't know"), "dontKnow");
  assert.equal(reader([{ id: 1, appears_as: "visited" }], "I know she visited.", []).read("I don't know"), "dontKnow");
  await settle();
  assert.equal(asked.length, before, "nothing to ask when \"know\" is not in the solution or the form is given");
});

test("a typed drill holds Submit for \"I don't know\" until its word is known, and only for that; a restored skip does not wait", async () => {
  const document = newDocument();
  let reply!: (value: unknown) => void;
  const mount = (submission: object) => {
    const container = document.createElement("div"), states: { status: string; value?: unknown }[] = [];
    const handle = mountDrillEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, active: true, submission,
      input: { statement: "?", payload: { ...write, modelSolution: "I know a good museum." } }, onChange: (state: never) => states.push(state) } as never,
    { ui: { ...optionWidgets, ...answerWidgets }, store: createPlaybackStore(), call: () => new Promise(resolve => { reply = resolve; }) } as never);
    const box = container.querySelector("textarea")!;
    return { states, handle, type: (text: string) => { box.value = text; box.dispatchEvent(new document.defaultView!.Event("input")); return states.at(-1)!; } };
  };
  const fresh = mount({ status: "empty" });
  await Promise.resolve();
  assert.equal(fresh.type("museum").status, "ready");
  assert.deepEqual(fresh.type("I don't know"), { status: "unready", value: { status: "answered", text: "I don't know" } });
  reply({ forms: { 1: "museum" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fresh.states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true } });
  const restored = mount({ status: "ready", value: { status: "answered", dontKnow: true } });
  assert.deepEqual(restored.states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true } });
  restored.handle.dispose();
});

test("a pick drill uses the dashed skip row, a typed drill takes \"I don't know\" in its box, and both keep the skip on the submitted card", () => {
  const document = newDocument();
  const deps = { ui: { ...optionWidgets, ...answerWidgets, mountBadge: () => ({ update() {}, dispose() {} }) }, load: async () => { throw new Error("no audio"); }, loadDialogue: async () => { throw new Error("no audio"); }, store: createPlaybackStore() } as never;
  const mount = (payload: DrillPayload, submission: object = { status: "empty" }) => {
    const container = document.createElement("div"), submitRowContainer = document.createElement("div");
    const states: unknown[] = [];
    const handle = mountDrillEditor(container, { chatId: "c1", problemId: `p-${payload.form}`, submitRowContainer, contractVersion: 1, signal: new AbortController().signal, active: true, submission,
      input: { statement: "?", payload: { ...payload, modelSolution: "碗" } }, onChange: (state: unknown) => states.push(state) } as never, deps);
    return { container, submitRowContainer, states, handle };
  };
  const picked = mount(read);
  assert.equal(picked.submitRowContainer.childElementCount, 0);
  const rows = optionButtons(picked.container), options = rows.slice(0, -1), skip = rows.at(-1)!;
  assert.equal(skip.textContent, "I don't know");
  assert.ok(skip.hasAttribute("data-test-dont-know"));
  pickOption(picked.container, "cup");
  assert.deepEqual(picked.states.at(-1), { status: "ready", value: { status: "answered", choice: "cup" } });
  skip.click();
  assert.equal(skip.getAttribute("aria-checked"), "true");
  assert.ok(options.every(option => !option.disabled && option.getAttribute("aria-checked") === "false"), "the options are cleared, not locked");
  assert.deepEqual(picked.states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true } });
  pickOption(picked.container, "bowl");
  assert.equal(skip.getAttribute("aria-checked"), "false");
  assert.deepEqual(picked.states.at(-1), { status: "ready", value: { status: "answered", choice: "bowl" } });
  skip.click();
  skip.click();
  assert.deepEqual(picked.states.at(-1), { status: "empty" });
  picked.handle.dispose();

  const typed = mount(write);
  assert.equal(typed.submitRowContainer.childElementCount, 0, "a typed drill has nothing beside Submit");
  const box = typed.container.querySelector("textarea")!;
  assert.ok(box.classList.contains("lh-input"), "the app's own answer text");
  const type = (text: string) => { box.value = text; box.dispatchEvent(new document.defaultView!.Event("input")); };
  type("碗");
  assert.deepEqual(typed.states.at(-1), { status: "ready", value: { status: "answered", text: "碗" } });
  type("I don’t know.");
  assert.deepEqual(typed.states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true } }, "typed, it is sent as not knowing");
  typed.handle.update({ active: true, submission: typed.states.at(-1) as never });
  assert.deepEqual([box.value, box.disabled], ["I don’t know.", false], "the host's echo leaves the typed words alone");
  type("I don't know the word");
  assert.deepEqual(typed.states.at(-1), { status: "ready", value: { status: "answered", text: "I don't know the word" } }, "anything more is an answer to check");
  typed.handle.dispose();

  const restored = mount(write, { status: "ready", value: { status: "answered", dontKnow: true } });
  assert.equal(restored.container.querySelector("textarea")!.value, "I don't know", "given back as the words after a reload");
  restored.handle.dispose();
  const about = mount({ ...write, target: [{ form: "to know", meaning: "to know" }] } as never, { status: "ready", value: { status: "answered", dontKnow: true } });
  const aboutBox = about.container.querySelector("textarea")!;
  assert.deepEqual(about.states.at(-1), { status: "ready", value: { status: "answered", dontKnow: true } }, "saved as not knowing, it stays that, also about \"know\"");
  aboutBox.value = "I don't know."; aboutBox.dispatchEvent(new document.defaultView!.Event("input"));
  assert.deepEqual(about.states.at(-1), { status: "ready", value: { status: "answered", text: "I don't know." } }, "edited, it is an answer");
  about.handle.dispose();

  const submitted = document.createElement("div");
  mountDrillSubmitted(submitted, { chatId: "c1", problemId: "p9", contractVersion: 1, signal: new AbortController().signal,
    input: { statement: "?", payload: { ...write, modelSolution: "碗" } }, submission: { status: "answered", dontKnow: true } } as never, deps);
  assert.equal(submitted.textContent, "Answered “I don't know”.");
  assert.equal(submitted.querySelector("[data-test-learner-answer]"), null);
  const typedReply = document.createElement("div");
  mountDrillSubmitted(typedReply, { chatId: "c1", problemId: "p-write_cued", contractVersion: 1, signal: new AbortController().signal,
    input: { statement: "?", payload: { ...write, modelSolution: "碗" } }, submission: { status: "answered", text: "碗" } } as never, deps);
  assert.equal(typedReply.querySelector("[data-test-learner-answer]")?.textContent, "碗");

  const submittedPick = document.createElement("div");
  mountDrillSubmitted(submittedPick, { chatId: "c1", problemId: "p-read_pick", contractVersion: 1, signal: new AbortController().signal,
    input: { statement: "?", payload: { ...read, modelSolution: "碗" } }, submission: { status: "answered", choice: "cup" } } as never, deps);
  assert.deepEqual(answeredRows(submittedPick).map(row => row.textContent), options.map(row => row.textContent), "the submitted rows keep the order shown while open");
  assert.equal(answeredRows(submittedPick).find(row => row.getAttribute("data-selected") === "true")?.textContent, "cup");
  assert.ok(answeredRows(submittedPick).every(row => !row.hasAttribute("data-correct")), "the tutor, not the card, gives the verdict");
  assert.ok(answeredRows(submittedPick).every(row => !row.hasAttribute("data-letter")), "old saved results carry no letters");
  assert.deepEqual(options.map(row => row.getAttribute("data-letter")), ["A", "B"]);
  const skippedPick = document.createElement("div");
  mountDrillSubmitted(skippedPick, { chatId: "c1", problemId: "p-read_pick", contractVersion: 1, signal: new AbortController().signal,
    input: { statement: "?", payload: { ...read, modelSolution: "碗" } }, submission: { status: "answered", dontKnow: true },
    processing: { result: { optionOrder: { A: 2, B: 1 } } } } as never, deps);
  assert.deepEqual(answeredRows(skippedPick).map(row => [row.textContent, row.getAttribute("data-letter"), row.getAttribute("data-selected")]), [["cup", "A", "false"], ["bowl", "B", "false"]]);
  assert.equal(skippedPick.querySelector(".lh-skipped-answer")?.previousElementSibling?.firstElementChild?.getAttribute("role"), "list", "the skipped line follows the options");
  assert.equal(skippedPick.querySelector(".lh-skipped-answer")?.textContent, "Answered “I don't know”.");
  const lettered = document.createElement("div");
  mountDrillSubmitted(lettered, { chatId: "c1", problemId: "p-read_pick", contractVersion: 1, signal: new AbortController().signal,
    input: { statement: "?", payload: { ...read, modelSolution: "碗" } }, submission: { status: "answered", choice: "cup" },
    processing: { result: { optionOrder: { A: 2, B: 1 } } } } as never, deps);
  assert.deepEqual(answeredRows(lettered).map(row => [row.textContent, row.getAttribute("data-letter")]), [["cup", "A"], ["bowl", "B"]]);
});
