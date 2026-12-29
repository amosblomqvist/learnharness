import assert from "node:assert/strict";
import { it } from "node:test";
import { parseDeclared, renderAll, selectBatch, stripCitations, tokensOf, type LhMessage, type RenderedMessage } from "../../../src/repository/extraction/transcript.ts";
import { slowPlaybackUsed } from "../../../src/repository/questions/practice-types.ts";
import { validateExtract } from "../../../src/repository/extraction/workers/extract.ts";
import { fakeConclude, fakePose, fakeSubmit, withFakeType } from "../questions/fake-practice-type.ts";
import { storyConclude, storyPayload, storyPose, storySubmit } from "../questions/story-fixtures.ts";
import { hingeConclude, hingePayload, hingePose, hingeSubmit } from "../questions/hinge-fixtures.ts";
import { dictoglossConclude, dictoglossPayload, dictoglossPose, dictoglossSubmit } from "../questions/dictogloss-fixtures.ts";
import { concluded, dismissed, posed as stamped } from "../practice-messages.ts";

const t = 1_700_000_000_000;
/** What a host batch of these messages extracts (null: nothing yet). */
const select = (all: RenderedMessage[], batch: { id: string }[]) => selectBatch(all, new Set(batch.map(m => m.id)));
const selected = (all: RenderedMessage[], batch: { id: string }[]) => select(all, batch)?.messages.map(m => m.id) ?? [];
const msgs = [
  { id: "u1", role: "user", content: "¿Cómo se dice [house](lh-citation://v1/x)?", timestamp: t },
  { id: "a1", role: "assistant", content: [
    { type: "thinking", thinking: "secret" },
    { type: "text", text: "Se dice casa." },
    { type: "toolCall", id: "q1", name: "quiz", arguments: { question: "Translate: house", options: ["casa", "caza"] } },
  ], stopReason: "toolUse", timestamp: t + 1 },
  { id: "r1", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "{\"kind\":\"quiz\",\"answers\":[{\"index\":1,\"label\":\"caza\"}],\"correct\":false}" }],
    details: { kind: "quiz", questionText: "Translate: house", dontKnow: false, answers: [{ index: 1, label: "caza" }], correct: false, answeredAt: "2026-11-15T00:00:00Z" }, isError: false, timestamp: t + 2 },
  { id: "u2", role: "user", content: [{ type: "text", text: "Oops, casa." }, { type: "image", data: "", mimeType: "image/png" }], timestamp: t + 3 },
  { id: "a2", role: "assistant", content: [{ type: "toolCall", id: "s1", name: "send_to_user", arguments: { message: "failed send" } }], stopReason: "error", timestamp: t + 4 },
  { id: "c1", role: "custom", customType: "compaction", content: "summary", display: true, details: {}, timestamp: t + 5 },
  { id: "p1", role: "custom", customType: "practice-thinking", content: "Creo que es casa", display: true, details: {}, timestamp: t + 6 },
  { id: "p2", role: "custom", customType: "plugin-problem-submission", content: "Mi casa es grande", display: true, details: {}, timestamp: t + 7 },
  { id: "s2", role: "custom", customType: "side-question", content: "...", display: false,
    details: { threadId: "th", updates: [{ id: "x", role: "user", text: "what is perro?" }, { id: "y", role: "assistant", text: "dog" }] }, timestamp: t + 8 },
] as unknown as LhMessage[];

it("renders each message kind", () => {
  const r = renderAll(msgs);
  assert.deepEqual(r.map(m => m.lines), [
    ["LEARNER [u1] ¿Cómo se dice house?"],
    ["TEACHER [a1] Se dice casa.", "QUESTION [q1] (quiz) {\"question\":\"Translate: house\",\"options\":[\"casa\",\"caza\"]}"],
    ["ANSWER [r1] to [q1] caza", "RESULT [r1] {\"correct\":false}"],
    ["LEARNER [u2] Oops, casa."],
    [],
    [],
    ["LEARNER-THINKING [p1] Creo que es casa"],
    ["SUBMISSION [p2] Mi casa es grande"],
    ["SIDE-LEARNER [s2] what is perro?", "SIDE-HELPER [s2] dog"],
  ]);
  assert.equal(r[1]!.evidenceText, "");
  assert.equal(r[8]!.evidenceText, "what is perro?");
  assert.equal(stripCitations("[a](lh-citation://v1/b) c"), "a c");
});

it("extracts up to the batch's last teacher message and adds read-only context", () => {
  const r = renderAll(msgs);
  assert.deepEqual(selected(r, r), ["u1", "a1"]); // the rest waits for a reply
  const chat = renderAll(Array.from({ length: 12 }, (_, i) => i % 2 === 0
    ? { id: `u${i}`, role: "user", content: `learner message number ${i}`, timestamp: t }
    : { id: `a${i}`, role: "assistant", content: [{ type: "text", text: `teacher reply ${i}` }], stopReason: "stop", timestamp: t }) as unknown as LhMessage[]);
  const last = select(chat, chat.slice(10))!;
  assert.deepEqual(last.messages.map(m => m.id), ["u10", "a11"]);
  assert.ok(last.context.length > 0 && last.context.length <= 4);
  assert.ok(last.context.every(m => !last.messages.includes(m)));
});

// ─── Cut rule: a host batch can end anywhere; the open tail goes into the next one ───
const L = (id: string, text: string, ts = t) => ({ id, role: "user", content: text, timestamp: ts });
const T = (id: string, text: string, ts = t) => ({ id, role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: ts });

it("ends at the batch's last teacher message and carries the rest into the next batch (L,T,L | T)", () => {
  const r = renderAll([L("u1", "uno uno uno"), T("a1", "dos dos dos"), L("u2", "tres tres tr"), T("a2", "cuatro cuatr")] as unknown as LhMessage[]);
  assert.deepEqual(selected(r, r.slice(0, 3)), ["u1", "a1"]);
  assert.deepEqual(selected(r, r.slice(3)), ["u2", "a2"]);
});

it("extracts nothing from a batch without a teacher message, and all of it with the next one", () => {
  const r = renderAll([L("u1", "a long learner message with many words"), L("u2", "and another long learner message"), T("a1", "reply"), L("u3", "next")] as unknown as LhMessage[]);
  assert.equal(select(r, r.slice(0, 2)), null);
  assert.deepEqual(selected(r, r.slice(2)), ["u1", "u2", "a1"]);
  assert.equal(select(r, r.slice(3)), null, "a trailing learner message waits");
});

it("never cuts between a quiz answer and the reply, even across empty messages", () => {
  const r = renderAll([
    { id: "a0", role: "assistant", content: [{ type: "text", text: "Let's check." }], stopReason: "stop", timestamp: t },
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "house?" } }], stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "{\"kind\":\"explain\",\"text\":\"casa\"}" }],
      details: { kind: "explain", questionText: "house?", dontKnow: false, answers: [], text: "casa", answeredAt: "2026-11-15T00:00:00Z" }, isError: false, timestamp: t },
    { id: "c1", role: "custom", customType: "compaction", content: "summary", display: true, details: {}, timestamp: t },
    { id: "a2", role: "assistant", content: [{ type: "thinking", thinking: "hidden" }], stopReason: "stop", timestamp: t },
    { id: "a3", role: "assistant", content: [{ type: "text", text: "Right, casa." }], stopReason: "stop", timestamp: t },
  ] as unknown as LhMessage[]);
  for (let cut = 1; cut < r.length; cut++) {
    const first = selected(r, r.slice(0, cut)), second = selected(r, r.slice(cut));
    for (const part of [first, second]) if (part.length) assert.ok(["a0", "a3"].includes(part.at(-1)!), `cut after ${cut}: ends at ${part.at(-1)}`);
    assert.deepEqual([...first, ...second], r.map(m => m.id), `cut after ${cut}: every message once`);
  }
  // Without the reply, nothing after the question is extracted.
  assert.deepEqual(selected(r.slice(0, 5), r.slice(0, 5)), ["a0"]);
});

