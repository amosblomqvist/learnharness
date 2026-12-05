import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { providerEventObserver } from "./provider-events.ts";
import type { Usage } from "@earendil-works/pi-ai";
import { APP_IDENTITY, type PiEngine } from "./models.ts";
import { effectivePromptSegments } from "./prompt-segments.ts";
import {
	createProberTools,
	createTeacherTools,
	type ProberToolContext,
	type TeacherToolContext,
} from "./tools.ts";
import { practiceTools, createPracticeGate, type PracticeToolContext } from "./tools/practice.ts";
import { withArgumentHeal } from "./tools/heal.ts";
import { sendToUserApplies, sendToUserTool } from "./tools/send-to-user.ts";
import { makeNarrationGuard, narrationGuardApplies, SEND_TO_USER_DELIVERY_RULE } from "./narration-guard.ts";
import { createReadTool, readTool } from "./tools/read.ts";
import { QUESTION_TOOLS, type EnabledTools } from "../core/pending.ts";
import { toLlmMessages, PRACTICE_PROBLEM_TOOL } from "../core/native-messages.ts";
import { nativeInputCause } from "../core/question-calls.ts";
import type { ChatGPTRequestCycle } from "./chatgpt-request-cycle.ts";
import { usageWasAdmitted } from "./subscription-request-cycle.ts";

// Agents are stateless per turn: the persisted record is the source of truth, and the agent
// is rebuilt from it on every request.

export type AgentKind = "prober" | "teacher" | "practice";

// `switches` is the settings agent.prompts map (absent key = off). A segment whose switch is on
// and whose override file exists composes the override text instead of the source.
export function composeInstructions(kind: AgentKind, switches?: Record<string, boolean>): string {
	const segments = effectivePromptSegments(kind, switches ?? {});
	return segments
		.map((s) => (s.enabled ? s.overrideText! : s.sourceText))
		// A file's leading <!-- note --> is for its authors, not the model.
		.map((t) => t.replace(/^\s*<!--[\s\S]*?-->/, "").trim())
		.filter(Boolean)
		.join("\n\n---\n\n");
}

// Cached only for the switch-free path: with promptSwitches the prompt composes fresh each
// turn, so an override written mid-session takes effect on the next turn.
const composedInstructions: Record<AgentKind, string> = {
	prober: composeInstructions("prober"),
	teacher: composeInstructions("teacher"),
	practice: composeInstructions("practice"),
};

export function sourceInstructions(kind: AgentKind): string {
	return composedInstructions[kind];
}

export type StepUsageCollector = (usage: Usage) => void;

export interface AgentBuildOptions {
	engine: PiEngine;
	callPurpose?: { background: boolean };
	requestCycle?: ChatGPTRequestCycle;
	messages?: AgentMessage[];
	// Called once per model request.
	onUsage?: StepUsageCollector;
	// Append-only updates before each already-scheduled model call; never schedules a call.
	contextUpdates?: (messages: readonly AgentMessage[]) => AgentMessage[];
	// Throws through the SDK's failed-response path, never through the conversion step.
	validateContext?: (messages: readonly AgentMessage[]) => void;
	toolToggles?: EnabledTools;
	// Present: compose fresh each turn with overrides. Absent: the cached source composition.
	promptSwitches?: Record<string, boolean>;
	// With LH_PROVIDER_EVENTS=1, raw provider events are also logged per chat.
	chatId?: string;
}

// A cleanly posed question (or practice problem) ends the run: the learner cannot answer while a
// turn is in flight. terminate: true covers single-question batches; this also covers mixed
// batches. A pose that failed validation must not stop the run, so the model can retry.
function makeQuestionStopper(kind: AgentKind) {
	return (context: {
		message: { content: Array<{ type: string; id?: string; name?: string }> };
		toolResults: Array<{ toolCallId: string; isError?: boolean }>;
	}): boolean => {
		const called = new Set(
			context.message.content
				.filter((c) => c.type === "toolCall" && c.name !== undefined && (
					(QUESTION_TOOLS as readonly string[]).includes(c.name) ||
					(kind === "practice" && c.name === PRACTICE_PROBLEM_TOOL)
				))
				.map((c) => c.id!),
		);
		if (called.size === 0) return false;
		for (const result of context.toolResults) {
			if (called.has(result.toolCallId) && result.isError) return false;
		}
		return true;
	};
}

const PLAN_GATED_TOOLS: ReadonlySet<string> = new Set([sendToUserTool.name, "quiz", "explain", "pass_step", "demo", "visual"]);
export const PLAN_REQUIRED_TEXT = "Create the lesson plan with plan_init before teaching.";

