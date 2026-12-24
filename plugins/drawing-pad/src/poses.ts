import type { PluginSubmissionOccurrence } from "learnharness-plugin-api";

// Read only the small acknowledgment vocabulary; do not instantiate arbitrary
// recursively immutable custom payload/solution types while inspecting identity.
type History = readonly unknown[];
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
export function occurrenceKey(occurrence: PluginSubmissionOccurrence): string {
  return JSON.stringify([occurrence.messageId, occurrence.contentIndex, occurrence.toolCallId, occurrence.toolName]);
}
/** Observe pose ACKNOWLEDGMENTS only, never infer active input, shuffle options,
 * read solutions, or interpret conclude/dismissal/model prose. Custom identities
 * come from host-persisted details.pluginProblem, not arbitrary custom tool names. */
export function acceptedPoseKeys(messages: History): string[] {
  const accepted: { messageIndex: number; contentIndex: number; key: string }[] = [];
  let pending = new Map<string, { messageIndex: number; contentIndex: number; key: string }[]>();
  messages.forEach((value, messageIndex) => {
    const message = object(value);
    if (!message) return;
    if (message.role === "assistant") {
      pending = new Map();
      if (typeof message.id !== "string" || !Array.isArray(message.content)) return;
      const messageId = message.id;
      message.content.forEach((value: unknown, contentIndex: number) => {
        const part = object(value);
        if (!part || part.type !== "toolCall" || typeof part.id !== "string" || typeof part.name !== "string") return;
        const key = JSON.stringify([part.id, part.name]);
        const queue = pending.get(key) ?? [];
        queue.push({ messageIndex, contentIndex, key: occurrenceKey({ messageId, contentIndex, toolCallId: part.id, toolName: part.name }) });
        pending.set(key, queue);
      });
      return;
    }
    if (message.role !== "toolResult" || message.isError || typeof message.toolCallId !== "string" || typeof message.toolName !== "string") return;
    const details = object(message.details);
    const snapshot = object(details?.pluginProblem);
    const custom = snapshot?.protocolVersion === 1 && typeof snapshot.problemId === "string" &&
      typeof snapshot.pluginId === "string" && typeof snapshot.typeId === "string";
    if (message.toolName !== "problem" && !custom) return;
    const occurrence = pending.get(JSON.stringify([message.toolCallId, message.toolName]))?.shift();
    if (occurrence) accepted.push(occurrence);
  });
  return accepted.sort((a, b) => a.messageIndex - b.messageIndex || a.contentIndex - b.contentIndex).map(occurrence => occurrence.key);
}
export function parsePoseResponse(value: unknown, sessionId: string): string[] {
  const input = object(value);
  if (!input || input.sessionId !== sessionId || !Array.isArray(input.poses) || !input.poses.every(pose => typeof pose === "string"))
    throw new Error("Could not confirm the current practice problem. Your drawing has been kept.");
  return input.poses as string[];
}
