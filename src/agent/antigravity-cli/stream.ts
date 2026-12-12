import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StopReason,
	type StreamFunction,
	type ThinkingLevel,
	type ToolCall,
	type ToolResultMessage,
	type TranscriptContext,
	type UserMessage,
} from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import packageMetadata from "../../../package.json" with { type: "json" };
import type { LhMessage } from "../../core/native-messages.ts";
import { configurationForReuse, conversationForReuse } from "../claude-code/reuse-context.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";
import { AcpClient, AcpRpcError } from "./acp-client.ts";
import { antigravityCliEnv } from "./auth.ts";
import { getAntigravityLaunch, type AntigravityLaunchSpec } from "./binary.ts";
import { AntigravityCliError } from "./constants.ts";
import {
	addAntigravityLiveProcess,
	getAntigravityLiveProcessBySession,
	getAntigravityLiveProcessByTools,
	removeAntigravityLiveProcess,
	type AntigravityLiveProcess,
} from "./live-processes.ts";
import {
	createAntigravityToolBridge,
	isAllowedLearnHarnessPermissionToolCall,
	type AntigravityPendingToolCall,
	type AntigravityPermissionToolCall,
	type AntigravityToolBridge,
} from "./tool-bridge.ts";
import { toAcpPromptBlocks, toColdReplayPromptBlocks, type AcpPromptBlock } from "./transcript.ts";

export type RunAntigravityOptions = { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal };
export type AntigravityChild = ChildProcessWithoutNullStreams | null;
export type RunAntigravity = (
	args: string[],
	options: RunAntigravityOptions,
) => AntigravityChild | Promise<AntigravityChild>;

const BATCH_WINDOW_MS = 20;
// `agy` enforces a 3m0s deadline on held MCP tool calls. Retire parked tool waits
// before that deadline so we cancel cleanly (avoiding silent background retries)
// and seamlessly fall back to a fresh cold replay when the learner responds later.
export const ANTIGRAVITY_PARKED_TOOL_MAX_WAIT_MS = 150_000;
export const antigravityParkedToolMaxWaitMs = { current: ANTIGRAVITY_PARKED_TOOL_MAX_WAIT_MS };
const PARKED_PARALLEL_PERMISSION_WINDOW_MS = 5_000;
const ABORT_MESSAGE = "Request was aborted";
const EMPTY_RESPONSE_MESSAGE = "Antigravity CLI finished without returning a response.";
const AUTH_ERROR_PATTERN = /\b(authentication required|not signed in|not logged in|login required|unauthenticated|invalid_grant)\b/i;

export function toAntigravityAcpArgs(): string[] {
	return ["acp", "--stdio", "--process-per-session", "--disable-telemetry"];
}

export function resolveAgyEffort(model: Model<Api>, reasoning: ThinkingLevel | undefined): string | null {
	if (!reasoning) return null;
	return model.thinkingLevelMap?.[reasoning] ?? null;
}

function mapStopReason(stopReason: unknown): StopReason {
	switch (stopReason) {
		case "max_tokens":
			return "length";
		case "cancelled":
			return "aborted";
		default:
			return "stop";
	}
}

function createOutput(model: Model<Api>): AssistantMessage & Pick<LhMessage, "cliContextWindow"> {
	return {
		role: "assistant",
		content: [],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "pending",
		timestamp: Date.now(),
	};
}

class AntigravityTurn {
	private readonly output: AssistantMessage & Pick<LhMessage, "cliContextWindow">;
	private started = false;
	private textContentIndex: number | null = null;
	private thinkingContentIndex: number | null = null;
	finished = false;

	constructor(
		private readonly stream: AssistantMessageEventStream,
		model: Model<Api>,
	) {
		this.output = createOutput(model);
	}