// ─── Practice: verdicts, plugin-posed problems, processing ─────────────
const verdict = { outcome: "solvedWithHints", verdict: "Right after one hint on the person.", rung: "R1", missClass: "execution", retest: true };
const drillPose = () => {
  const input = { statement: "Translate: I went", payload: { form: "write_free", target: [{ form: "ir" }], modelSolution: "Fui" } };
  return [
    { id: "a0", role: "assistant", content: [{ type: "toolCall", id: "p1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: t },
    { id: "r0", role: "toolResult", toolCallId: "p1", toolName: "drill", content: [], isError: false, timestamp: t, ...stamped({ problemId: "pp1", typeId: "drill", input }) },
  ];
};

it("renders an accepted conclusion and a dismissal as VERDICT context lines that close a batch", () => {
  const refused = concluded("pp1", verdict, { call: "a2", result: "r2", toolCall: "k2" }, t);
  const r = renderAll([
    ...drillPose(),
    L("u1", "Yo fui"),
    ...concluded("pp1", verdict, { call: "a1", result: "r1", toolCall: "k1" }, t),
    refused[0]!, { ...refused[1]!, isError: true, details: {}, lhPracticeClose: undefined },
    dismissed("d1", "pp2", t),
    concluded("pp1", verdict, { call: "a4", result: "r4", toolCall: "k4" }, t)[0]!,
  ] as unknown as LhMessage[]);
  const byId = Object.fromEntries(r.map(m => [m.id, m]));
  assert.deepEqual(byId.r1!.lines, ['VERDICT [k1] {"outcome":"solvedWithHints","verdict":"Right after one hint on the person.","rung":"R1","missClass":"execution"}']);
  assert.equal(byId.r1!.evidenceText, "");
  assert.equal(byId.r1!.teacher, true);
  assert.equal(byId.r1!.verdict, true);
  assert.deepEqual(byId.a1!.lines, []); // the call itself says nothing
  assert.deepEqual(byId.r2!.lines, []); // refused conclusion
  assert.deepEqual(byId.d1!.lines, ['VERDICT [d1] {"outcome":"dismissed"}']);
  assert.deepEqual(byId.a4!.lines, []); // no result yet
  assert.equal(byId.d1!.verdict, true);
  assert.deepEqual(select(r, r.slice(0, 5))!.messages.at(-1)!.id, "r1");
});

it("renders plugin-posed problems and processing results as context only", () => {
  const input = { statement: "Listen and type what you hear.", payload: { audio: "PAYLOAD-SECRET", modelSolution: "Voy al mercado" } };
  const snapshot = { protocolVersion: 1, problemId: "pp1", pluginId: "some-plugin", typeId: "dictation", label: "Dictation", contractVersion: 1, input,
    problemSchema: {}, submissionSchema: {}, requiresSubmissionRefinement: false, requiresProcessing: true };
  const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "some-plugin", typeId: "dictation", contractVersion: 1,
    submission: "voy al mercado", thinking: "creo que es mercado", processing: { result: { score: "PROCESSING-SECRET" } }, submittedAt: "2026-11-18T00:00:00Z" };
  const r = renderAll([
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "dictation_problem", arguments: { anything: "MODEL-ARGS" } }], stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "dictation_problem", content: [{ type: "text", text: "Problem posed" }], ...stamped(snapshot), isError: false, timestamp: t },
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: t },
  ] as unknown as LhMessage[]);
  assert.deepEqual(r[0]!.lines, [`PROBLEM [c1] ${JSON.stringify({ statement: input.statement, payload: input.payload })}`]);
  assert.deepEqual(r[2]!.lines, ["SUBMISSION [s1] voy al mercado", "LEARNER-THINKING [s1] creo que es mercado", 'PROCESSING [s1] {"score":"PROCESSING-SECRET"}']);
  assert.equal(r[2]!.evidenceText, "voy al mercado\ncreo que es mercado");
  // Plugin-supplied text can never be quoted as evidence.
  const evidence = Object.fromEntries(r.filter(m => m.evidenceText).map(m => [m.id, m.evidenceText]));
  for (const quote of ["PROCESSING-SECRET", "PAYLOAD-SECRET", "Voy al mercado"]) {
    const item = { kind: "expression", form: "ir al mercado", meaning: "go to the market", basis: "tested",
      observations: [{ message_id: "s1", modality: "heard", task: "free_recall", help: "none", outcome: "right", used_form: quote, quote }] };
    assert.throws(() => validateExtract({ items: [item] }, { language: "es", languageName: "Spanish", candidateIds: [], evidence }), /copied exactly/, quote);
  }
});

// ─── Questions registered by plugins ────────────────────────────────────
it("renders a plugin question as context and only the learner's answer as evidence", () => {
  const occurrence = { messageId: "a1", contentIndex: 1, toolCallId: "c1", toolName: "word_question" };
  const snapshot = { protocolVersion: 2, requiresGrading: true, questionId: "q1", occurrence, pluginId: "some-plugin", typeId: "word", label: "Word", variant: "teach",
    contractVersion: 1, input: { question: "QUESTION-SECRET: how do you say house?", payload: { hint: "PAYLOAD-SECRET" } }, questionSchema: {}, answerSchema: {},
    showThinking: true, requiresAnswerRefinement: false };
  const envelope = { kind: "plugin-question", questionId: "q1", pluginId: "some-plugin", typeId: "word", contractVersion: 1,
    answer: { text: "la casa", choice: 2 }, thinking: "creo que casa", grading: { result: { feedback: "GRADING-SECRET" } }, answeredAt: "2026-11-18T00:00:00Z" };
  const r = renderAll([
    { id: "a1", role: "assistant", content: [{ type: "text", text: "Una pregunta." }, { type: "toolCall", id: "c1", name: "word_question", arguments: { raw: "ARGS" } }],
      lhQuestions: { "1": snapshot }, stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "word_question", lhQuestionOccurrence: occurrence,
      content: [{ type: "text", text: "Answer: la casa. Grading: GRADING-SECRET" }], details: envelope, isError: false, timestamp: t },
    T("a2", "¡Bien!"),
  ] as unknown as LhMessage[]);
  assert.deepEqual(r[0]!.lines, ["TEACHER [a1] Una pregunta.",
    `QUESTION [c1] (Word) ${JSON.stringify({ question: snapshot.input.question, payload: snapshot.input.payload })}`]);
  assert.deepEqual(r[1]!.lines, ["ANSWER [r1] to [c1] la casa", "LEARNER-THINKING [r1] creo que casa", 'PROCESSING [r1] {"feedback":"GRADING-SECRET"}']);
  assert.equal(r[1]!.evidenceText, "la casa\ncreo que casa");
  assert.deepEqual(selected(r, r.slice(0, 2)), ["a1"], "the answer waits for the reply like any learner message");
  assert.deepEqual(selected(r, r.slice(2)), ["r1", "a2"]);
  const evidence = Object.fromEntries(r.filter(m => m.evidenceText).map(m => [m.id, m.evidenceText]));
  for (const quote of ["GRADING-SECRET", "PAYLOAD-SECRET", "QUESTION-SECRET", "Grading"]) {
    const item = { kind: "word", form: "casa", meaning: "house", basis: "tested",
      observations: [{ message_id: "r1", modality: "wrote", task: "cued_recall", help: "none", outcome: "right", used_form: quote, quote }] };
    assert.throws(() => validateExtract({ items: [item] }, { language: "es", languageName: "Spanish", candidateIds: [], evidence }), /copied exactly/, quote);
  }
});

it("skips plugin question attempts that were never posed, failed answers and cancellations", () => {
  const occurrence = { messageId: "a1", contentIndex: 0, toolCallId: "c1", toolName: "word_question" };
  const attempt = { protocolVersion: 1, pluginId: "some-plugin", typeId: "word", label: "Word", variant: "teach" };
  const r = renderAll([
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "word_question", arguments: {} }], lhQuestions: { "0": attempt }, stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "word_question", lhQuestionOccurrence: occurrence, content: [],
      details: { kind: "plugin-question", questionId: "q1", answer: "casa" }, isError: false, timestamp: t },
    { id: "r2", role: "toolResult", toolCallId: "c9", toolName: "word_question", content: [], details: { kind: "plugin-question", questionId: "q9", answer: "casa" }, isError: true, timestamp: t },
    { id: "r3", role: "toolResult", toolCallId: "c8", toolName: "word_question", content: [], details: { kind: "plugin-question-cancelled", questionId: "q8" }, isError: false, timestamp: t },
  ] as unknown as LhMessage[]);
  assert.deepEqual(r.map(m => m.lines), [[], [], [], []]);
});

it("reads the learner's thinking without the host's label", () => {
  // Host shape: newThinkingMessage (src/core/native-messages.ts:361): content is `${THINKING_LABEL}:\n${text}`, details is { problemCallId, text }.
  const r = renderAll([{ id: "p1", role: "custom", customType: "practice-thinking", content: "Your thinking:\nCreo que es casa", display: true,
    details: { problemCallId: "p0", text: "Creo que es casa" }, timestamp: t }] as unknown as LhMessage[]);
  console.log("evidence text:", JSON.stringify(r[0]!.evidenceText));
  assert.equal(r[0]!.evidenceText, "Creo que es casa");
  assert.deepEqual(r[0]!.lines, ["LEARNER-THINKING [p1] Creo que es casa"]);
});

// Host shape: newAnswerResult (src/core/native-messages.ts) saves JSON.stringify(compactAnswerForModel(answer)) as the
// content and the full QuestionAnswerData (src/core/question-core.ts) as details.
const nativeAnswer = (id: string, callId: string, tool: string, details: Record<string, unknown>, compact: Record<string, unknown> = {}) =>
  ({ id, role: "toolResult", toolCallId: callId, toolName: tool, content: [{ type: "text", text: JSON.stringify({ kind: details.kind, ...compact }) }], details, isError: false, timestamp: t });

