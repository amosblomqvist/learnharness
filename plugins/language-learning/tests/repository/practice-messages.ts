// How the host saves a practice question in a chat: what it stamps on an accepted pose, and how the question ends.

/** The call that posed problem `problemId`, as the host names it on the pose and on everything that answers it. */
export const occurrence = (problemId: string) => ({ messageId: `${problemId}-call`, contentIndex: 0, toolCallId: `${problemId}-tool`, toolName: "drill" });

/** The fields of the tool result of an accepted pose. */
export const posed = (snapshot: object) => ({ details: { pluginProblem: snapshot },
  lhPracticePose: { snapshot, occurrence: occurrence((snapshot as { problemId: string }).problemId) } });

type Verdict = { outcome: string; verdict?: string; rung?: string | null; missClass?: string | null; retest?: boolean };

/** The arguments of one `conclude_question` call. */
export const conclusion = ({ outcome, verdict = "v", rung = null, missClass = null, retest = false }: Verdict) =>
  ({ statement: verdict, payload: { outcome, rung, missClass, retest } });

/** The fields of the tool result of an accepted conclusion of problem `problemId`. */
export const closed = (problemId: string, verdict: Verdict) => ({ details: null, lhPracticeClose: { problemId, input: conclusion(verdict) } });

/** The tutor's accepted conclusion of problem `problemId`: the call in message `ids.call` and its result. */
export function concluded(problemId: string, verdict: Verdict, ids: { call: string; result: string; toolCall: string }, timestamp = 1) {
  return [
    { id: ids.call, role: "assistant", content: [{ type: "toolCall", id: ids.toolCall, name: "conclude_question", arguments: conclusion(verdict) }], stopReason: "toolUse", timestamp },
    { id: ids.result, role: "toolResult", toolCallId: ids.toolCall, toolName: "conclude_question", content: [], isError: false, timestamp, ...closed(problemId, verdict) },
  ];
}

/** The learner's dismissal of problem `problemId`. */
export const dismissed = (id: string, problemId: string, timestamp = 1) =>
  ({ id, role: "custom", customType: "selected-practice-dismissed", content: "Problem dismissed.", display: true, details: { problemId, occurrence: occurrence(problemId) }, timestamp });
