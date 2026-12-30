import assert from "node:assert/strict";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { Store } from "../src/repository/store/store.ts";
import { listeningInstructions } from "../src/speech/contract.ts";
import { harness, ID, KEY, speechReady } from "./harness.ts";
import { storageIn } from "./repository/helpers.ts";

// A lesson kind lists every lesson question type, so its tools are offered together.
const LESSON_TOOLS = {
  prober: ["choice_probe", "dialogue_probe", "listening_probe", "typed_probe"],
  teacher: ["choice_prediction", "choice_question", "correction_scene", "dialogue_prediction", "dialogue_question", "listening_prediction", "listening_question", "typed_prediction", "typed_question"],
};

test("one activation registers the speech and repository parts once each", async t => {
  const h = await harness(t, undefined, { languages: ["es"] });
  assert.deepEqual(h.names("handler"), [
    "chat-language", "choose-voice", "dictogloss-listen", "dictogloss-listens", "dictogloss-show", "dictogloss-started", "dictogloss-unlisten", "get-playback", "get-pronunciations", "get-saved-dialogue", "get-saved-speech", "get-settings", "get-status", "hinge-tap", "item-detail", "list-models", "list-voices", "overview", "practice-progress", "practice-results", "process-now",
    "remove-dialogue-voice", "remove-key", "remove-language-voice", "reset-settings", "reset-speech-settings", "save-key", "save-playback", "save-repository-settings", "save-speech-settings", "set-language-voice", "story-lines", "story-start", "story-start-shown",
    "synthesize", "synthesize-dialogue", "word-forms", "word-meanings",
  ]);
  assert.deepEqual(h.names("question"), ["choice", "choice-predict", "correction-scene", "listening", "listening-dialogue", "listening-dialogue-predict", "listening-predict", "typed", "typed-predict"], "the lesson question types with their predictions (no word checklist)");
  assert.deepEqual(h.names("record kind"), ["repository"]);
  assert.deepEqual(h.names("problem"), ["dictogloss", "drill", "hinge_reading", "story_relay"]);
  assert.deepEqual(h.turn(`${ID}:es-practice`, "practice").problemTools, ["dictogloss", "drill", "hinge_reading", "story_relay"]);
  assert.deepEqual(h.turn("practice", "practice").problemTools, [], "never in native practice");
  assert.deepEqual(h.turn(`${ID}:es-lesson`, "prober").questionTools, LESSON_TOOLS.prober);
  assert.deepEqual(h.turn(`${ID}:es-lesson`, "teacher").questionTools, LESSON_TOOLS.teacher);
  assert.deepEqual(h.names("worker").length, 3);
  for (const [kind, set] of h.live) if (kind !== "instructions" && kind !== "tools" && kind !== "listener") assert.equal(h.counts.get(kind), set.size, `${kind} registered once`);
});

test("the renamed settings operations reach their own part", async t => {
  const h = await harness(t);
  const saved = await h.call<{ settings: { languages: string[] } }>("save-repository-settings", { languages: ["es"] });
  assert.deepEqual(saved.settings.languages, ["es"]);
  assert.deepEqual(h.names("session kind"), ["es-lesson", "es-practice"]);
  await h.call("save-key", { apiKey: KEY });
  await h.call("list-models");
  const status = await h.call<{ voiceId: string; ready: boolean }>("save-speech-settings", { voiceId: "voice-1" });
  assert.equal(status.voiceId, "voice-1");
  assert.equal(status.ready, true);
  await assert.rejects(h.call("save-settings", {}), /No handler/);
});

test("cleanup releases everything both parts registered", async t => {
  const h = await harness(t);
  await h.call("save-repository-settings", { languages: ["es", "zh"] });
  await speechReady(h);
  assert.ok(h.size("instructions") > 0);
  h.cleanup();
  for (const [kind, set] of h.live) assert.equal(set.size, 0, `${kind} released`);
  h.cleanup();
});