it("reads a typed answer from details, so the learner's words can be quoted exactly", () => {
  const text = '他说"你好"\n然后就走了';
  const [m] = renderAll([nativeAnswer("r1", "q1", "explain",
    { kind: "explain", questionText: "用“说”造一个句子", dontKnow: false, answers: [], text, thinking: "应该用过去的事", readingThinking: "“说”后面加引号", answeredAt: "2026-11-19T00:00:00Z" },
    { text, thinking: "应该用过去的事" })] as unknown as LhMessage[]);
  assert.deepEqual(m!.lines, [
    'ANSWER [r1] to [q1] 他说"你好"\n然后就走了',
    "LEARNER-THINKING [r1] 应该用过去的事",
    "LEARNER-THINKING [r1] “说”后面加引号",
  ]);
  assert.ok(m!.evidenceText.includes(text));
  const item = { kind: "word", form: "说", meaning: "say", basis: "tested",
    observations: [{ message_id: "r1", modality: "wrote", task: "free_recall", help: "none", outcome: "right", used_form: "说", quote: '他说"你好"\n然后' }] };
  assert.doesNotThrow(() => validateExtract({ items: [item] }, { language: "zh", languageName: "Chinese", candidateIds: [], evidence: { r1: m!.evidenceText } }));
});

it("shows picked options as evidence and the host's grading as a context-only RESULT line", () => {
  const [m] = renderAll([nativeAnswer("r1", "q1", "quiz",
    { kind: "quiz", questionText: "房子 是什么意思?", options: [{ index: 0, label: "horse" }, { index: 1, label: "house" }], dontKnow: false,
      answers: [{ index: 1, label: "house" }], other: "或者 home", correct: true, confidence: 80, correctIndices: [1], explanation: "房子 = house", answeredAt: "2026-11-19T00:00:00Z" },
    { answers: [{ index: 1, label: "house" }], correct: true, confidence: 80 })] as unknown as LhMessage[]);
  assert.deepEqual(m!.lines, [
    "ANSWER [r1] to [q1] house",
    "ANSWER [r1] to [q1] 或者 home",
    'RESULT [r1] {"correct":true,"confidence":80}',
  ]);
  assert.equal(m!.evidenceText, "house\n或者 home", "the grading can't be quoted");
});

it("turns a press of \"I don't know\" into a marker the extractor can quote", () => {
  const [m] = renderAll([nativeAnswer("r1", "q1", "quiz",
    { kind: "quiz", questionText: "房子 是什么意思?", dontKnow: true, answers: [], correct: false, answeredAt: "2026-11-19T00:00:00Z" }, { dontKnow: true })] as unknown as LhMessage[]);
  assert.deepEqual(m!.lines, ['ANSWER [r1] to [q1] (pressed "I don\'t know")']);
  assert.equal(m!.evidenceText, '(pressed "I don\'t know")');
});

it("renders nothing for a question result that has no saved answer", () => {
  const [m] = renderAll([{ id: "r1", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "Question posed" }], details: null, isError: false, timestamp: t }] as unknown as LhMessage[]);
  assert.deepEqual(m!.lines, []);
  assert.equal(m!.evidenceText, "");
});

it("counts a Chinese, Japanese or Korean character as one token and other text as four characters per token", () => {
  assert.equal(tokensOf(["abcdefgh"]), 2);
  assert.equal(tokensOf(["我昨天去商店买了三个苹果"]), 12);
  assert.equal(tokensOf(["ひらがな", "カタカナ"]), 9, "eight kana and the line break");
  assert.equal(tokensOf(["한국어"]), 3);
  assert.equal(tokensOf(["我喜欢 apples"]), 5, "three characters, then ' apples' is seven characters");
});

// ─── Declared items and the drill's due list ───────────────────────────
const call = (msgId: string, callId: string, name: string, args: object) =>
  ({ id: msgId, role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }], stopReason: "toolUse", timestamp: t });
const posed = (msgId: string, callId: string, name: string, isError = false) =>
  ({ id: msgId, role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text: isError ? "Invalid tool input" : "posed" }], details: null, isError, timestamp: t });

it("reads target from each host question and problem tool", () => {
  const target = [{ id: 12 }, { form: "ir" }];
  const r = renderAll(["quiz", "probe", "explain", "recall", "problem", "ask_user_question"].map((name, i) => call(`a${i}`, `c${i}`, name, { question: "?", target })) as unknown as LhMessage[]);
  assert.deepEqual(r.map(m => m.declared), [0, 1, 2, 3, 4].map(i => [{ callId: `c${i}`, entries: target }]).concat([[]]));
  assert.ok(r[4]!.lines[0]!.includes('"target":[{"id":12},{"form":"ir"}]'), "the extractor sees the field as written");
  assert.deepEqual(parseDeclared([{ id: 12 }, { form: " ir " }, { id: "7" }, { form: "" }, "x", null, { id: 3, form: "y" }]), { ids: [12, 3], forms: ["ir"], newForms: [] });
  assert.deepEqual(parseDeclared("nope"), { ids: [], forms: [], newForms: [] });
  assert.deepEqual(parseDeclared([{ form: " ذهب ", meaning: "gold", new: true }, { form: "ذهب", new: "yes" }]), { ids: [], forms: ["ذهب", "ذهب"], newForms: ["ذهب"] }, "a form marked new stays in forms too");
});

it("renders and declares nothing for a question the host refused", () => {
  const r = renderAll([
    call("a1", "q1", "quiz", { question: "?", target: [{ id: 99 }] }), posed("r1", "q1", "quiz", true),
    call("a2", "p1", "problem", { statement: "Say: I went", target: [{ id: 99 }] }), posed("r2", "p1", "problem", true),
    call("a3", "q2", "quiz", { question: "?", target: [{ id: 12 }] }), // no result yet: still rendered
  ] as unknown as LhMessage[]);
  assert.deepEqual(r.map(m => [m.lines.length, m.declared.length]), [[0, 0], [0, 0], [0, 0], [0, 0], [1, 1]]);
});

it("lists the ids a successful due_items call handed out, and nothing from a plugin-posed problem", () => {
  const due = (id: string, isError: boolean, items: unknown) =>
    ({ id, role: "toolResult", toolCallId: `d${id}`, toolName: "due_items", content: [{ type: "text", text: "{}" }], details: { items }, isError, timestamp: t });
  const r = renderAll([
    due("r1", false, [{ id: 4, form: "ir" }, { id: 9, form: "ser" }, { form: "x" }]),
    due("r2", true, [{ id: 5 }]),
    due("r3", false, "broken"),
    call("a1", "c1", "dictation_problem", { target: [{ id: 4 }] }),
    { id: "r4", role: "toolResult", toolCallId: "c1", toolName: "dictation_problem", content: [], ...stamped({ input: { statement: "s" } }), isError: false, timestamp: t },
  ] as unknown as LhMessage[]);
  assert.deepEqual(r.map(m => m.handedOut), [[4, 9], [], [], [], []]);
  assert.deepEqual(r.map(m => m.lines.length), [0, 0, 0, 1, 0]);
  assert.deepEqual(r.flatMap(m => m.declared), []);
});

it("reads the declared target of a posed plugin question from its payload", () => {
  const payload = { audio: { text: "una casa", language: "es" }, format: "recall", correctAnswer: "a house", target: [{ id: 7 }, { form: "una" }] };
  const posed: LhMessage = { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "call_l", name: "listening_probe", arguments: { question: "What did you hear?", payload } }],
    stopReason: "toolUse", timestamp: 1, lhQuestions: { "0": { questionId: "q1", label: "Listening", input: { question: "What did you hear?", payload } } } } as never;
  const noTarget: LhMessage = { id: "a2", role: "assistant", content: [{ type: "toolCall", id: "call_m", name: "listening_probe", arguments: {} }],
    stopReason: "toolUse", timestamp: 2, lhQuestions: { "0": { questionId: "q2", label: "Listening", input: { question: "?", payload: { audio: { text: "sí", language: "es" } } } } } } as never;
  const [first, second] = renderAll([posed, noTarget]);
  assert.deepEqual(first!.declared, [{ callId: "call_l", entries: [{ id: 7 }, { form: "una" }] }]);
  assert.deepEqual(second!.declared, []);
});

