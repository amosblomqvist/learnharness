import type { Agent, AgentEvent, AgentMessage, AgentTool, BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import {
	createPluginQuestionParameters, preparePluginQuestionType, validatePluginQuestionInput, freezePluginQuestionValue,
	type PluginQuestionVariant, type PluginSavedQuestionAttempt,
	type PluginQuestionInput, type PluginSavedQuestionSnapshot, type PluginQuestionOccurrence, type PluginSelectedQuestionInput,
} from "../core/plugin-questions.ts";
import { newMessageId } from "../core/native-messages.ts";
import { invalidInputResult, questionResult } from "./tool-execute.ts";
import type { ProbeGate } from "./tools/probe.ts";

/** Prepared host registration after the SDK's typed admission boundary. */
export type NativePluginQuestionDefinition = Parameters<typeof preparePluginQuestionType>[0];

/** The accepted, single-invocation contribution snapshot; never reconstruct it. */
export interface NativePluginQuestionContribution {
	pluginId: string;
	definition: NativePluginQuestionDefinition;
	variant: PluginQuestionVariant;
	signal: AbortSignal;
	requireActive(): void;
}
interface Pose {
	questionId: string;
	input: PluginSavedQuestionSnapshot["input"];
	contribution: NativePluginQuestionContribution;
}
interface Epoch { poses: Map<number, Pose>; message?: AgentMessage }
interface ValidatedCall { epoch: Epoch; index: number; toolCallId: string; toolName: string }
/** Host-only proof, minted from a real ledger ACK before its object identity is lost.
 * The canonical message ID is assigned later by the host's message uniquifier. */
export interface NativeAnnotatedQuestionAck {
	occurrence: Omit<PluginQuestionOccurrence, "messageId">;
	snapshot: ReturnType<typeof snapshotFor>;
}
function attemptFor(contribution: NativePluginQuestionContribution): PluginSavedQuestionAttempt {
	const { definition, pluginId, variant } = contribution;
	return { protocolVersion: definition.availability === "selected" ? 3 : definition.gradeAnswer ? 2 : 1,
		...(definition.gradeAnswer ? { requiresGrading: true as const } : {}), pluginId, typeId: definition.id, label: definition.label, variant };
}
function snapshotFor(pose: Pose) {
	const { definition, variant } = pose.contribution;
	const base = { ...attemptFor(pose.contribution), questionId: pose.questionId,
		contractVersion: definition.contractVersion, input: pose.input,
		questionSchema: definition.questionSchema, answerSchema: definition.answerSchema,
		showThinking: definition.showThinking, requiresAnswerRefinement: !!definition.validateAnswer };
	// The input was admitted against this exact registration and variant.
	return definition.availability === "selected"
		? { ...base, protocolVersion: 3 as const, input: pose.input as PluginSelectedQuestionInput, ...(variant === "teach" ? { teachPresentation: definition.teachPresentation ?? "open" } : {}) }
		: { ...base, protocolVersion: definition.gradeAnswer ? 2 as const : 1 as const, input: pose.input as PluginQuestionInput };
}
const ledgers = new WeakMap<Agent, PluginQuestionLedger>();
export function pluginQuestionLedgerFor(agent: Agent): PluginQuestionLedger | undefined { return ledgers.get(agent); }

/** Private per-Agent proof of actual native execution, not a model-authored token. */
export class PluginQuestionLedger {
	private readonly definitions = new Map<string, NativePluginQuestionContribution>();
	private readonly epochs = new WeakMap<object, Epoch>();
	private readonly acknowledgments = new WeakMap<object, ValidatedCall>();
	private readonly validatedCalls = new WeakMap<object, ValidatedCall>();
	private current?: Epoch;
	readonly tools: AgentTool<any>[];

	constructor(contributions: readonly NativePluginQuestionContribution[], private readonly chatId: string,
		private readonly nodeExists?: (nodeId: string) => boolean,
		private readonly probeGate?: ProbeGate) {
		this.tools = contributions.map(contribution => {
			const { definition, variant } = contribution;
			const spec = definition[variant]!;
			this.definitions.set(spec.toolName, contribution);
			return {
				name: spec.toolName, label: definition.label, description: spec.description,
				parameters: createPluginQuestionParameters(definition, variant), executionMode: "sequential" as const,
				execute: async (toolCallId: string, input: unknown, signal?: AbortSignal) => {
					contribution.requireActive();
					if (signal?.aborted || contribution.signal.aborted) throw new Error("Operation aborted");
					if (variant === "probe" && this.probeGate?.probeConcluded) {
						return invalidInputResult(spec.toolName, ["the probe is already concluded — do not pose another question after probe_done"]);
					}
					const call = input && typeof input === "object" ? this.validatedCalls.get(input) : undefined;
					if (!call || call.toolName !== spec.toolName || call.toolCallId !== toolCallId) throw new Error("Question call occurrence unavailable");
					this.validatedCalls.delete(input as object);
					const accepted = validatePluginQuestionInput(definition, { chatId: this.chatId, variant, input });
					if (!accepted.ok) return invalidInputResult(spec.toolName, accepted.problems);
					if (variant === "teach" && (!accepted.value.nodeId || !this.nodeExists?.(accepted.value.nodeId)))
						return invalidInputResult(spec.toolName, ["nodeId must identify a live node in this session's plan map."]);
					contribution.requireActive();
					call.epoch.poses.set(call.index, { questionId: crypto.randomUUID(), input: accepted.value, contribution });
					if (variant === "probe" && this.probeGate) this.probeGate.questionOpen = true;
					const ack = { ...questionResult(), details: {} };
					this.acknowledgments.set(ack.details, call);
					return ack;
				},
			};
		});
	}

	/** SDK-provided raw call OBJECT and validated args identity bind execution to its exact content position. */
	validatedCall(context: BeforeToolCallContext): void {
		if (!this.definitions.has(context.toolCall.name)) return;
		const epoch = this.epochs.get(context.assistantMessage);
		const index = context.assistantMessage.content.indexOf(context.toolCall);
		if (!epoch || index < 0 || !context.args || typeof context.args !== "object") throw new Error("Question call occurrence unavailable");
		this.validatedCalls.set(context.args, { epoch, index, toolCallId: context.toolCall.id, toolName: context.toolCall.name });
	}

	bind(agent: Agent): void {
		ledgers.set(agent, this);
		agent.subscribe(event => {
			if (event.type !== "message_start" && event.type !== "message_update" && event.type !== "message_end") return;
			if (event.message.role !== "assistant") return;
			if (event.type === "message_start") this.current = { poses: new Map() };
			const epoch: Epoch = this.epochs.get(event.message) ?? this.current ?? { poses: new Map() };
			this.current = epoch;
			epoch.message = event.message;
			this.epochs.set(event.message, epoch);
		});
	}

	isAcknowledgment(value: unknown): boolean {
		if (!value || typeof value !== "object") return false;
		const result = value as { isError?: boolean; details?: unknown };
		return !result.isError && !!result.details && typeof result.details === "object" && this.acknowledgments.has(result.details);
	}

	/** ACP may omit exactly the ACK executed for this assistant occurrence. A
	 * lookalike result or even another real ACK is not evidence of this pose. */
	attestNativeAck(assistant: AssistantMessage, toolCall: ToolCall, value: unknown): NativeAnnotatedQuestionAck | undefined {
		if (!this.isAcknowledgment(value)) return;
		const result = value as { details: object; terminate?: boolean };
		const call = this.acknowledgments.get(result.details);
		if (result.terminate !== true || !call || this.epochs.get(assistant) !== call.epoch || assistant.content[call.index] !== toolCall || call.toolCallId !== toolCall.id || call.toolName !== toolCall.name) return;
		const pose = call.epoch.poses.get(call.index);
		if (!pose) return;
		pose.contribution.requireActive();
		if (pose.contribution.signal.aborted) return;
		return freezePluginQuestionValue({ occurrence: { contentIndex: call.index, toolCallId: call.toolCallId, toolName: call.toolName }, snapshot: snapshotFor(pose) });
	}

	private decorate(source: AgentMessage, mapped: AgentMessage, canonical: boolean): AgentMessage {
		if (mapped.role !== "assistant") return mapped;
		const annotations: Record<string, PluginSavedQuestionAttempt | PluginSavedQuestionSnapshot> = {};
		const epoch = this.epochs.get(source);
		if (!epoch) return mapped; // historical records are never reclassified by current tool names
		const id = canonical ? (mapped as AgentMessage & { id?: string }).id ?? newMessageId() : undefined;
		mapped.content.forEach((call, index) => {
			if (call.type !== "toolCall") return;
			const contribution = this.definitions.get(call.name);
			if (!contribution) return;
			const pose = canonical ? epoch?.poses.get(index) : undefined;
			annotations[String(index)] = freezePluginQuestionValue(pose
				? { ...snapshotFor(pose), occurrence: { messageId: id!, contentIndex: index, toolCallId: call.id, toolName: call.name } }
				: attemptFor(contribution));
		});
		if (!Object.keys(annotations).length) return mapped;
		return { ...mapped, ...(id ? { id } : {}), lhQuestions: Object.freeze(annotations) } as AgentMessage;
	}

	/** Called only AFTER admission and the uniquifier saw the original SDK event. */
	wire(original: AgentEvent, mapped: AgentEvent): AgentEvent | undefined {
		if (original.type === "tool_execution_end" && this.isAcknowledgment(original.result)) return undefined;
		if (original.type === "message_start" || original.type === "message_update" || original.type === "message_end") {
			if (this.isAcknowledgment(original.message)) return undefined;
			const e = mapped as typeof original;
			return { ...e, message: this.decorate(original.message, e.message, false) } as AgentEvent;
		}
		if (original.type === "turn_end" && mapped.type === "turn_end") return {
			...mapped, message: this.decorate(original.message, mapped.message, false),
			toolResults: mapped.toolResults.filter((_, index) => !this.isAcknowledgment(original.toolResults[index])),
		};
		if (original.type === "agent_end" && mapped.type === "agent_end") return {
			...mapped, messages: mapped.messages.flatMap((message, index) => this.isAcknowledgment(original.messages[index]) ? [] : [this.decorate(original.messages[index]!, message, false)]),
		};
		return mapped;
	}

	settled(original: readonly AgentMessage[], mapped: readonly AgentMessage[]): AgentMessage[] {
		return mapped.flatMap((message, index) => this.isAcknowledgment(original[index]) ? [] : [this.decorate(original[index]!, message, true)]);
	}
}
