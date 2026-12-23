import assert from "node:assert/strict";
import { it } from "node:test";
import { Compile } from "typebox/compile";
import { SCENE_LABEL, SCENE_TEACH_TOOL, SCENE_TYPE_ID, learnerPlace, learnerVoice, maxSceneSpeakers, sceneAnswerSchema, sceneCastProblems, sceneDefinition, sceneProblems, sceneQuestionSchema, speakerVoices, type SceneContext, type ScenePayload } from "../../../src/repository/questions/correction-scene.ts";
import { lastAnswer, lastQuestionWasScene, renderAll, type LhMessage } from "../../../src/repository/extraction/transcript.ts";

const question = Compile(sceneQuestionSchema);
const answer = Compile(sceneAnswerSchema);

/** A German lesson: an unnatural answer, then the scene, with its setting and a lead-in. */
const unnatural: ScenePayload = {
  moment: "unnatural", target: [{ form: "Verzögerung" }], language: "de",
  setting: "You work at a garage. Your boss asks about the cars in the workshop.",
  learnerLine: { kind: "wrote", text: "Die Reparatur hatte eine Verzögerung.", awkwardPart: "hatte eine Verzögerung" },
  learnerLineAt: 2,
  speakers: [{ role: "Chefin" }, { role: "Mechaniker" }],
  lines: [
    { speaker: "Chefin", text: "Guten Morgen! Wie sieht es mit dem Golf aus?" },
    { speaker: "Chefin", text: "Der Kunde kommt um zwölf." },
    { speaker: "Mechaniker", text: "Ja, bei der Reparatur kommt es zu einer Verzögerung.", naturalPart: "kommt es zu einer Verzögerung", why: "Natives say es kommt zu einer Verzögerung." },
    { speaker: "Chefin", text: "Gut, dann rufe ich ihn an." },
    { speaker: "Chefin", text: "Und beim Kombi?" },
  ],
  naturalForms: ["es kommt zu einer Verzögerung"],
  turn: "Antworte der Chefin: Auch beim Kombi dauert es länger.",
  correctAnswer: "Auch beim Kombi kommt es zu einer Verzögerung.",
  explanation: "es kommt zu einer Verzögerung.",
};
const unknownWord: ScenePayload = {
  moment: "unknown_word", unknownWord: "met", target: [{ form: "Vorfall" }], language: "de",
  setting: "You work in a warehouse. A colleague tells you about yesterday.",
  learnerLine: { kind: "written_for", text: "Vorfall? Was bedeutet das?" },
  learnerLineAt: 2,
  speakers: [{ role: "Kollegin" }],
  lines: [
    { speaker: "Kollegin", text: "Gestern gab es einen Vorfall im Lager." },
    { speaker: "Kollegin", text: "Zum Glück ist niemand verletzt." },
    { speaker: "Kollegin", text: "Ein Vorfall ist etwas Unangenehmes, das passiert ist.", naturalPart: "Vorfall", why: "der Vorfall: incident." },
    { speaker: "Kollegin", text: "Und was ist heute passiert?" },
  ],
  naturalForms: ["der Vorfall"],
  turn: "Antworte: Heute gab es auch einen Vorfall.",
  correctAnswer: "Heute gab es auch einen Vorfall.",
  explanation: "der Vorfall.",
};
const LAST = "Die Reparatur hatte eine Verzögerung. Das Auto ist noch nicht fertig.";
const fresh: SceneContext = { lastAnswer: { status: "answered", texts: [LAST] }, previousWasScene: false };
const typedOnly = (...texts: string[]): SceneContext => ({ lastAnswer: { status: "answered", texts }, previousWasScene: false });
const check = (payload: ScenePayload, context = fresh, type = "check") => sceneProblems({ type, payload }, context);