// ─── Listening answers as the learner saw them ──────────────────────────
it("renders a Listening answer as the picked option's label, never its value, status or playback", () => {
  const pose = (id: string, typeId: string, payload: unknown) => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: t,
    content: [{ type: "toolCall", id, name: "listening_probe", arguments: {} }],
    lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId, label: "Listening", input: { question: "What did you hear?", payload } } } });
  const answer = (id: string, typeId: string, value: unknown) => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: "listening_probe", content: [], isError: false, timestamp: t,
    details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId, contractVersion: 1, answer: value, grading: { result: { modality: "listening", playbackRates: [0.75, 1] } } } });
  const audio = { text: "Quiero un café.", language: "es" };
  const choice = { target: [], audio, format: "choice", options: [{ label: "Un café", value: "coffee" }, { label: "Un té" }], correctAnswer: "coffee" };
  const dialogue = { target: [], language: "es", speakers: [], lines: [],
    questions: [{ format: "choice", prompt: "What does she order?", options: [{ label: "Water", value: "agua" }, { label: "Juice", value: "zumo" }], correctAnswer: "agua" },
      { format: "recall", prompt: "Is he coming?", correctAnswer: "No." }] };
  const r = renderAll([
    pose("c1", "listening", choice), answer("c1", "listening", { status: "answered", choice: "coffee", playbackRates: [0.75, 1] }),
    pose("c2", "listening", choice), answer("c2", "listening", { status: "answered", choice: "Un té", playbackRates: [1] }),
    pose("c3", "listening", { ...choice, format: "recall", options: undefined }), answer("c3", "listening", { status: "answered", text: "un café, creo", playbackRates: [1] }),
    pose("c4", "listening-dialogue", dialogue), answer("c4", "listening-dialogue", { status: "answered", answers: [{ choice: "agua" }, { text: "probably not" }],
      playback: { playbackRates: [1], lineReplays: [{ line: 0, count: 2, playbackRates: [0.75] }] } }),
    pose("c5", "listening", choice), answer("c5", "listening", { status: "audio_unavailable" }),
  ] as unknown as LhMessage[]);
  const evidence = (id: string) => r.find(m => m.id === `r-${id}`)!.evidenceText;
  assert.equal(evidence("c1"), "Un café", "a choice by value shows the label the learner saw");
  assert.equal(evidence("c2"), "Un té", "a choice by label");
  assert.equal(evidence("c3"), "un café, creo", "typed text as written");
  assert.equal(evidence("c4"), "Water\nprobably not", "each dialogue answer, choices by label");
  assert.equal(evidence("c5"), "", "no answer, no evidence");
  assert.ok(r.find(m => m.id === "r-c1")!.lines.includes("ANSWER [r-c1] to [c1] Un café"));
  const all = r.map(m => m.evidenceText).join("\n");
  for (const leak of ["answered", "audio_unavailable", "coffee", "agua", "0.75"]) assert.ok(!all.includes(leak), leak);
});

it("labels a Listening or dialogue answer with its form in code, type lesson; none for unavailable audio or a mixed dialogue", () => {
  const pose = (id: string, typeId: string, payload: unknown) => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: t,
    content: [{ type: "toolCall", id, name: "listening_question", arguments: {} }],
    lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId, label: "Listening", input: { question: "What did you hear?", payload } } } });
  const answer = (id: string, typeId: string, value: unknown) => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: "listening_question", content: [], isError: false, timestamp: t,
    details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId, contractVersion: 1, answer: value } });
  const target = [{ id: 7 }];
  const audio = { text: "Quiero un café.", language: "es" };
  const choice = { target, audio, format: "choice", options: [{ label: "Un café", value: "coffee" }, { label: "Un té" }], correctAnswer: "coffee" };
  const recall = { target, audio, format: "recall", correctAnswer: "I want a coffee." };
  const pick = { format: "choice", prompt: "What does she order?", options: [{ label: "Water", value: "agua" }, { label: "Juice" }], correctAnswer: "agua" };
  const typed = { format: "recall", prompt: "Is he coming?", correctAnswer: "No." };
  const dialogue = (questions: unknown[]) => ({ target, language: "es", speakers: [], lines: [], questions });
  const r = renderAll([
    pose("c1", "listening", choice), answer("c1", "listening", { status: "answered", choice: "coffee", playbackRates: [1] }),
    pose("c2", "listening", recall), answer("c2", "listening", { status: "answered", text: "I want a coffee", playbackRates: [1] }),
    pose("c3", "listening", choice), answer("c3", "listening", { status: "audio_unavailable" }),
    pose("c4", "listening-dialogue", dialogue([pick, pick])), answer("c4", "listening-dialogue", { status: "answered", answers: [{ choice: "agua" }, { choice: "Juice" }], playback: { playbackRates: [1], lineReplays: [] } }),
    pose("c5", "listening-dialogue", dialogue([typed, typed])), answer("c5", "listening-dialogue", { status: "answered", answers: [{ text: "no" }, { text: "yes" }], playback: { playbackRates: [1], lineReplays: [] } }),
    pose("c6", "listening-dialogue", dialogue([pick, typed])), answer("c6", "listening-dialogue", { status: "answered", answers: [{ choice: "agua" }, { text: "no" }], playback: { playbackRates: [1], lineReplays: [] } }),
    pose("c7", "listening-dialogue", dialogue([pick])), answer("c7", "listening-dialogue", { status: "audio_unavailable" }),
    pose("c8", "typed", { kind: "recall", target, correctAnswer: "casa" }), answer("c8", "typed", { text: "casa" }),
  ] as unknown as LhMessage[]);
  const test = (id: string) => r.find(m => m.id === `r-${id}`)!.test;
  assert.deepEqual(test("c1"), { modality: "heard", task: "options", form: "hear_pick", type: "lesson", target });
  assert.deepEqual(test("c2"), { modality: null, task: "cued_recall", form: "hear_type", type: "lesson", target }, "the extractor decides wrote or heard, as on a hear_type drill");
  assert.equal(test("c3"), undefined, "nothing was heard");
  assert.deepEqual(test("c4"), { modality: "heard", task: "options", form: "hear_pick", type: "lesson", target }, "a dialogue of pick questions");
  assert.deepEqual(test("c5"), { modality: null, task: "cued_recall", form: "hear_type", type: "lesson", target }, "a dialogue of typed questions");
  assert.equal(test("c6"), undefined, "a mixed dialogue has no code label");
  assert.equal(test("c7"), undefined, "a dialogue whose audio was unavailable");
  assert.deepEqual(test("c8"), { modality: null, task: "cued_recall", form: "recall", type: "lesson", target }, "a typed task is a lesson question");
});

