import type { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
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
	type ToolResultMessage,
	type ToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ThinkingLevel as AgentThinkingLevel } from "@earendil-works/pi-agent-core";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import type { LhMessage } from "../../core/native-messages.ts";
import {
	classifyAntigravityRpcError,
	formatAntigravityError,
	isAntigravitySignInRequiredError,
	spawnAcpClient,
	type AcpClient,
	type AcpConfigOption,
	type AcpPermissionRequestParams,
	type AcpPromptResponse,
	type AcpSessionUpdate,
	type AcpSetConfigOptionResult,
} from "./acp-client.ts";
import { ANTIGRAVITY_CANCEL_GRACE_MS } from "./constants.ts";
import { resolveAntigravityRuntimeSync, type ResolvedAntigravityRuntime } from "./installation.ts";
import {
	findParkedAntigravityProcess,
	parkAntigravityProcess,
	registerActiveAntigravityProcess,
	registerActiveAntigravitySessionId,
	shutdownAntigravityProcesses,
	shutdownAntigravityProcessesSync,
	sweepOrDeferUnassignedAntigravitySessionFiles,
	trackUnassignedAntigravitySessionNew,
	unparkAntigravityProcess,
	unregisterActiveAntigravityProcess,
	unregisterActiveAntigravitySessionId,
	type LiveAntigravityProcess,
} from "./live-processes.ts";
import {
	findModelConfigOption,
	findThoughtLevelConfigOption,
} from "./models-discovery.ts";
import {
	buildAntigravityEnvironment,
	ensureAntigravityProfile,
	isAntigravityProfileSignedIn,
	listAntigravitySessionIds,
	removeAntigravitySessionFiles,
} from "./profile.ts";
import { configurationForReuse, conversationForReuse } from "./reuse-context.ts";
import {
	ANTIGRAVITY_MCP_SERVER_NAME,
	createAntigravityToolBridge,
	type AntigravityPendingToolCall,
	type AntigravityToolBridge,
} from "./tool-bridge.ts";
import {
	EMPTY_RESPONSE_ERROR_MESSAGE,
	EMPTY_RESPONSE_RETRY_PROMPT,
	isEmptyThinkingOnlyStop,
} from "../empty-response-guard.ts";
import { toAntigravityPromptBlocks } from "./transcript.ts";

export { shutdownAntigravityProcesses, shutdownAntigravityProcessesSync, toAntigravityPromptBlocks };

const ABORT_MESSAGE = "Request was aborted";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripDefaultApiPrefix(name: string): string {
	return name.startsWith("default_api:") ? name.slice("default_api:".length) : name;
}

/** Authorizes `session/request_permission` strictly for declared tools on
 *  LearnHarness's own loopback MCP server (`learnharness`), supporting
 *  Antigravity 1.5.13+ (`mcp_learnharness_<tool>` and `call_mcp_tool`) as well
 *  as a defensive `_meta.is_mcp_tool_call` fallback when `toolCall.name` is absent. */
