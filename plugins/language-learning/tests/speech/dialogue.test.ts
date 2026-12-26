import assert from "node:assert/strict";
import { test } from "node:test";
import { Compile } from "typebox/compile";
import { listeningInstructions } from "../../src/speech/contract.ts";
import {
  dialogueAnswerProblems, roleKey, dialogueAnswerSchema, dialogueDefinition, dialogueInstructions, dialogueProblems, dialogueQuestionSchema,
  gradeDialogue, readDialogueGrading, speakerRole, voicedLines, type DialogueAnswer, type DialoguePayload,
} from "../../src/speech/dialogue-contract.ts";
import { adoptDrafts, dialogueAnswerState, questionsShown, readDrafts } from "../../src/speech/dialogue-editor.ts";
import { lineReplayOffered, lineSpeakers, splitTags } from "../../src/speech/dialogue-views.ts";
import { createPlaybackStore, finished, lineStarted, regenerated, startedAt } from "../../src/speech/playback-state.ts";
import type { ModelInfo, VoiceRef } from "../../src/speech/engine/provider.ts";

const question = Compile(dialogueQuestionSchema);
const answer = Compile(dialogueAnswerSchema);
const v4: ModelInfo = { id: "eleven_v4", label: "Eleven v4", maxTextLength: 5000, languages: ["en", "es"] };
const voices: VoiceRef[] = [
  { voiceId: "v-diego", name: "Diego", labels: { gender: "male", age: "middle_aged", accent: "spanish" } },
  { voiceId: "v-lucia", name: "Lucía", labels: { gender: "female", description: "warm" } },
  { voiceId: "v-bare" },
];
const setup = { model: v4, voices };
const payload: DialoguePayload = {
  target: [],
  language: "es",
  speakers: [{ role: "Waiter", voiceId: "v-diego" }, { role: "Friend", voiceId: "v-lucia" }],
  lines: [
    { speaker: "Waiter", text: "¿Ya saben qué van a pedir?" },
    { speaker: "Friend", text: "[hesitant] Eh… yo solo un agua, gracias." },
    { speaker: "waiter", text: "Claro." },
  ],
  questions: [
    { format: "choice", prompt: "Why does the friend hesitate?", options: [{ label: "She isn't hungry", value: "hungry" }, { label: "She can't afford it", value: "money" }], explanation: "The pause and 'solo'.", correctAnswer: "money" },
    { format: "recall", prompt: "How does the waiter react?", correctAnswer: "Politely, without comment." },
  ],
};

test("dialogue schema: a target, 2–3 speakers, 2+ lines, 1–4 questions; nothing else", () => {
  assert.equal(question.Check(payload), true);
  const four = [...payload.questions, ...payload.questions];
  assert.equal(question.Check({ ...payload, questions: four }), true);
  for (const value of [
    { ...payload, speakers: payload.speakers.slice(0, 1) },
    { ...payload, speakers: [...payload.speakers, { role: "A", voiceId: "a" }, { role: "B", voiceId: "b" }] },
    { ...payload, lines: payload.lines.slice(0, 1) },
    { ...payload, questions: [] },
    { ...payload, questions: [...four, payload.questions[0]] },
    { ...payload, language: "Spanish" },
    { ...payload, transcript: "leak" },
    { ...payload, target: undefined },
    { ...payload, speakers: [{ role: " ", voiceId: "a" }, payload.speakers[1]] },
    { ...payload, speakers: [{ role: "x".repeat(41), voiceId: "a" }, payload.speakers[1]] },
    { ...payload, questions: [{ format: "dictation", prompt: "?", correctAnswer: "x" }] },
  ]) assert.equal(question.Check(value), false, JSON.stringify(value).slice(0, 120));
});

test("a well-formed dialogue has no problems; roles match case-insensitively", () => {
  assert.deepEqual(dialogueProblems(payload, setup), []);
  assert.deepEqual(voicedLines(payload).map(line => line.voiceId), ["v-diego", "v-lucia", "v-diego"]);
  assert.equal(speakerRole(payload, payload.lines[2]!), "Waiter", "shown as written in speakers");
});