	private ensureStarted(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private closeThinking(): void {
		if (this.thinkingContentIndex === null) return;
		const idx = this.thinkingContentIndex;
		const block = this.output.content[idx];
		this.thinkingContentIndex = null;
		if (block?.type === "thinking") {
			this.stream.push({ type: "thinking_end", contentIndex: idx, content: block.thinking, partial: this.output });
		}
	}

	private closeText(): void {
		if (this.textContentIndex === null) return;
		const idx = this.textContentIndex;
		const block = this.output.content[idx];
		this.textContentIndex = null;
		if (block?.type === "text") {
			this.stream.push({ type: "text_end", contentIndex: idx, content: block.text, partial: this.output });
		}
	}

	setContextWindow(tokens: number | undefined): void {
		if (typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens > 0) {
			this.output.cliContextWindow = tokens;
		}
	}

	setStepContextUsage(tokens: number | undefined): void {
		if (this.finished || typeof tokens !== "number" || !Number.isSafeInteger(tokens) || tokens <= 0) return;
		this.output.usage = {
			...this.output.usage,
			input: tokens,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: tokens,
		};
	}

	pushThinkingDelta(delta: string): void {
		if (!delta || this.finished) return;
		this.ensureStarted();
		this.closeText();
		if (this.thinkingContentIndex === null) {
			const idx = this.output.content.length;
			this.thinkingContentIndex = idx;
			this.output.content.push({ type: "thinking", thinking: delta });
			this.stream.push({ type: "thinking_start", contentIndex: idx, partial: this.output });
			this.stream.push({ type: "thinking_delta", contentIndex: idx, delta, partial: this.output });
			return;
		}
		const idx = this.thinkingContentIndex;
		const block = this.output.content[idx];
		if (!block || block.type !== "thinking") return;
		block.thinking += delta;
		this.stream.push({ type: "thinking_delta", contentIndex: idx, delta, partial: this.output });
	}

	pushTextDelta(delta: string): void {
		if (!delta || this.finished) return;
		this.ensureStarted();
		this.closeThinking();
		if (this.textContentIndex === null) {
			const idx = this.output.content.length;
			this.textContentIndex = idx;
			this.output.content.push({ type: "text", text: delta });
			this.stream.push({ type: "text_start", contentIndex: idx, partial: this.output });
			this.stream.push({ type: "text_delta", contentIndex: idx, delta, partial: this.output });
			return;
		}
		const idx = this.textContentIndex;
		const block = this.output.content[idx];
		if (!block || block.type !== "text") return;
		block.text += delta;
		this.stream.push({ type: "text_delta", contentIndex: idx, delta, partial: this.output });
	}

	admit(calls: ToolCall[]): void {
		if (this.finished) return;
		this.ensureStarted();
		this.closeThinking();
		this.closeText();
		for (const call of calls) {
			const contentIndex = this.output.content.length;
			this.output.content.push(call);
			this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: this.output });
		}
		this.output.stopReason = "toolUse";
		this.finished = true;
		this.stream.push({ type: "done", reason: "toolUse", message: this.output });
		this.stream.end();
	}

	complete(
		stopReason: StopReason,
		usageRaw?: Record<string, unknown>,
		stepContext?: { turnContextUsed?: number; latestContextUsed?: number; multiStepToolCount: number },
	): void {
		if (this.finished) return;
		this.ensureStarted();
		this.closeThinking();
		this.closeText();
		if (usageRaw) {
			const input = typeof usageRaw.inputTokens === "number" ? usageRaw.inputTokens : 0;
			const output = typeof usageRaw.outputTokens === "number" ? usageRaw.outputTokens : 0;
			const cacheRead = typeof usageRaw.cachedReadTokens === "number" ? usageRaw.cachedReadTokens : 0;
			const cacheWrite = typeof usageRaw.cachedWriteTokens === "number" ? usageRaw.cachedWriteTokens : 0;
			const rawTotal = typeof usageRaw.totalTokens === "number"
				? usageRaw.totalTokens
				: input + output + cacheRead + cacheWrite;
			// `agy acp` returns cumulative multi-step usage on `session/prompt` results
			// when multiple MCP tool rounds occurred inside one prompt. LearnHarness reads
			// AssistantMessage.usage as single-request context occupancy (meter + compaction
			// trigger), so prefer `usage_update.used` whenever `result.usage` is cumulative.
			const turnUsed = stepContext?.turnContextUsed;
			const latestUsed = stepContext?.latestContextUsed;
			const toolSteps = stepContext?.multiStepToolCount ?? 0;
			const cumulativeOverTurn = toolSteps > 0 && turnUsed !== undefined && rawTotal > turnUsed;
			const cumulativeOverSession = toolSteps >= 2 && turnUsed === undefined && latestUsed !== undefined && rawTotal > latestUsed * 2;
			if (cumulativeOverTurn) {
				this.setStepContextUsage(turnUsed);
			} else if (cumulativeOverSession) {
				this.setStepContextUsage(latestUsed);
			} else if (rawTotal > 0) {
				this.output.usage = {
					...this.output.usage,
					input,
					output,
					cacheRead,
					cacheWrite,
					totalTokens: rawTotal,
				};
			} else if (turnUsed !== undefined) {
				this.setStepContextUsage(turnUsed);
			}
		} else if (stepContext?.turnContextUsed !== undefined) {
			this.setStepContextUsage(stepContext.turnContextUsed);
		}
		if (stopReason === "aborted") {
			this.fail(ABORT_MESSAGE, "aborted");
			return;
		}
		this.output.stopReason = stopReason;
		this.finished = true;
		this.stream.push({
			type: "done",
			reason: stopReason === "length" ? "length" : "stop",
			message: this.output,
		});
		this.stream.end();
	}

	fail(message: string, reason: "error" | "aborted"): void {
		if (this.finished) return;
		this.ensureStarted();
		this.closeThinking();
		this.closeText();
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.finished = true;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}

	getMessage(): AssistantMessage {
		return this.output;
	}
}

