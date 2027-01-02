import type { AfterToolCallContext, Agent, AgentMessage, BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "../core/native-messages.ts";
import { clonePluginQuestionJson } from "../core/plugin-questions.ts";
import type { PluginPracticeTargets } from "../core/plugins.ts";
import { NATIVE_GRAPH_RECORD_KIND } from "../core/record-kinds.ts";

type SourceAuthority = "none" | "session" | "record";

/** A turn's captured saved binding and optional exact record registration. */
export interface PracticeTargetSource {
	readonly recordKindId?: string;
	readonly capability?: { description: string; resolve(targets: readonly string[]): ReturnType<PluginPracticeTargets["resolve"]> };
	authority(): SourceAuthority;
}

type PoseInput = { target?: string[] };
type Ack = { content: ToolResultMessage["content"]; details: unknown };
type Occurrence = { assistant: AssistantMessage; call: ToolCall; contentIndex: number };
type Accepted = { isCurrent(): boolean; acknowledge(result: Ack, contributionCurrent?: () => boolean): void };
type Resolved = { accepted: Accepted } | { problems: string[] };
type Pose = { source: Occurrence; target?: readonly string[]; candidate: Ack; isCurrent(): boolean; finalized?: Ack };
export interface PracticeTargetProof {
	owner: AgentMessage;
	result: AgentMessage;
	ownerId: string | undefined;
	resultId: string | undefined;
	contentIndex: number;
	toolCallId: string;
	toolName: string;
	recordKindId: string;
	target?: readonly string[];
	isCurrent(): boolean;
}
const ledgers = new WeakMap<Agent, PracticeTargetLedger>();
export const practiceTargetLedgerFor = (agent: Agent) => ledgers.get(agent);

/** Heal an explicit empty array before validation, including a stringified
 * array, without changing the model's call or bypassing the actual schema. */
export function omitEmptyPracticeTarget(input: unknown): unknown {
	if (!input || typeof input !== "object" || !Array.isArray((input as PoseInput).target) || (input as PoseInput).target!.length !== 0) return input;
	const { target: _target, ...args } = input as PoseInput;
	return args;
}

function nonblankStrings(value: unknown): value is string[] {
	return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === "string" && item.trim().length > 0);
}

function resolveTargets(source: PracticeTargetSource, targets: readonly string[]): { target: readonly string[] } | { problems: string[] } {
	if (!source.capability) return { problems: ["Practice targets are unavailable for this record; omit target entirely."] };
	try {
		const raw: unknown = source.capability.resolve(Object.freeze([...targets]));
		if (raw && typeof (raw as { then?: unknown }).then === "function") {
			void Promise.resolve(raw).catch(() => {});
			return { problems: ["Practice target resolution must be synchronous."] };
		}
		const copy = clonePluginQuestionJson(raw);
		if (copy && typeof copy === "object" && !Array.isArray(copy) && Object.keys(copy).length === 1) {
			if (nonblankStrings(copy.ids)) return { target: Object.freeze([...new Set(copy.ids)]) };
			if (nonblankStrings(copy.problems)) return { problems: copy.problems };
		}
		return { problems: ["Practice target resolution returned invalid ids or validation problems."] };
	} catch { return { problems: ["Practice target resolution failed."] }; }
}

/** Same physical-call/ACK witness on Pi and ACP. ACP alone must additionally
 * prove that exact ToolResultMessage crossed MCP and ended synchronously. */
export class PracticeTargetLedger {
	private readonly validated = new WeakMap<object, Occurrence>();
	private readonly poses = new Map<AssistantMessage, Map<number, Pose>>();
	private readonly nativeAcks = new WeakSet<ToolResultMessage>();
	private readonly names = new Set<string>();

	constructor(readonly source: PracticeTargetSource, private readonly native: boolean) {}

	get usesGraph(): boolean { return this.source.recordKindId === NATIVE_GRAPH_RECORD_KIND; }

	private authority(): SourceAuthority {
		try { return this.source.authority(); }
		catch { return "none"; }
	}

	bind(agent: Agent, names: readonly string[]): void {
		ledgers.set(agent, this);
		for (const name of names) this.names.add(name);
	}

	validatedCall({ assistantMessage, toolCall, args }: BeforeToolCallContext): void {
		if (!this.names.has(toolCall.name) || !args || typeof args !== "object") return;
		const contentIndex = assistantMessage.content.indexOf(toolCall);
		if (contentIndex < 0 || assistantMessage.content.filter(block => block.type === "toolCall" && block.id === toolCall.id).length !== 1) return;
		this.validated.set(args, { assistant: assistantMessage, call: toolCall, contentIndex });
	}

	private consumeOccurrence(input: object, toolName: string): Occurrence | undefined {
		const source = this.validated.get(input);
		if (source?.call.name !== toolName) return undefined;
		this.validated.delete(input);
		return source;
	}