test("Listening questions and instructions are offered in the language kinds only", async t => {
  const h = await harness(t, undefined, { languages: ["es"] });
  for (const agent of ["prober", "teacher"] as const) {
    assert.deepEqual(h.turn(`${ID}:es-lesson`, agent).questionTools, LESSON_TOOLS[agent], agent);
    assert.deepEqual(h.turn("teach", agent).questionTools, [], `${agent} in a native session`);
    assert.deepEqual(h.turn(`${ID}:fr-lesson`, agent).questionTools, [], `${agent} in a language that is not listed`);
  }
  await speechReady(h);
  const note = (texts: string[]) => texts.filter(text => text.startsWith(listeningInstructions({ id: "eleven_flash_v2_5", label: "Flash v2.5", maxTextLength: 50, languages: ["es"] }).slice(0, 40)));
  assert.equal(note(h.turn(`${ID}:es-lesson`, "prober").notes).length, 1, "the Listening note reaches a language lesson once Ready");
  assert.equal(note(h.turn(`${ID}:es-lesson`, "teacher").notes).length, 1);
  assert.deepEqual(note(h.turn("teach", "prober").notes), [], "and never a native session");
  assert.deepEqual(note(h.turn("teach", "teacher").notes), []);
});

test("Listening questions and instructions follow the languages list", async t => {
  const h = await harness(t, undefined, { languages: ["es"] });
  await speechReady(h);
  await h.call("save-repository-settings", { languages: ["es", "zh"] });
  assert.deepEqual(h.turn(`${ID}:zh-lesson`, "prober").questionTools, LESSON_TOOLS.prober, "a language added later gets them");
  assert.ok(h.turn(`${ID}:zh-lesson`, "teacher").notes.some(text => text.includes("listening_question")));
  await h.call("save-repository-settings", { languages: ["zh"] });
  assert.deepEqual(h.turn(`${ID}:es-lesson`, "prober").questionTools, [], "a removed language loses them");
  assert.ok(!h.turn(`${ID}:es-lesson`, "teacher").notes.some(text => text.includes("listening_question")));
  await h.call("save-repository-settings", { languages: [] });
  for (const kind of [`${ID}:zh-lesson`, "teach"]) {
    assert.deepEqual(h.turn(kind, "prober").questionTools, [], kind);
    assert.ok(!h.turn(kind, "teacher").notes.some(text => text.includes("listening_question")), kind);
  }
  h.cleanup();
  for (const [kind, set] of h.live) assert.equal(set.size, 0, `${kind} released`);
});

const DIALOGUE_VOICES = async (h: Awaited<ReturnType<typeof harness>>, extra: string[] = []) => {
  await h.call("list-voices");
  await h.call("choose-voice", { target: "dialogue", voiceId: "voice-a" });
  await h.call("choose-voice", { target: "dialogue", voiceId: "voice-b" });
  for (const voiceId of extra) await h.call("choose-voice", { target: "dialogue", voiceId });
  await h.call("save-speech-settings", { dialogueModelId: "eleven_v3" });
};

test("hear drills are refused until Text-to-speech is set up; read and write drills are always available", async t => {
  const h = await harness(t, undefined, { languages: ["es"], sessions: { p1: `${ID}:es-practice` } });
  const drill = h.problemTypes.get("drill") as unknown as { validateProblem(context: object): string[] | undefined };
  const pose = (payload: object, modelSolution: string) => drill.validateProblem({ chatId: "p1", contractVersion: 1, input: { statement: "?", payload: { ...payload, modelSolution } } }) ?? [];
  const write = { form: "write_cued", target: [{ form: "casa", meaning: "house" }] };
  const hear = { form: "hear_type", target: [{ form: "casa", meaning: "house" }], audio: { text: "Mi casa.", language: "es" } };
  const dialogue = { form: "hear_type", target: [{ form: "casa", meaning: "house" }], dialogue: { language: "es", speakers: [{ role: "Friend 1", voiceId: "voice-a" }, { role: "Friend 2", voiceId: "voice-b" }],
    lines: [{ speaker: "Friend 1", text: "¿Dónde vives?" }, { speaker: "Friend 2", text: "En mi casa." }] } };
  const both = "¿Dónde vives? En mi casa.";
  assert.deepEqual(pose(write, "casa"), []);
  assert.deepEqual(pose(hear, "Mi casa."), ["Text-to-speech isn't set up, so hear drills are unavailable. Use a read or write form."]);
  await speechReady(h);
  assert.deepEqual(pose(hear, "Mi casa."), []);
  assert.deepEqual(pose({ ...hear, audio: { text: "Mi casa es tu casa, amigo.".repeat(2), language: "es" } }, "Mi casa es tu casa, amigo.".repeat(2)),
    ["audio.text has 52 characters; eleven_flash_v2_5 accepts at most 50."], "the voice model's own limit still applies");
  assert.deepEqual(pose({ ...hear, audio: { text: "Mi casa.", language: "fr" } }, "Mi casa."), ['audio.language "fr" is not supported by eleven_flash_v2_5. Supported codes: es.']);
  assert.deepEqual(pose(dialogue, both), ["Dialogue voices aren't set up, so drill dialogues are unavailable. Use payload.audio with one voice."]);
  await DIALOGUE_VOICES(h);
  assert.deepEqual(pose(dialogue, both), []);
  assert.deepEqual(pose({ ...dialogue, dialogue: { ...dialogue.dialogue, speakers: [{ role: "Friend 1", voiceId: "voice-a" }, { role: "Friend 2", voiceId: "voice-z" }] } }, both),
    ['speakers[1].voiceId "voice-z" is not one of the dialogue voices. Valid IDs: "voice-a", "voice-b".']);
  // A drill dialogue may speak up to 2,000 characters, and never more than the dialogue model allows.
  const longLines = [{ speaker: "Friend 1", text: "¿Dónde vives? ".repeat(55).trim() }, { speaker: "Friend 2", text: "En mi casa. ".repeat(60).trim() }];
  const long = { ...dialogue, dialogue: { ...dialogue.dialogue, lines: longLines } };
  assert.deepEqual(pose(long, longLines.map(line => line.text).join(" ")), [], "1,488 characters: far above one voice's 200");
  const overLines = [...longLines, { speaker: "Friend 1", text: "Vale. ".repeat(86).trim() }];
  assert.deepEqual(pose({ ...dialogue, dialogue: { ...dialogue.dialogue, lines: overLines } }, overLines.map(line => line.text).join(" ")),
    ["The dialogue has 2,003 characters; a drill dialogue speaks at most 2,000.", "The dialogue has 2,003 characters; at most 2,000 are allowed in one dialogue."], "the speech part still checks it against the dialogue model");
  await h.call("remove-key");
  assert.deepEqual(pose(write, "casa"), [], "a text drill stays available");
  assert.deepEqual(pose(hear, "Mi casa."), ["Text-to-speech isn't set up, so hear drills are unavailable. Use a read or write form."]);
});