function formatAcpError(error: unknown, stderr?: string): string {
	if (error instanceof AcpRpcError) {
		if (error.code === -32000 || AUTH_ERROR_PATTERN.test(error.message)) {
			return AntigravityCliError.NotSignedIn;
		}
		return error.message;
	}
	const message = error instanceof Error ? error.message : String(error ?? "");
	const combined = `${message}\n${stderr ?? ""}`;
	if (AUTH_ERROR_PATTERN.test(combined)) return AntigravityCliError.NotSignedIn;
	return message || AntigravityCliError.LaunchFailed;
}

class AntigravityAcpProcess implements AntigravityLiveProcess {
	toolCallIds: string[] = [];
	private admitted: AntigravityPendingToolCall[] = [];
	private cancelledIds = new Set<string>();
	private committedConversation: unknown[] = [];
	private committedRawCount = 0;
	private latestMessages: Message[] = [];
	private contextWindow: number | undefined;
	private latestContextUsed: number | undefined;
	private turnContextUsed: number | undefined;
	private promptToolSteps = 0;
	private acpSessionId: string | null = null;
	private currentModelId = "";
	private currentEffort: string | null = null;
	private promptInFlight = false;
	private cancelledWhileParked = false;
	private parkedPendingError: string | undefined;
	private parkedAtMs = 0;
	private parkedToolTimer: NodeJS.Timeout | undefined;
	private onEmptyFallback: (() => void) | undefined;
	private batchTimer: NodeJS.Timeout | undefined;
	private workerOwner: AbortSignal | undefined;
	private signal: AbortSignal | undefined;
	private killTimer: NodeJS.Timeout | undefined;
	private stopping = false;
	private disposed = false;

	constructor(
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly child: ChildProcessWithoutNullStreams,
		private readonly client: AcpClient,
		private readonly bridge: AntigravityToolBridge | null,
		private readonly tempDir: string,
		private readonly baseConfiguration: unknown,
		private turn: AntigravityTurn,
	) {}

	async startFresh(
		modelId: string,
		effort: string | null,
		systemPrompt: string,
		rawMessages: Message[],
		promptBlocks: AcpPromptBlock[],
		signal: AbortSignal | undefined,
	): Promise<void> {
		this.setSignal(signal);
		this.client.onNotification((method, params) => this.handleNotification(method, params));
		this.client.onServerRequest((id, method, params) => this.handleServerRequest(id, method, params));
		this.client.onExit((_code, _sig, stderr) => {
			if (this.stopping || this.disposed) return;
			if (this.turn.finished && this.toolCallIds.length > 0 && !stderr) {
				// Parked child exited cleanly/silently before learner answered; retire so next turn cold-replays.
				this.kill();
				return;
			}
			if (!this.promptInFlight && this.turn.finished && this.toolCallIds.length === 0) {
				this.kill();
				return;
			}
			this.failActiveOrPark(formatAcpError(new Error(stderr || AntigravityCliError.LaunchFailed), stderr));
		});

		try {
			await this.client.request("initialize", {
				protocolVersion: 1,
				clientCapabilities: {},
				clientInfo: { name: "learnharness", version: packageMetadata.version },
			}, signal);

			const sessionResult = await this.client.request<{ sessionId?: string }>("session/new", {
				cwd: this.tempDir,
				mcpServers: this.bridge ? [this.bridge.mcpServerConfig] : [],
				...(systemPrompt ? { _meta: { antigravity: { systemPrompt: { append: systemPrompt } } } } : {}),
			}, signal);

			if (!sessionResult?.sessionId) {
				throw new Error("agy ACP session/new did not return sessionId");
			}
			this.acpSessionId = sessionResult.sessionId;
			this.latestMessages = rawMessages;
			await this.applyModelAndEffort(modelId, effort, signal);
			await this.runPrompt(promptBlocks);
		} catch (error) {
			if (this.disposed) return;
			if (this.turn.finished && this.cancelledWhileParked && this.child.exitCode === null) return;
			const msg = formatAcpError(error, this.client.stderr);
			const isAbort = this.signal?.aborted === true || msg === ABORT_MESSAGE;
			if (this.turn.finished) {
				this.failActiveOrPark(isAbort ? ABORT_MESSAGE : msg);
				return;
			}
			this.turn.fail(isAbort ? ABORT_MESSAGE : msg, isAbort ? "aborted" : "error");
			this.kill();
		}
	}