it("the scene's payload: a moment, 1–3 targets, the learner's line, other speakers and lines, the natural forms, a turn and a committed reply", () => {
  assert.ok(question.Check(unnatural));
  assert.ok(question.Check(unknownWord));
  assert.ok(question.Check({ ...unnatural, speakers: [{ role: "Chefin", voiceId: "v1" }, { role: "Mechaniker", voiceId: "v2" }], alsoAccepted: ["Beim Kombi kommt es auch zu einer Verzögerung."] }));
  for (const bad of [
    { ...unnatural, moment: "wrong" }, { ...unnatural, target: [] }, { ...unnatural, target: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] },
    { ...unnatural, learnerLine: { ...unnatural.learnerLine, kind: "you" } }, { ...unnatural, learnerLineAt: -1 }, { ...unnatural, speakers: [] },
    { ...unnatural, lines: [] }, { ...unnatural, naturalForms: [] }, { ...unnatural, turn: " " }, { ...unnatural, correctAnswer: undefined },
    { ...unnatural, explanation: undefined }, { ...unnatural, extra: 1 }, { ...unnatural, setting: undefined }, { ...unnatural, setting: " " },
    { ...unknownWord, unknownWord: "forgot" },
  ]) assert.equal(question.Check(bad), false, JSON.stringify(bad));
  assert.ok(answer.Check({ text: "Auch beim Kombi kommt es zu einer Verzögerung." }));
  assert.ok(answer.Check({ dontKnow: true }));
  for (const bad of [{ text: " " }, { dontKnow: false }, {}, { text: "x", playbackRates: [0.75] }]) assert.equal(answer.Check(bad), false, JSON.stringify(bad));
});

it("is one teach question, correction_scene, labelled Scene, with the approved description and no thinking", () => {
  assert.equal(sceneDefinition.id, SCENE_TYPE_ID);
  assert.equal(SCENE_LABEL, "Scene");
  assert.equal(sceneDefinition.label, "Scene");
  assert.equal(sceneDefinition.teach.toolName, SCENE_TEACH_TOOL);
  assert.equal(SCENE_TEACH_TOOL, "correction_scene");
  assert.equal((sceneDefinition as { probe?: unknown }).probe, undefined, "no probe tool");
  assert.equal(sceneDefinition.showThinking, false);
  assert.match(sceneDefinition.teach.description, /^Pose one correction scene while teaching: a real conversation the learner is part of\./);
  assert.match(sceneDefinition.teach.description, /The call ends your turn\.$/);
});

it("accepts a scene whose learner line is found word for word in the last answer, one sentence of several, whitespace aside", () => {
  assert.deepEqual(check(unnatural), []);
  assert.deepEqual(check(unnatural, typedOnly("Die  Reparatur\nhatte eine   Verzögerung. Das Auto ist noch nicht fertig.")), [], "whitespace differences do not count");
  assert.deepEqual(check(unknownWord, typedOnly()), [], "the unknown-word moment quotes nothing");
  assert.deepEqual(check(unnatural, typedOnly("Ich weiß nicht.", LAST)), [], "the thinking note or a plain message may hold the sentence");
});

it("refuses a misquote and shows every text the learner typed, each on its own", () => {
  const misquote = { ...unnatural, learnerLine: { ...unnatural.learnerLine, text: "Die Reparatur hat eine Verzögerung.", awkwardPart: "hat eine Verzögerung" } };
  assert.deepEqual(check(misquote), [`Your last answer does not contain "Die Reparatur hat eine Verzögerung.". Copy the learner's sentence word for word from one of the texts they typed: "${LAST}".`]);
  assert.deepEqual(check(unnatural, typedOnly("die reparatur hatte eine verzögerung.")).length, 1, "case counts");
  const across = typedOnly("Die Reparatur hatte", "eine Verzögerung.");
  assert.deepEqual(check(unnatural, across), [`Your last answer does not contain "Die Reparatur hatte eine Verzögerung.". Copy the learner's sentence word for word from one of the texts they typed: "Die Reparatur hatte", "eine Verzögerung.".`], "a quote never runs across two texts");
  assert.deepEqual(check(unnatural, typedOnly()), ["Your last answer has no text the learner typed, and a picked option is not their sentence. An unnatural-answer scene needs a sentence the learner wrote."]);
});

