import { createAppAgent } from "./app-agent.ts";
import { ANTIGRAVITY_PROVIDER } from "./antigravity/constants.ts";
import type { AcpFrontendOptions } from "./antigravity/acp-agent.ts";
import type { AfterToolCallContext, Agent, AgentEvent, AgentMessage, AgentTool, BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import { invalidInputResult, questionResult } from "./tool-execute.ts";
import { providerEventObserver } from "./provider-events.ts";
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	type Model,
	type StreamFunction,
	type ToolCall,
	type Usage,
} from "@earendil-works/pi-ai";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { claimUniqueToolCallId, remapAssistantToolCalls } from "../core/call-ids.ts";
import type { SteerMessage } from "../core/contracts.ts";
import { PATHS } from "../../config.ts";
import { APP_IDENTITY, piEngineFor, type PiEngine } from "./models.ts";
import { effectivePromptSegments, referencedPromptTexts, SAVED_SESSION_EVIDENCE_SEGMENT } from "./prompt-segments.ts";
import {
	askUserQuestionTool,
	createFreeTools,
	createProbeGate,
	createProberTools,
	type FreeToolContext,
	createTeacherTools,
	type PlanTreeCell,
	type ProbeDoneContext,
	type ProbeGate,
	type ProberToolContext,
	type TeacherToolContext,
} from "./tools.ts";
import { practiceTools, createPracticeGate, type PracticeGate, type PracticeToolContext } from "./tools/practice.ts";
import { pluginProblemTools, pluginConcludeTools, isPluginProblemPoseAcknowledgment, type NativePluginProblemContribution, type NativePluginConcludeContribution } from "./plugin-problem-tools.ts";
import { SelectedPracticeLedger } from "./selected-practice.ts";
import type { PluginSelectedProblemSnapshot } from "../core/plugin-problems.ts";
import { PracticeTargetLedger, type PracticeTargetSource } from "./practice-targets.ts";
import { healToolRecord, withArgumentHeal } from "./tools/heal.ts";
import { sendToUserApplies, sendToUserTool } from "./tools/send-to-user.ts";
import { createQuerySessionsTool } from "./tools/query-sessions.ts";
import { createGrepSessionsTool, GREP_SESSIONS_TOOL } from "./tools/grep-sessions.ts";
import type { SessionMemory } from "../core/session-evidence.ts";
import { makeNarrationGuard, narrationGuardApplies, SEND_TO_USER_DELIVERY_RULE } from "./narration-guard.ts";
import { createReadTool, readTool } from "./tools/read.ts";
import { quizInputObject, quizInputProblems } from "../core/question-core.ts";
import { QUERY_SESSIONS_TOOL, QUESTION_TOOLS, TOGGLEABLE_TOOLS, type EnabledTools } from "../core/pending.ts";
import type { PluginSessionKindPrompt, PluginToolContext } from "../core/plugins.ts";
import type { ChatKind } from "../core/contracts/chat.ts";
import { applySessionKindToolDelta, type PreparedPluginSessionKind, type SessionKindPhase } from "../core/plugin-session-kinds.ts";
import { toLlmMessages, nativeInputCause, PRACTICE_PROBLEM_TOOL, PRACTICE_CONCLUDE_TOOL } from "../core/native-messages.ts";
import type { ChatGPTRequestCycle } from "./chatgpt-request-cycle.ts";
import { usageWasAdmitted } from "./subscription-request-cycle.ts";
import { PluginQuestionLedger, type NativePluginQuestionContribution } from "./plugin-question-tools.ts";

/**
 * The two teaching-side agents (docs/archive/probe-teach-split.md): the PROBER and
 * the TEACHER. Same transcript, different prompts and tool sets; the
 * chat-handler constructs ONE per request off the transcript's seam
 * (probe_done = teacher) — the STATELESS per-turn engine (docs/
 * docs/archive/pi-engine-swap.md §2): the persisted record is the source of truth, the
 * agent is rebuilt from it every POST and discarded at turn end.
 *
 * Engines are injectable so tests can pass a scripted faux engine and drive
 * deterministic lessons (see tests/chat-flow.test.ts).
 *
 * System prompts are COMPOSED per agent: system-prompt.md (the shared base:
 * agent, voice, philosophy, accuracy) + every numeric-prefix fragment in
 * that agent's directory (src/agent/prompts/prober/ or
 * src/agent/prompts/teacher/), in sorted filename order, then the shared/
 * fragments as a trailing appendix (question tools, learner files,
 * formatting) — the 2026-09-27 reorder: the agent's job and method lead,
 * the mechanics trail. Joined with `---` separators.
 *
 * ONLY numeric-prefix files load — the loader enforces the convention, so
 * non-fragment documentation (README.md, …) can live in the directories
 * without ever leaking into the model's prompt.
 */

/** Which agent's prompt directory to compose. Practice (2026-10-04)
 *  composes ONLY its own directory — see prompt-segments.ts. */
export type AgentKind = SessionKindPhase;

