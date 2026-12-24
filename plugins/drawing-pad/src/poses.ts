import type { PluginSubmissionOccurrence } from "learnharness-plugin-api";

// Read only the small acknowledgment vocabulary; do not instantiate arbitrary
// recursively immutable custom payload/solution types while inspecting identity.
type History = readonly unknown[];
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function positionKey(occurrence: PluginSubmissionOccurrence): string {
  return JSON.stringify([occurrence.messageId, occurrence.contentIndex, occurrence.toolCallId]);
}
/** Which question or problem an occurrence is, within its session history. A live
 * message's local `c_` id is replaced by its saved id, so the tool call id is the
 * identity, qualified by position only where saved history reuses that id. This is
 * the host's nativeSubmissionDraftKey rule. */
export function occurrenceIdentity(messages: History, occurrence: PluginSubmissionOccurrence): string {
  let uses = 0;
  for (const value of messages) {
    const message = object(value);
    if (!message || message.role !== "assistant" || typeof message.id !== "string" || message.id.startsWith("c_") || !Array.isArray(message.content)) continue;
    for (const part of message.content as unknown[]) {
      const call = object(part);
      if (call?.type === "toolCall" && call.id === occurrence.toolCallId) uses++;
    }
  }
  return uses > 1 ? positionKey(occurrence) : occurrence.toolCallId;
}
/** For callers without the history: whether either form of an occurrence's identity was observed. */
export function observedPose(seen: ReadonlySet<string>, occurrence: PluginSubmissionOccurrence): boolean {
  return seen.has(occurrence.toolCallId) || seen.has(positionKey(occurrence));
}
/** Observe pose ACKNOWLEDGMENTS only, never infer active input, shuffle options,
 * read solutions, or interpret conclude/dismissal/model prose. Custom identities
 * come from host-persisted details.pluginProblem, not arbitrary custom tool names. */
export function acceptedPoseKeys(messages: History): string[] {
  const results = new Map<string, { index: number; native: boolean; custom: boolean }>();
  messages.forEach((value, index) => {
    const message = object(value);
    if (!message || message.role !== "toolResult" || message.isError || typeof message.toolCallId !== "string" || typeof message.toolName !== "string") return;
    const details = object(message.details);
    const snapshot = object(details?.pluginProblem);
    const custom = snapshot?.protocolVersion === 1 && typeof snapshot.problemId === "string" &&
      typeof snapshot.pluginId === "string" && typeof snapshot.typeId === "string";
    if (message.toolName === "problem" || custom) results.set(JSON.stringify([message.toolCallId, message.toolName]),
      { index, native: message.toolName === "problem", custom });
  });
  const poses: string[] = [];
  messages.forEach((value, index) => {
    const message = object(value);
    if (!message || message.role !== "assistant" || typeof message.id !== "string" || !Array.isArray(message.content)) return;
    const messageId = message.id;
    message.content.forEach((value: unknown, contentIndex: number) => {
      const part = object(value);
      if (!part || part.type !== "toolCall" || typeof part.id !== "string" || typeof part.name !== "string") return;
      const ack = results.get(JSON.stringify([part.id, part.name]));
      if (!ack || ack.index <= index || (!ack.native && !ack.custom)) return;
      poses.push(occurrenceIdentity(messages, { messageId, contentIndex, toolCallId: part.id, toolName: part.name }));
    });
  });
  return poses;
}
export function parsePoseResponse(value: unknown, sessionId: string): string[] {
  const input = object(value);
  if (!input || input.sessionId !== sessionId || !Array.isArray(input.poses) || !input.poses.every(pose => typeof pose === "string"))
    throw new Error("Could not confirm the current practice problem. Your drawing has been kept.");
  return input.poses as string[];
}