it("refuses an unnatural-answer scene when the question right before it was dismissed or its audio failed", () => {
  const refusal = "The question before this scene was dismissed or its audio failed, so it has no answer to quote. An unnatural-answer scene quotes the answer to the question right before it.";
  for (const status of ["dismissed", "failed"] as const) assert.deepEqual(check(unnatural, { lastAnswer: { status, texts: [LAST] }, previousWasScene: false }), [refusal], status);
  assert.deepEqual(check(unknownWord, { lastAnswer: { status: "dismissed", texts: [] }, previousWasScene: false }), [], "the unknown-word moment quotes nothing");
});

it("refuses a scene with fewer than two lines before the learner's bubble, or the bubble after the natural line", () => {
  for (const at of [0, 1]) assert.deepEqual(check({ ...unnatural, learnerLineAt: at }), [`At least 2 lines come before the learner's bubble; learnerLineAt is ${at}. Open with the conversation that leads to the learner's line.`]);
  for (const at of [3, 4, 5, 9]) assert.deepEqual(check({ ...unnatural, learnerLineAt: at }), [`The learner's bubble comes before the line with naturalPart, so a native speaker answers it. learnerLineAt is ${at}; the line with naturalPart is lines[2].`], String(at));
});

it("needs to know whether the learner met the unknown word, and in the met case a line before the bubble uses it", () => {
  const { unknownWord: _, ...unsaid } = unknownWord;
  assert.deepEqual(check(unsaid as ScenePayload), ['The unknown-word moment needs unknownWord: "met" or "not_recalled".']);
  const lines = unknownWord.lines.map(line => ({ ...line }));
  lines[0] = { speaker: "Kollegin", text: "Gestern ist im Lager etwas passiert." };
  assert.deepEqual(check({ ...unknownWord, lines }), ['In the "met" case, a line before the learner\'s bubble uses the word, so the learner asks about something just said. No line before the bubble contains "Vorfall".']);
  assert.deepEqual(check({ ...unknownWord, unknownWord: "not_recalled", learnerLine: { kind: "written_for", text: "Wie sagt man, wenn etwas Unangenehmes passiert ist?" }, lines }), [], "not recalled: the word comes after the bubble");
  const later = unknownWord.lines.map(line => ({ ...line }));
  later[0] = { speaker: "Kollegin", text: "vorfall, sagt der Chef." };
  assert.deepEqual(check({ ...unknownWord, lines: later }), [], "letter case does not count here");
  assert.deepEqual(check({ ...unnatural, unknownWord: "met" }), [], "ignored in the unnatural moment");
});

it("the checks on the scene's lines compare case by the scene's language, so \"İyi akşamlar!\" holds iyi in Turkish", () => {
  const turkish: ScenePayload = {
    moment: "unknown_word", unknownWord: "met", target: [{ form: "iyi" }], language: "tr", setting: "You meet a neighbour in the evening.",
    learnerLine: { kind: "written_for", text: "Bu kelime ne demek?" }, learnerLineAt: 2, speakers: [{ role: "Komşu" }],
    lines: [
      { speaker: "Komşu", text: "İyi akşamlar!" },
      { speaker: "Komşu", text: "Nasılsın?" },
      { speaker: "Komşu", text: "Bu iyi demek: good.", naturalPart: "iyi", why: "iyi: good." },
      { speaker: "Komşu", text: "Sen nasılsın?" },
    ],
    naturalForms: ["iyi"], turn: "Cevap ver: iyiyim.", correctAnswer: "İyiyim.", explanation: "iyi.",
  };
  assert.deepEqual(check(turkish), []);
});

