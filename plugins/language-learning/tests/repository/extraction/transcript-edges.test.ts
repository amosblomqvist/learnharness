/** The transcript's odd and boundary inputs: saved messages an edited record or a failed turn can leave, which the
 * extractor must read the same way every time. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { lastAnswer, renderAll, type LhMessage } from "../../../src/repository/extraction/transcript.ts";
import { posed as stamped } from "../practice-messages.ts";

const t = 1_763_200_000_000;
const user = (id: string, content: unknown) => ({ id, role: "user", content, timestamp: t });
const tutor = (id: string, content: unknown[], extra: object = {}) => ({ id, role: "assistant", content, stopReason: "toolUse", timestamp: t, ...extra });
const call = (id: string, name: string, args?: unknown) => ({ type: "toolCall", id, name, ...(args === undefined ? {} : { arguments: args }) });
const result = (id: string, callId: string, toolName: string, details: unknown, isError = false) => ({ id, role: "toolResult", toolCallId: callId, toolName, content: [], details, isError, timestamp: t });
const posedResult = (id: string, callId: string, toolName: string, snapshot: object) => ({ ...result(id, callId, toolName, null), ...stamped(snapshot) });
const posed = (callId: string, typeId: string, payload: unknown) => ({ lhQuestions: { 0: { questionId: `q-${callId}`, typeId, label: "Q", input: { question: "?", payload } } } });
const answer = (callId: string, typeId: string, given: unknown, extra: object = {}) => ({ kind: "plugin-question", questionId: `q-${callId}`, typeId, answer: given, ...extra });
const render = (messages: object[]) => renderAll(messages as unknown as LhMessage[]);
const lines = (messages: object[]) => render(messages).map(m => m.lines);

it("a learner message that is not text, or only spaces, renders nothing; non-text blocks are skipped", () => {
  assert.deepEqual(lines([
    user("u1", [{ type: "text", text: "uno" }, { type: "text", text: "   " }, { type: "image" }, { type: "text", text: 5 }, { type: "text", text: "dos" }]),
    user("u2", ""), user("u3", 42), user("u4", null),
  ]), [["LEARNER [u1] uno", "LEARNER [u1] dos"], [], [], []]);
});

it("a send_to_user from an aborted turn, or with no message, is never shown", () => {
  assert.deepEqual(lines([
    tutor("a1", [call("s1", "send_to_user", { message: "abortado" })], { stopReason: "aborted" }),
    tutor("a2", [call("s2", "send_to_user", { message: "  " }), call("s3", "send_to_user"), call("s4", "send_to_user", { message: 3 })]),
  ]), [[], []]);
});

it("a host question or a problem saved without arguments renders as an empty object", () => {
  const [rendered] = render([tutor("a1", [call("q1", "problem"), call("q2", "quiz")])]);
  assert.deepEqual(rendered!.lines, ["PROBLEM [q1] {}", "QUESTION [q2] (quiz) {}"]);
  assert.equal(rendered!.teacher, false);
});

it("a host answer's thinking falls back to its note only when thinking is missing, and odd fields are left out", () => {
  assert.deepEqual(lines([
    tutor("a1", [call("q1", "ask_user_question", {})]),
    result("r1", "q1", "ask_user_question", { kind: "ask_user_question", note: "nota", correct: true }),
    result("r2", "q1", "ask_user_question", { kind: "quiz", correct: "yes", confidence: "high", thinking: 5, note: "not read" }),
    result("r3", "q1", "ask_user_question", { text: "no kind" }),
  ]).slice(1), [["LEARNER-THINKING [r1] nota", "RESULT [r1] {\"correct\":true}"], [], []]);
});

it("a Listening choice is shown by its option's label, found by value or label; one not among the options is shown as picked", () => {
  const payload = { target: [{ id: 1 }], format: "recall", options: [{ value: "v" }, null, { label: "L", value: "w" }] };
  const rendered = render([
    tutor("a1", [call("c1", "listening_question")], posed("c1", "listening", payload)),
    result("r1", "c1", "listening_question", answer("c1", "listening", { status: "answered", choice: "w" })),
    result("r2", "c1", "listening_question", answer("c1", "listening", { status: "answered", choice: "elsewhere" })),
    result("r3", "c1", "listening_question", answer("c1", "listening", "answered")),
  ]);
  assert.deepEqual(rendered.slice(1).map(m => m.lines), [["ANSWER [r1] to [c1] L"], ["ANSWER [r2] to [c1] elsewhere"], []]);
  assert.equal(rendered[1]!.test?.form, "hear_type");
  assert.equal(rendered[3]!.test, undefined, "an answer that is not answered carries no label");
});

it("a dialogue labels its answer only when all its questions share one format, and reads no answer list that is not a list", () => {
  const dialogue = (formats: unknown[]) => ({ target: [{ id: 2 }], questions: formats.map(format => (typeof format === "string" ? { format, options: [{ label: "Water", value: "agua" }] } : format)) });
  const rendered = render([
    tutor("a1", [call("c1", "listening_probe")], posed("c1", "listening-dialogue", dialogue(["choice", "recall"]))),
    result("r1", "c1", "listening_probe", answer("c1", "listening-dialogue", { status: "answered", answers: [{ choice: "agua" }, { text: "no" }] })),
    tutor("a2", [call("c2", "listening_probe")], posed("c2", "listening-dialogue", dialogue([null, "x", "choice"]))),
    result("r2", "c2", "listening_probe", answer("c2", "listening-dialogue", { status: "answered", answers: [{ choice: "a" }, { text: "b" }, {}] })),
    tutor("a3", [call("c3", "listening_probe")], posed("c3", "listening-dialogue", dialogue(["recall"]))),
    result("r3", "c3", "listening_probe", answer("c3", "listening-dialogue", { status: "answered", answers: "not a list" })),
  ]);
  assert.deepEqual(rendered[1]!.lines, ["ANSWER [r1] to [c1] Water\nno"]);
  assert.equal(rendered[1]!.test, undefined, "a mixed dialogue takes no form");
  assert.deepEqual(rendered[3]!.lines, ["ANSWER [r2] to [c2] a\nb"]);
  assert.equal(rendered[3]!.test, undefined, "questions that are not objects give no format");
  assert.deepEqual(rendered[5]!.lines, []);
});

it("a Listening answer with no audio keeps only the plugin's processing: no thinking, confidence or slow playback", () => {
  const [, rendered] = render([
    tutor("a1", [call("c1", "listening_question")], posed("c1", "listening", { target: [{ id: 1 }], format: "choice" })),
    result("r1", "c1", "listening_question", answer("c1", "listening", { status: "audio_unavailable", playbackRates: [0.75], confidence: 70 }, { thinking: "no audio", grading: { result: { ok: false } } })),
  ]);
  assert.deepEqual(rendered!.lines, ["PROCESSING [r1] {\"ok\":false}"]);
  assert.equal(rendered!.evidenceText, "");
  assert.equal(rendered!.slowPlayback, undefined);
  assert.equal(rendered!.test, undefined);
});

it("a scene reply on a payload that is not an object is still a written construction after correction; its press reads as the marker", () => {
  const [, rendered] = render([
    tutor("a1", [call("c1", "correction_scene")], posed("c1", "correction-scene", null)),
    result("r1", "c1", "correction_scene", answer("c1", "correction-scene", { dontKnow: true }, { readingThinking: "leí" })),
  ]);
  assert.deepEqual(rendered!.lines, ["ANSWER [r1] to [c1] (pressed \"I don't know\")", "LEARNER-THINKING [r1] leí"]);
  assert.deepEqual(rendered!.test, { modality: "wrote", task: "free_recall", form: "construction", type: "lesson", target: undefined });
  assert.equal(rendered!.sceneHelp, "after_correction");
});

it("a side question skips blank and non-text updates and any role but the learner's and the helper's", () => {
  const [rendered] = render([{ id: "s1", role: "custom", customType: "side-question", content: "...", display: false, timestamp: t,
    details: { updates: [{ role: "user", text: "  " }, null, { role: "user", text: 3 }, { role: "system", text: "s" }, { role: "assistant", text: "dog [x](lh-citation://a)" }] } }]);
  assert.deepEqual(rendered!.lines, ["SIDE-HELPER [s1] dog x"]);
  assert.equal(rendered!.evidenceText, "");
});

it("a hinge answer decided by the code goes on its judged entry; an entry with neither id nor form takes no decided answer", () => {
  const payload = { target: [{ form: "菜单" }, { meaning: "only a meaning" }], language: "zh", text: [[{ w: "菜单" }, { w: "面" }]],
    questions: [{ sentence: 0, question: "?", options: [{ label: "A" }], correctAnswer: "A" }, { sentence: 0, question: "?", options: [{ label: "B" }], correctAnswer: "B" }] };
  const envelope = (submission: object, processing: object) => ({ kind: "plugin-problem-submission", problemId: "hp1", typeId: "hinge_reading", submission, thinking: "", processing: { result: processing } });
  const rendered = render([
    tutor("a1", [call("ht1", "hinge_reading", {})]),
    posedResult("r1", "ht1", "hinge_reading", { problemId: "hp1", typeId: "hinge_reading", input: { statement: "S", payload: { ...payload, modelSolution: "M" } } }),
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: "c", display: true, timestamp: t, details: envelope({ status: "answered", question: 1, dontKnow: true }, { question: 1, dontKnow: true, lookedUp: false }) },
    { id: "s2", role: "custom", customType: "plugin-problem-submission", content: "c", display: true, timestamp: t, details: envelope({ status: "answered", question: 2, choice: "B" }, { question: 2, correct: true, lookedUp: true }) },
  ]);
  assert.deepEqual(rendered[2]!.codeAnswer, { claim: "dont_know", quote: "(pressed \"I don't know\")", entry: { form: "菜单" } });
  assert.deepEqual(rendered[2]!.codeObservations?.map(o => [o.entry, o.claim]), [[{ form: "菜单" }, "dont_know"]]);
  assert.equal(rendered[3]!.codeAnswer, undefined);
  assert.equal(rendered[3]!.codeObservations, undefined);
  assert.equal(rendered[3]!.slowPlayback, true, "a looked-up word is help the code sets");
});

it("the last answer: a cancelled plugin question is dismissed, an unheard Listening answer failed, and text typed after a refused question still counts", () => {
  assert.deepEqual(lastAnswer([
    tutor("a1", [call("c1", "typed_question")], posed("c1", "typed", { kind: "recall" })),
    result("r1", "c1", "typed_question", { kind: "plugin-question-cancelled", questionId: "q-c1" }),
    user("u1", "sigo"),
  ] as unknown as LhMessage[]), { status: "dismissed", texts: ["sigo"] });
  assert.deepEqual(lastAnswer([
    tutor("a1", [call("c1", "listening_question")], posed("c1", "listening", { format: "recall" })),
    result("r1", "c1", "listening_question", answer("c1", "listening", { status: "audio_unavailable" })),
  ] as unknown as LhMessage[]), { status: "failed", texts: [] });
  assert.deepEqual(lastAnswer([
    tutor("a1", [call("c1", "correction_scene")], posed("c1", "correction-scene", { moment: "unnatural" })),
    result("r1", "c1", "correction_scene", answer("c1", "correction-scene", { text: "una frase", answers: [{ text: "parte" }, null] }, { thinking: "t" })),
    user("u1", "y luego"),
    tutor("a2", [call("q1", "quiz", {})]),
    result("r2", "q1", "quiz", { kind: "quiz" }, true),
  ] as unknown as LhMessage[]), { status: "answered", texts: ["una frase", "parte", "t", "y luego"] });
});