	onBridgeToolCall(): void {
		if (this.stopping || this.disposed || this.turn.finished) return;
		if (this.batchTimer) return;
		this.batchTimer = setTimeout(() => {
			this.batchTimer = undefined;
			this.flushAdmissions();
		}, BATCH_WINDOW_MS);
		this.batchTimer.unref();
	}

	onBridgeError(error: Error): void {
		this.failActiveOrPark(error.message);
	}

	onBridgeCancel(call: AntigravityPendingToolCall): void {
		this.cancelledIds.add(call.id);
		if (this.admitted.some((c) => c.id === call.id)) {
			this.cancelledWhileParked = true;
			// Retire immediately before `agy` retries the timed-out tool in the background;
			// the learner's subsequent answer will seamlessly resume via cold replay.
			this.retireParkedToolWait();
		}
	}

	canContinueTools(
		owner: symbol,
		sessionId: string | undefined,
		baseConfiguration: unknown,
		modelId: string,
		effort: string | null,
		messages: Message[],
		results: ToolResultMessage[],
		extraTrailingCount = 0,
	): boolean {
		const conv = conversationForReuse(messages);
		return !this.stopping && !this.disposed
			&& !this.cancelledWhileParked
			&& this.promptInFlight
			&& owner === this.owner
			&& !!sessionId && sessionId === this.sessionId
			&& modelId === this.currentModelId
			&& effort === this.currentEffort
			&& isDeepStrictEqual(baseConfiguration, this.baseConfiguration)
			&& isDeepStrictEqual(conv.slice(0, this.committedConversation.length), this.committedConversation)
			&& conv.length === this.committedConversation.length + this.admitted.length + extraTrailingCount
			&& results.length === this.admitted.length
			&& new Set(results.map((r) => r.toolCallId)).size === results.length
			&& this.admitted.every((call) => results.some((r) => r.toolCallId === call.id && r.toolName === call.name));
	}

	canContinueIdle(
		owner: symbol,
		sessionId: string | undefined,
		baseConfiguration: unknown,
		messages: Message[],
	): boolean {
		const conv = conversationForReuse(messages);
		return !this.stopping && !this.disposed
			&& !this.promptInFlight
			&& this.admitted.length === 0
			&& owner === this.owner
			&& !!sessionId && sessionId === this.sessionId
			&& !!this.acpSessionId
			&& isDeepStrictEqual(baseConfiguration, this.baseConfiguration)
			&& this.committedConversation.length > 0
			&& conv.length > this.committedConversation.length
			&& isDeepStrictEqual(conv.slice(0, this.committedConversation.length), this.committedConversation);
	}

	consumeFailure(owner: symbol, turn: AntigravityTurn): boolean {
		if (owner !== this.owner || !this.parkedPendingError) return false;
		const message = this.parkedPendingError;
		this.parkedPendingError = undefined;
		this.kill();
		turn.fail(message, "error");
		return true;
	}

	async continueToolCalls(
		turn: AntigravityTurn,
		_modelId: string,
		_effort: string | null,
		messages: Message[],
		results: ToolResultMessage[],
		signal: AbortSignal | undefined,
		onEmptyFallback?: () => void,
		trailingImageUser?: UserMessage,
	): Promise<void> {
		removeAntigravityLiveProcess(this);
		clearTimeout(this.parkedToolTimer);
		this.parkedToolTimer = undefined;
		this.parkedAtMs = 0;
		const admitted = this.admitted;
		this.admitted = [];
		this.toolCallIds = [];
		this.workerOwner = undefined;
		this.turn = turn;
		this.turnContextUsed = undefined;
		this.onEmptyFallback = onEmptyFallback;
		this.turn.setContextWindow(this.contextWindow);
		this.committedConversation = structuredClone(conversationForReuse(messages));
		this.committedRawCount = messages.length;
		this.latestMessages = messages;
		this.setSignal(signal);

		// When image-in-the-loop workers (pdf-reader, visual-maker) append a trailing
		// user message carrying rendered images right after toolResults, fold those
		// blocks directly into the matching render/capture MCP CallToolResult so the
		// warm ACP process and its prompt cache stay alive instead of cold-replaying.
		const imageTargetCall = trailingImageUser
			? admitted.find((call) => /^(?:pdf_render|render|capture|screenshot)/i.test(call.name)) ?? admitted[admitted.length - 1]
			: undefined;
		const extraBlocks = trailingImageUser
			? (typeof trailingImageUser.content === "string"
				? [{ type: "text" as const, text: trailingImageUser.content }]
				: trailingImageUser.content)
			: [];

		for (const call of admitted) {
			const baseResult = results.find((candidate) => candidate.toolCallId === call.id)!;
			const resolved = call === imageTargetCall && extraBlocks.length > 0
				? { ...baseResult, content: [...baseResult.content, ...extraBlocks] }
				: baseResult;
			this.bridge?.resolveToolCall(call, resolved);
		}
		this.flushAdmissions();
	}