test("a dictogloss is refused until speech is set up, then checked against the voice model's own limit and languages", async t => {
  const h = await harness(t, undefined, { languages: ["es"], sessions: { p1: `${ID}:es-practice` } });
  const dictogloss = h.problemTypes.get("dictogloss") as unknown as { validateProblem(context: object): string[] | undefined };
  const pose = (text: string, language = "es") => dictogloss.validateProblem({ chatId: "p1", contractVersion: 1,
    input: { statement: "?", payload: { target: [{ form: "casa", meaning: "house" }], passage: { text, language }, modelSolution: text } } }) ?? [];
  assert.deepEqual(pose("Mi casa."), ["Text-to-speech isn't set up, so dictogloss is unavailable. Use a drill in writing."]);
  await speechReady(h);
  assert.deepEqual(pose("Mi casa."), []);
  assert.deepEqual(pose("Mi casa es tu casa, amigo.".repeat(2)), ["passage.text has 52 characters; eleven_flash_v2_5 accepts at most 50."], "the voice model's own limit still applies");
  assert.deepEqual(pose("Mi casa.", "fr"), ['passage.language "fr" is not supported by eleven_flash_v2_5. Supported codes: es.']);
  await h.call("remove-key");
  assert.deepEqual(pose("Mi casa."), ["Text-to-speech isn't set up, so dictogloss is unavailable. Use a drill in writing."]);
});

test("the practice agent hears about drill audio only while Text-to-speech is set up, and about dialogue voices only while they are", async t => {
  const h = await harness(t, undefined, { languages: ["es"] });
  const drillNote = () => h.turn(`${ID}:es-practice`, "practice").notes.filter(text => text.startsWith("Hear drills"));
  assert.deepEqual(drillNote(), []);
  await speechReady(h);
  assert.deepEqual(drillNote(), ["Hear drills (hear_pick and hear_type in the `drill` tool) use the voice model eleven_flash_v2_5; it supports these language codes: es. Keep the spoken text of one drill to at most 50 characters.\nA dictogloss passage (the `dictogloss` tool) uses the same voice model. Keep a passage to at most 50 characters."], "the passage takes the voice model's own limit when it is under 2,000");
  assert.deepEqual(h.turn("practice", "practice").notes.filter(text => text.startsWith("Hear drills")), [], "never in native practice");
  await DIALOGUE_VOICES(h);
  assert.equal(drillNote().length, 1);
  assert.match(drillNote()[0]!, /For a short dialogue in a hear drill, use payload\.dialogue with two or three speakers known by their role in the scene, each with a different one of these voices\. Keep a drill dialogue to at most 2,000 characters:\n {2}- voice-a\n {2}- voice-b$/);
});