it("refuses a cue that holds the committed answer", () => {
  const lines = unnatural.lines.map(line => ({ ...line }));
  lines[4] = { speaker: "Chefin", text: "Und beim Kombi? auch beim Kombi kommt es zu einer Verzögerung!" };
  assert.deepEqual(check({ ...unnatural, lines }), ["The cue holds the answer: lines[4] contains correctAnswer. The cue sets up the learner's reply and never says it."], "letter case and the final mark do not count");
});

it("refuses marked parts that are not in their lines, a missing or second natural line, a marked cue and a learner line of the wrong kind", () => {
  assert.deepEqual(check({ ...unnatural, learnerLine: { ...unnatural.learnerLine, awkwardPart: "hatte Verzögerung" } }), ['learnerLine.awkwardPart "hatte Verzögerung" is not in learnerLine.text.']);
  const lines = unnatural.lines.map(line => ({ ...line }));
  lines[2]!.naturalPart = "kommt zu Verzögerung";
  assert.deepEqual(check({ ...unnatural, lines }), ['lines[2].naturalPart "kommt zu Verzögerung" is not in that line\'s text.']);
  const none = unnatural.lines.map(({ naturalPart: _, why: __, ...line }) => line);
  assert.deepEqual(check({ ...unnatural, lines: none }), ["A correction scene needs one line with naturalPart and why."]);
  const noWhy = unnatural.lines.map(({ why: _, ...line }) => line);
  assert.deepEqual(check({ ...unnatural, lines: noWhy }), ["A correction scene needs one line with naturalPart and why."]);
  const two = unnatural.lines.map(line => ({ ...line }));
  two[0] = { ...two[0]!, naturalPart: "Golf", why: "." };
  assert.deepEqual(check({ ...unnatural, lines: two }), ["A correction scene needs one line with naturalPart and why."]);
  const cue = unnatural.lines.slice(0, 3);
  assert.deepEqual(check({ ...unnatural, lines: cue }), ["The last line is the cue and has no naturalPart."]);
  const kinds = "The unnatural moment needs learnerLine.kind \"wrote\" and an awkwardPart. The unknown-word moment needs learnerLine.kind \"written_for\".";
  assert.deepEqual(check({ ...unnatural, learnerLine: { kind: "wrote", text: unnatural.learnerLine.text } }), [kinds]);
  assert.deepEqual(check({ ...unnatural, learnerLine: { ...unnatural.learnerLine, kind: "written_for" } }), [kinds]);
  assert.deepEqual(check({ ...unknownWord, learnerLine: { ...unknownWord.learnerLine, kind: "wrote" } }), [kinds]);
});

it("refuses a scene right after another scene, any type but check, and a repeated other reply", () => {
  assert.deepEqual(check(unnatural, { ...fresh, previousWasScene: true }), ["The last question was a correction scene. Use another kind of question now."]);
  assert.deepEqual(check(unnatural, fresh, "predict"), ["A correction scene is always a `check`."]);
  assert.deepEqual(check({ ...unnatural, alsoAccepted: [unnatural.correctAnswer] }), [`alsoAccepted[0] repeats "${unnatural.correctAnswer}"; list each other answer once and leave out correctAnswer.`]);
});

