import type { AfterToolCallContext, Agent, AgentEvent, AgentMessage, BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import { newMessageId, selectedPracticeHistoryOf, type LhMessage } from "../core/native-messages.ts";
import { practiceResultOccurrence, type PluginConcludeInput, type PluginSelectedProblemSnapshot } from "../core/plugin-problems.ts";
import { samePluginQuestionOccurrence, type PluginQuestionOccurrence } from "../core/plugin-questions.ts";
import type { SelectedPracticeCloseAck, SelectedPracticePoseAck } from "../core/plugin-practice.ts";

type Source = { assistant: AssistantMessage; call: ToolCall; contentIndex: number };
type Ack = { content: ToolResultMessage["content"]; details: NonNullable<ToolResultMessage["details"]> };
type Payload = { type: "pose"; snapshot: PluginSelectedProblemSnapshot } | { type: "close"; pose: SelectedPracticePoseAck; input: PluginConcludeInput };
type Candidate = { source: Source; payload: Payload; acknowledgment: Ack; isCurrent(): boolean; finalized?: Ack };
type Proof = { candidate: Candidate; owner: AgentMessage; result: AgentMessage };
const ledgers = new WeakMap<Agent, SelectedPracticeLedger>();
export const selectedPracticeLedgerFor = (agent: Agent) => ledgers.get(agent);

/** Capture only host execution, then wait for canonical ownership. An ACP
 * response additionally needs proof that its own MCP write finished. */
export class SelectedPracticeLedger {
  private validated = new WeakMap<object, Source>();
  private candidates = new Map<AssistantMessage, Map<number, Candidate>>();
  private nativeAcks = new WeakSet<ToolResultMessage>();
  private poseAcks = new WeakSet<object>();
  private seen = new WeakSet<AssistantMessage>();
  private poses = new Set<string>();
  private closes = new Set<string>();
  constructor(private readonly native: boolean) {}

  bind(agent: Agent, poses: readonly string[], closes: readonly string[]) {
    ledgers.set(agent, this);
    this.poses = new Set(poses); this.closes = new Set(closes);
    agent.subscribe(event => {
      if ((event.type === "message_start" || event.type === "message_update" || event.type === "message_end") && event.message.role === "assistant") this.seen.add(event.message);
    });
  }
  validatedCall({ assistantMessage, toolCall, args }: BeforeToolCallContext) {
    if ((!this.poses.has(toolCall.name) && !this.closes.has(toolCall.name)) || !args || typeof args !== "object") return;
    const contentIndex = assistantMessage.content.indexOf(toolCall);
    if (contentIndex >= 0 && assistantMessage.content.filter(block => block.type === "toolCall" && block.id === toolCall.id).length === 1) {
      this.validated.set(args, { assistant: assistantMessage, call: toolCall, contentIndex });
    }
  }
  stage(args: object, toolCallId: string, name: string, acknowledgment: Ack, payload: Payload, isCurrent: () => boolean): boolean {
    const source = this.validated.get(args);
    if (!source || source.call.id !== toolCallId || source.call.name !== name || !isCurrent()) return false;
    this.validated.delete(args);
    const set = this.candidates.get(source.assistant) ?? new Map<number, Candidate>();
    if (set.has(source.contentIndex)) return false;
    set.set(source.contentIndex, { source, acknowledgment, payload, isCurrent });
    this.candidates.set(source.assistant, set);
    if (payload.type === "pose") this.poseAcks.add(acknowledgment.details as object);
    return true;
  }
  isPoseAcknowledgment(result: ToolResultMessage): boolean {
    return !result.isError && !!result.details && typeof result.details === "object" && this.poseAcks.has(result.details);
  }
  finalizedCall({ assistantMessage, toolCall, result, isError }: AfterToolCallContext) {
    const candidate = this.candidates.get(assistantMessage)?.get(assistantMessage.content.indexOf(toolCall));
    if (candidate?.source.call === toolCall && !isError && candidate.acknowledgment === result) candidate.finalized = result;
  }
  private matches(candidate: Candidate, result: ToolResultMessage) {
    return result.toolCallId === candidate.source.call.id && result.toolName === candidate.source.call.name && !result.isError &&
      candidate.finalized?.content === result.content && candidate.finalized.details === result.details;
  }
  confirmNativeAck(assistant: AssistantMessage, call: ToolCall, result: ToolResultMessage, terminating: boolean) {
    const candidate = this.candidates.get(assistant)?.get(assistant.content.indexOf(call));
    if (candidate?.source.call === call && (candidate.payload.type === "pose") === terminating && this.matches(candidate, result)) this.nativeAcks.add(result);
  }
  private decorate(source: AgentMessage, mapped: AgentMessage): AgentMessage {
    if (source.role !== "assistant" || mapped.role !== "assistant" || !this.seen.has(source)) return mapped;
    const poses: number[] = [], closes: number[] = [];
    mapped.content.forEach((block, index) => {
      if (block.type !== "toolCall") return;
      if (this.poses.has(block.name)) poses.push(index);
      if (this.closes.has(block.name)) closes.push(index);
    });
    return poses.length || closes.length ? { ...mapped, ...(poses.length ? { lhPracticePoseAttempts: poses } : {}), ...(closes.length ? { lhPracticeCloseAttempts: closes } : {}) } : mapped;
  }
  wire(original: AgentEvent, mapped: AgentEvent): AgentEvent {
    if ((original.type === "message_start" || original.type === "message_update" || original.type === "message_end") && "message" in mapped) {
      return { ...mapped, message: this.decorate(original.message, mapped.message) } as AgentEvent;
    }
    if (original.type === "turn_end" && mapped.type === "turn_end") return { ...mapped, message: this.decorate(original.message, mapped.message) };
    if (original.type === "agent_end" && mapped.type === "agent_end") return { ...mapped, messages: mapped.messages.map((message, index) => this.decorate(original.messages[index]!, message)) };
    return mapped;
  }
  proofs(original: readonly AgentMessage[], mapped: readonly AgentMessage[], reachedEnd: boolean, aborted: boolean) {
    const proofs: Proof[] = [];
    const failed = new Set<AgentMessage>();
    for (const [index, assistant] of original.entries()) {
      if (assistant.role !== "assistant") continue;
      const candidates = this.candidates.get(assistant);
      const owner = mapped[index];
      if (!candidates || owner?.role !== "assistant") continue;
      for (const candidate of candidates.values()) {
        const { call, contentIndex } = candidate.source;
        let proof: Proof | undefined;
        let disqualified = assistant.stopReason !== "toolUse" || !reachedEnd || (aborted && candidate.payload.type === "pose");
        for (let ri = index + 1; ri < original.length; ri++) {
          const result = original[ri]!, remapped = mapped[ri]!;
          if (result.role === "assistant" || result.role === "user" || result.role === "custom") break;
          if (result.role !== "toolResult" || result.details !== candidate.acknowledgment.details) continue;
          failed.add(remapped);
          const mappedCall = owner.content[contentIndex];
          if (proof || !this.matches(candidate, result) || (this.native && !this.nativeAcks.has(result)) ||
            assistant.content[contentIndex] !== call || mappedCall?.type !== "toolCall" || mappedCall.name !== call.name ||
            remapped.role !== "toolResult" || remapped.toolCallId !== mappedCall.id || remapped.toolName !== mappedCall.name) disqualified = true;
          else proof = { candidate, owner, result: remapped };
        }
        if (proof && !disqualified) proofs.push(proof);
      }
    }
    // Visibility stamps are returned separately: proof indices must refer to the
    // exact outgoing (decorated) objects, not to an older mapped array.
    const decorated = mapped.map((message, index) => this.decorate(original[index]!, message));
    const pair = new Map(mapped.map((message, index) => [message, decorated[index]!]));
    return { decorated, append: selectedPracticeAppend(proofs.map(proof => ({ ...proof, owner: pair.get(proof.owner)!, result: pair.get(proof.result)! })), new Set([...failed].map(message => pair.get(message)!))) };
  }
}

export interface SelectedPracticeAppend {
  hasCandidate(before: readonly AgentMessage[]): boolean;
  stamp(prefix: readonly LhMessage[], before: readonly AgentMessage[], plain: AgentMessage[]): void;
}

function selectedPracticeAppend(proofs: readonly Proof[], candidates: ReadonlySet<AgentMessage>): SelectedPracticeAppend {
  return {
    hasCandidate: before => before.some(message => candidates.has(message)),
    stamp(prefix, before, plain) {
      const accepted = new Set<number>();
      // Reject lookalike annotations in the suffix before inspecting it.
      for (const message of plain as LhMessage[]) { delete message.lhPracticePose; delete message.lhPracticeClose; }
      for (const proof of proofs) {
        const oi = before.indexOf(proof.owner), ri = before.indexOf(proof.result);
        if (oi < 0 || ri <= oi || before.lastIndexOf(proof.owner) !== oi || before.lastIndexOf(proof.result) !== ri) continue;
        const owner = plain[oi] as LhMessage | undefined, result = plain[ri] as LhMessage | undefined;
        const { candidate } = proof, { payload } = candidate;
        if (owner?.role !== "assistant" || result?.role !== "toolResult" || !candidate.isCurrent()) continue;
        const { contentIndex } = candidate.source, call = owner.content[contentIndex];
        if (call?.type !== "toolCall" || call.name !== candidate.source.call.name || result.toolCallId !== call.id || result.toolName !== call.name) continue;
        const id = owner.id ?? newMessageId(); owner.id = id;
        // The saved fold checks each acknowledgment's own identity, even
        // before persistTurn assigns IDs to the rest of the batch.
        result.id ??= newMessageId();
        const occurrence: PluginQuestionOccurrence = { messageId: id, contentIndex, toolCallId: call.id, toolName: call.name };
        const history = [...prefix, ...plain] as LhMessage[];
        if (practiceResultOccurrence(history, prefix.length + oi, occurrence)?.message !== result) continue;
        if (payload.type === "pose") {
          if (payload.snapshot.input.target?.length && !result.lhPracticeTarget) continue;
          result.lhPracticePose = { occurrence, snapshot: payload.snapshot };
          // Fold back the staged pose: a rejected earlier close cannot grant a free slot.
          const active = selectedPracticeHistoryOf(history.slice(0, prefix.length + ri + 1))?.active;
          if (!active || !samePluginQuestionOccurrence(active.occurrence, occurrence)) { delete result.lhPracticePose; continue; }
        } else {
          const atCall = selectedPracticeHistoryOf(history.slice(0, prefix.length + oi));
          if (!atCall?.active || atCall.active.pluginProblem?.protocolVersion !== 2 || atCall.active.pluginProblem.problemId !== payload.pose.snapshot.problemId ||
            !samePluginQuestionOccurrence(atCall.active.occurrence, payload.pose.occurrence)) continue;
          result.lhPracticeClose = { protocolVersion: 1, problemId: payload.pose.snapshot.problemId, problem: payload.pose.occurrence, occurrence,
            pluginId: payload.pose.snapshot.pluginId, typeId: payload.pose.snapshot.conclude.typeId, contractVersion: payload.pose.snapshot.conclude.contractVersion,
            input: payload.input, attemptIds: atCall.attempts.map(attempt => attempt.messageId) } satisfies SelectedPracticeCloseAck;
          if (!selectedPracticeHistoryOf(history)?.accepted.some(close => samePluginQuestionOccurrence(close.close.occurrence, occurrence))) {
            delete result.lhPracticeClose;
            continue;
          }
        }
        accepted.add(ri);
      }
      before.forEach((message, index) => {
        const result = plain[index];
        if (result?.role !== "toolResult" || !candidates.has(message) || accepted.has(index)) return;
        result.isError = true;
        result.content = [{ type: "text", text: "Selected practice action not committed." }];
        result.details = {};
        delete (result as LhMessage).lhPracticeTarget;
      });
    },
  };
}