test("dialogue validation names each authoring problem", () => {
  const problems = (change: Partial<DialoguePayload>) => dialogueProblems({ ...payload, ...change }, setup).join("\n");
  assert.match(problems({ speakers: [{ role: "Friend", voiceId: "v-diego" }, { role: "friend ", voiceId: "v-lucia" }] }), /role labels must be unique/);
  assert.match(problems({ speakers: [{ role: "Waiter", voiceId: "v-diego" }, { role: "Friend", voiceId: "v-diego" }] }), /needs a different voice/);
  assert.match(problems({ speakers: [{ role: "Waiter", voiceId: "v-diego" }, { role: "Friend", voiceId: "v-gone" }] }), /not one of the dialogue voices\. Valid IDs: "v-diego", "v-lucia", "v-bare"/);
  assert.match(problems({ lines: [...payload.lines, { speaker: "Chef", text: "Hola" }] }), /lines\[3\]\.speaker "Chef" is not one of the speakers/);
  assert.match(problems({ speakers: [...payload.speakers, { role: "Chef", voiceId: "v-bare" }] }), /"Chef" has no lines/);
  assert.match(problems({ lines: [payload.lines[0]!, { speaker: "Friend", text: "a\u0001b" }] }), /lines\[1\]: The spoken text contains control characters/);
  assert.match(problems({ lines: [{ speaker: "Waiter", text: "x".repeat(1500) }, { speaker: "Friend", text: "y".repeat(501) }] }), /2,001 characters; at most 2,000/);
  assert.match(problems({ lines: [payload.lines[0]!, { speaker: "Friend", text: " [laughs] [sighs] " }] }), /lines\[1\] has only audio tags/);
  assert.match(problems({ lines: [payload.lines[0]!, { speaker: "Friend", text: "[laughs] …" }] }), /only audio tags/, "punctuation is not a spoken word");
  assert.deepEqual(problems({ lines: [payload.lines[0]!, { speaker: "Friend", text: "[laughs] Ja" }] }), "");
  assert.deepEqual(problems({ lines: [payload.lines[0]!, { speaker: "Friend", text: "好[laughs]" }] }), "", "any script counts as words");
  assert.match(dialogueProblems({ ...payload, lines: [{ speaker: "Waiter", text: "x".repeat(700) }, { speaker: "Friend", text: "y" }] }, { model: { ...v4, maxTextLength: 600 }, voices }).join(), /at most 600/);
  assert.match(problems({ language: "zh" }), /"zh" is not supported by Eleven v4/);
  assert.deepEqual(dialogueProblems({ ...payload, language: "es-MX" }, setup), [], "region tags use the base code");
  assert.match(problems({ questions: [{ format: "choice", prompt: "?", options: [{ label: "A" }, { label: "B" }], correctAnswer: "C" }] }), /questions\[0\]\.correctAnswer "C" does not match/);
  assert.match(problems({ questions: [{ format: "recall", prompt: "?", correctAnswer: "x", options: [{ label: "A" }] } as never] }), /questions\[0\]: recall questions take no options/);
  assert.match(problems({ questions: [{ format: "choice", prompt: "?", correctAnswer: "x" } as never] }), /questions\[0\]: choice questions need options/);
});