it("checks the speakers like a dialogue's: unique roles, known speakers, each speaker speaks, and voices from the scene list when given", () => {
  assert.deepEqual(sceneCastProblems(unnatural, null), []);
  const doubled = { ...unnatural, speakers: [{ role: "Chefin" }, { role: " chefin " }] };
  assert.match(sceneCastProblems(doubled, null).join("\n"), /speakers\[1\]\.role "chefin" is already used; role labels must be unique within a scene,/, "said about a scene");
  const stranger = { ...unnatural, lines: [...unnatural.lines.slice(0, 4), { speaker: "Kunde", text: "Und beim Kombi?" }] };
  assert.match(sceneCastProblems(stranger, null).join("\n"), /lines\[4\]\.speaker "Kunde" is not one of the speakers' roles\./);
  const silent = { ...unnatural, speakers: [...unnatural.speakers, { role: "Kunde" }] };
  assert.match(sceneCastProblems(silent, null).join("\n"), /The speaker "Kunde" has no lines/);
  const voiced = { ...unnatural, speakers: [{ role: "Chefin", voiceId: "v1" }, { role: "Mechaniker", voiceId: "v2" }] };
  assert.deepEqual(sceneCastProblems(voiced, ["v1", "v2"]), []);
  assert.match(sceneCastProblems(voiced, ["v1"]).join("\n"), /speakers\[1\]\.voiceId "v2" is not one of the scene voices\. Valid IDs: "v1"\./);
});

it("gives the learner's line the kept last voice, else a dialogue voice no speaker uses, else the main voice, else none", () => {
  const three = [{ voiceId: "v1" }, { voiceId: "v2" }, { voiceId: "v3" }], two = [{ voiceId: "v1" }, { voiceId: "v2" }];
  assert.equal(learnerVoice(["v1", "v2"], { voices: three }), "v3");
  assert.equal(learnerVoice(["v1"], { voices: three, mainVoiceId: "m" }), "v3", "the kept voice comes first");
  assert.equal(learnerVoice(["v1"], { voices: two }), "v2", "two voices, one speaker: the free one");
  assert.equal(learnerVoice(["v2"], { voices: two, mainVoiceId: "m" }), "v1");
  assert.equal(learnerVoice(["v1", "v2"], { voices: two, mainVoiceId: "m" }), "m", "both taken: the main listening voice");
  assert.equal(learnerVoice(["v1", "v2"], { voices: two, mainVoiceId: "v2" }), null, "the main voice is a speaker's too");
  assert.equal(learnerVoice(["v1", "v2"], { voices: two, mainVoiceId: " " }), null, "no main voice chosen");
  assert.equal(learnerVoice(["v1", "v3"], { voices: three }), "v2", "an old scene whose speaker has the kept voice");
  assert.equal(maxSceneSpeakers({ voices: two }), 1);
  assert.equal(maxSceneSpeakers({ voices: two, mainVoiceId: "m" }), 2);
  assert.equal(maxSceneSpeakers({ voices: two, mainVoiceId: "v1" }), 1);
  assert.equal(maxSceneSpeakers({ voices: three }), 2);
  assert.equal(maxSceneSpeakers({ voices: three, mainVoiceId: "m" }), 2, "the speakers never take the kept voice");
});

const pose = (id: string, typeId: string, name = "correction_scene") => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: 1,
  content: [{ type: "toolCall", id, name, arguments: {} }],
  lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId, label: "x", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: { target: [] } } } } });
const reply = (id: string, typeId: string, value: unknown, name = "correction_scene") => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: name, content: [], isError: false, timestamp: 2,
  details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId, contractVersion: 1, answer: value, answeredAt: "2026-11-27T00:00:00Z" } });
const quiz = (id: string) => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: 1, content: [{ type: "toolCall", id, name: "quiz", arguments: { question: "?" } }] });
const quizAnswer = (id: string, details: object) => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: "quiz", content: [], isError: false, timestamp: 2, details: { kind: "quiz", ...details } });
const user = (id: string, text: string) => ({ id, role: "user", content: text, timestamp: 3 });
const side = (id: string) => ({ id, role: "custom", customType: "side-question", content: "", timestamp: 4, details: { updates: [{ role: "user", text: "Was heißt fertig?" }, { role: "assistant", text: "ready" }] } });
const messages = (...list: object[]) => list as unknown as LhMessage[];

const plugin = (id: string, typeId: string, payload: object = { target: [] }, name = "typed_question") => ({ ...pose(id, typeId, name), lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId, label: "x", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload } } } });
const cancelled = (id: string, name = "typed_question") => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: name, content: [], isError: false, timestamp: 2,
  details: { kind: "plugin-question-cancelled", questionId: `q-${id}`, occurrence: {}, reason: "dismissed" } });