/** A data folder whose repository holds one word, answered right once and due since 2020. */
async function dueRepository(t: TestContext, language: string, form: string, meaning: string): Promise<string> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-language-learning-backend-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = await Store.open(storageIn(directory));
  await store.saveBatch("c1", "o1", [{ ref: "a", language, kind: "word", form, form_key: form, meaning }], [{ modality: "read", task: "options",
    help: "none", outcome: "right", claim: null, used_form: form, quote: form, fix: null, chat_id: "c1", message_id: "o1", occurred_at: "2020-01-01T00:00:00.000Z", item_ref: "a" }]);
  return directory;
}

/** The written and heard tests due_items offers next for one word, in one chat of one language kind. */
async function dueLadder(h: Awaited<ReturnType<typeof harness>>, chatId: string, agent: string, kind: string, form: string) {
  const tools = [...h.live.get("tools")!].flatMap(value => (value as { create(context: object): { name: string; execute(id: string, params: object): Promise<{ details: { items: { form: string; next_test: { form: string }; next_heard?: { form: string } }[] } }> }[] })
    .create({ chatId, agent, sessionKindId: `${ID}:${kind}` }));
  const due = tools.find(tool => tool.name === "due_items")!;
  const item = (await due.execute("call", {})).details.items.find(item => item.form === form)!;
  return [item.next_test.form, item.next_heard?.form];
}

test("due_items gives next_heard only while Text-to-speech is set up, and next_test stays written", async t => {
  const directory = await dueRepository(t, "es", "casa", "house");
  const h = await harness(t, directory, { languages: ["es"], sessions: { p1: `${ID}:es-practice` } });
  const next = () => dueLadder(h, "p1", "practice", "es-practice", "casa");
  assert.deepEqual(await next(), ["write_cued", undefined], "no audio: no next_heard");
  await speechReady(h);
  assert.deepEqual(await next(), ["write_cued", "hear_type"], "Text-to-speech set up: next_heard comes back");
  await h.call("remove-key");
  assert.deepEqual(await next(), ["write_cued", undefined]);
});

test("due_items gives no next_heard when the chosen voice model does not speak the session's language", async t => {
  const directory = await dueRepository(t, "zh", "米饭", "rice");
  const h = await harness(t, directory, { languages: ["zh"], sessions: { p1: `${ID}:zh-practice`, l1: `${ID}:zh-lesson` } });
  const next = (chatId: string, agent: string, kind: string) => dueLadder(h, chatId, agent, kind, "米饭");
  await speechReady(h);
  assert.deepEqual(await next("p1", "practice", "zh-practice"), ["write_cued", undefined], "the voice model speaks only es: no next_heard");
  assert.deepEqual(await next("l1", "prober", "zh-lesson"), ["write_cued", undefined], "the prober's ladder too");
});

/** A lesson whose last answer is a typed task answered with `text`: what a correction scene quotes. */
const typedAnswer = (text: string) => [
  { id: "a1", role: "assistant", stopReason: "toolUse", timestamp: 1, content: [{ type: "toolCall", id: "c1", name: "typed_question", arguments: {} }],
    lhQuestions: { "0": { questionId: "q1", pluginId: ID, typeId: "typed", label: "Typed task", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: { kind: "construction", target: [{ form: "café" }], correctAnswer: "Un café, por favor.", explanation: "." } } } } },
  { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "typed_question", content: [], isError: false, timestamp: 2,
    details: { kind: "plugin-question", questionId: "q1", pluginId: ID, typeId: "typed", contractVersion: 1, answer: { text }, answeredAt: "2026-11-27T00:00:00Z" } },
];

const SCENE_NOTE = "Correction scenes (correction_scene)";
const sceneNotes = (h: Awaited<ReturnType<typeof harness>>, kind: string, agent: "prober" | "teacher") => h.turn(kind, agent).notes.filter(text => text.startsWith(SCENE_NOTE));