/** Reserve conversation builtins even when role/mechanics/settings gates hide them.
 * New builtin names must join this catalog; actual turn tools are reserved too. */
export const CONVERSATION_TOOL_NAMES = Object.freeze([
	...QUESTION_TOOLS, ...TOGGLEABLE_TOOLS, QUERY_SESSIONS_TOOL, GREP_SESSIONS_TOOL, "probe_done", "read", "ls", "find", "grep",
	"plan_init", "list_sessions", "list_propositions", "problem", "conclude", sendToUserTool.name,
] as const);

const SESSION_EVIDENCE_DEFAULTS = [
	{ name: QUERY_SESSIONS_TOOL, create: (memory: SessionMemory) => createQuerySessionsTool(memory.query) },
	{ name: GREP_SESSIONS_TOOL, create: (memory: SessionMemory) => createGrepSessionsTool(memory.grep) },
] as const;

type PhaseToolDelta = Readonly<Record<string, boolean>>;

function sessionEvidenceDefaults(phase: SessionKindPhase, enabled: boolean, delta?: PhaseToolDelta) {
	return !enabled ? [] : delta ? applySessionKindToolDelta(SESSION_EVIDENCE_DEFAULTS, delta, phase) : SESSION_EVIDENCE_DEFAULTS;
}

// P2 (2026-09-19): segment discovery + override resolution live in ONE
// canonical place now — src/store/prompt-overrides.ts (listSourceSegments
// mirrors this loader's rules, shared/ included). The agent imports it for
// the static-file seam; the local fragment discovery helpers are retired.

/** Compose source/override segments in discovery order. Tool-gated doctrine
 * follows actual registration, including any override at that segment key. */
export function composeInstructions(kind: AgentKind, switches?: Record<string, boolean>, hasSessionMemory = false): string {
	const segments = effectivePromptSegments(kind, switches ?? {});
	return segments
		.filter(segment => hasSessionMemory || segment.path !== SAVED_SESSION_EVIDENCE_SEGMENT)
		.map((s) => (s.enabled ? s.overrideText! : s.sourceText))
		.map((t) => t.trim())
		.filter(Boolean)
		.join("\n\n---\n\n");
}

/** A string replaces the native phase fragments. An ordered recipe replaces
 * the whole phase prompt, including the shared base and appendix. Practice
 * composes no shared base, so its string form is the kind text followed by
 * the practice phase's shared appendix. Free keeps only the shared base. */
export function composeSessionKindInstructions(
	phase: SessionKindPhase, prompt: PluginSessionKindPrompt, switches: Record<string, boolean> = {},
	evidence?: { enabled: boolean; toolDelta?: PhaseToolDelta },
): string {
	// The fragment teaches both tools. Apply the same effective default-tool
	// selection here (including for compaction's estimate) as in the registry.
	const hasEvidencePair = sessionEvidenceDefaults(phase, evidence?.enabled === true, evidence?.toolDelta).length === SESSION_EVIDENCE_DEFAULTS.length;
	const allowsSegment = (path: string) => hasEvidencePair || path !== SAVED_SESSION_EVIDENCE_SEGMENT;
	let texts: string[];
	if (typeof prompt === "string") {
		const shared = effectivePromptSegments(phase, switches).filter((s) => s.shared && allowsSegment(s.path));
		const textOf = (s: (typeof shared)[number]) => s.enabled ? s.overrideText! : s.sourceText;
		const base = shared.filter((s) => s.path === "system-prompt.md").map(textOf);
		const appendix = shared.filter((s) => s.path !== "system-prompt.md").map(textOf);
		texts = [...base, prompt, ...appendix];
	} else {
		const parts = prompt.filter(part => !("segment" in part) || allowsSegment(part.segment));
		const referenced = referencedPromptTexts(parts.flatMap((part) => "segment" in part ? [part.segment] : []), switches);
		texts = parts.map((part) => "segment" in part ? referenced.get(part.segment)! : part.text);
	}
	return texts.map((text) => text.trim()).filter(Boolean).join("\n\n---\n\n");
}

/** The session-kind facts an agent build needs (the handler resolves them). */
export interface AgentSessionKind {
	/** Exact kind id: "teach", "practice" or "<pluginId>:<localId>". */
	id: ChatKind;
	/** Plugin kinds only: per-phase prompt text or full ordered recipes, for
	 *  the phases the kind's shape runs. */
	prompts?: Readonly<Partial<Record<SessionKindPhase, PluginSessionKindPrompt>>>;
	/** Plugin kinds only: per-phase native tool delta (false removes; forced tools stay). */
	tools?: Readonly<Partial<Record<SessionKindPhase, PhaseToolDelta>>>;
	/** Live registration of a kind whose saved chat opted into selection. */
	selected?: PreparedPluginSessionKind;
}

// Cache bare source composition per kind. Live turns re-read override files;
// any agent with the session memory tools also composes the gated fragment.
const composedInstructions: Record<AgentKind, string> = {
	prober: composeInstructions("prober"),
	teacher: composeInstructions("teacher"),
	practice: composeInstructions("practice"),
	free: composeInstructions("free"),
};