it("reads only what the learner typed in answer to the last question: typed parts, thinking and plain messages, each on its own, never a picked option or a side question", () => {
  assert.deepEqual(lastAnswer(messages()), { status: "none", texts: [] });
  assert.deepEqual(lastAnswer(messages(pose("c1", "typed", "typed_question"), reply("c1", "typed", { text: LAST }, "typed_question"))), { status: "answered", texts: [LAST] });
  assert.deepEqual(lastAnswer(messages(quiz("c2"), quizAnswer("c2", { other: "Die Reparatur hatte eine Verzögerung.", thinking: "Ich war unsicher." }))),
    { status: "answered", texts: ["Die Reparatur hatte eine Verzögerung.", "Ich war unsicher."] });
  assert.deepEqual(lastAnswer(messages(quiz("c2"), quizAnswer("c2", { answers: [{ label: "Die Reparatur hatte eine Verzögerung." }], readingThinking: "逛了逛" }))),
    { status: "answered", texts: ["逛了逛"] }, "a picked option is the tutor's words");
  assert.deepEqual(lastAnswer(messages(quiz("c2"), quizAnswer("c2", { answers: [{ label: "A" }] }), user("u1", "Ich glaube, es war spät."), side("s1"))),
    { status: "answered", texts: ["Ich glaube, es war spät."] });
  const dialogue = { target: [], questions: [{ format: "choice", options: [{ label: "Ein Vorfall" }] }, { format: "recall" }] };
  assert.deepEqual(lastAnswer(messages(plugin("c4", "listening-dialogue", dialogue, "dialogue_question"), reply("c4", "listening-dialogue", { status: "answered", answers: [{ choice: "Ein Vorfall" }, { text: "Es war spät." }] }, "dialogue_question"))),
    { status: "answered", texts: ["Es war spät."] }, "a typed dialogue answer, not its picked option");
});

it("reads the answer to the question right before the scene only, and says when it was dismissed or its audio failed", () => {
  assert.deepEqual(lastAnswer(messages(pose("c1", "typed", "typed_question"), reply("c1", "typed", { text: LAST }, "typed_question"), quiz("c2"), quizAnswer("c2", { dismissed: true }))),
    { status: "dismissed", texts: [] }, "an earlier answer never counts");
  assert.deepEqual(lastAnswer(messages(pose("c1", "typed", "typed_question"), reply("c1", "typed", { text: LAST }, "typed_question"), plugin("c3", "typed"), cancelled("c3"))), { status: "dismissed", texts: [] });
  assert.deepEqual(lastAnswer(messages(plugin("c5", "listening", { target: [] }, "listening_question"), reply("c5", "listening", { status: "audio_unavailable" }, "listening_question"))), { status: "failed", texts: [] });
  assert.deepEqual(lastAnswer(messages(quiz("c2"))), { status: "none", texts: [] }, "posed, not answered yet");
});

it("knows whether the last question posed in the chat was a correction scene", () => {
  assert.equal(lastQuestionWasScene(messages()), false);
  assert.equal(lastQuestionWasScene(messages(pose("c1", SCENE_TYPE_ID), reply("c1", SCENE_TYPE_ID, { text: "x" }))), true);
  assert.equal(lastQuestionWasScene(messages(pose("c1", SCENE_TYPE_ID), reply("c1", SCENE_TYPE_ID, { text: "x" }), user("u1", "ok"))), true, "a chat message is no question");
  assert.equal(lastQuestionWasScene(messages(pose("c1", SCENE_TYPE_ID), reply("c1", SCENE_TYPE_ID, { text: "x" }), quiz("c2"), quizAnswer("c2", { other: "A" }))), false);
  assert.equal(lastQuestionWasScene(messages(pose("c1", SCENE_TYPE_ID), reply("c1", SCENE_TYPE_ID, { text: "x" }), pose("c2", "typed", "typed_question"))), false);
  const refused = { id: "r-c2", role: "toolResult", toolCallId: "c2", toolName: "quiz", content: [], isError: true, timestamp: 2 };
  assert.equal(lastQuestionWasScene(messages(pose("c1", SCENE_TYPE_ID), reply("c1", SCENE_TYPE_ID, { text: "x" }), quiz("c2"), refused)), true, "a quiz the host refused was never posed");
});