test("the correction scene is a teach question of the lesson kinds only, with its voice note for the teacher while dialogue voices are set up", async t => {
  const h = await harness(t, undefined, { languages: ["es"] });
  assert.ok(h.turn(`${ID}:es-lesson`, "teacher").questionTools.includes("correction_scene"));
  assert.ok(!h.turn(`${ID}:es-lesson`, "prober").questionTools.includes("correction_scene"), "no probe tool");
  for (const kind of [`${ID}:es-practice`, "teach", "practice", `${ID}:fr-lesson`]) assert.ok(!h.turn(kind, "teacher").questionTools.includes("correction_scene"), kind);
  await h.call("save-key", { apiKey: KEY });
  await h.call("list-models");
  assert.deepEqual(sceneNotes(h, `${ID}:es-lesson`, "teacher"), [], "no voice note before dialogue voices are set up");
  await DIALOGUE_VOICES(h);
  assert.deepEqual(sceneNotes(h, `${ID}:es-lesson`, "teacher"), [
    "Correction scenes (correction_scene) use the dialogue voices. Give each speaker a different one of these voices, by fit for the role:\n  - voice-a\n  - voice-b\nThe app speaks the learner's line in a voice no speaker uses, so cast at most 1 speaker. Keep all lines together, the learner's line included, to at most 2,000 characters.",
  ], "with two voices, both are the scene's, and one stays free for the learner's line");
  await h.call("save-speech-settings", { voiceId: "voice-1" });
  assert.match(sceneNotes(h, `${ID}:es-lesson`, "teacher")[0]!, /so cast at most 2 speakers\./, "the main listening voice can speak the learner's line");
  await h.call("save-speech-settings", { voiceId: "" });
  await h.call("choose-voice", { target: "dialogue", voiceId: "voice-c" });
  assert.deepEqual(sceneNotes(h, `${ID}:es-lesson`, "teacher"), [
    "Correction scenes (correction_scene) use the dialogue voices. Give each speaker a different one of these voices, by fit for the role:\n  - voice-a\n  - voice-b\nThe app speaks the learner's line in a voice no speaker uses, so cast at most 2 speakers. Keep all lines together, the learner's line included, to at most 2,000 characters.",
  ], "with three, the last one is kept for the learner's line");
  for (const [kind, agent] of [[`${ID}:es-lesson`, "prober"], [`${ID}:es-practice`, "teacher"], ["teach", "teacher"]] as const) assert.deepEqual(sceneNotes(h, kind, agent), [], `${kind} ${agent}`);
  h.cleanup();
  for (const [kind, set] of h.live) assert.equal(set.size, 0, `${kind} released`);
});

test("a scene is refused outside a lesson, and checked against the chat's last answer, its target and the scene voices", async t => {
  const LAST = "Quiero un café, por favor. Gracias.";
  const answered = typedAnswer(LAST);
  const h = await harness(t, undefined, { languages: ["es"], sessions: { l1: { kind: `${ID}:es-lesson`, messages: answered }, p1: `${ID}:es-practice` } });
  const scene = h.questionTypes.get("correction-scene") as unknown as { validateQuestion(context: object): string[] | undefined };
  const payload = {
    moment: "unnatural", target: [{ form: "café" }], language: "es", setting: "You are in a bar with a friend.",
    learnerLine: { kind: "wrote", text: "Quiero un café, por favor.", awkwardPart: "Quiero un café" },
    learnerLineAt: 2, speakers: [{ role: "Camarero" }, { role: "Amiga" }],
    lines: [{ speaker: "Camarero", text: "¡Buenas! ¿Qué les pongo?" }, { speaker: "Amiga", text: "Pide tú primero." },
      { speaker: "Camarero", text: "¿Me pone un café? Claro.", naturalPart: "¿Me pone un café?", why: "In a bar people say ¿me pone…?" }, { speaker: "Amiga", text: "¿Y para mí?" }],
    naturalForms: ["¿Me pone un café?"], turn: "Pide un té para tu amiga.", correctAnswer: "¿Me pone un té?", explanation: "¿me pone…?",
  };
  const pose = (chatId: string, value: object, type = "check") => scene.validateQuestion({ chatId, variant: "teach", contractVersion: 1, input: { type, nodeId: "n1", question: "En el bar", payload: value } }) ?? [];
  assert.deepEqual(pose("p1", payload), ["Correction scenes are only available in language lessons."]);
  assert.deepEqual(pose("l1", payload), [], "text only while speech is not set up: no voices needed");
  assert.deepEqual(pose("l1", { ...payload, learnerLine: { ...payload.learnerLine, text: "Quiero un té." , awkwardPart: "Quiero" } }),
    [`Your last answer does not contain "Quiero un té.". Copy the learner's sentence word for word from one of the texts they typed: "${LAST}".`]);
  assert.deepEqual(pose("l1", { ...payload, target: [{ id: 99 }] }), ["id 99 is not a saved item in this language. Use an id from lookup_items or due_items, or declare the word by its dictionary form."]);
  await h.call("save-key", { apiKey: KEY });
  await h.call("list-models");
  await DIALOGUE_VOICES(h, ["voice-c"]);
  assert.deepEqual(pose("l1", payload), [
    'speakers[0].voiceId "" is not one of the scene voices. Valid IDs: "voice-a", "voice-b".',
    'speakers[1].voiceId "" is not one of the scene voices. Valid IDs: "voice-a", "voice-b".',
  ], "with speech set up, every speaker needs a scene voice (said about a scene)");
  const voiced = (a: string, b: string) => ({ ...payload, speakers: [{ role: "Camarero", voiceId: a }, { role: "Amiga", voiceId: b }] });
  assert.deepEqual(pose("l1", voiced("voice-a", "voice-b")), []);
  assert.deepEqual(pose("l1", voiced("voice-a", "voice-c")), ['speakers[1].voiceId "voice-c" is not one of the scene voices. Valid IDs: "voice-a", "voice-b".'], "the learner's voice is kept out");
  // The learner's line is voiced with the scene's lines, so it counts toward the engine's length limit.
  const long = (count: number) => "a".repeat(count);
  const filled = { ...voiced("voice-a", "voice-b"), lines: payload.lines.map((line, index) => (index === 0 ? { ...line, text: long(2000 - 70) } : line)) };
  const spoken = filled.lines.reduce((sum, line) => sum + [...line.text].length, 0);
  assert.ok(spoken <= 2000, "the lines alone fit");
  assert.deepEqual(pose("l1", filled), [`The scene has ${(spoken + [...payload.learnerLine.text].length).toLocaleString("en-US")} characters; at most 2,000 are allowed in one scene.`]);
  assert.deepEqual(pose("l1", { ...voiced("voice-a", "voice-b"), language: "fr" }), ['language "fr" is not supported by eleven_v3. Supported codes: es.']);
});

