/** A practice question type that exists only in the tests: one card of questions, each on one word of its target, each
 * answered by its own submission (the shape of a hinge reading card). It proves the readers go through the descriptor
 * and not through the drill's type id. */
import { registerPracticeType, type PracticeType } from "../../../src/repository/questions/practice-types.ts";

export const FAKE_TYPE_ID = "fake_questions";

export type FakePayload = { target: { id?: number; form?: string }[]; questions: string[] };
/** `question` is the index of the question answered; `hinted` stands for help the code sets (a tapped meaning);
 * `missed` lists words the code saves a miss on (a word left out of a rebuild). */
export type FakeSubmission =
  | { status: "answered"; question: number; choice: string; hinted?: boolean; missed?: ({ id: number } | { form: string; meaning?: string; new?: boolean })[] }
  | { status: "answered"; question: number; dontKnow: true }
  | { status: "text_shown" }
  | { status: "audio_unavailable" };

export const fakePracticeType: PracticeType<FakePayload, FakeSubmission> = {
  typeId: FAKE_TYPE_ID,
  read: payload => (payload && typeof payload === "object" && Array.isArray((payload as FakePayload).target) ? payload as FakePayload : null),
  questionType: () => "lesson",
  declared: payload => (payload as FakePayload).target,
  judged: (payload, submission) => (submission.status === "answered" ? { key: `q${submission.question}`, form: "read_pick", target: [payload.target[submission.question]] } : null),
  answerText: (_payload, submission) => ("choice" in submission ? submission.choice : '(pressed "I don\'t know")'),
  thinking: "context",
  dontKnow: submission => "dontKnow" in submission && submission.dontKnow === true,
  codeHelp: (_payload, submission) => "hinted" in submission && submission.hinted === true,
  codeObservations: (_payload, submission) => ("missed" in submission && submission.missed ? submission.missed.map(entry => ({ entry, quote: FAKE_MISS_QUOTE, outcome: "wrong" as const })) : []),
};

export const FAKE_MISS_QUOTE = "(left out of the answer)";

/** Registers the fake type for one test. */
export function withFakeType(t: { after(fn: () => void): void }): void {
  t.after(registerPracticeType(fakePracticeType as PracticeType));
}

const t0 = 1_763_200_000_000;
/** The pose of a fake card and its acknowledgment, as the host saves them. */
export function fakePose(n: number, payload: FakePayload, problemId = `fp${n}`) {
  const input = { statement: "Read and answer.", mode: "recall", modelSolution: "x", payload };
  return [
    { id: `fa${n}`, role: "assistant", content: [{ type: "toolCall", id: `fc${n}`, name: "fake_questions", arguments: input }], stopReason: "toolUse", timestamp: t0 },
    { id: `fr${n}`, role: "toolResult", toolCallId: `fc${n}`, toolName: "fake_questions", content: [], isError: false, timestamp: t0,
      details: { pluginProblem: { protocolVersion: 1, problemId, pluginId: "language-learning", typeId: FAKE_TYPE_ID, label: "Fake", contractVersion: 1, input } } },
  ];
}

/** One submission on fake card `problemId`, message `id`. */
export function fakeSubmit(id: string, problemId: string, submission: FakeSubmission, thinking = "", processing?: unknown) {
  const envelope = { kind: "plugin-problem-submission", problemId, pluginId: "language-learning", typeId: FAKE_TYPE_ID, contractVersion: 1, submission, thinking,
    ...(processing === undefined ? {} : { processing: { result: processing } }), submittedAt: "2026-11-18T00:00:00Z" };
  return { id, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: t0 };
}

/** A conclude (or a dismissal) and its result. */
export function fakeConclude(n: number, outcome = "movedOn") {
  return [
    { id: `fk${n}`, role: "assistant", content: [{ type: "toolCall", id: `fkc${n}`, name: "conclude", arguments: { outcome, verdict: "v", rung: null, missClass: null } }], stopReason: "toolUse", timestamp: t0 },
    { id: `fkr${n}`, role: "toolResult", toolCallId: `fkc${n}`, toolName: "conclude", content: [], details: null, isError: false, timestamp: t0 },
  ];
}