// Money channel (wave 4): the chat-handler passes a per-turn collector;
// every model call's usage lands in the chat record's turns log
// (ChatStore.appendTurnUsage). The narrow param keeps the seam honest.
export type StepUsageCollector = (usage: Usage) => void;

/** Per-request construction options (the handler wires all of these). */
export interface AgentBuildOptions {
	/** Model + stream function — tests inject a scripted faux engine. */
	engine?: PiEngine;
	callPurpose?: { background: boolean };
	requestCycle?: ChatGPTRequestCycle;
	/** Native session cache authority remains with the server-owned record. */
	acpResume?: Pick<AcpFrontendOptions, "resume" | "invalidateResume" | "historyHandoff" | "authority" | "steerAuthority" | "onAuthorityLost" | "onPromptAuthorityChanged">;
	/** Tentative context is consumed only when the native prompt was sent. */
	onNativePromptDispatched?: AcpFrontendOptions["onPromptDispatched"];
	/** Offline ACP transport fixture, analogous to an injected Pi stream. */
	runAcp?: AcpFrontendOptions["runAcp"];
	/** The initial transcript, as pi messages (the record IS agent state). */
	messages?: AgentMessage[];
	/** Money channel: one call per model request. */
	onUsage?: StepUsageCollector;
	/** Append-only reference updates before each already-scheduled internal
	 * model call. Does not schedule an extra call or interrupt live output. */
	contextUpdates?: (messages: readonly AgentMessage[]) => AgentMessage[];
	/** Validate the actual selected context after prepared/queued messages
	 * join, before dispatch. Throws through the SDK's normal failed-response
	 * lifecycle, never through the conversion seam. */
	validateContext?: (messages: readonly AgentMessage[]) => void;
	/** Tests may pass a bare tool registry to drive deterministic flows.
	 *  An explicit registry is NEVER toggle-filtered — the caller owns it. */
	tools?: Record<string, AgentTool<any>>;
	/** Server-owned per-turn resolver. Explicit tools test overrides bypass it.
	 * No conversation identity means no factory call. */
	pluginContributions?: (context: PluginToolContext, reservedToolNames: readonly string[], selectedKind?: PreparedPluginSessionKind, pending?: PluginSelectedProblemSnapshot) => {
		instructions: readonly string[];
		tools: readonly AgentTool<any>[];
		questionTypes?: readonly NativePluginQuestionContribution[];
		problemTypes?: readonly NativePluginProblemContribution[];
		concludeTypes?: readonly NativePluginConcludeContribution[];
	};
	/** Per-user tool settings from chat-handler. An explicit false hides
	 *  the affected builtin; the main-session memory tools share one switch. */
	toolToggles?: EnabledTools;
	/** Host read ports supplied together, only for main session turns. */
	sessionMemory?: SessionMemory;
	/** Per-segment system-prompt override SWITCHES (the settings record's
	 *  agent.prompts map, absent key = off — same keys the settings routes
	 *  and effectivePromptSegments use). Provided → the prompt composes
	 *  fresh per turn, honoring enabled overrides (switch on + file
	 *  exists); absent → the cached pure-source composition. */
	promptSwitches?: Record<string, boolean>;
	/** The session's kind; absent reads as the native kind of the agent
	 *  (teach for prober/teacher, practice for practice). */
	sessionKind?: AgentSessionKind;
	/** Tool-call ids already present in this chat's record: when supplied,
	 *  colliding ids emitted by resetting-ID providers (e.g. DeepSeek `call_0`)
	 *  are reminted at the stream boundary BEFORE pi-agent-core executes tools
	 *  so tool.execute, jobStore dedup, wire events, and persistTurn all share
	 *  one canonical ID. */
	usedToolCallIds?: ReadonlySet<string>;
	/** Native conversation identity: the existing persisted chat id, reused
	 * across reconstructed prober, teacher, and practice Agents.
	 * Debug: when set AND LH_PROVIDER_EVENTS=1, raw provider stream events
	 *  (pre-normalization) append to data/debug/provider-events/
	 *  <chatId>.jsonl via providerEventObserver — the GLM-truncation /
	 *  DeepSeek-id incident layer. Absent or env-off → no observer. */
	chatId?: string;
}

/**
 * The turn's question-stop rule (docs/archive/pi-engine-swap.md §2; Wave A
 * 2026-09-26, owner Option A): a question tool call (quiz /
 * ask_user_question) that RESOLVED — its synthetic "question posed" result
 * is not an error — ends the run: the learner's answer arrives as the next
 * POST. A call that FAILED authoring validation (error result) must NOT
 * stop the run — the model retries within the same turn, exactly the old
 * InvalidToolInputError semantics.
 *
 * Question results also carry terminate: true (tool-execute's
 * questionResult), so single-question batches stop natively at the pi
 * loop's own batch check; this finishTurn hook (0.87.1 rename of
 * shouldStopAfterTurn) is the
 * belt-and-suspenders HALF for the mixed batch (a question + other calls
 * in one message) that terminate-only semantics would let run on — the
 * learner cannot answer while a turn is in flight (per-chat 409), so a
 * cleanly-posed question MUST always end the turn. Practice's problem pose
 * has the same wait-for-the-learner contract, including mixed output/problem
 * batches; failed poses must still retry. Prober's `probe_done` has the same
 * clean-stop contract: once `probe_done` concludes cleanly (`!isError` and
 * `details.ok !== false`), the turn ends immediately so the queued handoff
 * steer wakes the teacher without a redundant closing turn. A batch with
 * only refused or errored `probe_done` calls can still retry; any matching
 * clean result has already concluded the probe. maxTurns is gone
 * (owner ruling 2026-09-25: no maximum-agent-turns net on the teaching
 * turn).
 */