	private stage(source: Occurrence, candidate: Ack, target: readonly string[] | undefined, contributionCurrent?: () => boolean): void {
		const calls = this.poses.get(source.assistant) ?? new Map<number, Pose>();
		if (calls.has(source.contentIndex)) return;
		// MCP closes the tool's lease on a lawful stop. The saved source,
		// native receipt and turn abort state govern canonical publication.
		calls.set(source.contentIndex, { source, target, candidate, isCurrent: () => contributionCurrent?.() !== false && this.authority() === "record" });
		this.poses.set(source.assistant, calls);
	}

	/** Observe the ordinary Graph success, never determine its admission or
	 * re-read the graph. Only the separate attestation deduplicates ids. */
	acknowledgeGraph(input: object, toolName: string, candidate: Ack, ids?: readonly string[], contributionCurrent?: () => boolean): void {
		const source = this.consumeOccurrence(input, toolName);
		if (!source || !this.usesGraph || this.authority() !== "record") return;
		this.stage(source, candidate, ids?.length ? Object.freeze([...new Set(ids)]) : undefined, contributionCurrent);
	}

	admit(input: PoseInput, toolName: string, signal?: AbortSignal): Resolved {
		const source = this.consumeOccurrence(input, toolName);
		if (!source || this.usesGraph) return { problems: ["Practice call occurrence unavailable."] };
		const supplied = !!input.target?.length;
		const admitted = (current: SourceAuthority) => !signal?.aborted && (current === "record" || (!supplied && current === "session"));
		const isCurrent = () => admitted(this.authority());
		const unavailable = { problems: ["The saved practice target source is no longer available."] };
		let current = this.authority();
		if (!admitted(current)) return unavailable;
		const resolved: { target?: readonly string[] } | { problems: string[] } = supplied ? resolveTargets(this.source, input.target!) : {};
		// Only a supplied target ran the resolver (including authored getters).
		if (supplied) current = this.authority();
		if (!admitted(current)) return unavailable;
		if ("problems" in resolved) return resolved;
		const accepted: Accepted = {
			isCurrent,
			acknowledge: (candidate, contributionCurrent) => {
				// A session-only pose is valid, but not a record attestation.
				if (current === "record") this.stage(source, candidate, resolved.target, contributionCurrent);
			},
		};
		return { accepted };
	}

	finalizedCall({ assistantMessage, toolCall, result, isError }: AfterToolCallContext): void {
		const pose = this.poses.get(assistantMessage)?.get(assistantMessage.content.indexOf(toolCall));
		if (pose?.source.call === toolCall && !isError && pose.candidate === result) pose.finalized = result;
	}

	confirmNativeAck(assistant: AssistantMessage, call: ToolCall, result: ToolResultMessage): void {
		const pose = this.poses.get(assistant)?.get(assistant.content.indexOf(call));
		if (pose?.source.call === call && this.matches(pose, result)) this.nativeAcks.add(result);
	}

	private matches(pose: Pose, message: ToolResultMessage): boolean {
		return !message.isError && message.toolCallId === pose.source.call.id && message.toolName === pose.source.call.name &&
			!!pose.finalized && message.content === pose.finalized.content && message.details === pose.finalized.details;
	}

	/** Capture only an exact new ACK; retain mapped object identities so
	 * canonical settlement can select its actual append before stamping. */
	settlementProofs(original: readonly AgentMessage[], mapped: readonly AgentMessage[]): PracticeTargetProof[] {
		const proofs: PracticeTargetProof[] = [];
		const { recordKindId } = this.source;
		if (recordKindId === undefined) return proofs;
		for (const [index, assistant] of original.entries()) {
			if (assistant.role !== "assistant" || assistant.stopReason !== "toolUse") continue;
			const calls = this.poses.get(assistant);
			const owner = mapped[index];
			if (!calls || owner?.role !== "assistant") continue;
			for (const pose of calls.values()) {
				const { call, contentIndex } = pose.source;
				const mappedCall = owner.content[contentIndex];
				if (assistant.content[contentIndex] !== call || mappedCall?.type !== "toolCall" || mappedCall.name !== call.name) continue;
				let resultIndex = -1;
				for (let i = index + 1; i < original.length; i++) {
					const message = original[i]!;
					if (message.role === "assistant" || message.role === "user") break;
					if (message.role !== "toolResult" || message.toolCallId !== call.id || message.toolName !== call.name) continue;
					if (resultIndex !== -1 || !this.matches(pose, message) || (this.native && !this.nativeAcks.has(message))) { resultIndex = -1; break; }
					resultIndex = i;
				}
				const result = mapped[resultIndex];
				if (result?.role !== "toolResult" || result.toolCallId !== mappedCall.id || result.toolName !== mappedCall.name ||
					(result as LhMessage).lhPracticeTarget !== undefined) continue;
				proofs.push({ owner, result, ownerId: (owner as LhMessage).id, resultId: (result as LhMessage).id, contentIndex, toolCallId: mappedCall.id, toolName: mappedCall.name,
					recordKindId, target: pose.target, isCurrent: pose.isCurrent });
			}
		}
		return proofs;
	}
}