export function isDeclaredLearnHarnessMcpPermission(
	params: AcpPermissionRequestParams,
	declaredToolNames: ReadonlySet<string>,
	expectedSessionId: string,
): boolean {
	if (
		typeof expectedSessionId !== "string" ||
		expectedSessionId.trim().length === 0 ||
		typeof params.sessionId !== "string" ||
		params.sessionId.trim().length === 0 ||
		params.sessionId !== expectedSessionId
	) {
		return false;
	}
	const toolCall = params.toolCall;
	if (!toolCall) return false;

	if (typeof toolCall.name === "string" && toolCall.name.length > 0) {
		const normalizedName = stripDefaultApiPrefix(toolCall.name);
		const eagerPrefix = `mcp_${ANTIGRAVITY_MCP_SERVER_NAME}_`;
		if (normalizedName.startsWith(eagerPrefix)) {
			const toolName = normalizedName.slice(eagerPrefix.length);
			return toolName.length > 0 && declaredToolNames.has(toolName);
		}
		if (normalizedName === "call_mcp_tool") {
			const record = isPlainRecord(toolCall.args)
				? toolCall.args
				: isPlainRecord(toolCall.rawInput)
					? toolCall.rawInput
					: null;
			if (!record) return false;
			const serverName = record.serverName ?? record.server_name;
			const toolName = record.toolName ?? record.tool_name ?? record.name;
			return (
				serverName === ANTIGRAVITY_MCP_SERVER_NAME &&
				typeof toolName === "string" &&
				declaredToolNames.has(toolName)
			);
		}
		return false;
	}

	const meta = isPlainRecord(toolCall._meta) ? toolCall._meta : null;
	if (!meta || meta.is_mcp_tool_call !== true) return false;
	const mcp = isPlainRecord(meta.mcp) ? meta.mcp : null;
	if (!mcp || mcp.server !== ANTIGRAVITY_MCP_SERVER_NAME) return false;
	return typeof mcp.tool === "string" && declaredToolNames.has(mcp.tool);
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

function mapStopReason(stopReason: string | undefined): Extract<StopReason, "length" | "error" | "aborted" | "stop"> {
	switch (stopReason) {
		case "max_tokens":
		case "max_turn_requests":
			return "length";
		case "refusal":
		case "error":
			return "error";
		case "cancelled":
			return "aborted";
		case "end_turn":
		case undefined:
		default:
			return "stop";
	}
}

function normalizeModelId(value: unknown): string | null {
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readModelConfigCurrentValue(
	configOptions: readonly AcpConfigOption[],
): { found: boolean; currentValue: string | null } {
	for (const option of configOptions) {
		const id =
			typeof option.id === "string" && option.id.trim()
				? option.id.trim()
				: typeof option.configId === "string" && option.configId.trim()
					? option.configId.trim()
					: "";
		if (option.category === "model" || id === "model") {
			const currentValue = normalizeModelId(option.currentValue) ?? normalizeModelId(option.value);
			return { found: true, currentValue };
		}
	}
	return { found: false, currentValue: null };
}

function resolveThoughtLevelValue(model: Model<Api>, reasoning: ThinkingLevel | undefined): string | null {
	const map = model.thinkingLevelMap as Partial<Record<AgentThinkingLevel, string | null>> | undefined;
	if (!map) return null;
	const target: AgentThinkingLevel = reasoning ?? "off";
	const mapped = map[target];
	return typeof mapped === "string" && mapped.trim() ? mapped.trim() : null;
}

class AcpTurn {
	private readonly output: AssistantMessage & Pick<LhMessage, "cliContextWindow">;
	private activeBlock: { kind: "thinking" | "text"; contentIndex: number } | null = null;
	started = false;
	finished = false;
	lastError: string | null = null;
	private lastUsageUpdateUsed = 0;

	constructor(
		private readonly stream: AssistantMessageEventStream,
		model: Model<Api>,
		private readonly platform: NodeJS.Platform,
	) {
		this.output = createOutput(model);
	}

	getMessage(): AssistantMessage {
		return this.output;
	}

	setContextWindow(tokens: number | undefined): void {
		if (!this.finished && tokens !== undefined) {
			this.output.cliContextWindow = tokens;
		}
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private closeActiveBlock(): void {
		if (!this.activeBlock) return;
		const { kind, contentIndex } = this.activeBlock;
		this.activeBlock = null;
		const block = this.output.content[contentIndex];
		if (!block) return;

		if (kind === "thinking" && block.type === "thinking") {
			this.stream.push({
				type: "thinking_end",
				contentIndex,
				content: block.thinking,
				partial: this.output,
			});
		} else if (kind === "text" && block.type === "text") {
			this.stream.push({
				type: "text_end",
				contentIndex,
				content: block.text,
				partial: this.output,
			});
		}
	}

	handleSessionUpdate(update: AcpSessionUpdate, stderrTail: string): void {
		if (this.finished) return;

		switch (update.sessionUpdate) {
			case "agent_thought_chunk": {
				const content = update.content as { type?: unknown; text?: unknown } | undefined;
				if (content?.type !== "text" || typeof content.text !== "string" || content.text.length === 0) return;
				this.start();
				if (this.activeBlock?.kind === "text") {
					this.closeActiveBlock();
				}
				if (this.activeBlock?.kind !== "thinking") {
					const contentIndex = this.output.content.length;
					this.output.content.push({ type: "thinking", thinking: "" });
					this.activeBlock = { kind: "thinking", contentIndex };
					this.stream.push({ type: "thinking_start", contentIndex, partial: this.output });
				}
				const block = this.output.content[this.activeBlock.contentIndex];
				if (block?.type === "thinking") {
					block.thinking += content.text;
					this.stream.push({
						type: "thinking_delta",
						contentIndex: this.activeBlock.contentIndex,
						delta: content.text,
						partial: this.output,
					});
				}
				return;
			}

			case "agent_message_chunk": {
				const content = update.content as { type?: unknown; text?: unknown } | undefined;
				if (content?.type !== "text" || typeof content.text !== "string" || content.text.length === 0) return;
				this.start();
				if (this.activeBlock?.kind === "thinking") {
					this.closeActiveBlock();
				}
				if (this.activeBlock?.kind !== "text") {
					const contentIndex = this.output.content.length;
					this.output.content.push({ type: "text", text: "" });
					this.activeBlock = { kind: "text", contentIndex };
					this.stream.push({ type: "text_start", contentIndex, partial: this.output });
				}
				const block = this.output.content[this.activeBlock.contentIndex];
				if (block?.type === "text") {
					block.text += content.text;
					this.stream.push({
						type: "text_delta",
						contentIndex: this.activeBlock.contentIndex,
						delta: content.text,
						partial: this.output,
					});
				}
				return;
			}

			case "usage_update": {
				const size = update.size;
				if (typeof size === "number" && Number.isFinite(size) && size > 0) {
					this.output.cliContextWindow = Math.round(size);
				}
				const used = update.used;
				if (typeof used === "number" && Number.isFinite(used) && used > 0) {
					const rounded = Math.round(used);
					this.lastUsageUpdateUsed = rounded;
					// MCP tool-use steps finish via admit() before session/prompt returns PromptResponse.usage.
					// Populate usage.input so measuredContextTokens and turns logs reflect single-call context size.
					this.output.usage.input = rounded;
					this.output.usage.totalTokens = rounded;
				}
				return;
			}

			case "error": {
				const raw =
					typeof update.message === "string"
						? update.message
						: typeof update.error === "string"
							? update.error
							: "Antigravity reported a stream error.";
				const formatted = formatAntigravityError(raw, stderrTail, this.platform);
				this.lastError = formatted;
				this.fail(formatted, "error");
				return;
			}

			case "state_update": {
				const errText =
					typeof update.error === "string"
						? update.error
						: typeof update.message === "string"
							? update.message
							: null;
				if (errText) {
					this.lastError = formatAntigravityError(errText, stderrTail, this.platform);
				}
				return;
			}

			// tool_call / tool_call_update are informational only; side effects require authenticated MCP admission.
			default:
				return;
		}
	}

	admit(calls: ToolCall[]): void {
		if (this.finished) return;
		this.start();
		this.closeActiveBlock();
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

	prepareForRetry(): void {
		if (!this.finished) {
			this.closeActiveBlock();
		}
	}

	applyPromptUsage(response: AcpPromptResponse): void {
		if (!response.usage) return;
		const u = response.usage;
		const rawInput =
			typeof u.inputTokens === "number" && Number.isFinite(u.inputTokens) && u.inputTokens >= 0 ? u.inputTokens : 0;
		const rawOutput =
			typeof u.outputTokens === "number" && Number.isFinite(u.outputTokens) && u.outputTokens >= 0 ? u.outputTokens : 0;
		const cacheRead =
			typeof u.cachedReadTokens === "number" && Number.isFinite(u.cachedReadTokens) && u.cachedReadTokens >= 0
				? u.cachedReadTokens
				: 0;
		const cacheWrite =
			typeof u.cachedWriteTokens === "number" && Number.isFinite(u.cachedWriteTokens) && u.cachedWriteTokens >= 0
				? u.cachedWriteTokens
				: 0;
		const reasoning =
			typeof u.thoughtTokens === "number" && Number.isFinite(u.thoughtTokens) && u.thoughtTokens >= 0
				? u.thoughtTokens
				: undefined;
		const rawTotal =
			typeof u.totalTokens === "number" && Number.isFinite(u.totalTokens) && u.totalTokens >= 0
				? u.totalTokens
				: undefined;

		// Antigravity 1.5.13+ already includes thoughtTokens inside outputTokens (matching Pi AI's
		// Usage.reasoning contract). Fold reasoning into output only when rawTotal proves output was disjoint.
		const output =
			reasoning !== undefined &&
			reasoning > 0 &&
			rawTotal !== undefined &&
			rawTotal === rawInput + rawOutput + cacheRead + cacheWrite + reasoning
				? rawOutput + reasoning
				: rawOutput;

		const bucketSum = rawInput + output + cacheRead + cacheWrite;
		if (this.lastUsageUpdateUsed === 0 || bucketSum <= this.lastUsageUpdateUsed) {
			const totalTokens = rawTotal ?? bucketSum;
			this.output.usage = {
				input: rawInput,
				output,
				cacheRead,
				cacheWrite,
				...(reasoning !== undefined ? { reasoning } : {}),
				totalTokens,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
		} else {
			// PromptResponse.usage exceeded single-call usage_update.used (e.g. cumulative multi-call usage
			// or usage_update counting only prompt tokens). Bound output/reasoning and remaining buckets
			// within single-call usage_update.used so measuredContextTokens never inflates.
			const effectiveOutput = Math.min(output, this.lastUsageUpdateUsed);
			const effectiveReasoning = reasoning !== undefined ? Math.min(reasoning, effectiveOutput) : undefined;
			const remaining = Math.max(0, this.lastUsageUpdateUsed - effectiveOutput);
			const effectiveCacheRead = Math.min(cacheRead, remaining);
			const effectiveCacheWrite = Math.min(cacheWrite, remaining - effectiveCacheRead);
			const effectiveInput = remaining - effectiveCacheRead - effectiveCacheWrite;
			const totalTokens = effectiveInput + effectiveOutput + effectiveCacheRead + effectiveCacheWrite;
			this.output.usage = {
				input: effectiveInput,
				output: effectiveOutput,
				cacheRead: effectiveCacheRead,
				cacheWrite: effectiveCacheWrite,
				...(effectiveReasoning !== undefined ? { reasoning: effectiveReasoning } : {}),
				totalTokens,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
		}
	}

	finishPrompt(response: AcpPromptResponse): void {
		if (this.finished) return;
		this.start();
		this.closeActiveBlock();
		this.applyPromptUsage(response);

		const mapped = mapStopReason(response.stopReason);
		if (mapped === "aborted") {
			this.fail(ABORT_MESSAGE, "aborted");
			return;
		}
		if (mapped === "error") {
			this.fail(this.lastError ?? "Antigravity refused to complete the request.", "error");
			return;
		}

		this.output.stopReason = mapped;
		this.finished = true;
		this.stream.push({ type: "done", reason: mapped, message: this.output });
		this.stream.end();
	}

	fail(message: string, reason: "aborted" | "error"): void {
		if (this.finished) return;
		this.closeActiveBlock();
		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.stream.end();
	}
}

class AcpSessionProcess implements LiveAntigravityProcess {
	toolCallIds: string[] = [];
	private client: AcpClient | null = null;
	private acpSessionId: string | null = null;
	private bridge: AntigravityToolBridge | null = null;
	private runDir: string | null = null;
	private profileDir: string | null = null;
	private turnCwd: string | null = null;
	private declaredToolNames: ReadonlySet<string> = new Set();
	private preSessionNewIds: Set<string> | null = null;
	private sessionNewStarted = false;
	private releaseUnassignedSessionNew: (() => void) | null = null;
	private registeredActiveSessionId: string | null = null;
	private lastMethod: string | undefined;
	private admitted: AntigravityPendingToolCall[] = [];
	private stopping = false;
	private cleanupStarted = false;
	private cleanupShouldUnregister = false;
	private closed = false;
	private cleanupPromise: Promise<void> | null = null;
	private resourceCleanupPromise: Promise<void> | null = null;
	private signal: AbortSignal | undefined;
	private pendingError: string | undefined;
	private completedResponse: AcpPromptResponse | undefined;
	private contextWindow: number | undefined;

	constructor(
		private turn: AcpTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: unknown,
		private conversation: unknown[],
		private readonly platform: NodeJS.Platform,
		private readonly cancelGraceMs: number,
	) {}

	getCleanupSessionInfo() {
		return {
			profileDir: this.profileDir,
			acpSessionId: this.acpSessionId,
			awaitingSessionNew: this.releaseUnassignedSessionNew !== null && !this.acpSessionId && !this.closed,
		};
	}

	async start(input: {
		runtime: ResolvedAntigravityRuntime;
		model: Model<Api>;
		context: TranscriptContext;
		options: SimpleStreamOptions | undefined;
		profileDir: string;
		baseEnv: Record<string, string | undefined>;
		spawnProcess?: typeof spawn;
	}): Promise<void> {
		registerActiveAntigravityProcess(this);
		this.setSignal(input.options?.signal);
		if (this.stopping) {
			await this.cleanup(true);
			return;
		}

		const tools = getCurrentTools(input.context.messages);
		const systemPrompt = getCurrentSystemPrompt(input.context.messages);
		const promptBlocks = toAntigravityPromptBlocks(input.context.messages);

		const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-turn-"));
		const cwd = path.join(runDir, "cwd");
		const tempDir = path.join(runDir, "tmp");
		fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
		fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
		this.runDir = runDir;
		this.profileDir = input.profileDir;
		this.turnCwd = cwd;

		const bridge = await createAntigravityToolBridge(tools, {
			onCall: () => this.flushAdmissions(),
			onError: (err) => this.fail(err.message),
			onCancel: (call) => this.handleCancelledToolCall(call),
		});
		if (this.stopping || this.closed) {
			await bridge.close().catch(() => {});
			await this.cleanup(true);
			return;
		}
		this.bridge = bridge;

		const env = buildAntigravityEnvironment({
			baseEnv: input.baseEnv,
			geminiHome: input.profileDir,
			tempDir,
			platform: this.platform,
		});

		let latestConfigOptions: AcpConfigOption[] | undefined;
		let latestConfigOptionsSessionId: string | undefined;
		let configUpdateGeneration = 0;
		this.declaredToolNames = new Set(tools.map((tool) => tool.name));

		const client = spawnAcpClient({
			cwd,
			env,
			runtime: input.runtime,
			profileDir: input.profileDir,
			platform: this.platform,
			spawnProcess: input.spawnProcess,
			approvePermission: (params) => {
				if (this.stopping || this.cleanupStarted || this.closed || !this.acpSessionId) return false;
				return isDeclaredLearnHarnessMcpPermission(params, this.declaredToolNames, this.acpSessionId);
			},
			onSessionUpdate: (sid, update) => {
				if (this.stopping || this.closed) return;
				const updateSessionId =
					typeof sid === "string" && sid.length > 0
						? sid
						: typeof update.sessionId === "string" && update.sessionId.length > 0
							? update.sessionId
							: undefined;
				if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
					if (this.acpSessionId && updateSessionId !== undefined && updateSessionId !== this.acpSessionId) {
						return;
					}
					latestConfigOptions = update.configOptions;
					latestConfigOptionsSessionId = updateSessionId;
					configUpdateGeneration++;
				}
				if (update.sessionUpdate === "usage_update") {
					const size = update.size;
					if (typeof size === "number" && Number.isFinite(size) && size > 0) {
						this.contextWindow = Math.round(size);
					}
				}
				if (this.turn.finished && update.sessionUpdate === "error") {
					const raw =
						typeof update.message === "string"
							? update.message
							: typeof update.error === "string"
								? update.error
								: "Antigravity reported a stream error.";
					this.fail(formatAntigravityError(raw, client.stderrTail(), this.platform));
					return;
				}
				if (
					this.turn.finished &&
					this.admitted.length > 0 &&
					(update.sessionUpdate === "agent_thought_chunk" || update.sessionUpdate === "agent_message_chunk")
				) {
					// Antigravity moved on with model generation instead of honoring the held MCP call wait.
					// Kill and unpark immediately so the next turn cold-starts cleanly with transcript replay.
					void this.kill();
					return;
				}
				this.turn.handleSessionUpdate(update, client.stderrTail());
			},
			onError: (err) => {
				this.fail(err.message);
			},
			onClose: (code, signal, stderrTail) => {
				if (this.closed) return;
				if (this.stopping) {
					if (!this.resourceCleanupPromise && (!this.client || this.client.isChildExited())) {
						this.finalizePostExitCleanup(this.cleanupShouldUnregister);
					}
					return;
				}
				const detail = stderrTail.trim() ? `: ${stderrTail.trim().slice(-300)}` : "";
				const msg = formatAntigravityError(
					`Antigravity exited unexpectedly (${signal ? `signal ${signal}` : `code ${code ?? "null"}`})${detail}`,
					stderrTail,
					this.platform,
				);
				this.fail(msg);
			},
		});
		this.client = client;
		if (this.stopping || this.closed) {
			await this.cleanup(true);
			return;
		}

		try {
			this.lastMethod = "initialize";
			await client.initialize();
			if (this.stopping) return;

			this.lastMethod = "session/new";
			this.preSessionNewIds = listAntigravitySessionIds(input.profileDir);
			this.sessionNewStarted = true;
			this.releaseUnassignedSessionNew = trackUnassignedAntigravitySessionNew(input.profileDir);
			const sessionResult = await client.sessionNew({
				cwd,
				mcpServers: [bridge.toAcpMcpServer()],
				systemPromptAppend: systemPrompt,
			});
			this.acpSessionId = sessionResult.sessionId;
			if (this.closed) {
				if (this.profileDir) {
					removeAntigravitySessionFiles(this.profileDir, this.acpSessionId, {
						expectedCwd: this.turnCwd ?? undefined,
					});
				}
				this.clearUnassignedSessionNew();
				return;
			}
			registerActiveAntigravitySessionId(input.profileDir, this.acpSessionId);
			this.registeredActiveSessionId = this.acpSessionId;
			this.clearUnassignedSessionNew();
			if (this.stopping) return;

			let configOptions = Array.isArray(sessionResult.configOptions)
				? sessionResult.configOptions
				: latestConfigOptions &&
					  (latestConfigOptionsSessionId === undefined || latestConfigOptionsSessionId === sessionResult.sessionId)
					? latestConfigOptions
					: [];

			this.lastMethod = "session/set_config_option";
			const modelOpt = findModelConfigOption(configOptions);
			const currentModelId =
				modelOpt?.currentValue ?? normalizeModelId(sessionResult.models?.currentModelId);
			if (modelOpt) {
				const genBeforeModelSet = configUpdateGeneration;
				const modelSetRes = await client.setConfigOption(sessionResult.sessionId, modelOpt.configId, input.model.id);
				const updatedOptions = Array.isArray(modelSetRes.configOptions)
					? modelSetRes.configOptions
					: configUpdateGeneration > genBeforeModelSet && latestConfigOptions
						? latestConfigOptions
						: null;
				if (updatedOptions) {
					configOptions = updatedOptions;
				}
				const reported = updatedOptions
					? readModelConfigCurrentValue(updatedOptions)
					: { found: false, currentValue: null };
				const reportedModelsCurrentId = normalizeModelId(
					(modelSetRes as { models?: { currentModelId?: unknown } }).models?.currentModelId,
				);
				if (reported.found) {
					if (reported.currentValue !== input.model.id) {
						throw new Error(
							`Antigravity could not switch to requested model "${input.model.id}" (active model is "${reported.currentValue ?? "unknown"}").`,
						);
					}
				} else if (reportedModelsCurrentId !== null) {
					if (reportedModelsCurrentId !== input.model.id) {
						throw new Error(
							`Antigravity could not switch to requested model "${input.model.id}" (active model is "${reportedModelsCurrentId}").`,
						);
					}
				} else if (modelOpt.currentValue !== input.model.id) {
					throw new Error(
						`Antigravity did not confirm requested model "${input.model.id}"${modelOpt.currentValue ? ` (active model was "${modelOpt.currentValue}")` : ""}.`,
					);
				}
			} else if (currentModelId !== input.model.id) {
				const genBeforeModelSet = configUpdateGeneration;
				let modelSetRes: AcpSetConfigOptionResult;
				try {
					modelSetRes = await client.setConfigOption(sessionResult.sessionId, "model", input.model.id);
				} catch (err) {
					if (
						isAntigravitySignInRequiredError(err) ||
						/SUBSCRIPTION_REQUIRED/i.test(err instanceof Error ? err.message : String(err))
					) {
						throw err;
					}
					const detail = err instanceof Error ? err.message : String(err);
					throw new Error(
						`Antigravity could not select requested model "${input.model.id}"${currentModelId ? ` (session default is "${currentModelId}")` : ""}: ${detail}`,
					);
				}
				const updatedOptions = Array.isArray(modelSetRes.configOptions)
					? modelSetRes.configOptions
					: configUpdateGeneration > genBeforeModelSet && latestConfigOptions
						? latestConfigOptions
						: null;
				if (updatedOptions) {
					configOptions = updatedOptions;
				}
				const reportedFromConfig = updatedOptions ? readModelConfigCurrentValue(updatedOptions) : null;
				const reportedModelId = reportedFromConfig?.found
					? reportedFromConfig.currentValue
					: normalizeModelId((modelSetRes as { models?: { currentModelId?: unknown } }).models?.currentModelId);
				if (reportedModelId !== input.model.id) {
					throw new Error(
						`Antigravity did not confirm requested model "${input.model.id}"${currentModelId ? ` (session default is "${currentModelId}")` : ""}.`,
					);
				}
			}
			if (this.stopping) return;

			const thoughtValue = resolveThoughtLevelValue(input.model, input.options?.reasoning);
			if (thoughtValue !== null) {
				const thoughtOpt = findThoughtLevelConfigOption(configOptions);
				if (thoughtOpt) {
					this.lastMethod = "session/set_config_option";
					await client.setConfigOption(sessionResult.sessionId, thoughtOpt.configId, thoughtValue);
				}
			}
			if (this.stopping) return;

			this.lastMethod = "session/prompt";
			let response = await client.prompt(sessionResult.sessionId, promptBlocks);
			if (this.stopping) return;

			if (!this.turn.finished && isEmptyThinkingOnlyStop(mapStopReason(response.stopReason), this.turn.getMessage())) {
				this.turn.prepareForRetry();
				this.lastMethod = "session/prompt";
				response = await client.prompt(sessionResult.sessionId, [
					{ type: "text", text: EMPTY_RESPONSE_RETRY_PROMPT },
				]);
				if (this.stopping) return;
			}

			if (!this.turn.finished) {
				if (isEmptyThinkingOnlyStop(mapStopReason(response.stopReason), this.turn.getMessage())) {
					this.turn.applyPromptUsage(response);
					try {
						await this.cleanup();
					} finally {
						this.turn.fail(EMPTY_RESPONSE_ERROR_MESSAGE, "error");
					}
				} else {
					try {
						await this.cleanup();
					} finally {
						this.turn.finishPrompt(response);
					}
				}
			} else if (this.admitted.length > 0) {
				// Antigravity ended the prompt while LearnHarness was parked waiting on admitted tool results.
				// Tear down instead of caching completedResponse so the next turn cold-starts cleanly with replay.
				await this.kill();
			} else {
				// Prompt completed right while handing off a tool batch or parked; keep response for continuation.
				this.completedResponse = response;
			}
		} catch (error) {
			if (this.stopping) return;
			const formatted = classifyAntigravityRpcError(error, {
				method: this.lastMethod,
				phase: "turn",
				stderrTail: client.stderrTail(),
				platform: this.platform,
			});
			this.fail(formatted);
		}
	}

	canContinue(
		owner: symbol,
		sessionId: string | undefined,
		configuration: unknown,
		messages: Message[],
		results: ToolResultMessage[],
	): boolean {
		const conversation = conversationForReuse(messages);
		return (
			!this.stopping &&
			!this.closed &&
			owner === this.owner &&
			!!sessionId &&
			sessionId === this.sessionId &&
			isDeepStrictEqual(configuration, this.configuration) &&
			isDeepStrictEqual(conversation.slice(0, this.conversation.length), this.conversation) &&
			conversation.length === this.conversation.length + this.admitted.length &&
			results.length === this.admitted.length &&
			new Set(results.map((result) => result.toolCallId)).size === results.length &&
			this.admitted.every((call) =>
				results.some((result) => result.toolCallId === call.id && result.toolName === call.name),
			)
		);
	}

	consumeFailure(owner: symbol, turn: AcpTurn): boolean {
		if (owner !== this.owner || !this.pendingError) return false;
		const message = this.pendingError;
		this.pendingError = undefined;
		unparkAntigravityProcess(this);
		turn.fail(message, "error");
		void this.cleanup();
		return true;
	}

	continueTurn(
		turn: AcpTurn,
		messages: Message[],
		results: ToolResultMessage[],
		signal: AbortSignal | undefined,
	): void {
		unparkAntigravityProcess(this);
		const admitted = this.admitted;
		this.admitted = [];
		this.toolCallIds = [];
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.turn.setContextWindow(this.contextWindow);
		this.setSignal(signal);
		if (this.stopping) return;

		for (const call of admitted) {
			const result = results.find((candidate) => candidate.toolCallId === call.id)!;
			this.bridge?.resolveToolCall(call, result);
		}

		if (this.completedResponse && (this.bridge?.getPendingToolCalls().length ?? 0) === 0) {
			const response = this.completedResponse;
			this.completedResponse = undefined;
			void this.cleanup().finally(() => {
				this.turn.finishPrompt(response);
			});
			return;
		}

		this.flushAdmissions();
	}

	private handleCancelledToolCall(call: AntigravityPendingToolCall): void {
		if (this.stopping || this.closed) return;
		if (this.admitted.some((admittedCall) => admittedCall.id === call.id)) {
			// The MCP HTTP call was cancelled or timed out on Antigravity's side while parked;
			// unpark and terminate so the next turn replays the tool result into a fresh ACP session.
			void this.kill();
		}
	}

	flushAdmissions(): void {
		if (this.stopping || this.closed || this.turn.finished || !this.bridge) return;
		const pending = this.bridge.getPendingToolCalls();
		if (pending.length === 0) return;

		this.admitted = pending;
		this.toolCallIds = pending.map((call) => call.id);
		const toolCalls: ToolCall[] = pending.map((call) => ({
			type: "toolCall",
			id: call.id,
			name: call.name,
			arguments: call.arguments,
		}));
		this.turn.admit(toolCalls);
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));
		if (this.sessionId) {
			parkAntigravityProcess(this);
		} else {
			// No trusted sessionId scope: return the tool batch, then cold-start with replay.
			void this.kill();
		}
	}

	fail(message: string): void {
		if (this.stopping) return;
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) {
			this.pendingError = message;
			void this.cleanupResources(false, false);
			parkAntigravityProcess(this);
			return;
		}
		this.turn.fail(message, "error");
		void this.cleanup();
	}

	kill(): Promise<void> {
		if (this.stopping && this.cleanupPromise) return this.cleanupPromise;
		this.stopping = true;
		unparkAntigravityProcess(this);
		this.signal?.removeEventListener("abort", this.onAbort);
		if (this.client && this.acpSessionId && !this.client.isClosed()) {
			try {
				this.client.cancel(this.acpSessionId);
			} catch {
				// ignore cancel write error
			}
		}
		return this.cleanup(true);
	}

	private clearUnassignedSessionNew(): void {
		const release = this.releaseUnassignedSessionNew;
		this.releaseUnassignedSessionNew = null;
		release?.();
	}

	private clearRegisteredActiveSessionId(): void {
		if (this.profileDir && this.registeredActiveSessionId) {
			const sessionId = this.registeredActiveSessionId;
			this.registeredActiveSessionId = null;
			unregisterActiveAntigravitySessionId(this.profileDir, sessionId);
		}
	}

	private cleanupSessionArtifacts(): void {
		if (!this.profileDir) {
			this.clearUnassignedSessionNew();
			this.clearRegisteredActiveSessionId();
			return;
		}
		try {
			if (this.acpSessionId) {
				removeAntigravitySessionFiles(this.profileDir, this.acpSessionId, {
					expectedCwd: this.turnCwd ?? undefined,
				});
				return;
			}
			sweepOrDeferUnassignedAntigravitySessionFiles(this.profileDir, {
				expectedCwd: this.turnCwd ?? undefined,
				preExistingSessionIds: this.preSessionNewIds ?? undefined,
				allowSnapshotDiff: this.sessionNewStarted,
				excludeProcess: this,
				excludeUnassignedRelease: this.releaseUnassignedSessionNew ?? undefined,
			});
		} finally {
			this.clearUnassignedSessionNew();
			this.clearRegisteredActiveSessionId();
		}
	}

	private finalizePostExitCleanup(unregister: boolean): void {
		if (this.closed) {
			if (unregister) {
				unregisterActiveAntigravityProcess(this);
			}
			return;
		}
		this.closed = true;
		this.client = null;
		this.cleanupPromise = null;
		this.resourceCleanupPromise = null;
		this.signal?.removeEventListener("abort", this.onAbort);
		if (this.bridge) {
			const bridge = this.bridge;
			this.bridge = null;
			try {
				bridge.closeSync();
			} catch {
				// ignore
			}
		}
		try {
			this.cleanupSessionArtifacts();
		} catch {
			// ignore
		}
		if (this.runDir) {
			const dir = this.runDir;
			this.runDir = null;
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				// ignore
			}
		}
		if (unregister) {
			unregisterActiveAntigravityProcess(this);
		}
	}

	forceCleanupSync(): void {
		if (this.closed) return;
		this.closed = true;
		this.stopping = true;
		this.cleanupStarted = true;
		this.cleanupPromise = null;
		this.resourceCleanupPromise = null;
		unregisterActiveAntigravityProcess(this);
		this.signal?.removeEventListener("abort", this.onAbort);
		if (this.bridge) {
			const bridge = this.bridge;
			this.bridge = null;
			try {
				bridge.closeSync();
			} catch {
				// ignore
			}
		}
		if (this.client) {
			const client = this.client;
			this.client = null;
			const child = client.child;
			try {
				child.stdin?.end();
			} catch {
				// ignore
			}
			if (!client.isChildExited()) {
				try {
					child.kill("SIGKILL");
				} catch {
					// ignore
				}
			}
		}
		try {
			this.cleanupSessionArtifacts();
		} catch {
			// ignore
		}
		if (this.runDir) {
			const dir = this.runDir;
			this.runDir = null;
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				// ignore
			}
		}
	}

	private readonly onAbort = () => {
		this.turn.fail(ABORT_MESSAGE, "aborted");
		void this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.onAbort);
		this.signal = signal;
		signal?.addEventListener("abort", this.onAbort, { once: true });
		if (signal?.aborted) this.onAbort();
	}

	private cleanup(forceGrace = false): Promise<void> {
		if (this.closed) {
			unparkAntigravityProcess(this);
			unregisterActiveAntigravityProcess(this);
			return Promise.resolve();
		}
		if (this.cleanupPromise) return this.cleanupPromise;
		this.stopping = true;
		this.cleanupShouldUnregister = true;
		unparkAntigravityProcess(this);
		this.cleanupPromise = this.cleanupResources(forceGrace, true);
		return this.cleanupPromise;
	}

	private cleanupResources(forceGrace: boolean, unregister = true): Promise<void> {
		if (unregister) {
			this.cleanupShouldUnregister = true;
		}
		if (this.closed) {
			if (unregister) unregisterActiveAntigravityProcess(this);
			return Promise.resolve();
		}
		if (this.resourceCleanupPromise) {
			return unregister
				? this.resourceCleanupPromise.finally(() => {
						if (this.closed) {
							unregisterActiveAntigravityProcess(this);
						}
					})
				: this.resourceCleanupPromise;
		}
		this.cleanupStarted = true;
		this.stopping = true;
		this.signal?.removeEventListener("abort", this.onAbort);

		this.resourceCleanupPromise = (async () => {
			try {
				if (!forceGrace && this.client && this.acpSessionId && !this.client.isClosed()) {
					await this.client.sessionClose(this.acpSessionId).catch(() => {});
				}

				const tasks: Promise<unknown>[] = [];
				if (this.bridge) {
					tasks.push(this.bridge.close().catch(() => {}));
				}
				if (this.client) {
					tasks.push(
						this.client
							.close({
								eofGraceMs: forceGrace ? this.cancelGraceMs : 400,
							})
							.catch(() => {}),
					);
				}
				await Promise.allSettled(tasks);
			} finally {
				this.bridge = null;
				const childAlive = this.client !== null && !this.client.isChildExited();
				if (childAlive) {
					// Child survived post-SIGKILL timeout: keep client retained, remain open & registered
					// so late onClose or a subsequent cleanup()/kill()/shutdownAntigravityProcessesSync()
					// can complete teardown and sweep artifacts once terminated.
					this.resourceCleanupPromise = null;
					this.cleanupPromise = null;
				} else {
					this.finalizePostExitCleanup(this.cleanupShouldUnregister || unregister);
				}
			}
		})();
		return this.resourceCleanupPromise;
	}
}