test("dialogue answers: one per question in order, with playback and line replays", () => {
  const good: DialogueAnswer = { status: "answered", answers: [{ choice: "money", confidence: 70 }, { text: "politely" }], playback: { playbackRates: [1], lineReplays: [{ line: 2, count: 2, playbackRates: [0.75] }] } };
  assert.equal(answer.Check(good), true);
  assert.equal(answer.Check({ status: "audio_unavailable" }), true);
  for (const bad of [
    { ...good, playback: { playbackRates: [], lineReplays: [] } },
    { ...good, playback: { playbackRates: [1], lineReplays: [{ line: 0, count: 1, playbackRates: [1] }] } },
    { ...good, answers: [{ choice: "money", text: "both" }] },
    { ...good, answers: [{ text: " " }] },
    { status: "answered", answers: [{ choice: "money", confidence: 70 }] },
    { ...good, answers: [{ choice: "money" }, { text: "politely" }] },
    { ...good, answers: [{ choice: "money", confidence: 60 }, { text: "politely" }] },
  ]) assert.equal(answer.Check(bad), false, JSON.stringify(bad));
  assert.deepEqual(dialogueAnswerProblems(payload, good), []);
  assert.deepEqual(dialogueAnswerProblems(payload, { ...good, answers: [{ choice: "money", confidence: 70 }] } as DialogueAnswer), ["Answer every question."]);
  assert.deepEqual(dialogueAnswerProblems(payload, { ...good, answers: [{ text: "money" }, { choice: "x", confidence: 70 }] } as DialogueAnswer), ["Question 1: choose one of the options.", "Question 2: write your answer."]);
  assert.deepEqual(dialogueAnswerProblems(payload, { ...good, answers: [{ choice: "tea", confidence: 70 }, { text: "x" }] }), ["Question 1: that option is not part of this question."]);
  assert.deepEqual(dialogueAnswerProblems(payload, { ...good, playback: { playbackRates: [1], lineReplays: [{ line: 9, count: 1, playbackRates: [1] }] } }), ["Line 9 is not part of this dialogue."]);
  assert.deepEqual(dialogueAnswerProblems(payload, { status: "audio_unavailable" }), []);
});

test("grading reports a result per question and everything about playback", () => {
  const graded = gradeDialogue(payload, { status: "answered", answers: [{ choice: "hungry", confidence: 70 }, { text: "politely" }], playback: { playbackRates: [1], lineReplays: [{ line: 2, count: 3, playbackRates: [1, 0.75] }] } });
  assert.deepEqual(graded, {
    modality: "listening", kind: "dialogue",
    questions: [{ index: 1, format: "choice", correct: false }, { index: 2, format: "recall" }],
    playbackRates: [1], slowPlaybackUsed: true,
    lineReplays: [{ line: 2, count: 3, playbackRates: [1, 0.75] }],
  });
  assert.deepEqual(readDialogueGrading(graded), { questions: [{ index: 1, correct: false }, { index: 2 }] });
  const unavailable = gradeDialogue(payload, { status: "audio_unavailable" });
  assert.deepEqual(unavailable, { modality: "listening", kind: "dialogue", outcome: "audio_unavailable", assessment: "unassessed" });
  assert.deepEqual(readDialogueGrading(unavailable), { questions: [], outcome: "audio_unavailable" });
  assert.deepEqual(readDialogueGrading("junk"), { questions: [] });
});

test("the editor state is gated on one full playback of the whole dialogue and every answer", () => {
  const store = createPlaybackStore();
  const { questions } = payload;
  assert.deepEqual(dialogueAnswerState(questions, [{}, {}], store.get("q")), { status: "empty" });
  const draft = dialogueAnswerState(questions, [{ choice: "money", confidence: 70 }, {}], store.get("q"));
  assert.deepEqual(draft, { status: "unready", value: { status: "answered", answers: [{ choice: "money", confidence: 70 }, {}], playback: { playbackRates: [], lineReplays: [] } } });
  assert.deepEqual(readDrafts(draft, 2), [{ choice: "money", confidence: 70 }, {}], "drafts survive a remount");
  store.update("q", record => startedAt(record, 1));
  store.update("q", finished);
  assert.equal(dialogueAnswerState(questions, [{ choice: "money", confidence: 70 }, { text: "  " }], store.get("q")).status, "unready", "whitespace is not an answer");
  store.update("q", record => lineStarted(lineStarted(lineStarted(record, 2, 0.75), 2, 1), 1, 1));
  const ready = dialogueAnswerState(questions, [{ choice: "money", confidence: 70 as const }, { text: "Politely" }], store.get("q"));
  assert.deepEqual(ready, { status: "ready", value: { status: "answered", answers: [{ choice: "money", confidence: 70 as const }, { text: "Politely" }], playback: { playbackRates: [1], lineReplays: [{ line: 2, count: 2, playbackRates: [0.75, 1] }, { line: 1, count: 1, playbackRates: [1] }] } } });
  assert.equal(answer.Check((ready as { value: unknown }).value), true, "a ready answer matches the schema");
  store.update("q", record => ({ ...record, audioUnavailable: true }));
  assert.deepEqual(dialogueAnswerState(questions, [{}, {}], store.get("q")), { status: "ready", value: { status: "audio_unavailable" } });
});