it("renders a scene for the extractor as a question; its learner line is context, never evidence, and the reply is a typed sentence with help set by code", () => {
  const posed = { ...pose("c1", SCENE_TYPE_ID), lhQuestions: { "0": { questionId: "q-c1", pluginId: "language-learning", typeId: SCENE_TYPE_ID, label: "Scene", variant: "teach", input: { question: "In der Werkstatt", type: "check", nodeId: "n1", payload: unnatural } } } };
  const unknown = { ...pose("c3", SCENE_TYPE_ID), lhQuestions: { "0": { questionId: "q-c3", pluginId: "language-learning", typeId: SCENE_TYPE_ID, label: "Scene", variant: "teach", input: { question: "Im Lager", type: "check", nodeId: "n1", payload: unknownWord } } } };
  const r = renderAll(messages(posed, reply("c1", SCENE_TYPE_ID, { text: "Auch beim Kombi kommt es zu einer Verzögerung." }), unknown, reply("c3", SCENE_TYPE_ID, { dontKnow: true })));
  const byId = new Map(r.map(m => [m.id, m]));
  assert.match(byId.get("a-c1")!.lines[0]!, /^QUESTION \[c1\] \(Scene\) \{"question":"In der Werkstatt","payload":\{"moment":"unnatural"/);
  assert.equal(byId.get("a-c1")!.evidenceText, "", "the quoted learner line is no new evidence");
  assert.deepEqual(byId.get("a-c1")!.declared, [{ callId: "c1", entries: [{ form: "Verzögerung" }] }]);
  assert.deepEqual(byId.get("r-c1")!.lines, ["ANSWER [r-c1] to [c1] Auch beim Kombi kommt es zu einer Verzögerung."]);
  assert.deepEqual(byId.get("r-c1")!.test, { modality: "wrote", task: "free_recall", form: "construction", type: "lesson", target: [{ form: "Verzögerung" }] });
  assert.equal(byId.get("r-c1")!.sceneHelp, "after_correction");
  assert.deepEqual(byId.get("r-c3")!.lines, ['ANSWER [r-c3] to [c3] (pressed "I don\'t know")']);
  assert.equal(byId.get("r-c3")!.sceneHelp, "primed");
});

it("the learner's line is placed inside the scene: a place before the first line or past the last is moved to the nearest end", () => {
  const lines = [{ speaker: "A", text: "Hola" }, { speaker: "B", text: "¿Qué tal?" }];
  assert.deepEqual([-1, 0, 1, 2, 5].map(learnerLineAt => learnerPlace({ learnerLineAt, lines })), [0, 0, 1, 2, 2]);
});

it("the speakers may use every dialogue voice up to two; from three, the last is kept for the learner", () => {
  const voices = (n: number) => Array.from({ length: n }, (_, i) => ({ voiceId: `v${i + 1}` }));
  assert.deepEqual(speakerVoices(voices(1)).map(v => v.voiceId), ["v1"]);
  assert.deepEqual(speakerVoices(voices(2)).map(v => v.voiceId), ["v1", "v2"]);
  assert.deepEqual(speakerVoices(voices(3)).map(v => v.voiceId), ["v1", "v2"]);
  assert.deepEqual(speakerVoices(voices(4)).map(v => v.voiceId), ["v1", "v2", "v3"]);
});
