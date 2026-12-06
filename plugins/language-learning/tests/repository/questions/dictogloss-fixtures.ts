/** Saved dictogloss passages as the host saves them, for the dictogloss, transcript, pipeline and tools tests. Synthetic
 * data only: a passage of three sentences that judges 博物馆, 参观 and 香菜. */
const t0 = 1_763_200_000_000;

export const PASSAGE = "上周我和朋友去了上海。我们参观了博物馆。我要了一碗羊肉面，不要香菜。";

/** The passage above split into its words and punctuation marks, as a new pose gives it. */
export const PASSAGE_WORDS = ["上周", "我", "和", "朋友", "去", "了", "上海", "。", "我们", "参观", "了", "博物馆", "。", "我", "要", "了", "一碗", "羊肉面", "，", "不要", "香菜", "。"];

/** The dictogloss on these target entries, with the passage above unless another is given. Older saved poses
 * carry no word list; a new pose in a script without spaces passes `words`. */
export const dictoglossPayload = (target: object[], text = PASSAGE, language = "zh", words?: string[]) =>
  ({ target, passage: { text, language, ...(words ? { words } : {}) } });

/** The pose of dictogloss `n` (problem `gp<n>`, call `gt<n>`) and its acknowledgment. */
export function dictoglossPose(n: number, payload: object, ts = t0) {
  const input = { statement: "Listen twice, then write the passage from memory.", mode: "recall", modelSolution: PASSAGE, payload };
  return [
    { id: `ga${n}`, role: "assistant", content: [{ type: "toolCall", id: `gt${n}`, name: "dictogloss", arguments: input }], stopReason: "toolUse", timestamp: ts },
    { id: `gr${n}`, role: "toolResult", toolCallId: `gt${n}`, toolName: "dictogloss", content: [], isError: false, timestamp: ts,
      details: { pluginProblem: { protocolVersion: 1, problemId: `gp${n}`, pluginId: "language-learning", typeId: "dictogloss", label: "Listen and write it down", contractVersion: 1, input } } },
  ];
}

/** One submission on dictogloss `n`, message `id`, with the learner's notes in their thinking. */
export function dictoglossSubmit(id: string, n: number, submission: object, thinking = "", processing?: object, ts = t0) {
  const envelope = { kind: "plugin-problem-submission", problemId: `gp${n}`, pluginId: "language-learning", typeId: "dictogloss", contractVersion: 1, submission, thinking,
    ...(processing ? { processing: { result: processing } } : {}), submittedAt: "2026-11-18T00:00:00Z" };
  return { id, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: ts };
}

/** The tutor's conclude of dictogloss `n` and its result. */
export function dictoglossConclude(n: number, outcome = "solved", ts = t0) {
  return [
    { id: `gk${n}`, role: "assistant", content: [{ type: "toolCall", id: `gkc${n}`, name: "conclude", arguments: { outcome, verdict: "v", rung: null, missClass: null } }], stopReason: "toolUse", timestamp: ts },
    { id: `gkr${n}`, role: "toolResult", toolCallId: `gkc${n}`, toolName: "conclude", content: [], details: null, isError: false, timestamp: ts },
  ];
}