function makeQuestionStopper(kind: AgentKind) {
	return (context: {
		message: { content: Array<{ type: string; id?: string; name?: string }> };
		toolResults: Array<{ toolCallId: string; isError?: boolean; details?: unknown }>;
	}): boolean => {
		const questionCalled = new Set<string>();
		const probeDoneCalled = new Set<string>();
		for (const c of context.message.content) {
			if (c.type !== "toolCall" || c.name === undefined || c.id === undefined) continue;
			if ((QUESTION_TOOLS as readonly string[]).includes(c.name) || (kind === "practice" && c.name === PRACTICE_PROBLEM_TOOL)) {
				questionCalled.add(c.id);
			} else if (kind === "prober" && c.name === "probe_done") {
				probeDoneCalled.add(c.id);
			}
		}
		if (questionCalled.size === 0 && probeDoneCalled.size === 0) return false;
		const resultsById = new Map(context.toolResults.map((result) => [result.toolCallId, result]));
		const allQuestionsClean = questionCalled.size > 0 && [...questionCalled].every((id) => {
			const result = resultsById.get(id);
			return result !== undefined && !result.isError;
		});
		const anyProbeDoneClean = [...probeDoneCalled].some((id) => {
			const result = resultsById.get(id);
			return result !== undefined && !result.isError && (result.details as { ok?: unknown } | null | undefined)?.ok !== false;
		});
		return allQuestionsClean || anyProbeDoneClean;
	};
}

function isEmptyLengthResponse(message: AssistantMessage): boolean {
	if (message.stopReason !== "length") return false;
	return !message.content.some(
		(block) =>
			block.type === "toolCall" ||
			(block.type === "text" && block.text.trim().length > 0),
	);
}

function emptyLengthErrorMessage(model: Model<Api>): string {
	// The engine's model metadata is not necessarily the limit used by the
	// provider for this call (custom endpoint pins can change mid-run).
	const customGuidance = model.provider === CUSTOM_PROVIDER.id
		? " Check the model's maximum output in Settings → Providers → Custom endpoint."
		: "";
	return `The model hit an output limit before this response produced a reply. Lower the thinking level if supported.${customGuidance} If Retry isn't available, send a new message to continue.`;
}

function normalizeEmptyLengthResponse(message: AssistantMessage, model: Model<Api>): AssistantMessage {
	if (!isEmptyLengthResponse(message)) return message;
	return {
		...message,
		stopReason: "error",
		errorMessage: emptyLengthErrorMessage(model),
	};
}

/**
 * Guard foreground turns against silent empty length-truncated responses
 * (issue #642): when a model spends its entire output budget on thinking
 * (or emits no visible text and no tool calls) and stops with `length`,
 * surface it as a retryable provider error instead of ending the turn
 * silently. Partial visible text and truncated tool calls pass through
 * untouched (pi-agent-core handles truncated tool calls via error results).
 */
function guardEmptyLengthStream(streamFn: StreamFunction): StreamFunction {
	return (model, context, options) => {
		const source = streamFn(model, context, options);
		const output = createAssistantMessageEventStream();
		void (async () => {
			let terminal = false;
			try {
				for await (const event of source) {
					if (event.type === "done") {
						terminal = true;
						const normalized = normalizeEmptyLengthResponse(event.message, model);
						output.push(
							normalized === event.message
								? event
								: { type: "error", reason: "error", error: normalized },
						);
					} else {
						if (event.type === "error") terminal = true;
						output.push(event);
					}
				}
				if (!terminal) {
					const final = await source.result();
					output.end(normalizeEmptyLengthResponse(final, model));
					return;
				}
			} catch (err) {
				if (!terminal) {
					const reason = options?.signal?.aborted ? "aborted" : "error";
					output.push({
						type: "error",
						reason,
						error: {
							role: "assistant",
							api: model.api,
							provider: model.provider,
							model: model.id,
							content: [],
							usage: {
								input: 0,
								output: 0,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 0,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							},
							stopReason: reason,
							errorMessage: err instanceof Error ? err.message : String(err),
							timestamp: Date.now(),
						},
					});
				}
			} finally {
				output.end();
			}
		})();
		return output;
	};
}