test("a scene whose speakers leave no voice for the learner's line is refused", async t => {
  const answered = typedAnswer("Quiero un café.");
  const h = await harness(t, undefined, { languages: ["es"], sessions: { l1: { kind: `${ID}:es-lesson`, messages: answered } } });
  const scene = h.questionTypes.get("correction-scene") as unknown as { validateQuestion(context: object): string[] | undefined };
  const cast = (...voices: string[]) => ({
    moment: "unnatural", target: [{ form: "café" }], language: "es", setting: "You are in a bar.",
    learnerLine: { kind: "wrote", text: "Quiero un café.", awkwardPart: "Quiero" }, learnerLineAt: 2,
    speakers: voices.map((voiceId, index) => ({ role: `Rol ${index + 1}`, voiceId })),
    lines: [{ speaker: "Rol 1", text: "¡Hola!" }, { speaker: voices.length > 1 ? "Rol 2" : "Rol 1", text: "¿Qué tomas?" },
      { speaker: "Rol 1", text: "¿Me pone un café?", naturalPart: "¿Me pone un café?", why: "." }, { speaker: "Rol 1", text: "¿Y tu amiga?" }],
    naturalForms: ["¿Me pone un café?"], turn: "Pide un té.", correctAnswer: "¿Me pone un té?", explanation: ".",
  });
  const pose = (value: object) => scene.validateQuestion({ chatId: "l1", variant: "teach", contractVersion: 1, input: { type: "check", nodeId: "n1", question: "En el bar", payload: value } }) ?? [];
  await h.call("save-key", { apiKey: KEY });
  await h.call("list-models");
  await DIALOGUE_VOICES(h);
  assert.deepEqual(pose(cast("voice-a")), [], "two voices, one speaker: the other voice is the learner's");
  assert.deepEqual(pose(cast("voice-a", "voice-b")), ["The speakers use every voice, so none is left for the learner's line. Cast at most 1 speaker."]);
  await h.call("save-speech-settings", { voiceId: "voice-1" });
  assert.deepEqual(pose(cast("voice-a", "voice-b")), [], "the main listening voice is free");
});

test("a session whose removal was asked for has no playback saved, though it is still there", async t => {
  const h = await harness(t, undefined, { sessions: { c1: `${ID}:es-lesson` }, seed: store => store.markRemoving("c1") });
  await h.call("save-playback", { questionId: "q1", chatId: "c1", speed: 0.75, rates: [0.75], lineReplays: [] });
  assert.equal(fs.existsSync(path.join(h.directory, "playback", "c1.q1.json")), false);
});