test("the host's echo of audio unavailable keeps the dialogue drafts for a later full playback", () => {
  const { questions } = payload;
  const store = createPlaybackStore();
  const drafts = [{ choice: "money", confidence: 70 as const }, { text: "Politely" }];
  // Continue another way: the editor publishes audio_unavailable, and the host echoes it back into update().
  store.update("q", record => ({ ...record, failures: 2, audioUnavailable: true }));
  const echo = dialogueAnswerState(questions, drafts, store.get("q"));
  const kept = adoptDrafts(drafts, echo, questions.length);
  console.log("drafts after the echo:", JSON.stringify(kept));
  assert.deepEqual(kept, drafts);
  // The audio plays after all: the answers come back and can be submitted.
  store.update("q", record => finished(startedAt(record, 1)));
  assert.equal(dialogueAnswerState(questions, kept, store.get("q")).status, "ready");
  assert.deepEqual(adoptDrafts(drafts, { status: "unready", value: { status: "answered", answers: [{ choice: "hungry", confidence: 70 }, {}], playback: {} } }, 2), [{ choice: "hungry", confidence: 70 }, {}], "a real host answer still wins");
  assert.deepEqual(adoptDrafts(drafts, { status: "empty" }, 2), drafts, "an empty echo never clears the drafts");
});

test("transcript tags are split from words without interpreting markup", () => {
  assert.deepEqual(splitTags("[hesitant] Eh… [laughs] vale"), [{ text: "[hesitant]", tag: true }, { text: " Eh… ", tag: false }, { text: "[laughs]", tag: true }, { text: " vale", tag: false }]);
  assert.deepEqual(splitTags("<b>hola</b>"), [{ text: "<b>hola</b>", tag: false }]);
  assert.deepEqual(splitTags("[" + "x".repeat(50) + "] no"), [{ text: "[" + "x".repeat(50) + "] no", tag: false }], "long brackets are words");
  assert.deepEqual(splitTags(""), []);
});

test("dialogue tools, instructions with the voices, and the listening pointer to dialogues", () => {
  assert.equal(dialogueDefinition.id, "listening-dialogue");
  assert.equal(dialogueDefinition.probe.toolName, "dialogue_probe");
  assert.equal(dialogueDefinition.teach.toolName, "dialogue_question");
  const text = dialogueInstructions(v4, voices);
  for (const expected of ["v-diego: Diego (male, middle_aged, spanish)", "v-lucia: Lucía (female, description: warm)", "v-bare: unnamed voice", "Eleven v4", "en, es", "2,000 characters", "never by invented personal names", "never only through a tag", "lineReplays", "audio_unavailable"]) {
    assert.ok(text.includes(expected), expected);
  }
  assert.match(listeningInstructions(v4), /multiple voices and multi-select are not supported/);
  assert.doesNotMatch(listeningInstructions(v4), /use dialogue questions/);
  assert.match(listeningInstructions(v4, { dialogues: true }), /use dialogue questions/);
  // The confidence on picked answers is the last line of both instructions.
  const confidence = "- A picked answer carries `confidence`, how sure the learner said they were: in `answer` for a listening question, and in each picked entry of `answer.answers` for a dialogue question. Read each number like a quiz's confidence.";
  for (const instructions of [listeningInstructions(v4), listeningInstructions(v4, { dialogues: true }), text]) assert.ok(instructions.endsWith(`\n${confidence}`));
});

test("validation caps the line count where the speech service does", () => {
  const many = Array.from({ length: 65 }, (_, index) => ({ speaker: index % 2 ? "Friend" : "Waiter", text: "Sí." }));
  assert.equal(question.Check({ ...payload, lines: many }), false);
  assert.match(dialogueProblems({ ...payload, lines: many }, setup).join(), /65 lines; at most 64/);
  assert.deepEqual(dialogueProblems({ ...payload, lines: many.slice(0, 64) }, setup), []);
});