	async continueWarmTurn(
		turn: AntigravityTurn,
		modelId: string,
		effort: string | null,
		messages: Message[],
		signal: AbortSignal | undefined,
		onEmptyFallback?: () => void,
	): Promise<void> {
		removeAntigravityLiveProcess(this);
		clearTimeout(this.parkedToolTimer);
		this.parkedToolTimer = undefined;
		this.parkedAtMs = 0;
		this.workerOwner = undefined;
		this.turn = turn;
		this.turnContextUsed = undefined;
		this.onEmptyFallback = onEmptyFallback;
		this.turn.setContextWindow(this.contextWindow);
		const delta = messages.slice(this.committedRawCount);
		this.latestMessages = messages;
		this.setSignal(signal);
		try {
			await this.applyModelAndEffort(modelId, effort, signal);
			await this.runPrompt(toAcpPromptBlocks(delta));
		} catch (error) {
			if (this.disposed) return;
			const msg = formatAcpError(error, this.client.stderr);
			const isAbort = this.signal?.aborted === true || msg === ABORT_MESSAGE;
			this.turn.fail(isAbort ? ABORT_MESSAGE : msg, isAbort ? "aborted" : "error");
			this.kill();
		}
	}

	kill(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stopping = true;
		this.parkedPendingError = undefined;
		this.parkedAtMs = 0;
		this.onEmptyFallback = undefined;
		this.workerOwner = undefined;
		clearTimeout(this.parkedToolTimer);
		this.parkedToolTimer = undefined;
		clearTimeout(this.batchTimer);
		clearTimeout(this.killTimer);
		removeAntigravityLiveProcess(this);
		this.setSignal(undefined);
		this.client.close();
		if (this.child.exitCode === null) {
			this.child.kill();
			this.killTimer = setTimeout(() => {
				if (this.child.exitCode === null) this.child.kill("SIGKILL");
			}, 1_000);
			this.killTimer.unref();
		}
		void this.bridge?.close().catch(() => {});
		void rm(this.tempDir, { recursive: true, force: true }).catch(() => {});
	}

	private retireParkedToolWait(): void {
		clearTimeout(this.parkedToolTimer);
		this.parkedToolTimer = undefined;
		if (this.disposed || this.stopping) return;
		if (this.acpSessionId && this.promptInFlight) {
			this.client.notify("session/cancel", { sessionId: this.acpSessionId });
		}
		this.kill();
	}

	private async applyModelAndEffort(modelId: string, effort: string | null, signal: AbortSignal | undefined): Promise<void> {
		if (!this.acpSessionId) return;
		if (modelId !== this.currentModelId) {
			try {
				await this.client.request("session/set_config_option", {
					sessionId: this.acpSessionId,
					configId: "model",
					value: modelId,
				}, signal);
			} catch {
				await this.client.request("session/set_model", {
					sessionId: this.acpSessionId,
					modelId,
				}, signal);
			}
			this.currentModelId = modelId;
		}
		if (effort && effort !== this.currentEffort) {
			await this.client.request("session/set_config_option", {
				sessionId: this.acpSessionId,
				configId: "thought_level",
				value: effort,
			}, signal).catch(() => {});
			this.currentEffort = effort;
		}
	}

