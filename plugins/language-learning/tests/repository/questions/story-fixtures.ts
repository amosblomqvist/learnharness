/** Saved story relay turns as the host saves them, for the transcript, pipeline and tools tests. Synthetic data only. */
const t0 = 1_763_200_000_000;

/** The pose of story turn `n` (problem `sp<n>`, call `st<n>`) and its acknowledgment. */
export function storyPose(n: number, payload: object, ts = t0) {
  const input = { statement: "Continue the story.", mode: "recall", modelSolution: "下午他去逛了公园。", payload };
  return [
    { id: `sa${n}`, role: "assistant", content: [{ type: "toolCall", id: `st${n}`, name: "story_relay", arguments: input }], stopReason: "toolUse", timestamp: ts },
    { id: `sr${n}`, role: "toolResult", toolCallId: `st${n}`, toolName: "story_relay", content: [], isError: false, timestamp: ts,
      details: { pluginProblem: { protocolVersion: 1, problemId: `sp${n}`, pluginId: "language-learning", typeId: "story_relay", label: "Story", contractVersion: 1, input } } },
  ];
}

/** One submission on story turn `n`, message `id`. */
export function storySubmit(id: string, n: number, submission: object, thinking = "", ts = t0) {
  const envelope = { kind: "plugin-problem-submission", problemId: `sp${n}`, pluginId: "language-learning", typeId: "story_relay", contractVersion: 1, submission, thinking, submittedAt: "2026-11-18T00:00:00Z" };
  return { id, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: ts };
}

/** The tutor's conclude of turn `n` and its result. */
export function storyConclude(n: number, outcome = "solved", ts = t0) {
  return [
    { id: `sk${n}`, role: "assistant", content: [{ type: "toolCall", id: `skc${n}`, name: "conclude", arguments: { outcome, verdict: "v", rung: null, missClass: null } }], stopReason: "toolUse", timestamp: ts },
    { id: `skr${n}`, role: "toolResult", toolCallId: `skc${n}`, toolName: "conclude", content: [], details: null, isError: false, timestamp: ts },
  ];
}

/** A turn's payload on one word. */
export const storyPayload = (target: object[], form: "own_sentence" | "write_cued", cue: string) =>
  ({ target, form, cue, story: [], line: "周六早上，小明去了北京。", start: "下午他去" });