/**
 * Pre-execution tool-call ID uniquification (TURN-3): wraps a provider's
 * streamFn so colliding tool-call IDs (e.g. DeepSeek resetting to `call_0` on
 * every response) are reminted ONCE before pi-agent-core ever dispatches
 * `tool.execute`, `beforeToolCall`, wire events, or `agent.state.messages`.
 * Each stream invocation opens a fresh per-response table over the shared
 * per-turn `seen` set, preserving the exact `${orig}~2`, `~3`, ... scheme.
 */
export function uniquifyToolCallStream(
	streamFn: StreamFunction,
	usedToolCallIds: Iterable<string>,
): StreamFunction {
	const seen = new Set<string>(usedToolCallIds);
	return (model, context, options) => {
		const source = streamFn(model, context, options);
		const output = createAssistantMessageEventStream();
		const table = new Map<string, string>();
		const remapMessage = (message: AssistantMessage): AssistantMessage =>
			remapAssistantToolCalls(message, table, seen);
		const remapToolCall = (toolCall: ToolCall): ToolCall => {
			if (!toolCall.id) return toolCall;
			let mapped = table.get(toolCall.id);
			if (mapped === undefined) {
				mapped = claimUniqueToolCallId(seen, toolCall.id);
				table.set(toolCall.id, mapped);
			}
			return mapped === toolCall.id ? toolCall : { ...toolCall, id: mapped };
		};
		const remapEvent = (event: AssistantMessageEvent): AssistantMessageEvent => {
			switch (event.type) {
				case "done": {
					const message = remapMessage(event.message);
					return message === event.message ? event : { ...event, message };
				}
				case "error": {
					const error = remapMessage(event.error);
					return error === event.error ? event : { ...event, error };
				}
				case "toolcall_end": {
					const partial = remapMessage(event.partial);
					const toolCall = remapToolCall(event.toolCall);
					return partial === event.partial && toolCall === event.toolCall
						? event
						: { ...event, partial, toolCall };
				}
				default: {
					const partial = remapMessage(event.partial);
					return partial === event.partial ? event : { ...event, partial };
				}
			}
		};
		void (async () => {
			let terminal = false;
			try {
				for await (const event of source) {
					if (event.type === "done" || event.type === "error") terminal = true;
					output.push(remapEvent(event));
				}
				if (!terminal) {
					const final = await source.result();
					output.end(remapMessage(final));
					return;
				}
			} catch (err) {
				if (!terminal) {
					const reason = options?.signal?.aborted ? "aborted" : "error";
					output.push({
						type: "error",
						reason,
						error: {
							role: "assistant",
							api: model.api,
							provider: model.provider,
							model: model.id,
							content: [],
							usage: {
								input: 0,
								output: 0,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 0,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							},
							stopReason: reason,
							errorMessage: err instanceof Error ? err.message : String(err),
							timestamp: Date.now(),
						},
					});
				}
			} finally {
				output.end();
			}
		})();
		return output;
	};
}

/** Optional per-prober handoff deliverer bound when createProberAgent is
 *  constructed with ctx.deliver; chat-handler onFinish invokes it strictly
 *  AFTER persistTurn succeeds (falling back to deliverJobResult). */
const probeHandoffDeliverers = new WeakMap<Agent, (steer: SteerMessage) => void>();
export function probeHandoffDelivererFor(agent: Agent): ((steer: SteerMessage) => void) | undefined {
	return probeHandoffDeliverers.get(agent);
}