it("marks an answer given after slow playback, from the speeds the card saved with it", () => {
  const slow = (answer: unknown) => slowPlaybackUsed(answer);
  assert.equal(slow({ status: "answered", choice: "a", playbackRates: [1, 0.75] }), true, "a Listening answer or a drill submission");
  assert.equal(slow({ status: "answered", text: "a", playbackRates: [1] }), false);
  assert.equal(slow({ status: "answered", answers: [], playback: { playbackRates: [0.75], lineReplays: [] } }), true, "a whole dialogue played slow");
  assert.equal(slow({ status: "answered", answers: [], playback: { playbackRates: [1], lineReplays: [{ line: 0, count: 1, playbackRates: [0.75] }] } }), true, "one line replayed slow");
  assert.equal(slow({ status: "answered", answers: [], playback: { playbackRates: [1], lineReplays: [] } }), false);
  assert.equal(slow({ status: "audio_unavailable" }), false);
  const pose = (id: string) => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: t, content: [{ type: "toolCall", id, name: "listening_probe", arguments: {} }],
    lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId: "listening", label: "Listening", input: { question: "?", payload: { format: "recall", target: [] } } } } });
  const answer = (id: string, rates: number[]) => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: "listening_probe", content: [], isError: false, timestamp: t,
    details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId: "listening", contractVersion: 1, answer: { status: "answered", text: "un café", playbackRates: rates },
      grading: { result: { modality: "listening", format: "recall", playbackRates: rates, slowPlaybackUsed: rates.includes(0.75) } } } });
  const input = { statement: "Listen.", payload: { form: "hear_type", target: [{ form: "taza" }], audio: { text: "taza", language: "es" }, modelSolution: "taza" } };
  const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission: { status: "answered", text: "taza", playbackRates: [0.75] }, thinking: "",
    processing: { result: { form: "hear_type", modality: "heard", task: "cued_recall", playbackRates: [0.75], slowPlaybackUsed: true } }, submittedAt: "2026-11-18T00:00:00Z" };
  const r = renderAll([
    pose("c1"), answer("c1", [1, 0.75]), pose("c2"), answer("c2", [1]),
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "d1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "d1", toolName: "drill", content: [], isError: false, timestamp: t,
      ...stamped({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: "", display: true, details: envelope, timestamp: t },
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.equal(byId.get("r-c1")!.slowPlayback, true);
  assert.ok(byId.get("r-c1")!.lines.some(l => l.startsWith("PROCESSING") && l.includes('"slowPlaybackUsed":true')), "the extractor's transcript shows it");
  assert.equal(byId.get("r-c2")!.slowPlayback, undefined);
  assert.equal(byId.get("s1")!.slowPlayback, true, "a hear drill submission");
  assert.ok(byId.get("s1")!.lines.some(l => l.startsWith("PROCESSING") && l.includes('"slowPlaybackUsed":true')));
});

it("does not feed display letters into listening, dialogue, drill or hinge evidence, and keeps saved results intact", () => {
  const letters = { optionOrder: { A: 2, B: 1 }, letter: "B" };
  const option = { label: "A museum" }, other = { label: "A garden" };
  const target = [{ id: 1 }], options = [option, other];
  const quiz = { format: "choice", options, prompt: "Which?" };
  const listening = { modality: "listening", format: "choice", correct: true, playbackRates: [1], slowPlaybackUsed: false };
  const choice = { index: 1, format: "choice", correct: true };
  const recall = { index: 2, format: "recall", dontKnow: true };
  const dialogue = { modality: "listening", kind: "dialogue", questions: [choice, recall], playbackRates: [1], slowPlaybackUsed: false, lineReplays: [] };
  const drill = { form: "read_pick", modality: "read", task: "options", correct: true };
  const hinge = { question: 1, word: "博物馆", correct: true, lookedUp: false };
  const question = (typeId: string, payload: object, answer: object) => (result: object) => [
    { id: "pose", role: "assistant", stopReason: "toolUse", timestamp: t, content: [{ type: "toolCall", id: "c1", name: "ask", arguments: {} }],
      lhQuestions: { "0": { questionId: "q1", pluginId: "language-learning", typeId, label: "Question", input: { question: "?", payload } } } },
    { id: "submission", role: "toolResult", toolCallId: "c1", toolName: "ask", content: [], isError: false, timestamp: t,
      details: { kind: "plugin-question", questionId: "q1", pluginId: "language-learning", typeId, contractVersion: 1, answer, grading: { result } } },
  ];
  const problem = (typeId: string, payload: object, submission: object) => (result: object) => {
    const input = { statement: "?", payload: { ...payload, modelSolution: "museum" } };
    return [
      { id: "pose", role: "assistant", content: [{ type: "toolCall", id: "c1", name: typeId, arguments: input }], stopReason: "toolUse", timestamp: t },
      { id: "result", role: "toolResult", toolCallId: "c1", toolName: typeId, content: [], isError: false, timestamp: t,
        ...stamped({ protocolVersion: 1, problemId: "p1", pluginId: "language-learning", typeId, label: "Problem", contractVersion: 1, input }) },
      { id: "submission", role: "custom", customType: "plugin-problem-submission", content: "", display: true, timestamp: t,
        details: { kind: "plugin-problem-submission", problemId: "p1", pluginId: "language-learning", typeId, contractVersion: 1, submission, processing: { result } } },
    ];
  };
  const picked = { status: "answered", choice: option.label };
  for (const [messages, old, updated] of [
    [question("listening", { ...quiz, target }, { ...picked, playbackRates: [1] }), listening, { ...listening, ...letters }],
    [question("listening-dialogue-predict", { questions: [quiz, { format: "recall" }], target }, { status: "answered", answers: [{ choice: option.label }, { dontKnow: true }] }),
      dialogue, { ...dialogue, questions: [{ ...choice, ...letters }, recall] }],
    [problem("drill", { ...drill, target, options, correctAnswer: option.label }, picked), drill, { ...drill, ...letters }],
    [problem("hinge_reading", hingePayload(target), { ...picked, question: 1 }), hinge, { ...hinge, ...letters }],
  ] as const) {
    // These names at an unrelated nested location are not ours to strip.
    const unrelated = { label: "other record", letter: "X", optionOrder: { X: 24 } };
    const previous = { ...old, unrelated };
    const current = { ...updated, unrelated };
    const snapshot = structuredClone(current);
    const render = (result: object) => renderAll(messages(result) as unknown as LhMessage[]).find(m => m.id === "submission")!;
    const before = render(previous);
    assert.equal(before.lines.find(line => line.startsWith("PROCESSING")), `PROCESSING [submission] ${JSON.stringify(previous)}`);
    assert.deepEqual(render(current), before);
    assert.deepEqual(current, snapshot);
  }
});

it("passes a plugin answer's saved confidence on as a RESULT line, as for a quiz answer; none when absent or when the audio was unavailable", () => {
  const pose = (id: string) => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: t, content: [{ type: "toolCall", id, name: "listening_probe", arguments: {} }],
    lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId: "listening", label: "Listening", input: { question: "?", payload: { format: "choice", options: [{ label: "Sí" }, { label: "No" }] } } } } });
  const answer = (id: string, value: unknown) => ({ id: `r-${id}`, role: "toolResult", toolCallId: id, toolName: "listening_probe", content: [], isError: false, timestamp: t,
    details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId: "listening", contractVersion: 1, answer: value } });
  const picked = { status: "answered", choice: "Sí", playbackRates: [1] };
  const r = renderAll([pose("c1"), answer("c1", { ...picked, confidence: 70 }), pose("c2"), answer("c2", picked), pose("c3"), answer("c3", { status: "audio_unavailable" })] as unknown as LhMessage[]);
  const lines = (id: string) => r.find(m => m.id === `r-${id}`)!.lines;
  assert.deepEqual(lines("c1"), ["ANSWER [r-c1] to [c1] Sí", 'RESULT [r-c1] {"confidence":{"answer":70}}']);
  assert.deepEqual(lines("c2"), ["ANSWER [r-c2] to [c2] Sí"]);
  assert.ok(!lines("c3").some(line => line.startsWith("RESULT")), "nothing was heard");
});