	private async runPrompt(promptBlocks: AcpPromptBlock[]): Promise<void> {
		if (!this.acpSessionId || this.disposed || this.promptInFlight) return;
		this.promptInFlight = true;
		this.turnContextUsed = undefined;
		this.promptToolSteps = 0;
		try {
			// Do not bind `session/prompt` to the transient per-slice `this.signal`:
			// under `createWorkerRequestScope`, a tool-use slice hands continuation
			// ownership to `workerOwner` and then aborts the finished slice's signal.
			// Real cancellation is driven by `this.onAbort` (which follows `setSignal`
			// onto the active owner, sends `session/cancel`, and closes `this.client`).
			const result = await this.client.request<{ stopReason?: string; usage?: Record<string, unknown> }>(
				"session/prompt",
				{ sessionId: this.acpSessionId, prompt: promptBlocks },
			);
			if (this.disposed) return;
			const rawMessages = this.latestMessages;
			this.committedConversation = structuredClone(conversationForReuse(rawMessages));
			this.committedRawCount = rawMessages.length;

			if (this.turn.finished) {
				// Prompt ended unexpectedly while tool calls were parked; retire the desynced process.
				if (this.admitted.length > 0) this.kill();
				return;
			}

			const isCancelled = result?.stopReason === "cancelled";
			if (!isCancelled && this.turn.getMessage().content.length === 0) {
				// Never persist a silent empty completion or re-park a zombie ACP session.
				const fallback = this.onEmptyFallback;
				this.onEmptyFallback = undefined;
				this.kill();
				if (fallback) {
					fallback();
				} else {
					this.turn.fail(EMPTY_RESPONSE_MESSAGE, "error");
				}
				return;
			}

			this.onEmptyFallback = undefined;
			this.setSignal(undefined);
			this.turn.complete(mapStopReason(result?.stopReason), result?.usage, {
				turnContextUsed: this.turnContextUsed,
				latestContextUsed: this.latestContextUsed,
				multiStepToolCount: this.promptToolSteps,
			});
			const updatedConv = conversationForReuse([...rawMessages, this.turn.getMessage()]);
			this.committedConversation = structuredClone(updatedConv);
			this.committedRawCount = rawMessages.length + 1;
			if (this.sessionId && !isCancelled) {
				addAntigravityLiveProcess(this);
			} else {
				this.kill();
			}
		} finally {
			this.promptInFlight = false;
		}
	}

	private flushAdmissions(): void {
		if (this.stopping || this.disposed || this.turn.finished || !this.bridge) return;
		const pending = this.bridge.getPendingToolCalls().filter((c) => !this.cancelledIds.has(c.id));
		if (pending.length === 0) return;

		const calls: ToolCall[] = pending.map((call) => ({
			type: "toolCall",
			id: call.id,
			name: call.name,
			arguments: call.arguments,
		}));
		this.admitted = pending;
		this.toolCallIds = pending.map((c) => c.id);
		this.parkedAtMs = Date.now();
		this.promptToolSteps++;
		this.onEmptyFallback = undefined;
		this.turn.admit(calls);
		this.committedConversation = structuredClone(conversationForReuse([...this.latestMessages, this.turn.getMessage()]));

		if (this.sessionId) {
			addAntigravityLiveProcess(this);
			clearTimeout(this.parkedToolTimer);
			this.parkedToolTimer = setTimeout(() => {
				this.parkedToolTimer = undefined;
				if (this.turn.finished && this.admitted.length > 0) {
					this.retireParkedToolWait();
				}
			}, antigravityParkedToolMaxWaitMs.current);
			this.parkedToolTimer.unref();

			const parkedTurn = this.turn;
			const request = this.signal;
			offerWorkerContinuation(request, {
				message: parkedTurn.getMessage(),
				handoff: (owner) => {
					if (this.turn !== parkedTurn || this.signal !== request || (!this.parkedPendingError && (this.stopping || this.disposed))) {
						return;
					}
					this.workerOwner = owner;
					this.setSignal(owner);
					return () => {
						if (this.turn === parkedTurn && this.workerOwner === owner) this.kill();
					};
				},
			});
		} else {
			this.kill();
		}
	}