test("line timings from the bridge are used only when every line has a usable one", async () => {
  const { decodeSegments } = await import("../../src/speech/main.ts");
  assert.deepEqual(decodeSegments({ segments: [{ start: 0, end: 1 }, { start: 1, end: 2 }] }, 2), [{ start: 0, end: 1 }, { start: 1, end: 2 }]);
  assert.deepEqual(decodeSegments({ segments: [{ start: 0, end: 1 }, { start: 2, end: 2 }, { start: 3, end: 4 }] }, 3), [{ start: 0, end: 1 }, null, { start: 3, end: 4 }], "a bad entry only disables its own line");
  assert.deepEqual(decodeSegments({ segments: [{ start: 0, end: 1 }, null] }, 2), [{ start: 0, end: 1 }, null]);
  assert.deepEqual(decodeSegments({ segments: [{ start: 0, end: 1 }] }, 2), [], "count must match the lines");
  assert.deepEqual(decodeSegments({}, 2), []);
});

test("each line maps to its speaker's place in speakers, which picks the speaker's colour", () => {
  assert.deepEqual(lineSpeakers(payload), [0, 1, 0], "roles match like voicedLines: trimmed, any case");
  const odd: DialoguePayload = { ...payload, lines: [...payload.lines, { speaker: "Nobody", text: "?" }] };
  assert.deepEqual(lineSpeakers(odd), [0, 1, 0, undefined], "an unknown role marks no one");
});

test("roles are matched by one rule everywhere: trimmed, any case", () => {
  assert.equal(roleKey("  Waiter "), roleKey("waiter"));
  assert.notEqual(roleKey("Friend 1"), roleKey("Friend 2"));
  const odd: DialoguePayload = { ...payload, lines: [...payload.lines, { speaker: " FRIEND ", text: "Vale." }] };
  assert.deepEqual(lineSpeakers(odd), [0, 1, 0, 1]);
  assert.equal(voicedLines(odd)[3]!.voiceId, "v-lucia");
  assert.equal(speakerRole(odd, odd.lines[3]!), "Friend");
});

test("a new take resets only the full-playback gate; replays, failures and line replays stay", () => {
  const store = createPlaybackStore();
  store.update("q", record => lineStarted(finished(startedAt({ ...record, failures: 1 }, 0.75)), 2, 1));
  const before = store.get("q");
  store.update("q", regenerated);
  assert.deepEqual(store.get("q"), { ...before, completed: false });
  const drafts = [{ choice: "money", confidence: 70 as const }, { text: "Politely" }];
  assert.equal(dialogueAnswerState(payload.questions, drafts, store.get("q")).status, "unready", "submitting needs a full listen to the new take");
  store.update("q", finished);
  assert.equal(dialogueAnswerState(payload.questions, drafts, store.get("q")).status, "ready");
});

test("\"Show questions: after playback\": questions already shown stay shown after a new take", () => {
  const store = createPlaybackStore();
  assert.equal(questionsShown(undefined, store.get("q")), false, "hidden while the preference loads");
  assert.equal(questionsShown("start", store.get("q")), true);
  assert.equal(questionsShown("after_playback", store.get("q")), false);
  store.update("q", record => finished(startedAt(record, 1)));
  assert.equal(questionsShown("after_playback", store.get("q")), true);
  store.update("q", regenerated);
  assert.equal(store.get("q").completed, false);
  assert.equal(questionsShown("after_playback", store.get("q")), true, "still shown");
  assert.equal(questionsShown("after_playback", { ...store.get("other"), audioUnavailable: true }), true);
});

test("single-line replay stays offered after a new take once the learner has listened, like the questions", () => {
  const store = createPlaybackStore();
  assert.equal(lineReplayOffered(store.get("q")), false, "not before the first full playback");
  store.update("q", record => finished(startedAt(record, 1)));
  assert.equal(lineReplayOffered(store.get("q")), true);
  store.update("q", regenerated);
  assert.equal(lineReplayOffered(store.get("q")), true, "still offered after Regenerate");
  assert.equal(dialogueAnswerState(payload.questions, [{ choice: "money", confidence: 70 as const }, { text: "Politely" }], store.get("q")).status, "unready", "submitting still needs the new take");
});