it("renders a drill's pose, submission and processing, declares its payload.target, and carries its form's modality and task", () => {
  const drill = (problemId: string, callId: string, payload: object) => {
    const input = { statement: "Listen and type what you hear.", payload: { ...payload, modelSolution: "我要一碗米饭" } };
    return [
      { id: `a-${callId}`, role: "assistant", content: [{ type: "toolCall", id: callId, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: t },
      { id: `r-${callId}`, role: "toolResult", toolCallId: callId, toolName: "drill", content: [{ type: "text", text: "Problem posed" }], isError: false, timestamp: t,
        ...stamped({ protocolVersion: 1, problemId, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input, problemSchema: {}, submissionSchema: {}, requiresSubmissionRefinement: true, requiresProcessing: true }) },
    ];
  };
  const submitted = (id: string, problemId: string, submission: object, processing: object) => {
    const envelope = { kind: "plugin-problem-submission", problemId, pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission, thinking: "", processing: { result: processing }, submittedAt: "2026-11-18T00:00:00Z" };
    return { id, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: t };
  };
  const heard = { form: "hear_type", target: [{ id: 7 }], audio: { text: "我要一碗米饭", language: "zh" } };
  const picked = { form: "read_pick", target: [{ form: "碗" }, { id: 8 }], options: [{ label: "bowl" }, { label: "cup" }], correctAnswer: "bowl" };
  const r = renderAll([
    ...drill("pp1", "c1", heard),
    submitted("s1", "pp1", { status: "answered", text: "我要一碗米饭", playbackRates: [1] }, { form: "hear_type", modality: "heard", task: "cued_recall", playbackRates: [1], slowPlaybackUsed: false }),
    ...drill("pp2", "c2", picked),
    submitted("s2", "pp2", { status: "answered", choice: "cup" }, { form: "read_pick", modality: "read", task: "options", correct: false }),
    submitted("s3", "pp1", { status: "audio_unavailable" }, { outcome: "audio_unavailable" }),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(byId.get("a-c1")!.lines, [`PROBLEM [c1] ${JSON.stringify({ statement: "Listen and type what you hear.", payload: { ...heard, modelSolution: "我要一碗米饭" } })}`]);
  assert.deepEqual(r.flatMap(m => m.declared), [{ callId: "c1", entries: [{ id: 7 }] }, { callId: "c2", entries: [{ form: "碗" }, { id: 8 }] }]);
  assert.deepEqual(byId.get("s1")!.lines, ["SUBMISSION [s1] 我要一碗米饭", 'PROCESSING [s1] {"form":"hear_type","modality":"heard","task":"cued_recall","playbackRates":[1],"slowPlaybackUsed":false}']);
  // On hear_type the extractor decides the modality (wrote for the language, heard for a meaning).
  assert.deepEqual(byId.get("s1")!.test, { modality: null, task: "cued_recall", form: "hear_type", type: "drill", target: [{ id: 7 }] });
  assert.deepEqual(byId.get("s2")!.lines, ["SUBMISSION [s2] cup", 'PROCESSING [s2] {"form":"read_pick","modality":"read","task":"options","correct":false}'], "the picked label, never the status");
  assert.equal(byId.get("s2")!.evidenceText, "cup");
  assert.deepEqual(byId.get("s2")!.test, { modality: "read", task: "options", form: "read_pick", type: "drill", target: [{ form: "碗" }, { id: 8 }] });
  assert.deepEqual(byId.get("s3")!.lines, ['PROCESSING [s3] {"outcome":"audio_unavailable"}'], "audio unavailable is no evidence");
  assert.equal(byId.get("s3")!.evidenceText, "");
});

it("labels a drill that plays a dialogue with the question type dialogue, and a drill with one voice drill", () => {
  const dialogue = { language: "zh", speakers: [{ role: "Waiter", voiceId: "v1" }, { role: "Guest", voiceId: "v2" }], lines: [{ speaker: "Waiter", text: "您要什么？" }, { speaker: "Guest", text: "一碗米饭。" }] };
  const pose = (n: number, payload: object) => {
    const input = { statement: "Listen. What does the guest want?", payload: { ...payload, modelSolution: "一碗米饭" } };
    return [
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: t },
      { id: `r${n}`, role: "toolResult", toolCallId: `c${n}`, toolName: "drill", content: [], isError: false, timestamp: t,
        ...stamped({ protocolVersion: 1, problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    ];
  };
  const submit = (n: number, problemId: string) => {
    const envelope = { kind: "plugin-problem-submission", problemId, pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission: { status: "answered", choice: "rice", playbackRates: [1] }, thinking: "", submittedAt: "2026-11-18T00:00:00Z" };
    return { id: `s${n}`, role: "custom", customType: "plugin-problem-submission", content: "", display: true, details: envelope, timestamp: t };
  };
  const options = { options: [{ label: "rice" }, { label: "tea" }], correctAnswer: "rice" };
  const r = renderAll([
    ...pose(1, { form: "hear_pick", target: [{ id: 7 }], ...options, dialogue }), submit(1, "pp1"),
    ...pose(2, { form: "hear_pick", target: [{ id: 7 }], ...options, audio: { text: "一碗米饭", language: "zh" } }), submit(2, "pp2"),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(byId.get("s1")!.test, { modality: "heard", task: "options", form: "hear_pick", type: "dialogue", target: [{ id: 7 }] });
  assert.equal(byId.get("s2")!.test?.type, "drill");
});

it("reads a drill's \"I don't know\" on one word as the press marker with its test, and on several words as no evidence and no test, which is still the drill's first answer", () => {
  const pose = (n: number, payload: object) => {
    const input = { statement: "Write: bowl", payload: { ...payload, modelSolution: "碗" } };
    return [
      { id: `a${n}`, role: "assistant", content: [{ type: "toolCall", id: `c${n}`, name: "drill", arguments: input }], stopReason: "toolUse", timestamp: t },
      { id: `r${n}`, role: "toolResult", toolCallId: `c${n}`, toolName: "drill", content: [], isError: false, timestamp: t,
        ...stamped({ protocolVersion: 1, problemId: `pp${n}`, pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    ];
  };
  const submit = (id: string, problemId: string, submission: object, thinking = "") => {
    const envelope = { kind: "plugin-problem-submission", problemId, pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission, thinking,
      processing: { result: { form: "write_cued", modality: "wrote", task: "cued_recall", dontKnow: true } }, submittedAt: "2026-11-18T00:00:00Z" };
    return { id, role: "custom", customType: "plugin-problem-submission", content: "", display: true, details: envelope, timestamp: t };
  };
  const r = renderAll([
    ...pose(1, { form: "write_cued", target: [{ form: "当地" }] }), submit("s1", "pp1", { status: "answered", dontKnow: true }, "当地?"),
    ...concluded("pp1", { outcome: "movedOn" }, { call: "v1", result: "w1", toolCall: "k1" }, t),
    ...pose(2, { form: "write_cued", target: [{ id: 1 }, { id: 2 }, { id: 3 }] }), submit("s2", "pp2", { status: "answered", dontKnow: true }, "碗 杯 米饭"),
    { id: "u2", role: "user", content: "一碗米饭", timestamp: t },
    submit("s3", "pp2", { status: "answered", text: "一碗米饭" }),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(byId.get("s1")!.lines.slice(0, 2), ['SUBMISSION [s1] (pressed "I don\'t know")', "LEARNER-THINKING [s1] 当地?"]);
  assert.deepEqual(byId.get("s1")!.test, { modality: "wrote", task: "cued_recall", form: "write_cued", type: "drill", target: [{ form: "当地" }] });
  assert.deepEqual(byId.get("s2")!.lines, ['PROCESSING [s2] {"form":"write_cued","modality":"wrote","task":"cued_recall","dontKnow":true}'], "a press on several words saves nothing, its thinking included");
  assert.equal(byId.get("s2")!.evidenceText, "");
  assert.equal(byId.get("s2")!.test, undefined);
  assert.equal(byId.get("u2")!.afterFirstAnswer, true, "the press is the drill's first answer: a chat line after it is helped");
  assert.equal(byId.get("s3")!.afterFirstAnswer, true, "and so is a later submission");
});

it("gives no evidence and no heard test for a drill or Listening answer whose audio was unavailable, even with thinking", () => {
  const input = { statement: "Listen and type what you hear.", payload: { form: "hear_type", target: [{ id: 7 }], audio: { text: "我要一碗米饭", language: "zh" }, modelSolution: "我要一碗米饭" } };
  const envelope = { kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1,
    submission: { status: "audio_unavailable" }, thinking: "I think it said 米饭", processing: { result: { outcome: "audio_unavailable" } }, submittedAt: "2026-11-18T00:00:00Z" };
  const choice = { target: [{ id: 7 }], audio: { text: "Quiero un café.", language: "es" }, format: "choice", options: [{ label: "Un café", value: "coffee" }, { label: "Un té" }], correctAnswer: "coffee" };
  const r = renderAll([
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: t,
      ...stamped({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    { id: "s1", role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: t },
    { id: "a2", role: "assistant", stopReason: "toolUse", timestamp: t, content: [{ type: "toolCall", id: "c2", name: "listening_probe", arguments: {} }],
      lhQuestions: { "0": { questionId: "q2", pluginId: "language-learning", typeId: "listening", label: "Listening", input: { question: "What did you hear?", payload: choice } } } },
    { id: "r2", role: "toolResult", toolCallId: "c2", toolName: "listening_probe", content: [], isError: false, timestamp: t,
      details: { kind: "plugin-question", questionId: "q2", pluginId: "language-learning", typeId: "listening", contractVersion: 1, answer: { status: "audio_unavailable" },
        thinking: "Maybe café?", readingThinking: "café", grading: { result: { modality: "listening", outcome: "audio_unavailable", assessment: "unassessed" } } } },
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.equal(byId.get("s1")!.evidenceText, "", "the drill's thinking is no evidence");
  assert.equal(byId.get("s1")!.test, undefined, "and carries no heard modality or task");
  assert.deepEqual(byId.get("s1")!.lines, ['PROCESSING [s1] {"outcome":"audio_unavailable"}']);
  assert.equal(byId.get("r2")!.evidenceText, "", "the Listening answer's thinking is no evidence");
  assert.deepEqual(byId.get("r2")!.lines, ['PROCESSING [r2] {"modality":"listening","outcome":"audio_unavailable","assessment":"unassessed"}']);
});

it("renders nothing of the lesson summary card: it is the tutor's account, never evidence", () => {
  const r = renderAll([
    { id: "a1", role: "assistant", content: [{ type: "text", text: "Well done." }, { type: "toolCall", id: "s1", name: "lesson_summary", arguments: { words: [{ form: "碗", meaning: "bowl" }], patterns: [], outcomes: ["Order rice"] } }], stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "s1", toolName: "lesson_summary", content: [{ type: "text", text: "The lesson summary card is shown to the learner." }], details: { language: "zh" }, isError: false, timestamp: t },
  ] as unknown as LhMessage[]);
  assert.deepEqual(r[0]!.lines, ["TEACHER [a1] Well done."]);
  assert.deepEqual(r[1]!.lines, []);
  assert.ok(!r.some(m => m.lines.join("\n").includes("碗")));
});

it("never takes the learner's thinking inside an open drill as the drill's first answer", () => {
  const input = { statement: "Write: cup", payload: { form: "write_free", target: [{ form: "taza" }], modelSolution: "taza" } };
  const envelope = (text: string) => ({ kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission: { status: "answered", text }, thinking: "", submittedAt: "2026-11-18T00:00:00Z" });
  const submit = (id: string, text: string) => ({ id, role: "custom", customType: "plugin-problem-submission", content: "", display: true, details: envelope(text), timestamp: t });
  const r = renderAll([
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: t,
      ...stamped({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    { id: "p1", role: "custom", customType: "practice-thinking", content: "Your thinking:\nIs it vaso?", display: true, details: { text: "Is it vaso?" }, timestamp: t },
    submit("s1", "taza"),
    submit("s2", "una taza"),
  ] as unknown as LhMessage[]);
  const later = (id: string) => r.find(m => m.id === id)!.afterFirstAnswer === true;
  assert.ok(r.find(m => m.id === "p1")!.evidenceText, "the thinking is the learner's own words");
  assert.deepEqual([later("p1"), later("s1"), later("s2")], [false, false, true], "the first submission after the thinking is the answer that counts");
});

it("takes only a submission in the drill's answer box as its first answer: a chat message before it spends no attempt", () => {
  const input = { statement: "Write: cup", payload: { form: "write_free", target: [{ form: "taza" }], modelSolution: "taza" } };
  const envelope = (text: string) => ({ kind: "plugin-problem-submission", problemId: "pp1", pluginId: "language-learning", typeId: "drill", contractVersion: 1, submission: { status: "answered", text }, thinking: "", submittedAt: "2026-11-18T00:00:00Z" });
  const submit = (id: string, text: string) => ({ id, role: "custom", customType: "plugin-problem-submission", content: "", display: true, details: envelope(text), timestamp: t });
  const user = (id: string, text: string) => ({ id, role: "user", content: text, timestamp: t });
  const r = renderAll([
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "c1", name: "drill", arguments: input }], stopReason: "toolUse", timestamp: t },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "drill", content: [], isError: false, timestamp: t,
      ...stamped({ protocolVersion: 1, problemId: "pp1", pluginId: "language-learning", typeId: "drill", label: "Drill", contractVersion: 1, input }) },
    user("u1", "is it taza?"),
    submit("s1", "taza"),
    user("u2", "una taza"),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(byId.get("u1")!.beforeFirstSubmission, { target: [{ form: "taza" }] }, "a chat message before the first submission carries the drill's target");
  assert.equal(byId.get("u1")!.afterFirstAnswer, undefined, "and is not the answer that counts");
  assert.equal(byId.get("s1")!.afterFirstAnswer, undefined, "the first submission is the answer");
  assert.equal(byId.get("s1")!.beforeFirstSubmission, undefined);
  assert.equal(byId.get("u2")!.afterFirstAnswer, true, "a chat message after it is helped");
});

// ─── The readers go through the practice type's descriptor ─────────
it("reads a practice type other than the drill through its descriptor: it declares its target, its answer text is the SUBMISSION, its thinking is context (LEARNER-NOTES) when the type says so, and each submission carries one test from the key it judges", t => {
  withFakeType(t);
  const payload = { target: [{ form: "博物馆" }, { id: 8 }], questions: ["Where did they go?", "What did they read?"] };
  const r = renderAll([
    ...fakePose(1, payload),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "A museum" }, "我觉得是博物馆", { question: 0, correct: true }),
    fakeSubmit("s2", "fp1", { status: "answered", question: 1, choice: "The menu", hinted: true }),
    fakeSubmit("s3", "fp1", { status: "text_shown" }, "notes after the text", { outcome: "text_shown" }),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(r.flatMap(m => m.declared), [{ callId: "fc1", entries: [{ form: "博物馆" }, { id: 8 }] }]);
  assert.deepEqual(byId.get("s1")!.lines, ["SUBMISSION [s1] A museum", "LEARNER-NOTES [s1] 我觉得是博物馆", 'PROCESSING [s1] {"question":0,"correct":true}']);
  assert.equal(byId.get("s1")!.evidenceText, "A museum", "the notes are context, never evidence");
  assert.deepEqual(byId.get("s1")!.test, { modality: "read", task: "options", form: "read_pick", type: "lesson", target: [{ form: "博物馆" }] });
  assert.equal(byId.get("s1")!.slowPlayback, undefined);
  assert.deepEqual(byId.get("s2")!.test, { modality: "read", task: "options", form: "read_pick", type: "lesson", target: [{ id: 8 }] });
  assert.equal(byId.get("s2")!.slowPlayback, true, "the help the type's code sets is saved as hinted, like slow playback");
  assert.deepEqual(byId.get("s3")!.lines, ['PROCESSING [s3] {"outcome":"text_shown"}'], "a submission that judges nothing is no evidence, its notes included");
  assert.equal(byId.get("s3")!.evidenceText, "");
  assert.equal(byId.get("s3")!.test, undefined);
});

it("reads a submission of a practice type only against a pose of that type: a submission whose problem was never posed is another plugin's problem", t => {
  withFakeType(t);
  const r = renderAll([
    ...fakeConclude(1),
    fakeSubmit("s1", "fp9", { status: "answered", question: 0, choice: "A museum" }, "notes"),
  ] as unknown as LhMessage[]);
  const s1 = r.find(m => m.id === "s1")!;
  assert.equal(s1.test, undefined);
  assert.ok(s1.lines.includes("LEARNER-THINKING [s1] notes"), "read as any plugin's submission");
});

// ─── The first answer counts per judged key ─────────────────────────
it("counts the first answer per judged key: two questions answered in turn are neither helped, a repeat answer is, and a chat line between them is before the first answer for the open question's word and after it for the answered one's", t => {
  withFakeType(t);
  const payload = { target: [{ form: "博物馆" }, { form: "菜单" }], questions: ["Where did they go?", "What did they read?"] };
  const user = (id: string, text: string) => ({ id, role: "user", content: text, timestamp: 1 });
  const r = renderAll([
    ...fakePose(1, payload),
    user("u0", "博物馆?"),
    fakeSubmit("s1", "fp1", { status: "answered", question: 0, choice: "A museum" }),
    user("u1", "菜单 and 博物馆"),
    fakeSubmit("s2", "fp1", { status: "answered", question: 1, choice: "The menu" }),
    fakeSubmit("s3", "fp1", { status: "answered", question: 0, choice: "A shop" }),
    user("u2", "done"),
    ...fakeConclude(1),
    user("u3", "after"),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  const marks = (id: string) => ({ after: byId.get(id)!.afterFirstAnswer, afterFor: byId.get(id)!.afterFirstFor, before: byId.get(id)!.beforeFirstSubmission });
  assert.deepEqual(marks("u0"), { after: undefined, afterFor: undefined, before: { target: payload.target } }, "before any answer: the card's whole target");
  assert.deepEqual(marks("s1"), { after: undefined, afterFor: undefined, before: undefined }, "the first answer to q0");
  assert.deepEqual(marks("u1"), { after: undefined, afterFor: { target: [{ form: "博物馆" }] }, before: { target: [{ form: "菜单" }] } });
  assert.deepEqual(marks("s2"), { after: undefined, afterFor: undefined, before: undefined }, "the first answer to q1 is not helped");
  assert.deepEqual(marks("s3"), { after: true, afterFor: undefined, before: undefined }, "a repeat answer to q0 is helped");
  assert.deepEqual(marks("u2"), { after: true, afterFor: undefined, before: undefined }, "once every key is answered, as a drill after its first answer");
  assert.deepEqual(marks("u3"), { after: undefined, afterFor: undefined, before: undefined }, "the card is concluded");
});

it("reads a story turn through its descriptor: it declares its word, the learner's sentence is the SUBMISSION with its form's modality and task and the type story_relay, a start shown makes it helped, and \"I don't know\" is the press marker", () => {
  const own = storyPayload([{ id: 7 }], "own_sentence", "逛"), cued = storyPayload([{ id: 8 }], "write_cued", "to recommend");
  const r = renderAll([
    ...storyPose(1, own), storySubmit("s1", 1, { status: "answered", text: "下午他去逛了公园。", startShown: false }, "逛 = stroll"),
    { id: "u1", role: "user", content: "逛街也可以吗？", timestamp: t },
    storySubmit("s1b", 1, { status: "answered", text: "他去逛街了。", startShown: false }), ...storyConclude(1),
    ...storyPose(2, cued), storySubmit("s2", 2, { status: "answered", text: "朋友给他推荐了一家饭馆。", startShown: true }), ...storyConclude(2),
    ...storyPose(3, own), storySubmit("s3", 3, { status: "answered", dontKnow: true, startShown: false }), ...storyConclude(3, "movedOn"),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(r.flatMap(m => m.declared), [{ callId: "st1", entries: [{ id: 7 }] }, { callId: "st2", entries: [{ id: 8 }] }, { callId: "st3", entries: [{ id: 7 }] }]);
  assert.match(byId.get("sa1")!.lines[0]!, /^PROBLEM \[st1\] .*"story":\[\].*"line":"周六早上，小明去了北京。"/, "the pose is context, story and line included");
  assert.deepEqual(byId.get("s1")!.lines, ["SUBMISSION [s1] 下午他去逛了公园。", "LEARNER-THINKING [s1] 逛 = stroll"]);
  assert.deepEqual(byId.get("s1")!.test, { modality: "wrote", task: "free_recall", form: "own_sentence", type: "story_relay", target: [{ id: 7 }] });
  assert.equal(byId.get("s1")!.slowPlayback, undefined, "unaided");
  assert.equal(byId.get("u1")!.afterFirstAnswer, true, "a chat line after the turn's first answer is helped");
  assert.equal(byId.get("s1b")!.afterFirstAnswer, true, "and so is a second sentence");
  assert.deepEqual(byId.get("s2")!.test, { modality: "wrote", task: "cued_recall", form: "write_cued", type: "story_relay", target: [{ id: 8 }] });
  assert.equal(byId.get("s2")!.slowPlayback, true, "\"Give me a start\" makes the turn helped, set by code");
  assert.deepEqual(byId.get("s3")!.lines, ['SUBMISSION [s3] (pressed "I don\'t know")']);
  assert.deepEqual(byId.get("s3")!.test, { modality: "wrote", task: "free_recall", form: "own_sentence", type: "story_relay", target: [{ id: 7 }] });
});

it("reads a hinge reading through its descriptor: it declares its five words, each answer is the SUBMISSION of one question at read_pick with the type hinge_reading, looking up that question's word makes it helped, \"I don't know\" is the press marker, and a chat line between questions is helped on the answered word only", () => {
  const target = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];
  const looked = (question: number, lookedUp: boolean) => ({ question, word: "w", correct: true, lookedUp });
  const r = renderAll([
    ...hingePose(1, hingePayload(target)),
    hingeSubmit("q1", 1, { status: "answered", question: 1, choice: "A museum", tapped: [] }, looked(1, false), "博物馆 is a museum"),
    { id: "u1", role: "user", content: "菜单 means menu, right? And 博物馆 is a museum.", timestamp: t },
    hingeSubmit("q2", 1, { status: "answered", question: 2, choice: "The bill", tapped: ["参观"] }, { question: 2, word: "w", correct: false, lookedUp: false }),
    hingeSubmit("q4", 1, { status: "answered", question: 4, choice: "Two bowls of lamb noodles", tapped: ["参观", "羊肉面"] }, looked(4, true)),
    hingeSubmit("q5", 1, { status: "answered", question: 5, dontKnow: true, tapped: ["参观", "羊肉面"] }, { question: 5, word: "w", dontKnow: true, lookedUp: false }),
    ...hingeConclude(1),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(r.flatMap(m => m.declared), [{ callId: "ht1", entries: target }]);
  assert.match(byId.get("ha1")!.lines[0]!, /^PROBLEM \[ht1\] .*"questions":/, "the text and its questions are context");
  assert.deepEqual(byId.get("q1")!.lines.slice(0, 2), ["SUBMISSION [q1] A museum", "LEARNER-THINKING [q1] 博物馆 is a museum"]);
  assert.match(byId.get("q1")!.lines[2]!, /^PROCESSING \[q1\] \{"question":1,/);
  assert.deepEqual(byId.get("q1")!.test, { modality: "read", task: "options", form: "read_pick", type: "hinge_reading", target: [{ id: 1 }] }, "one question, its one word");
  assert.equal(byId.get("q1")!.slowPlayback, undefined, "unaided");
  assert.deepEqual(byId.get("q2")!.test, { modality: "read", task: "options", form: "read_pick", type: "hinge_reading", target: [{ id: 2 }] }, "the first answer to question 2");
  assert.equal(byId.get("q2")!.afterFirstAnswer, undefined, "the first answer to its own question, after question 1's");
  assert.equal(byId.get("q2")!.slowPlayback, undefined, "a tap on another word costs nothing");
  assert.equal(byId.get("q4")!.slowPlayback, true, "the question's own word was looked up, so the code makes it helped");
  assert.deepEqual(byId.get("q5")!.lines[0], 'SUBMISSION [q5] (pressed "I don\'t know")', "the press marker, the word's dont_know claim");
  assert.deepEqual(byId.get("q5")!.test!.target, [{ id: 5 }]);
  assert.deepEqual(byId.get("u1")!.afterFirstFor, { target: [{ id: 1 }] }, "helped on question 1's word");
  assert.deepEqual(byId.get("u1")!.beforeFirstSubmission, { target: [{ id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }] }, "never an unaided pass on the words still open");
  assert.equal(byId.get("u1")!.afterFirstAnswer, undefined);
});

it("reads a dictogloss through its descriptor: it declares its judged words, the rebuild is the SUBMISSION judging all of them at hear_type with the type dictogloss, the notes in the learner's thinking are LEARNER-NOTES that are never evidence, and the text shown or no audio is no evidence and no answer", () => {
  const target = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const r = renderAll([
    ...dictoglossPose(1, dictoglossPayload(target)),
    dictoglossSubmit("g0", 1, { status: "audio_unavailable" }, "上海 博物馆"),
    dictoglossSubmit("g1", 1, { status: "answered", rebuild: "上周我去了上海。我们参观了博物馆。", listens: 2 }, "上周 上海\n参观 博物馆\n羊肉面 香菜", { rebuild: "上周我去了上海。我们参观了博物馆。", listens: 2 }),
    { id: "u1", role: "user", content: "I forgot 香菜.", timestamp: t },
    dictoglossSubmit("g2", 1, { status: "answered", rebuild: "上周我去了上海。我们参观了博物馆。不要香菜。", listens: 2 }),
    ...dictoglossConclude(1),
    ...dictoglossPose(2, dictoglossPayload(target)),
    dictoglossSubmit("g3", 2, { status: "text_shown", listens: 1 }, "博物馆", { textShown: true, listens: 1 }),
    ...dictoglossConclude(2),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual(r.flatMap(m => m.declared), [{ callId: "gt1", entries: target }, { callId: "gt2", entries: target }]);
  assert.match(byId.get("ga1")!.lines[0]!, /^PROBLEM \[gt1\] .*"passage":/, "the passage is context, for the extractor only");
  assert.deepEqual([byId.get("g0")!.lines, byId.get("g0")!.evidenceText, byId.get("g0")!.test], [[], "", undefined], "no audio, no evidence, its notes included");
  assert.deepEqual(byId.get("g1")!.lines.slice(0, 2), ["SUBMISSION [g1] 上周我去了上海。我们参观了博物馆。", "LEARNER-NOTES [g1] 上周 上海\n参观 博物馆\n羊肉面 香菜"]);
  assert.match(byId.get("g1")!.lines[2]!, /^PROCESSING \[g1\] \{"rebuild":/);
  assert.equal(byId.get("g1")!.evidenceText, "上周我去了上海。我们参观了博物馆。", "the notes are never evidence");
  assert.deepEqual(byId.get("g1")!.test, { modality: null, task: "cued_recall", form: "hear_type", type: "dictogloss", target }, "every judged word at hear_type; the extractor decides wrote or heard");
  assert.equal(byId.get("g1")!.slowPlayback, undefined, "nothing on the card is help");
  assert.equal(byId.get("g1")!.afterFirstAnswer, undefined, "the first answered submission counts, after one with no audio");
  assert.equal(byId.get("u1")!.afterFirstAnswer, true, "a chat line after the rebuild is helped");
  assert.equal(byId.get("g2")!.afterFirstAnswer, true, "a second rebuild is helped");
  assert.deepEqual(byId.get("g3")!.lines, ['PROCESSING [g3] {"textShown":true,"listens":1}'], "the text shown is no evidence, its notes included");
  assert.equal(byId.get("g3")!.test, undefined);
});

it("reads \"I don't know\" on a dictogloss as the press marker when it judges one word and as no evidence when it judges several; either way it is the rebuild's first answer", () => {
  const r = renderAll([
    ...dictoglossPose(1, dictoglossPayload([{ id: 1 }, { id: 2 }, { id: 3 }])),
    dictoglossSubmit("g1", 1, { status: "answered", dontKnow: true, listens: 2 }, "博物馆"),
    { id: "u1", role: "user", content: "博物馆 was the museum, I think.", timestamp: t },
    ...dictoglossConclude(1),
    ...dictoglossPose(2, dictoglossPayload([{ id: 3 }])),
    dictoglossSubmit("g2", 2, { status: "answered", dontKnow: true, listens: 2 }),
    ...dictoglossConclude(2),
  ] as unknown as LhMessage[]);
  const byId = new Map(r.map(m => [m.id, m]));
  assert.deepEqual([byId.get("g1")!.evidenceText, byId.get("g1")!.test], ["", undefined], "several words: nothing is saved");
  assert.equal(byId.get("u1")!.afterFirstAnswer, true, "the press is the first answer");
  assert.deepEqual(byId.get("g2")!.lines, ['SUBMISSION [g2] (pressed "I don\'t know")']);
  assert.deepEqual(byId.get("g2")!.test, { modality: null, task: "cued_recall", form: "hear_type", type: "dictogloss", target: [{ id: 3 }] });
});

it("holds back everything inside an open practice problem, and the batch that closes it reads all of it, from the pose", () => {
  const snapshot = { problemId: "p9", typeId: "drill", input: { statement: "Recall the word for dog.", payload: { form: "write_cued", target: [{ id: 1 }], modelSolution: "perro" } } };
  const chat = [
    { id: "a0", role: "assistant", content: [{ type: "text", text: "Ready." }], stopReason: "stop", timestamp: 1 },
    { id: "a1", role: "assistant", content: [{ type: "toolCall", id: "d9", name: "drill", arguments: {} }], stopReason: "toolUse", timestamp: 2 },
    { id: "r1", role: "toolResult", toolCallId: "d9", toolName: "drill", content: [], timestamp: 3, ...stamped(snapshot) },
    ...[1, 2, 3, 4].flatMap(n => [
      { id: `u${n}`, role: "user", content: `question ${n}`, timestamp: 4 },
      { id: `t${n}`, role: "assistant", content: [{ type: "text", text: `help ${n}` }], stopReason: "stop", timestamp: 5 },
    ]),
  ] as unknown as LhMessage[];
  const open = renderAll(chat);
  assert.equal(selectBatch(open, new Set(["u4", "t4"])), null);
  assert.deepEqual(selectBatch(open, new Set(open.map(m => m.id)))!.messages.map(m => m.id), ["a0"], "nothing from the pose on");
  const close = concluded("p9", { outcome: "solved" }, { call: "k1", result: "kr1", toolCall: "kc1" }) as unknown as LhMessage[];
  const late = selectBatch(renderAll([...chat, ...close]), new Set(["k1", "kr1"]))!;
  assert.deepEqual(late.messages.map(m => m.id), ["a1", "r1", "u1", "t1", "u2", "t2", "u3", "t3", "u4", "t4", "k1", "kr1"]);
  assert.match(late.messages[0]!.lines[0]!, /^PROBLEM \[d9\]/);
});