// hasPlan is read per call, so a plan_init earlier in the same turn counts. A plan is never
// removed, so once seen it is not re-read.
export function requirePlanBeforeTeaching(tools: AgentTool<any, any>[], hasPlan: () => boolean): AgentTool<any, any>[] {
	let planned = false;
	const planExists = () => (planned ||= hasPlan());
	return tools.map((tool) => PLAN_GATED_TOOLS.has(tool.name)
		? {
			...tool,
			execute: async (...args: Parameters<AgentTool<any, any>["execute"]>) => planExists()
				? tool.execute(...args)
				: { content: [{ type: "text" as const, text: PLAN_REQUIRED_TEXT }], details: { tool: tool.name, planRequired: true }, isError: true },
		}
		: tool);
}

function baseAgentOptions(kind: AgentKind, opts: AgentBuildOptions, tools: AgentTool<any, any>[], hasPlan?: () => boolean) {
	const { engine } = opts;
	const stopper = makeQuestionStopper(kind);
	const narrationGuard = narrationGuardApplies(kind, engine.model);
	const narrationHooks = narrationGuard ? makeNarrationGuard() : undefined;
	const composedPrompt = opts.promptSwitches
		? composeInstructions(kind, opts.promptSwitches)
		: composedInstructions[kind]!;
	const systemPrompt = narrationGuard ? `${composedPrompt}\n\n---\n\n${SEND_TO_USER_DELIVERY_RULE}` : composedPrompt;
	const sessionTools = [
		...tools.map((tool) => tool.name === "read" && tool.execute === readTool.execute
			? { ...tool, execute: createReadTool(engine.model).execute as AgentTool<any>["execute"] }
			: tool),
		...(sendToUserApplies(kind, engine.model)
			? [withArgumentHeal(sendToUserTool)]
			: []),
	];
	const builtinTools = kind === "teacher" && hasPlan ? requirePlanBeforeTeaching(sessionTools, hasPlan) : sessionTools;
	const providerEvents = opts.chatId ? providerEventObserver(opts.chatId, kind) : undefined;
	const seenInputs = new Set((opts.messages ?? []).map((m) => (m as { id?: string }).id).filter(Boolean));
	const agent = new Agent({
		identity: APP_IDENTITY,
		sessionId: opts.chatId,
		initialState: {
			systemPrompt,
			model: engine.model,
			thinkingLevel: engine.level,
			tools: builtinTools,
			messages: opts.messages ?? [],
		},
		streamFn: engine.streamFn,
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		...narrationHooks,
		// `{ action: "end" }` exits before the steering poll, which leaves queued markers parked
		// for the next run; live-agent registration depends on that.
		finishTurn: (turn) => (stopper(turn) ? { action: "end" } : undefined),
		// Markers handed to a live run must join at turn boundaries inside it. "all" delivers every
		// queued marker at once instead of spending one turn per marker.
		steeringMode: "all",
		// pi requires convertToLlm never to throw.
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
					// Before the cause, which scans history: checking it per seen message is quadratic.
					if (id && seenInputs.has(id)) continue;
					const cause = nativeInputCause(message, messages.slice(0, messages.indexOf(message)));
					if (cause === "neutral") continue;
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
	});
	if (opts.onUsage) {
		agent.subscribe((event: AgentEvent) => {
			if (event.type === "message_end" && event.message.role === "assistant" && "usage" in event.message) {
				// Usage on an aborted message is an estimate, not money spent.
				if (event.message.stopReason === "aborted" || !usageWasAdmitted(event.message.usage) || (opts.requestCycle && !opts.requestCycle.acceptsUsage(event.message))) return;
				opts.onUsage!(event.message.usage);
			}
		});
	}
	return agent;
}

export function createProberAgent(ctx: ProberToolContext, opts: AgentBuildOptions) {
	return baseAgentOptions("prober", opts, Object.values(createProberTools(ctx, opts.toolToggles)));
}

export function createTeacherAgent(
	ctx: TeacherToolContext,
	opts: AgentBuildOptions,
) {
	return baseAgentOptions("teacher", opts, Object.values(createTeacherTools(ctx, opts.toolToggles)), () => !!ctx.chatStore.getChat(ctx.chatId)?.tree);
}

export function createPracticeAgent(ctx: PracticeToolContext, opts: AgentBuildOptions) {
	return baseAgentOptions("practice", opts, Object.values(practiceTools(ctx, createPracticeGate(ctx))));
}

export type ProberAgent = ReturnType<typeof createProberAgent>;
export type TeacherAgent = ReturnType<typeof createTeacherAgent>;
export type PracticeAgent = ReturnType<typeof createPracticeAgent>;
export type TeachingAgent = ProberAgent | TeacherAgent | PracticeAgent;