function baseAgentOptions(kind: AgentKind, opts: AgentBuildOptions, tools: AgentTool<any, any>[], nodeExists?: (nodeId: string) => boolean,
	practice?: { gate: PracticeGate; graphNodes: PracticeToolContext["graphNodes"]; targets?: PracticeTargetLedger },
	probeGate?: ProbeGate) {
	// The handler always injects the conversation engine for practice and
	// free. Free has no dedicated model role for bare test builds.
	const engine = opts.engine ?? piEngineFor(kind === "free" ? "teacher" : kind as "prober" | "teacher");
	const stopper = makeQuestionStopper(kind);
	const narrationGuard = narrationGuardApplies(kind, engine.model, opts.tools !== undefined);
	const narrationHooks = narrationGuard ? makeNarrationGuard() : undefined;
	const sessionKindId: ChatKind = opts.sessionKind?.id ?? (kind === "practice" ? "practice" : "teach");
	// A session kind's tool delta narrows the NATIVE phase tools only (user
	// toggles already applied — false wins either way; forced tools stay).
	const kindTools = opts.tools === undefined ? opts.sessionKind?.tools?.[kind] : undefined;
	const selectedPractice = kind === "practice" && opts.sessionKind?.selected?.shape === "practice" && practice;
	const pendingPose = selectedPractice && practice.gate.selected;
	const allowed = pendingPose ? tools.filter(tool => tool.name !== PRACTICE_PROBLEM_TOOL && tool.name !== PRACTICE_CONCLUDE_TOOL) : tools;
	const phaseTools = kindTools || selectedPractice ? applySessionKindToolDelta(allowed, kindTools ?? {}, kind, !!selectedPractice) : allowed;
	// Bind native read and preserve the kind/model-aware Claude output gate
	// before resolving additive plugins. Explicit registries remain caller-owned.
	const memory = opts.tools === undefined && opts.chatId && opts.toolToggles?.[QUERY_SESSIONS_TOOL] !== false
		? opts.sessionMemory : undefined;
	const evidenceTools = memory ? sessionEvidenceDefaults(kind, true, kindTools).map(tool => tool.create(memory)) : [];
	const builtinTools = [
		...phaseTools.map((tool) => tool.name === "read" && tool.execute === readTool.execute
			? { ...tool, execute: createReadTool(engine.model).execute as AgentTool<any>["execute"] }
			: tool),
		...(sendToUserApplies(kind, engine.model, opts.tools !== undefined)
			? [withArgumentHeal(sendToUserTool)]
			: []),
		...evidenceTools,
	];
	const kindPrompt = opts.sessionKind?.prompts?.[kind];
	const composedPrompt = kindPrompt !== undefined
		? composeSessionKindInstructions(kind, kindPrompt, opts.promptSwitches, { enabled: !!memory, toolDelta: kindTools })
		: opts.promptSwitches || memory
			? composeInstructions(kind, opts.promptSwitches, evidenceTools.length === SESSION_EVIDENCE_DEFAULTS.length)
			: composedInstructions[kind]!;
	const builtinPrompt = narrationGuard ? `${composedPrompt}\n\n---\n\n${SEND_TO_USER_DELIVERY_RULE}` : composedPrompt;
	const contributions = opts.tools === undefined && opts.chatId && opts.pluginContributions
		? opts.pluginContributions({ chatId: opts.chatId, agent: kind, sessionKindId }, [...CONVERSATION_TOOL_NAMES, ...(kind === "free" ? ["show_image"] : []), ...builtinTools.map(tool => tool.name)], opts.sessionKind?.selected,
			pendingPose && pendingPose !== true ? pendingPose.snapshot : undefined)
		: undefined;
	const questionLedger = contributions?.questionTypes?.length && opts.chatId
		? new PluginQuestionLedger(contributions.questionTypes, opts.chatId, nodeExists, kind === "prober" ? probeGate : undefined) : undefined;
	const practiceTargets = practice?.targets;
	const selectedLedger = selectedPractice ? new SelectedPracticeLedger(engine.model.provider === ANTIGRAVITY_PROVIDER) : undefined;
	const problemTools = kind === "practice" && practice && opts.chatId
		? pluginProblemTools(contributions?.problemTypes ?? [], opts.chatId, practice.gate, practice.graphNodes, practiceTargets, selectedLedger) : [];
	const concludeTools = selectedLedger && practice ? pluginConcludeTools(contributions?.concludeTypes ?? [], practice.gate, selectedLedger, practiceTargets) : [];
	// Never replace the builtin prompt or tools, or mutate an already-running Agent.
	const systemPrompt = contributions?.instructions.length
		? [builtinPrompt, ...contributions.instructions].join("\n\n---\n\n")
		: builtinPrompt;
	// Debug recorder (owner, 2026-10-04): raw provider events when
	// LH_PROVIDER_EVENTS=1 and the caller handed a chatId; undefined is
	// the normal no-observer path (tests, env-off).
	const providerEvents = opts.chatId ? providerEventObserver(opts.chatId, kind) : undefined;
	const seenInputs = new Set((opts.messages ?? []).map((m) => (m as { id?: string }).id).filter(Boolean));
	const nativeAcp = engine.model.provider === ANTIGRAVITY_PROVIDER;
	const agent = createAppAgent({
		identity: APP_IDENTITY,
		sessionId: opts.chatId,
		initialState: {
			systemPrompt,
			model: engine.model,
			thinkingLevel: engine.level,
			tools: contributions ? [...builtinTools, ...contributions.tools, ...(questionLedger?.tools ?? []), ...problemTools, ...concludeTools] : builtinTools,
			messages: opts.messages ?? [],
		},
		streamFn: guardEmptyLengthStream(
			opts.usedToolCallIds ? uniquifyToolCallStream(engine.streamFn, opts.usedToolCallIds) : engine.streamFn,
		),
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		// The policies share the SDK hooks: preserve delivered-prose tracking
		// and bind exact pose occurrences only after any call refusal.
		...(questionLedger || narrationHooks || practiceTargets || selectedLedger ? {
			...narrationHooks,
			beforeToolCall: async (context: BeforeToolCallContext) => {
				const guarded = await narrationHooks?.beforeToolCall?.(context);
				if (guarded?.block) return guarded;
				questionLedger?.validatedCall(context);
				practiceTargets?.validatedCall(context);
				selectedLedger?.validatedCall(context);
				return undefined;
			},
		} : {}),
		...(practiceTargets || selectedLedger ? { afterToolCall: async (context: AfterToolCallContext) => {
			const replacement = await narrationHooks?.afterToolCall?.(context);
			if (!replacement) {
				practiceTargets?.finalizedCall(context);
				selectedLedger?.finalizedCall(context);
			}
			return replacement;
		} } : {}),
		// 0.87.1: shouldStopAfterTurn → finishTurn. Same call point (after
		// tool results attach, before turn_end) and `{ action: "end" }` still
		// exits BEFORE the steering poll — the parked-marker stranding our
		// Wave C registerLiveAgent-before-runPiTurn design depends on.
		// undefined preserves normal scheduling (the old boolean false).
		finishTurn: (turn) => (turn.toolResults.some(result => questionLedger?.isAcknowledgment(result) || selectedLedger?.isPoseAcknowledgment(result) || (kind === "practice" && isPluginProblemPoseAcknowledgment(result))) || stopper(turn) ? { action: "end" } : undefined),
		// Wave C (2026-09-26, owner correction same day): markers handed to a
		// live run drain from pi's STEERING queue — the lesson loop is one
		// continuous teach→quiz→teach run, so delivery must inject at turn
		// boundaries INSIDE the run, not wait for it to stop (follow-ups).
		// "all" joins every handed marker at one boundary, matching the idle
		// wake's carry-everything semantics (the default "one-at-a-time"
		// would spend one teacher turn per marker).
		steeringMode: "all",
		// Wave B (owner-approved 2026-09-26): the model-facing conversion is
		// THE app seam — markers flatten to their canonical user text
		// (HANDOFF_TEXT / steer text, all single-sourced),
		// UI-only markers (plan-block) drop, the app's id fields strip, and
		// an abort's dangling question call gets its INTERRUPTED result. It
		// must never throw (pi's convertToLlm contract).
		convertToLlm: toLlmMessages,
		...(opts.contextUpdates ? { prepareNextTurnWithContext: ({ context }: { context: { messages: AgentMessage[] } }) => {
			const messages = opts.contextUpdates!(context.messages);
			return messages.length ? { messages } : undefined;
		} } : {}),
		prepareRequest: (request) => {
			if (opts.callPurpose) {
				let learner = false, automatic = false;
				const messages = request.context.messages;
				for (const message of messages) {
					const id = (message as { id?: string }).id;
					const cause = nativeInputCause(message, messages.slice(0, messages.indexOf(message)));
					if (cause === "neutral") continue;
					if (id && seenInputs.has(id)) continue;
					if (id) seenInputs.add(id);
					if (cause === "learner" && id) learner = true;
					else automatic = true; // missing/unrecognized identity never grants foreground
				}
				if (automatic) opts.callPurpose.background = true;
				else if (learner) opts.callPurpose.background = false;
			}
			opts.requestCycle?.prepare(request);
			try { opts.validateContext?.(request.context.messages); }
			catch (error) {
				opts.requestCycle?.rejectLocalRequest();
				throw error;
			}
		},
	}, {
		chatId: opts.chatId, onUsage: opts.onUsage, runAcp: opts.runAcp, ...opts.acpResume,
		// Main tutoring/practice turns must actually reply or call a LearnHarness
		// tool. Background and worker adapters have independent completion rules.
		requireVisibleReply: nativeAcp && !!opts.chatId,
		onPromptDispatched: opts.onNativePromptDispatched,
		...(questionLedger ? {
			annotatedQuestionToolNames: questionLedger.tools.map(tool => tool.name),
			attestAnnotatedQuestionAck: (assistant, call, result) => questionLedger.attestNativeAck(assistant, call, result),
		} : {}),
		...(practiceTargets ? { confirmPracticeTargetAck: practiceTargets.confirmNativeAck.bind(practiceTargets) } : {}),
		...(selectedLedger ? { confirmSelectedPracticeAck: selectedLedger.confirmNativeAck.bind(selectedLedger) } : {}),
		normalizeAssistant: (message) => normalizeEmptyLengthResponse(message, engine.model),
	});
	questionLedger?.bind(agent);
	practiceTargets?.bind(agent, [PRACTICE_PROBLEM_TOOL, ...problemTools.map(tool => tool.name)]);
	selectedLedger?.bind(agent, problemTools.map(tool => tool.name), concludeTools.map(tool => tool.name));
	// ACP reports aggregate prompt usage after streamed tool-call snapshots
	// have settled; its dedicated callback, not each snapshot, owns billing.
	if (opts.onUsage && !nativeAcp) {
		agent.subscribe((event: AgentEvent) => {
			if (event.type === "message_end" && event.message.role === "assistant" && "usage" in event.message) {
				// A cancelled call is not a billed step (partial/estimated
				// usage on an aborted message is not money spent).
				if (event.message.stopReason === "aborted" || !usageWasAdmitted(event.message.usage) || (opts.requestCycle && !opts.requestCycle.acceptsUsage(event.message))) return;
				opts.onUsage!(event.message.usage);
			}
		});
	}
	return agent;
}