export interface AntigravityStreamDeps {
	isEnabled?: () => boolean;
	binaryPath?: () => string | undefined;
	resolveRuntime?: (binaryPath?: string) => ResolvedAntigravityRuntime | null;
	isSignedIn?: () => boolean;
	ensureProfile?: () => string;
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	spawnProcess?: typeof spawn;
	cancelGraceMs?: number;
}

export function createAntigravityStream(
	deps: AntigravityStreamDeps = {},
): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("antigravity stream owner");
	const platform = deps.platform ?? process.platform;
	const cancelGraceMs = deps.cancelGraceMs ?? ANTIGRAVITY_CANCEL_GRACE_MS;

	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new AcpTurn(stream, model, platform);

		const findMatchingParked = () => {
			const assistantIndex = context.messages.findLastIndex((m) => m.role === "assistant");
			const assistant = context.messages[assistantIndex];
			if (assistant?.role !== "assistant") return null;
			const ids = assistant.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
			const existing = findParkedAntigravityProcess(ids, owner, options?.sessionId);
			return existing instanceof AcpSessionProcess ? { existing, assistantIndex } : null;
		};

		if (options?.signal?.aborted) {
			const match = findMatchingParked();
			if (match) void match.existing.kill();
			turn.fail(ABORT_MESSAGE, "aborted");
			return stream;
		}

		if (deps.isEnabled && !deps.isEnabled()) {
			const match = findMatchingParked();
			if (match) void match.existing.kill();
			turn.fail("Antigravity is disabled. Enable it in Settings → Providers.", "error");
			return stream;
		}

		const baseEnv = deps.env ?? process.env;
		const signedIn = deps.isSignedIn ? deps.isSignedIn() : isAntigravityProfileSignedIn({ env: baseEnv });
		if (!signedIn) {
			const match = findMatchingParked();
			if (match) void match.existing.kill();
			turn.fail("Antigravity is not signed in. Sign in with Google in Settings → Providers.", "error");
			return stream;
		}

		const binPath = deps.binaryPath?.();
		const runtime = deps.resolveRuntime
			? deps.resolveRuntime(binPath)
			: resolveAntigravityRuntimeSync({ binaryPath: binPath, env: baseEnv, platform });
		if (!runtime) {
			const match = findMatchingParked();
			if (match) void match.existing.kill();
			turn.fail("Antigravity runtime could not be found. Install or configure it in Settings → Providers.", "error");
			return stream;
		}

		const profileDir = deps.ensureProfile
			? deps.ensureProfile()
			: ensureAntigravityProfile({ env: baseEnv, platform });

		const configuration = configurationForReuse(model, context, options?.reasoning, runtime, profileDir);

		// Check if a parked ACP process is waiting on LearnHarness tool execution.
		const match = findMatchingParked();
		if (match) {
			if (match.existing.consumeFailure(owner, turn)) return stream;
			const trailing = context.messages.slice(match.assistantIndex + 1);
			const results = trailing.filter((m): m is ToolResultMessage => m.role === "toolResult");
			if (
				trailing.length === results.length &&
				match.existing.canContinue(owner, options?.sessionId, configuration, context.messages, results)
			) {
				match.existing.continueTurn(turn, context.messages, results, options?.signal);
				return stream;
			}
			void match.existing.kill();
		}

		const proc = new AcpSessionProcess(
			turn,
			owner,
			options?.sessionId,
			configuration,
			structuredClone(conversationForReuse(context.messages)),
			platform,
			cancelGraceMs,
		);

		void proc
			.start({
				runtime,
				model,
				context,
				options,
				profileDir,
				baseEnv,
				spawnProcess: deps.spawnProcess,
			})
			.catch((error: unknown) => {
				const msg = error instanceof Error ? error.message : String(error);
				turn.fail(formatAntigravityError(msg, "", platform), options?.signal?.aborted ? "aborted" : "error");
			});

		return stream;
	};
}

export const streamAntigravity = createAntigravityStream();