	private failActiveOrPark(message: string): void {
		if (this.disposed) return;
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) {
			this.parkedPendingError = message;
			this.stopping = true;
			clearTimeout(this.parkedToolTimer);
			this.parkedToolTimer = undefined;
			clearTimeout(this.batchTimer);
			this.client.close();
			if (this.child.exitCode === null) {
				this.child.kill();
			}
			void this.bridge?.close().catch(() => {});
			void rm(this.tempDir, { recursive: true, force: true }).catch(() => {});
			addAntigravityLiveProcess(this);
			return;
		}
		this.turn.fail(message, "error");
		this.kill();
	}

	private handleNotification(method: string, params: unknown): void {
		if (method !== "session/update" || !params || typeof params !== "object") return;
		const update = (params as { update?: Record<string, unknown> }).update;
		if (!update || typeof update !== "object") return;

		switch (update.sessionUpdate) {
			case "agent_thought_chunk": {
				const text = (update.content as { text?: unknown } | undefined)?.text;
				if (typeof text === "string") this.turn.pushThinkingDelta(text);
				break;
			}
			case "agent_message_chunk": {
				const text = (update.content as { text?: unknown } | undefined)?.text;
				if (typeof text === "string") this.turn.pushTextDelta(text);
				break;
			}
			case "usage_update": {
				const size = update.size;
				if (typeof size === "number" && Number.isSafeInteger(size) && size > 0) {
					this.contextWindow = size;
					this.turn.setContextWindow(size);
				}
				const used = update.used;
				if (typeof used === "number" && Number.isSafeInteger(used) && used > 0) {
					this.latestContextUsed = used;
					if (!this.turn.finished) {
						this.turnContextUsed = used;
						this.turn.setStepContextUsage(used);
					}
				}
				break;
			}
		}
	}

	private handleServerRequest(id: string | number, method: string, params: unknown): void {
		if (method !== "session/request_permission") {
			this.client.replyError(id, -32601, `Unsupported ACP server request: ${method}`);
			return;
		}
		const reqParams = (params ?? {}) as {
			toolCall?: AntigravityPermissionToolCall;
			options?: Array<{ optionId?: string; kind?: string }>;
		};
		const options = reqParams.options ?? [];
		const denyOption = options.find((o) => o.kind === "reject_once" || o.kind === "reject_always") ?? options[0];

		const staleParkedRetry = this.turn.finished
			&& this.admitted.length > 0
			&& this.parkedAtMs > 0
			&& Date.now() - this.parkedAtMs > PARKED_PARALLEL_PERMISSION_WINDOW_MS;
		if (this.stopping || this.disposed || this.cancelledWhileParked || staleParkedRetry) {
			this.client.reply(
				id,
				denyOption?.optionId ? { outcome: { outcome: "selected", optionId: denyOption.optionId } } : { outcome: { outcome: "cancelled" } },
			);
			if (staleParkedRetry) this.retireParkedToolWait();
			return;
		}

		const allowed = this.bridge !== null && isAllowedLearnHarnessPermissionToolCall(
			reqParams.toolCall,
			this.bridge.declaredToolNames,
			this.bridge.serverName,
		);
		const chosen = allowed
			? options.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ?? options[0]
			: denyOption;

		if (!chosen?.optionId) {
			this.client.reply(id, { outcome: { outcome: "cancelled" } });
			return;
		}
		this.client.reply(id, { outcome: { outcome: "selected", optionId: chosen.optionId } });
	}

	private readonly onAbort = () => {
		if (this.acpSessionId && this.promptInFlight) {
			this.client.notify("session/cancel", { sessionId: this.acpSessionId });
		}
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.onAbort);
		this.signal = signal;
		signal?.addEventListener("abort", this.onAbort, { once: true });
		if (signal?.aborted) this.onAbort();
	}
}