/**
 * The PROBER (agent A): the quizzing tool (quiz, or explain under free
 * recall — no nodeId either way) + ask + probe_done, lean on
 * probing doctrine. Its whole job is bracketing the learner's edge and
 * concluding with the assessment (probe_done) — which also queues the
 * handoff wake (see tools/probe.ts) and is the transcript seam the
 * handler keys teacher construction on.
 */
export function createProberAgent(ctx: ProberToolContext, opts: AgentBuildOptions = {}) {
	const gate = createProbeGate(ctx);
	const agent = baseAgentOptions("prober", opts, Object.values(createProberTools(ctx, opts.toolToggles, gate)), undefined, undefined, gate);
	if (ctx.deliver) probeHandoffDeliverers.set(agent, ctx.deliver);
	return agent;
}

/**
 * The TEACHER (agent B): enters at planning (the probe is already
 * concluded — its assessment is in the transcript), owns plan_init and the
 * full toolset (teach questions with validated nodeId, the map, research,
 * demos).
 */
export function createTeacherAgent(
	// Optional so tests can construct a bare mock-driven agent (no storage
	// wiring): without ctx the tools fall back to the validation-free
	// question set. The handler ALWAYS passes ctx (the composition root).
	ctx?: TeacherToolContext,
	opts: AgentBuildOptions = {},
) {
	// Turn-scoped plan tree cell: plan_init updates this cell in memory during
	// the turn (consulted by nodeIdProblem and PluginQuestionLedger); record.tree
	// is committed atomically alongside record.messages inside persistTurn.
	const planTree: PlanTreeCell | undefined = ctx ? (ctx.planTree ?? {}) : undefined;
	const teacherCtx = ctx ? { ...ctx, planTree } : undefined;
	const tools = opts.tools ?? (teacherCtx ? createTeacherTools(teacherCtx, opts.toolToggles) : bareQuestionTools());
	return baseAgentOptions("teacher", opts, Object.values(tools), teacherCtx
		? nodeId => (planTree?.current ?? teacherCtx.chatStore.getChat(teacherCtx.chatId)?.tree)?.nodes.some(node => node.id === nodeId) ?? false
		: undefined);
}

