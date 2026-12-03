import { Agent, type AgentEvent, type AgentMessage, type AgentTool } from "@earendil-works/pi-agent-core";
import { normalizeContext, type AssistantMessage, type Message, type Tool, type ToolResultMessage, type Usage } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { APP_IDENTITY, type PiEngine, type ThinkingLevel } from "../models.ts";
import { usageWasAdmitted } from "../subscription-request-cycle.ts";
import { createWorkerRequestScope } from "../worker-request-admission.ts";
import { providerEventObserver, type ProviderEventObserver } from "../provider-events.ts";
import { backgroundCaptureStream, createBackgroundCapture, type BackgroundCapture } from "../background-capture.ts";
import type { ModelRole } from "../../../config.ts";

// Provider and loop failures throw (pi only encodes them in the stream), and an abort
// throws an AbortError so callers' `signal.aborted` early returns work.

export interface SubagentRunOptions {
	role?: ModelRole;
	engine: PiEngine;
	systemPrompt: string;
	// A continuation: must end with a user or toolResult message.
	messages?: AgentMessage[];
	// Mutually exclusive with a continuation.
	prompt?: string;
	// Omitted = no turn limit.
	maxTurns?: number;
	abortSignal?: AbortSignal;
	onUsage?: (usage: Usage) => void;
	onToolStart?: (toolName: string, args: unknown) => void;
	// Awaited before other observers and before tool execution.
	onEvent?: (event: AgentEvent) => void | Promise<void>;
	beforeRequest?: () => void | Promise<void>;
	// For conversation compaction, which is not worker work.
	bypassWorkerRequestAdmission?: boolean;
	onAssistantMessage?: (message: AssistantMessage, step: number) => void;
	shouldStop?: (message: AssistantMessage, toolResults: ToolResultMessage[]) => boolean;
	chatId?: string;
}

export interface SubagentRunResult {
	newMessages: AgentMessage[];
	text: string;
}

export async function runSubagent(tools: AgentTool<any, any>[], opts: SubagentRunOptions): Promise<SubagentRunResult> {
	if (opts.abortSignal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
	const { engine } = opts;
	let turns = 0;
	const providerEvents = opts.chatId && opts.role ? providerEventObserver(opts.chatId, `job:${opts.role}`) : undefined;
	const sessionId = randomUUID();
	// Without a role there is no capture identity; don't misattribute the run.
	const capture = opts.role ? createBackgroundCapture({ role: opts.role, runId: sessionId, sourceId: opts.chatId }) : undefined;
	const requests = opts.bypassWorkerRequestAdmission ? undefined : createWorkerRequestScope(engine.streamFn, opts.abortSignal);
	const agent = new Agent({
		identity: APP_IDENTITY,
		sessionId,
		initialState: {
			systemPrompt: opts.systemPrompt,
			model: engine.model,
			thinkingLevel: engine.level,
			tools,
			messages: opts.messages ?? [],
		},
		streamFn: backgroundCaptureStream(requests?.streamFn ?? engine.streamFn, capture),
		prepareRequest: async () => {
			if (opts.abortSignal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
			await opts.beforeRequest?.();
		},
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		// "end" exits before the steering poll.
		finishTurn: (turn) => {
			turns++;
			return (opts.maxTurns !== undefined && turns >= opts.maxTurns) || opts.shouldStop?.(turn.message, turn.toolResults) === true
				? { action: "end" }
				: undefined;
		},
	});

	const onAbort = () => agent.abort();
	opts.abortSignal?.addEventListener("abort", onAbort, { once: true });

	const before = opts.messages?.length ?? 0;
	let step = 0;
	let errorMessage: string | undefined;
	let aborted = false;
	let runFailure: unknown;

	try {
		agent.subscribe(async (event: AgentEvent) => {
			await opts.onEvent?.(event);
			switch (event.type) {
				case "message_end":
					if ((event.message as { role?: string }).role === "assistant") {
						const m = event.message as AssistantMessage;
						capture?.reply(m);
						if (m.stopReason === "aborted") {
							// Cancelled: no completed step and no billed usage.
								aborted = true;
							break;
						}
						if (!usageWasAdmitted(m.usage)) { if (m.stopReason === "error") errorMessage = m.errorMessage ?? "Subagent provider error"; break; }
						step++;
						opts.onUsage?.(m.usage);
						opts.onAssistantMessage?.(m, step);
						if (m.stopReason === "error") errorMessage = m.errorMessage ?? "Subagent provider error";
					} else if (event.message.role === "toolResult") {
						capture?.toolResult(event.message);
					}
					break;
				case "tool_execution_start":
					opts.onToolStart?.(event.toolName, event.args);
					break;
			}
		});
		if (opts.prompt !== undefined) await agent.prompt({
			role: "user",
			content: opts.prompt,
			timestamp: Date.now(),
		});
		else await agent.continue();
	} catch (error) {
		runFailure = error;
		throw error;
	} finally {
		opts.abortSignal?.removeEventListener("abort", onAbort);
		requests?.close();
		capture?.finish(runFailure);
	}

	if (aborted || opts.abortSignal?.aborted) {
		const err = new Error("aborted");
		err.name = "AbortError";
		capture?.finish(err);
		throw err;
	}
	if (errorMessage !== undefined) throw new Error(errorMessage);

	// Drop the seeded system message before slicing past the input count, or the last
	// input message leaks in.
	const newMessages = agent.state.messages
		.filter((m) => (m as { role?: string }).role !== "system")
		.slice(before);
	const assistants = newMessages.filter((m) => (m as { role?: string }).role === "assistant") as AssistantMessage[];
	const last = assistants[assistants.length - 1];
	const text = last
		? last.content
				.filter((c): c is { type: "text"; text: string } => c.type === "text")
				.map((c) => c.text)
				.join("")
		: "";
	return { newMessages, text };
}

// One raw model call with no agent loop. Provider errors and aborts throw.
export async function streamOnce(
	engine: PiEngine,
	systemPrompt: string,
	messages: Message[],
	tools: Tool[],
	sessionId: string,
	reasoning: ThinkingLevel | undefined,
	abortSignal?: AbortSignal,
	onProviderStreamEvent?: ProviderEventObserver,
	capture?: BackgroundCapture,
): Promise<AssistantMessage> {
	// normalizeContext is the library's only Context→TranscriptContext entry.
	const stream = engine.streamFn(engine.model, normalizeContext({ systemPrompt, messages, tools }), {
		sessionId,
		reasoning: reasoning && reasoning !== "off" ? reasoning : undefined,
		signal: abortSignal,
		onProviderStreamEvent: onProviderStreamEvent as never,
	} as never);
	for await (const event of stream) {
		if (event.type === "done") { capture?.reply(event.message); return event.message; }
		if (event.type === "error") {
			capture?.reply(event.error);
			if (event.reason === "aborted") {
				const err = new Error("aborted");
				err.name = "AbortError";
				throw err;
			}
			throw new Error(event.error.errorMessage ?? "the model call failed");
		}
	}
	throw new Error("the model stream ended without a result");
}