export function createAntigravityLauncher(
	findLaunch: () => AntigravityLaunchSpec | null = getAntigravityLaunch,
): RunAntigravity {
	return (args, { cwd, env }) => {
		const launch = findLaunch();
		if (!launch) return null;
		return spawn(launch.command, [...launch.prefixArgs, ...args], {
			cwd,
			env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
	};
}

function tryReuseProcess(
	turn: AntigravityTurn,
	owner: symbol,
	model: Model<Api>,
	effort: string | null,
	sessionId: string | undefined,
	baseConfiguration: unknown,
	messages: Message[],
	signal: AbortSignal | undefined,
	onEmptyFallback: () => void,
): boolean {
	if (!sessionId) return false;
	const assistantIndex = messages.findLastIndex((m) => m.role === "assistant");
	const assistant = assistantIndex >= 0 ? messages[assistantIndex] : undefined;
	const trailing = assistantIndex >= 0 ? messages.slice(assistantIndex + 1) : [];
	const results = trailing.filter((m): m is ToolResultMessage => m.role === "toolResult");

	const lastTrailing = trailing[trailing.length - 1];
	const trailingImageUser: UserMessage | undefined =
		results.length > 0
		&& trailing.length === results.length + 1
		&& trailing.slice(0, -1).every((m) => m.role === "toolResult")
		&& lastTrailing?.role === "user"
		&& Array.isArray(lastTrailing.content)
		&& lastTrailing.content.some((block) => block.type === "image")
			? lastTrailing
			: undefined;

	if (assistant?.role === "assistant" && results.length > 0 && (trailing.length === results.length || trailingImageUser !== undefined)) {
		const ids = assistant.content.flatMap((b) => (b.type === "toolCall" ? [b.id] : []));
		const proc = getAntigravityLiveProcessByTools(ids, owner, sessionId);
		if (proc instanceof AntigravityAcpProcess) {
			if (proc.consumeFailure(owner, turn)) return true;
			if (!proc.canContinueTools(owner, sessionId, baseConfiguration, model.id, effort, messages, results, trailingImageUser ? 1 : 0)) {
				proc.kill();
				return false;
			}
			void proc.continueToolCalls(turn, model.id, effort, messages, results, signal, onEmptyFallback, trailingImageUser);
			return true;
		}
	}

	const idleProc = getAntigravityLiveProcessBySession(owner, sessionId);
	if (idleProc instanceof AntigravityAcpProcess) {
		if (idleProc.canContinueIdle(owner, sessionId, baseConfiguration, messages)) {
			void idleProc.continueWarmTurn(turn, model.id, effort, messages, signal, onEmptyFallback);
			return true;
		}
		idleProc.kill();
	}
	return false;
}

async function startAcpProcess(
	runAntigravity: RunAntigravity,
	turn: AntigravityTurn,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	owner: symbol,
	baseConfiguration: unknown,
	env: NodeJS.ProcessEnv,
	effort: string | null,
): Promise<void> {
	if (options?.signal?.aborted) {
		turn.fail(ABORT_MESSAGE, "aborted");
		return;
	}

	const systemPrompt = getCurrentSystemPrompt(context.messages);
	const tools = getCurrentTools(context.messages);
	const tempDir = await mkdtemp(`${tmpdir()}/lh-agy-`);
	let procRef: AntigravityAcpProcess | undefined;

	let bridge: AntigravityToolBridge | null = null;
	if (tools.length > 0) {
		try {
			bridge = await createAntigravityToolBridge(tools, {
				onCall: () => procRef?.onBridgeToolCall(),
				onError: (err) => procRef?.onBridgeError(err),
				onCancel: (call) => procRef?.onBridgeCancel(call),
			});
		} catch (error) {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {});
			throw error;
		}
	}

	if (options?.signal?.aborted) {
		await bridge?.close().catch(() => {});
		await rm(tempDir, { recursive: true, force: true }).catch(() => {});
		turn.fail(ABORT_MESSAGE, "aborted");
		return;
	}

	let child: ChildProcessWithoutNullStreams | null;
	try {
		child = await runAntigravity(toAntigravityAcpArgs(), { cwd: tempDir, env, signal: options?.signal });
	} catch (error) {
		await bridge?.close().catch(() => {});
		await rm(tempDir, { recursive: true, force: true }).catch(() => {});
		throw error;
	}

	if (!child) {
		await bridge?.close().catch(() => {});
		await rm(tempDir, { recursive: true, force: true }).catch(() => {});
		turn.fail(AntigravityCliError.CliNotFound, "error");
		return;
	}

	const client = new AcpClient(child);
	procRef = new AntigravityAcpProcess(
		owner,
		options?.sessionId,
		child,
		client,
		bridge,
		tempDir,
		baseConfiguration,
		turn,
	);

	const initialBlocks = toColdReplayPromptBlocks(context.messages);
	await procRef.startFresh(model.id, effort, systemPrompt, context.messages, initialBlocks, options?.signal);
}

export function createAntigravityStreamFunction(
	runAntigravity: RunAntigravity,
	envProvider: () => NodeJS.ProcessEnv = antigravityCliEnv,
): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("antigravity-cli stream owner");
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new AntigravityTurn(stream, model);
		const effort = resolveAgyEffort(model, options?.reasoning);
		const env = envProvider();
		// Base config pins systemPrompt, tools, and env (model/effort switch mid-session via ACP).
		const baseConfiguration = {
			request: configurationForReuse(
				{ ...model, id: "antigravity-session" } as Model<Api>,
				context,
				"session",
			),
			env,
		};

		const startFreshTurn = () => {
			startAcpProcess(runAntigravity, turn, model, context, options, owner, baseConfiguration, env, effort).catch((error: unknown) => {
				console.error("antigravity CLI turn failed:", error);
				turn.fail(
					options?.signal?.aborted ? ABORT_MESSAGE : formatAcpError(error),
					options?.signal?.aborted ? "aborted" : "error",
				);
			});
		};

		if (tryReuseProcess(turn, owner, model, effort, options?.sessionId, baseConfiguration, context.messages, options?.signal, startFreshTurn)) {
			return stream;
		}

		startFreshTurn();

		return stream;
	};
}

export const streamAntigravityCli = createAntigravityStreamFunction(createAntigravityLauncher());