/** The bare teach question set (tests, bare agents): quiz with the shared
 *  authoring refinement (quizInputProblems, run in execute — returns an
 *  invalidInputResult isError result the model retries on, pi 1.0
 *  convention) but NO per-session nodeId check (no record to read),
 *  plus ask. */
export function bareQuestionTools(): Record<string, AgentTool<any>> {
	// A typed const (not an inline literal): the specific AgentTool typing
	// gives execute its precise Static input; heterogeneous records take
	// AgentTool<any>, whose loose Static would smudge it to unknown.
	const quiz: AgentTool<typeof quizInputObject> = {
		name: "quiz",
		label: "quiz",
		description: "Ask the learner a graded question.",
		parameters: quizInputObject,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const problems = quizInputProblems(input);
			if (problems.length > 0) return invalidInputResult("quiz", problems);
			return questionResult();
		},
	};
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the bare quiz carried NO prepareArguments at all — not even the
	// options-unwrap; now it gets the full standard heal like every tool.
	return healToolRecord({
		quiz,
		ask_user_question: askUserQuestionTool,
	});
}

/**
 * The PRACTITIONER (practice sessions, owner design 2026-10-04): built
 * from turn 1 of a kind:"practice" session — no prober→teacher split,
 * no plan tools, no question tools. Its registry is problem + conclude
 * alongside file, image-display, research/PDF and gated graph-reader tools
 * (tools/practice.ts); the doctrine prompt (prompts/practice/) carries the
 * method. A successful problem pose ends
 * the run, natively for a problem-only batch and via the shared stop hook
 * for a mixed batch (including caller-injected legacy output tools).
 * Practice uses ordinary final prose, not the explicit output tool.
 */
export function createPracticeAgent(ctx: PracticeToolContext & { practiceTargetSource?: PracticeTargetSource }, opts: AgentBuildOptions = {}) {
	// Explicit test registries bypass all builtin construction and contributions.
	if (opts.tools !== undefined) return baseAgentOptions("practice", opts, Object.values(opts.tools));
	const gate = createPracticeGate(ctx);
	const targets = ctx.practiceTargetSource
		? new PracticeTargetLedger(ctx.practiceTargetSource, opts.engine?.model.provider === ANTIGRAVITY_PROVIDER) : undefined;
	return baseAgentOptions("practice", opts, Object.values(practiceTools(ctx, gate, targets)), undefined, { gate, graphNodes: ctx.graphNodes, targets });
}

/** A free kind keeps the usual conversation runner without learning-tool classes. */
export function createFreeAgent(ctx: FreeToolContext, opts: AgentBuildOptions) {
	const tools = opts.tools ?? createFreeTools(ctx, opts.toolToggles, opts.sessionKind?.tools?.free);
	return baseAgentOptions("free", opts, Object.values(tools));
}

export type ProberAgent = ReturnType<typeof createProberAgent>;
export type TeacherAgent = ReturnType<typeof createTeacherAgent>;
export type PracticeAgent = ReturnType<typeof createPracticeAgent>;
export type TeachingAgent = ProberAgent | TeacherAgent | PracticeAgent | ReturnType<typeof createFreeAgent>;

