import { randomUUID } from "node:crypto";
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
import { COMPACTED_HISTORY_HEADER } from "../../core/contracts/chat.ts";
import {
	ANTIGRAVITY_IPV6_ERROR_RE,
	AcpRpcError,
	formatAntigravityError,
	spawnAcpClient,
	type AcpClient,
	type AcpConfigOption,
	type AcpPermissionRequestParams,
	type AcpPromptBlock,
	type AcpPromptResponse,
	type AcpSessionNewResult,
	type AcpSessionUpdate,
} from "./acp-client.ts";
import {
	ANTIGRAVITY_CANCEL_GRACE_MS,
	ANTIGRAVITY_DISABLED_TOOLS,
	ANTIGRAVITY_PROMPT_IDLE_TIMEOUT_MS,
	ANTIGRAVITY_SYSTEM_PROMPT_FRAMING,
} from "./constants.ts";
import { buildContextEntries, createAntigravityContextTools, planAntigravityPromptContext, type AntigravityPromptContextPlan } from "./context-overflow.ts";
import { antigravityReplaySummaryAvailable, summarizeAntigravityReplay } from "./replay-summary.ts";
import { antigravityQuotaExhaustedMessage, readAntigravityUsage } from "./account.ts";
import { resolveAntigravityRuntimeSync, type ResolvedAntigravityRuntime } from "./installation.ts";
import {
	antigravityParkedToolMaxWaitMs,
	findParkedAntigravityProcess,
	parkAntigravityProcess,
	registerActiveAntigravityProcess,
	releaseParkedAntigravitySession,
	shutdownAntigravityProcesses,
	unparkAntigravityProcess,
	unregisterActiveAntigravityProcess,
	yieldParkedAntigravityProfile,
	type LiveAntigravityProcess,
} from "./live-processes.ts";
import {
	assertAntigravityModelAcknowledged,
	findModelConfigOption,
	findThoughtLevelConfigOption,
} from "./models-discovery.ts";
import {
	buildAntigravityEnvironment,
	ensureAntigravityProfile,
	isAntigravityProfileSignedIn,
} from "./profile.ts";
import { conversationForReuse } from "../reuse-context.ts";
import { configurationForReuse } from "./reuse-context.ts";
import {
	ANTIGRAVITY_MCP_SERVER_NAME,
	createAntigravityToolBridge,
	type AntigravityInlineMcpTool,
	type AntigravityPendingToolCall,
	type AntigravityToolBridge,
} from "./tool-bridge.ts";

import { offerWorkerContinuation } from "../worker-request-admission.ts";
import { toAntigravityPromptBlocks } from "./transcript.ts";
import { prepareAntigravityMcpProfile } from "./mcp-profile.ts";
import { antigravityNativeProfileIdentity, waitForAntigravityProfileLease, type AntigravityProcessLease } from "./process-gate.ts";
import { ANTIGRAVITY_MAX_PROMPT_BYTES, antigravityPromptBytes, assertAntigravityPromptFits } from "./prompt-budget.ts";
import { ANTIGRAVITY_CONTEXT_TRANSFER_INSTRUCTIONS, planAntigravityPromptTransfer } from "./prompt-transfer.ts";
import {
	antigravityStateHash,
	consumeAntigravityCheckpoint,
	createAntigravitySessionRunDir,
	isAntigravityRunDirReferenced,
	legacyAntigravityStateHash,
	pruneAntigravityCheckpoint,
	readAntigravityCheckpoints,
	recordAntigravityCheckpoint,
	writeAntigravityCheckpoint,
	type AntigravityCheckpoint,
} from "./session-cache.ts";

export { shutdownAntigravityProcesses, toAntigravityPromptBlocks };

export function formatAntigravitySystemPromptAppend(
	systemPrompt: string,
	includeContextTransfer = false,
): string {
	const parts = [ANTIGRAVITY_SYSTEM_PROMPT_FRAMING];
	if (systemPrompt.trim()) parts.push(systemPrompt);
	if (includeContextTransfer) parts.push(ANTIGRAVITY_CONTEXT_TRANSFER_INSTRUCTIONS);
	return parts.join("\n\n");
}

const ABORT_MESSAGE = "Request was aborted";
const REPLAY_SUMMARY_LABEL =
	"[Summary of the earlier conversation offloaded to the context store. The store holds the exact entries.]";
const EMPTY_RESPONSE_RETRY_PROMPT =
	"Your previous response contained internal thinking only and produced no message or tool call for the learner. Complete the turn now with a learner-facing response or an appropriate tool call.";
const EMPTY_RESPONSE_ERROR_MESSAGE =
	"The model ended the turn without producing a response or tool call (thinking only). Retry or switch models.";

function isEmptyThinkingOnlyStop(reason: StopReason, message: Pick<AssistantMessage, "content">): boolean {
	return (reason === "stop" || reason === "length") && !message.content.some(
		(block) => (block.type === "text" && block.text.trim().length > 0) || block.type === "toolCall",
	);
}
const activeEphemeralGeminiDirs = new Set<string>();

function allocateEphemeralGeminiDir(runDir: string): string {
	const preferred = path.join(runDir, "gemini");
	if (!activeEphemeralGeminiDirs.has(preferred) && !fs.existsSync(preferred)) {
		activeEphemeralGeminiDirs.add(preferred);
		return preferred;
	}
	const unique = path.join(runDir, `gemini-${randomUUID()}`);
	activeEphemeralGeminiDirs.add(unique);
	return unique;
}

function releaseEphemeralGeminiDir(dir: string | null, forceSync = false): void {
	if (!dir) return;
	try {
		fs.rmSync(dir, { recursive: true, force: true, ...(forceSync ? {} : { maxRetries: 8, retryDelay: 100 }) });
	} catch (error) {
		if (!forceSync) console.warn("Could not remove Antigravity process profile:", error);
	} finally {
		activeEphemeralGeminiDirs.delete(dir);
	}
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const QUOTA_ERROR_RE = /\b(?:RESOURCE[_ ]EXHAUSTED|quota.{0,30}(?:exhausted|exceeded|used up)|(?:exhausted|exceeded).{0,20}quota)\b/i;

function isAntigravityQuotaError(message: string, detail: unknown): boolean {
	if (ANTIGRAVITY_IPV6_ERROR_RE.test(message)) return false;
	if (QUOTA_ERROR_RE.test(message)) return true;
	// ACP can put the upstream status in RPC data rather than in the display message.
	const records = [detail, isPlainRecord(detail) ? detail.error : undefined];
	return records.some((record) => isPlainRecord(record) && [record.status, record.reason, record.message].some(
		(value) => typeof value === "string" && QUOTA_ERROR_RE.test(value),
	));
}

function wrappedMcpTarget(input: unknown): { server: string; tool: string } | null {
	let value = input;
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return null;
		}
	}
	return isPlainRecord(value) && typeof value.ServerName === "string" && typeof value.ToolName === "string"
		? { server: value.ServerName, tool: value.ToolName }
		: null;
}

/** Authorizes `session/request_permission` strictly for declared tools on
 *  LearnHarness's own loopback MCP server (`learnharness`), denying native
 *  Antigravity tools, undeclared tool names, and external MCP servers. */
export function isDeclaredLearnHarnessMcpPermission(
	params: AcpPermissionRequestParams,
	declaredToolNames: ReadonlySet<string>,
	expectedSessionId?: string | null,
): boolean {
	const toolCall = params.toolCall;
	if (!toolCall || !expectedSessionId || params.sessionId !== expectedSessionId) return false;

	// agy 1.5.26 wraps MCP calls. All supplied targets must agree.
	let wrappedTool: string | undefined;
	if (toolCall.name === "call_mcp_tool") {
		const targets = [toolCall.rawInput, toolCall.args]
			.filter((target) => target !== undefined)
			.map(wrappedMcpTarget);
		const target = targets[0];
		if (!target || target.server !== ANTIGRAVITY_MCP_SERVER_NAME || !declaredToolNames.has(target.tool) ||
			targets.some((other) => other?.server !== target.server || other?.tool !== target.tool)) return false;
		wrappedTool = target.tool;
	}
	// Older agy sends the qualified name without the ACP server's MCP metadata.
	if (toolCall._meta === undefined) {
		return wrappedTool !== undefined || [...declaredToolNames].some(
			(name) => toolCall.name === `mcp_${ANTIGRAVITY_MCP_SERVER_NAME}_${name}`,
		);
	}
	const meta = isPlainRecord(toolCall._meta) ? toolCall._meta : null;
	if (!meta || meta.is_mcp_tool_call !== true) return false;
	const mcp = isPlainRecord(meta.mcp) ? meta.mcp : null;
	if (!mcp || mcp.server !== ANTIGRAVITY_MCP_SERVER_NAME) return false;
	return typeof mcp.tool === "string" && declaredToolNames.has(mcp.tool) &&
		(wrappedTool === undefined || mcp.tool === wrappedTool);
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

function resolveThoughtLevelValue(model: Model<Api>, reasoning: ThinkingLevel | undefined): string | null {
	const map = model.thinkingLevelMap as Partial<Record<AgentThinkingLevel, string | null>> | undefined;
	if (!map) return null;
	const target: AgentThinkingLevel = reasoning ?? "off";
	const mapped = map[target];
	return typeof mapped === "string" && mapped.trim() ? mapped.trim() : null;
}

type AcpQuotaEvidence = { detail?: unknown };

class AcpTurn {
	private readonly output: AssistantMessage & Pick<LhMessage, "cliContextWindow">;
	private activeBlock: { kind: "thinking" | "text"; contentIndex: number } | null = null;
	started = false;
	finished = false;
	lastError: string | null = null;
	/** Set while the learner's prompt runs; read only for a quota-classified failure. */
	explainError: (() => Promise<string | null>) | null = null;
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
				this.fail(formatted, "error", { detail: update.error });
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

	applyPromptUsage(response: AcpPromptResponse, continuedPrompt: boolean): void {
		// After a held MCP result, session/prompt sums the calls on both
		// sides of the tool wait. A fresh usage_update still measures this step.
		if (continuedPrompt || !response.usage) return;
		const u = response.usage;
		// agy_acp_server reports uncached prompt_token_count in inputTokens (already disjoint from cachedReadTokens).
		const input = typeof u.inputTokens === "number" && Number.isFinite(u.inputTokens) ? u.inputTokens : 0;
		const output = typeof u.outputTokens === "number" && Number.isFinite(u.outputTokens) ? u.outputTokens : 0;
		const cacheRead =
			typeof u.cachedReadTokens === "number" && Number.isFinite(u.cachedReadTokens) ? u.cachedReadTokens : 0;
		const cacheWrite =
			typeof u.cachedWriteTokens === "number" && Number.isFinite(u.cachedWriteTokens) ? u.cachedWriteTokens : 0;
		const thought = typeof u.thoughtTokens === "number" && Number.isFinite(u.thoughtTokens) ? u.thoughtTokens : 0;
		const bucketSum = input + output + cacheRead + cacheWrite;
		// PromptResponse.usage is cumulative across all model calls since session/prompt started, whereas
		// usage_update.used reports the single latest call's context usage. If bucketSum exceeds lastUsageUpdateUsed,
		// PromptResponse spans multiple calls; keep the single-call usage_update measurement for Context (last call).
		if (this.lastUsageUpdateUsed === 0 || (bucketSum > 0 && bucketSum <= this.lastUsageUpdateUsed)) {
			const total =
				typeof u.totalTokens === "number" && Number.isFinite(u.totalTokens)
					? u.totalTokens
					: bucketSum + thought;
			this.output.usage = {
				input,
				output,
				cacheRead,
				cacheWrite,
				totalTokens: total,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
		}
	}

	finishPrompt(response: AcpPromptResponse, continuedPrompt: boolean): void {
		if (this.finished) return;
		this.start();
		this.closeActiveBlock();
		this.applyPromptUsage(response, continuedPrompt);

		const mapped = mapStopReason(response.stopReason);
		if (mapped === "aborted") {
			this.fail(ABORT_MESSAGE, "aborted");
			return;
		}
		if (mapped === "error") {
			this.fail(this.lastError ?? "Antigravity refused to complete the request.", "error", {});
			return;
		}

		this.output.stopReason = mapped;
		this.finished = true;
		this.stream.push({ type: "done", reason: mapped, message: this.output });
		this.stream.end();
	}

	fail(message: string, reason: "aborted" | "error", quotaEvidence?: AcpQuotaEvidence): void {
		if (this.finished) return;
		this.closeActiveBlock();
		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		const explain = reason === "error" && quotaEvidence && isAntigravityQuotaError(message, quotaEvidence.detail)
			? this.explainError : null;
		this.explainError = null;
		if (!explain) {
			this.stream.push({ type: "error", reason, error: this.output });
			this.stream.end();
			return;
		}
		// The turn is finished now; only the error event waits for the explanation.
		void Promise.resolve().then(explain).catch(() => null).then((explained) => {
			if (explained) this.output.errorMessage = `${message}\n\n${explained}`;
			this.stream.push({ type: "error", reason, error: this.output });
			this.stream.end();
		});
	}
}

class AcpSessionProcess implements LiveAntigravityProcess {
	toolCallIds: string[] = [];
	nativeProfileKey?: string;
	private readonly lifecycle = new AbortController();
	private profileLease: AntigravityProcessLease | null = null;
	private client: AcpClient | null = null;
	private acpSessionId: string | null = null;
	private bridge: AntigravityToolBridge | null = null;
	private runDir: string | null = null;
	private checkpointRunDir: string | null = null;
	private admitted: AntigravityPendingToolCall[] = [];
	private stopping = false;
	private closed = false;
	private cleanupPromise: Promise<void> | null = null;
	private signal: AbortSignal | undefined;
	private continuedPrompt = false;
	private cliRuntime = false;
	private contextWindow: number | undefined;
	private profileDir: string | undefined;
	private persistSession = false;
	private preserveRunDir = false;
	private sharedRunDir = false;
	private canFork = false;
	private hasContextStore = false;
	private ephemeralProfileDir: string | null = null;
	private promptIdleTimer: ReturnType<typeof setTimeout> | undefined;
	private preloadText: string | null = null;
	private promptErrorExplanation: AcpTurn["explainError"] = null;

	constructor(
		private turn: AcpTurn,
		readonly owner: symbol,
		readonly sessionId: string | undefined,
		private readonly configuration: ReturnType<typeof configurationForReuse>,
		private conversation: unknown[],
		private readonly platform: NodeJS.Platform,
		private readonly cancelGraceMs: number,
		private readonly promptIdleTimeoutMs: number,
		private readonly sideChat = false,
	) {}

	async start(input: {
		runtime: ResolvedAntigravityRuntime;
		model: Model<Api>;
		context: TranscriptContext;
		options: SimpleStreamOptions | undefined;
		profileDir: string;
		disableTelemetry: boolean;
		ackContextPreloading: boolean;
		autoRetryEmptyResponses: boolean;
		baseEnv: Record<string, string | undefined>;
		spawnProcess?: typeof spawn;
		checkpoints: AntigravityCheckpoint[];
		readUsage?: typeof readAntigravityUsage;
		persistSession: boolean;
		priorKill?: Promise<void>;
	}): Promise<void> {
		const tools = getCurrentTools(input.context.messages);
		const regularToolNames = new Set(tools.map((tool) => tool.name));
		const allMessages = input.context.messages;
		const nonSystemMessages = allMessages.filter((message) => message.role !== "system");
		const fullPromptBlocks = toAntigravityPromptBlocks(allMessages);
		const originalSystemPrompt = getCurrentSystemPrompt(allMessages);
		const systemPrompt = formatAntigravitySystemPromptAppend(
			originalSystemPrompt,
			input.ackContextPreloading && antigravityPromptBytes(fullPromptBlocks) > ANTIGRAVITY_MAX_PROMPT_BYTES,
		);
		this.profileDir = input.profileDir;
		this.persistSession = input.persistSession;
		this.cliRuntime = input.runtime.kind === "cli";
		if (this.cliRuntime) this.nativeProfileKey = antigravityNativeProfileIdentity(input.profileDir, this.platform);
		const candidates = input.checkpoints;
		const existingCheckpoints =
			input.persistSession && this.sessionId ? readAntigravityCheckpoints(input.profileDir, this.sessionId) : [];

		registerActiveAntigravityProcess(this);
		this.setSignal(input.options?.signal);
		// Wait for any mismatched parked worker to close and release any stale
		// parked process for this session before touching the profile store.
		await Promise.allSettled([
			input.priorKill ?? Promise.resolve(),
			releaseParkedAntigravitySession(this.sessionId),
		]);
		if (this.stopping) {
			await this.cleanup(true);
			return;
		}

		let runDir = candidates[0]?.runDir ?? existingCheckpoints.at(-1)?.runDir;
		if (!runDir && this.persistSession) {
			try { runDir = createAntigravitySessionRunDir(input.profileDir, this.sessionId!); }
			catch { this.persistSession = false; }
		}
		runDir ??= fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-turn-"));
		this.sharedRunDir =
			this.persistSession && !!this.sessionId && isAntigravityRunDirReferenced(input.profileDir, this.sessionId, runDir);
		this.contextWindow = candidates[0]?.contextWindow;
		this.turn.setContextWindow(this.contextWindow);
		const cwd = path.join(runDir, "cwd");
		const tempDir = path.join(runDir, "tmp");
		fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
		fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
		this.runDir = runDir;
		this.checkpointRunDir = runDir;

		// Main-chat cold replays summarize what they offload (compaction model).
		const replaySummary = !this.sideChat && conversationSession(input.options) && !input.ackContextPreloading &&
			antigravityReplaySummaryAvailable();
		// A compacted transcript opens with its summary: cold replays keep it inline.
		const firstMessage = nonSystemMessages[0];
		const firstText = firstMessage?.role !== "user" ? undefined
			: typeof firstMessage.content === "string" ? firstMessage.content
			: firstMessage.content[0]?.type === "text" ? firstMessage.content[0].text : undefined;
		const compactedHead = firstText?.startsWith(COMPACTED_HISTORY_HEADER) === true;
		const planForMessages = (
			deltaMessages: Message[],
			mountStoreForResume: boolean,
			coldReplay = false,
			bridge?: string,
		): AntigravityPromptContextPlan => {
			if (input.ackContextPreloading) {
				const inlineTools = mountStoreForResume ? createAntigravityContextTools(buildContextEntries(allMessages)) : [];
				return {
					prompt: toAntigravityPromptBlocks(deltaMessages),
					overflowed: false,
					hasContextStore: mountStoreForResume,
					inlineTools,
				};
			}
			return planAntigravityPromptContext(allMessages, deltaMessages, {
				mountStoreForResume,
				pinFirstMessage: coldReplay && compactedHead,
				...(bridge === undefined ? {} : { bridge }),
			});
		};

		const offloadedHistory = (plan: AntigravityPromptContextPlan) => replaySummary && plan.overflowed
			? nonSystemMessages.slice(plan.pinnedFirstMessage ? 1 : 0, plan.firstKeptMessageIndex ?? 0)
			: [];
		const withReplaySummary = async (plan: AntigravityPromptContextPlan, offloaded: Message[]) => {
			if (offloaded.length === 0) return plan;
			const summary = await summarizeAntigravityReplay(input.options!.sessionId!, offloaded);
			if (!summary) return plan;
			const bridge = `${REPLAY_SUMMARY_LABEL}\n${summary}`;
			const withBridge = planForMessages(allMessages, false, true, bridge);
			// An oversized summary must not displace a fitting compaction head or newest turn.
			return withBridge.prompt.some((block) => block.type === "text" && block.text.includes(bridge)) ? withBridge : plan;
		};

		const initialDelta =
			candidates.length > 0 ? nonSystemMessages.slice(candidates[0]!.prefixLength) : allMessages;
		const initialMountStore = candidates.length > 0 && candidates[0]!.hasContextStore === true;
		const initialColdReplay = candidates.length === 0;
		let activePlan = planForMessages(initialDelta, initialMountStore, initialColdReplay);
		if (initialColdReplay) {
			// The configured summarizer may itself use Antigravity. Run it before opening a native worker.
			activePlan = await withReplaySummary(activePlan, offloadedHistory(activePlan));
			if (this.stopping || this.closed) return;
		}

		let latestConfigOptions: AcpConfigOption[] | undefined;
		let configUpdateGeneration = 0;
		let activeMcpProfileDir = input.profileDir;
		let mountedInlineToolNames = new Set<string>();
		let invalidateActiveWorker: (() => void) | null = null;

		const openWorker = async (inlineTools: readonly AntigravityInlineMcpTool[]): Promise<AcpClient | null> => {
			if (this.stopping || this.closed) return null;
			if (this.nativeProfileKey) {
				const lease = await waitForAntigravityProfileLease(input.profileDir, {
					platform: this.platform,
					signal: this.lifecycle.signal,
					onBusy: () => yieldParkedAntigravityProfile(this.nativeProfileKey!, input.options?.metadata?.lhBackground !== true),
				});
				if (this.stopping || this.closed) {
					lease.release();
					return null;
				}
				this.profileLease = lease;
			}
			mountedInlineToolNames = new Set(
				inlineTools.map((entry) => entry.tool.name).filter((name) => !regularToolNames.has(name)),
			);
			const bridge = await createAntigravityToolBridge(
				tools,
				{
					onCall: () => this.flushAdmissions(),
					onError: (err) => this.fail(err.message),
					onCancel: (call) => this.handleCancelledToolCall(call),
				},
				{ inlineTools },
			);
			if (this.stopping || this.closed) {
				await bridge.close().catch(() => {});
				await this.cleanup(true);
				return null;
			}
			this.bridge = bridge;

			const allMcpToolNames = [...tools.map((tool) => tool.name), ...mountedInlineToolNames];
			const nextEphemeralProfileDir =
				input.runtime.kind === "cli" && allMcpToolNames.length > 0
					? allocateEphemeralGeminiDir(runDir)
					: null;
			this.ephemeralProfileDir = nextEphemeralProfileDir;
			// ACP's inline MCP schema has no timeout setting. The CLI's private
			// config can keep learner questions open while sharing the native history.
			activeMcpProfileDir =
				nextEphemeralProfileDir !== null
					? prepareAntigravityMcpProfile(
							input.profileDir,
							runDir,
							bridge.toAcpMcpServer(),
							allMcpToolNames,
							this.platform,
							nextEphemeralProfileDir,
						)
					: input.profileDir;
			const env = buildAntigravityEnvironment({
				baseEnv: input.baseEnv,
				geminiHome: activeMcpProfileDir,
				tempDir,
				harnessPath: input.runtime.harnessPath,
				platform: this.platform,
			});

			const declaredToolNames = new Set(allMcpToolNames);
			let workerCurrent = true;
			invalidateActiveWorker = () => {
				workerCurrent = false;
			};

			fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
			fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });

			const workerClient = spawnAcpClient({
				cwd,
				env,
				runtime: input.runtime,
				profileDir: activeMcpProfileDir,
				disableTelemetry: input.disableTelemetry,
				platform: this.platform,
				spawnProcess: input.spawnProcess,
				profileLease: this.profileLease ?? undefined,
				approvePermission: (params) =>
					workerCurrent &&
					!this.stopping &&
					!this.closed &&
					this.preloadText === null &&
					isDeclaredLearnHarnessMcpPermission(params, declaredToolNames, this.acpSessionId),
				onSessionUpdate: (sid, update) => {
					if (!workerCurrent) return;
					if (this.acpSessionId && sid !== this.acpSessionId) return;
					if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
						latestConfigOptions = update.configOptions;
						configUpdateGeneration++;
					}
					if (update.sessionUpdate === "usage_update") {
						const size = update.size;
						if (typeof size === "number" && Number.isFinite(size) && size > 0) {
							this.contextWindow = Math.round(size);
						}
					}
					if (this.preloadText !== null) {
						if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
							this.fail("Antigravity called a tool while restoring context. Please retry.");
						} else if (update.sessionUpdate === "error") {
							this.fail(
								formatAntigravityError(
									String(update.message ?? update.error ?? "Antigravity could not restore context."),
									workerClient.stderrTail(),
									this.platform,
								),
							);
						} else if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk") {
							const content = update.content as { type?: unknown; text?: unknown } | undefined;
							if (content?.type === "text" && typeof content.text === "string" && content.text.length > 0) {
								this.promptIdleTimer?.refresh();
								if (update.sessionUpdate === "agent_message_chunk") {
									this.preloadText += content.text;
									if (this.preloadText.length > 64) {
										this.fail("Antigravity did not acknowledge the context transfer. Please retry.");
									}
								}
							}
						}
						return;
					}
					if (this.turn.finished && update.sessionUpdate === "error") {
						const raw =
							typeof update.message === "string"
								? update.message
								: typeof update.error === "string"
									? update.error
									: "Antigravity reported a stream error.";
						this.fail(formatAntigravityError(raw, workerClient.stderrTail(), this.platform));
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
					const content = update.content as { type?: unknown; text?: unknown } | undefined;
					const textProgress =
						(update.sessionUpdate === "agent_thought_chunk" || update.sessionUpdate === "agent_message_chunk") &&
						content?.type === "text" &&
						typeof content.text === "string" &&
						content.text.length > 0;
					if (!this.turn.finished && (textProgress || update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")) {
						// Notifications may refresh generation, but cannot arm a timer during setup or a learner wait.
						this.promptIdleTimer?.refresh();
					}
					this.turn.handleSessionUpdate(update, workerClient.stderrTail());
					if (this.turn.finished && this.admitted.length === 0) void this.cleanup();
				},
				onError: (err) => {
					if (!workerCurrent) return;
					this.fail(err.message);
				},
				onClose: (code, signal, stderrTail) => {
					if (!workerCurrent || this.stopping || this.closed) return;
					const detail = stderrTail.trim() ? `: ${stderrTail.trim().slice(-300)}` : "";
					const msg = formatAntigravityError(
						`Antigravity exited unexpectedly (${signal ? `signal ${signal}` : `code ${code ?? "null"}`})${detail}`,
						stderrTail,
						this.platform,
					);
					this.fail(msg);
				},
			});
			if (this.stopping || this.closed) {
				invalidateActiveWorker();
				await workerClient.close({ eofGraceMs: this.cancelGraceMs }).catch(() => {});
				await this.cleanup(true);
				return null;
			}
			this.client = workerClient;
			return workerClient;
		};

		const closeWorker = async (): Promise<void> => {
			invalidateActiveWorker?.();
			const oldClient = this.client;
			const oldBridge = this.bridge;
			const oldProfileLease = this.profileLease;
			this.client = null;
			this.bridge = null;
			this.profileLease = null;
			await Promise.allSettled([
				oldClient ? oldClient.close({ eofGraceMs: this.cancelGraceMs }) : Promise.resolve(),
				oldBridge ? oldBridge.close() : Promise.resolve(),
			]);
			oldProfileLease?.release();
			const oldEphemeralDir = this.ephemeralProfileDir;
			this.ephemeralProfileDir = null;
			releaseEphemeralGeminiDir(oldEphemeralDir);
		};

		const initialClient = await openWorker(activePlan.inlineTools);
		if (!initialClient) return;

		let client = initialClient;

		const ensureInlineToolsMounted = async (requiredTools: readonly AntigravityInlineMcpTool[]): Promise<void> => {
			const requiredNames = new Set(
				requiredTools.map((entry) => entry.tool.name).filter((name) => !regularToolNames.has(name)),
			);
			const mismatch =
				requiredNames.size !== mountedInlineToolNames.size ||
				[...requiredNames].some((name) => !mountedInlineToolNames.has(name));
			if (!mismatch) return;
			await closeWorker();
			const reopened = await openWorker(requiredTools);
			if (!reopened) return;
			client = reopened;
			latestConfigOptions = undefined;
			await client.initialize();
		};

		const buildSessionParams = (targetCwd = cwd) => ({
			cwd: targetCwd,
			mcpServers: activeMcpProfileDir === input.profileDir ? [this.bridge!.toAcpMcpServer()] : [],
			systemPromptAppend: systemPrompt,
			disabledTools: [...ANTIGRAVITY_DISABLED_TOOLS],
		});

		try {
			const initialized = await client.initialize();
			if (this.stopping) return;
			const capabilities = initialized.agentCapabilities?.sessionCapabilities;
			const canResume = isPlainRecord(capabilities) && capabilities.resume !== undefined && capabilities.resume !== false && capabilities.resume !== null;
			const canFork = isPlainRecord(capabilities) && capabilities.fork !== undefined && capabilities.fork !== false && capabilities.fork !== null;
			this.canFork = canFork;
			this.persistSession &&= canResume || canFork;
			let sessionResult: AcpSessionNewResult | undefined;
			let usedCheckpoint = false;

			if (canFork && candidates.length > 0) {
				for (const candidate of candidates) {
					const candidateDelta = nonSystemMessages.slice(candidate.prefixLength);
					const candidatePlan = planForMessages(candidateDelta, candidate.hasContextStore === true);
					await ensureInlineToolsMounted(candidatePlan.inlineTools);
					if (this.stopping || !this.client) return;
					try {
						const candidateCwd = path.join(candidate.runDir, "cwd");
						fs.mkdirSync(candidateCwd, { recursive: true, mode: 0o700 });
						sessionResult = await client.sessionFork({
							...buildSessionParams(candidateCwd),
							sessionId: candidate.acpSessionId,
						});
						this.checkpointRunDir = candidate.runDir;
						this.sharedRunDir =
							this.persistSession && !!this.sessionId && isAntigravityRunDirReferenced(input.profileDir, this.sessionId, runDir);
						this.turn.setContextWindow(candidate.contextWindow);
						this.contextWindow = candidate.contextWindow;
						activePlan = candidatePlan;
						usedCheckpoint = true;
						break;
					} catch {
						// Stale/rejected checkpoint: prune only this entry and try the next older matching checkpoint.
						pruneAntigravityCheckpoint(input.profileDir, this.sessionId!, candidate, { keepRunDir: runDir });
						this.sharedRunDir =
							this.persistSession && !!this.sessionId && isAntigravityRunDirReferenced(input.profileDir, this.sessionId, runDir);
					}
				}
			} else if (!canFork && canResume && candidates.length > 0) {
				const candidate = candidates[0]!;
				if (consumeAntigravityCheckpoint(input.profileDir, this.sessionId!, candidate)) {
					this.sharedRunDir =
						this.persistSession && !!this.sessionId && isAntigravityRunDirReferenced(input.profileDir, this.sessionId, runDir);
					try {
						this.acpSessionId = candidate.acpSessionId;
						const candidateCwd = path.join(candidate.runDir, "cwd");
						fs.mkdirSync(candidateCwd, { recursive: true, mode: 0o700 });
						const resumed = await client.sessionResume({
							...buildSessionParams(candidateCwd),
							sessionId: candidate.acpSessionId,
						});
						sessionResult = { ...resumed, sessionId: candidate.acpSessionId };
						this.checkpointRunDir = candidate.runDir;
						usedCheckpoint = true;
					} catch {
						// No prompt has been dispatched; reconstruct the input in a new session.
						this.acpSessionId = null;
					}
				}
			} else if (!canFork && input.persistSession && candidates.length === 0) {
				const obsolete = existingCheckpoints[0];
				if (obsolete && consumeAntigravityCheckpoint(input.profileDir, this.sessionId!, obsolete)) {
					this.sharedRunDir =
						this.persistSession && !!this.sessionId && isAntigravityRunDirReferenced(input.profileDir, this.sessionId, runDir);
					if (!this.sharedRunDir && obsolete.runDir !== runDir) {
						try {
							fs.rmSync(obsolete.runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
						} catch (error) {
							console.warn("Could not remove obsolete Antigravity session run directory:", error);
						}
					}
				}
			}

			if (!sessionResult) {
				let fullPlan = initialColdReplay ? activePlan : planForMessages(allMessages, false, true);
				const offloaded = initialColdReplay ? [] : offloadedHistory(fullPlan);
				if (offloaded.length > 0) {
					// A failed checkpoint may require a summary. Close its worker before calling a same-provider summarizer.
					await closeWorker();
					if (this.stopping || this.closed) return;
					fullPlan = await withReplaySummary(fullPlan, offloaded);
					if (this.stopping || this.closed) return;
					const reopened = await openWorker(fullPlan.inlineTools);
					if (!reopened) return;
					client = reopened;
					latestConfigOptions = undefined;
					await client.initialize();
				} else {
					await ensureInlineToolsMounted(fullPlan.inlineTools);
				}
				if (this.stopping || !this.client) return;
				activePlan = fullPlan;
				this.checkpointRunDir = runDir;
				this.contextWindow = undefined;
				this.turn.setContextWindow(undefined);
				sessionResult = await client.sessionNew(buildSessionParams());
			}
			this.hasContextStore = activePlan.hasContextStore;
			this.acpSessionId = sessionResult.sessionId;
			if (this.stopping) return;

			let configOptions = Array.isArray(sessionResult.configOptions)
				? sessionResult.configOptions
				: (latestConfigOptions ?? []);

			const activeSessionId = sessionResult.sessionId;
			const modelConfigId = findModelConfigOption(configOptions)?.configId ?? "model";
			const modelRequestGeneration = configUpdateGeneration;
			const confirmLatestModel = () => assertAntigravityModelAcknowledged(input.model.id, modelConfigId,
				configUpdateGeneration > modelRequestGeneration ? latestConfigOptions : undefined);
			const setConfig = async (optionId: string, value: string) => {
				const result = await client.setConfigOption(activeSessionId, optionId, value);
				assertAntigravityModelAcknowledged(input.model.id, modelConfigId, result.configOptions);
				confirmLatestModel();
				return result;
			};
			const modelSetRes = await setConfig(modelConfigId, input.model.id);
			if (Array.isArray(modelSetRes.configOptions)) {
				configOptions = modelSetRes.configOptions;
			} else if (latestConfigOptions) {
				configOptions = latestConfigOptions;
			}
			if (this.stopping) return;

			const thoughtValue = resolveThoughtLevelValue(input.model, input.options?.reasoning);
			if (thoughtValue !== null) {
				const thoughtOpt = findThoughtLevelConfigOption(configOptions);
				const thoughtConfigId = thoughtOpt?.configId ?? (configOptions.length === 0 ? "thought_level" : undefined);
				if (thoughtConfigId) {
					await setConfig(thoughtConfigId, thoughtValue);
				}
			}
			if (this.stopping) return;

			let finalPrompt = activePlan.prompt;
			if (input.ackContextPreloading) {
				const transfer = planAntigravityPromptTransfer(activePlan.prompt);
				for (const part of transfer.preload) {
					confirmLatestModel();
					assertAntigravityPromptFits(part);
					this.preloadText = "";
					this.resetPromptIdleTimer();
					const acknowledgment = await client.prompt(sessionResult.sessionId, part);
					this.clearPromptIdleTimer();
					if (this.stopping) return;
					if (acknowledgment.stopReason !== "end_turn" || this.preloadText.trim() !== "ACK") {
						throw new Error("Antigravity did not acknowledge the context transfer. Please retry.");
					}
				}
				this.preloadText = null;
				finalPrompt = transfer.prompt;
			}

			confirmLatestModel();
			assertAntigravityPromptFits(finalPrompt);
			if (!usedCheckpoint && nonSystemMessages.length > 1 && process.env.NODE_ENV !== "test") {
				console.info(
					`[antigravity] cold-start replay (${nonSystemMessages.length} messages, ${antigravityPromptBytes(fullPromptBlocks)} bytes${activePlan.overflowed ? ", older turns offloaded to local read-only MCP context store" : ""})`,
				);
			}
			this.resetPromptIdleTimer();
			if (this.cliRuntime) {
				this.turn.explainError = this.promptErrorExplanation = async () => {
					// Never overlap the quota process with the failed native prompt worker.
					await this.cleanup();
					return antigravityQuotaExhaustedMessage(
						await (input.readUsage ?? readAntigravityUsage)(input.runtime, { profileDir: input.profileDir, baseEnv: input.baseEnv as NodeJS.ProcessEnv }),
						input.model.name,
					);
				};
			}
			let response = await client.prompt(sessionResult.sessionId, finalPrompt);
			this.promptErrorExplanation = null;
			this.clearPromptIdleTimer();
			if (this.stopping) return;

			if (input.autoRetryEmptyResponses && !this.turn.finished && input.options?.metadata?.lhQuestionRecovery !== true &&
				isEmptyThinkingOnlyStop(mapStopReason(response.stopReason), this.turn.getMessage())) {
				// This hidden user retry is absent from the persisted LearnHarness transcript.
				this.persistSession = false;
				this.turn.prepareForRetry();
				this.resetPromptIdleTimer();
				response = await client.prompt(sessionResult.sessionId, [
					{ type: "text", text: EMPTY_RESPONSE_RETRY_PROMPT },
				]);
				this.clearPromptIdleTimer();
				if (this.stopping) return;
			}

			if (!this.turn.finished) {
				if (isEmptyThinkingOnlyStop(mapStopReason(response.stopReason), this.turn.getMessage())) {
					this.turn.applyPromptUsage(response, this.continuedPrompt);
					this.turn.fail(EMPTY_RESPONSE_ERROR_MESSAGE, "error");
					await this.cleanup();
				} else {
					await this.complete(response);
				}
			} else {
				// A completed prompt can no longer accept the held tool's result.
				await this.kill();
			}
		} catch (error) {
			if (this.stopping) return;
			const raw = error instanceof Error ? error.message : String(error);
			const formatted = formatAntigravityError(raw, client.stderrTail(), this.platform);
			this.fail(formatted, error instanceof AcpRpcError ? { detail: error.data } : undefined);
		} finally {
			this.promptErrorExplanation = null;
		}
	}

	private async complete(response: AcpPromptResponse): Promise<void> {
		this.clearPromptIdleTimer();
		const runDir = this.checkpointRunDir ?? this.runDir;
		this.preserveRunDir = this.persistSession && response.stopReason === "end_turn" &&
			!!this.acpSessionId && !!runDir && this.admitted.length === 0 &&
			(this.bridge?.getPendingToolCalls().length ?? 0) === 0;
		try {
			// Remain visible to logout/shutdown until publication is finished.
			await this.cleanup(false, true).catch((error) => console.warn("Antigravity cleanup failed:", error));
			this.turn.finishPrompt(response, this.continuedPrompt);
			if (!this.persistSession || !this.preserveRunDir || !runDir) return;
			try {
				const conversation = [
					...this.conversation,
					...conversationForAntigravityReuse([this.turn.getMessage()], this.sideChat),
				];
				const checkpoint: AntigravityCheckpoint = {
					schema: 1,
					acpSessionId: this.acpSessionId!,
					runDir,
					configurationHash: checkpointConfigurationHash(this.configuration),
					prefixHash: antigravityStateHash(conversation),
					prefixLength: conversation.length,
					...(this.contextWindow ? { contextWindow: this.contextWindow } : {}),
					...(this.hasContextStore ? { hasContextStore: true } : {}),
				};
				if (this.canFork) {
					recordAntigravityCheckpoint(this.profileDir!, this.sessionId!, checkpoint);
				} else {
					writeAntigravityCheckpoint(this.profileDir!, this.sessionId!, checkpoint);
				}
			} catch (error) {
				console.warn("Could not retain Antigravity session checkpoint:", error instanceof Error ? error.message : String(error));
				const referenced =
					!!this.sessionId && isAntigravityRunDirReferenced(this.profileDir!, this.sessionId, runDir);
				if (!referenced) {
					try { fs.rmSync(runDir, { recursive: true, force: true }); } catch { /* Best effort scratch cleanup. */ }
				}
			}
		} finally {
			unregisterActiveAntigravityProcess(this);
		}
	}

	canContinue(
		owner: symbol,
		sessionId: string | undefined,
		configuration: ReturnType<typeof configurationForReuse>,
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

	continueTurn(
		turn: AcpTurn,
		messages: Message[],
		results: ToolResultMessage[],
		signal: AbortSignal | undefined,
	): void {
		unparkAntigravityProcess(this);
		this.continuedPrompt = true;
		const admitted = this.admitted;
		this.admitted = [];
		this.toolCallIds = [];
		this.conversation = structuredClone(conversationForReuse(messages));
		this.turn = turn;
		this.turn.explainError = this.promptErrorExplanation;
		this.turn.setContextWindow(this.contextWindow);
		this.setSignal(signal);
		if (this.stopping) return;

		this.resetPromptIdleTimer();
		for (const call of admitted) {
			const result = results.find((candidate) => candidate.toolCallId === call.id)!;
			this.bridge?.resolveToolCall(call, result);
		}

		this.flushAdmissions();
	}

	private handleCancelledToolCall(_call: AntigravityPendingToolCall): void {
		if (this.stopping || this.closed) return;
		// Any cancelled/timed-out MCP HTTP call (whether already admitted or queued)
		// leaves Antigravity's session desynchronized; kill so the next turn replays cleanly.
		void this.kill();
	}

	flushAdmissions(): void {
		if (this.stopping || this.closed || this.turn.finished || !this.bridge) return;
		const pending = this.bridge.getPendingToolCalls();
		if (pending.length === 0) return;
		if (this.preloadText !== null) {
			this.fail("Antigravity called a tool while restoring context. Please retry.");
			return;
		}

		this.admitted = pending;
		this.toolCallIds = pending.map((call) => call.id);
		const toolCalls: ToolCall[] = pending.map((call) => ({
			type: "toolCall",
			id: call.id,
			name: call.name,
			arguments: call.arguments,
		}));
		this.clearPromptIdleTimer();
		this.turn.admit(toolCalls);
		this.conversation.push(...structuredClone(conversationForReuse([this.turn.getMessage()])));
		if (this.sessionId) {
			const timeoutMs = this.cliRuntime ? antigravityParkedToolMaxWaitMs.current : this.persistSession ? null : undefined;
			parkAntigravityProcess(this, timeoutMs);
			const parkedTurn = this.turn;
			const request = this.signal;
			offerWorkerContinuation(request, {
				message: parkedTurn.getMessage(),
				handoff: (owner) => {
					if (this.turn !== parkedTurn || this.signal !== request || this.stopping || this.closed) return;
					this.setSignal(owner);
					return () => {
						if (this.turn === parkedTurn && this.signal === owner) void this.kill();
					};
				},
			});
		} else {
			// No trusted sessionId scope: return the tool batch, then cold-start with replay.
			void this.kill();
		}
	}

	fail(message: string, quotaEvidence?: AcpQuotaEvidence): void {
		if (this.stopping) return;
		if (this.sessionId && this.turn.finished && this.toolCallIds.length > 0) {
			// Drop dead/errored parked workers immediately so the next turn cold-replays cleanly.
			void this.cleanup();
			return;
		}
		this.turn.fail(message, "error", quotaEvidence);
		void this.cleanup();
	}

	kill(): Promise<void> {
		this.persistSession = false;
		this.preserveRunDir = false;
		if (this.stopping && this.cleanupPromise) return this.cleanupPromise;
		this.turn.fail(ABORT_MESSAGE, "aborted");
		this.stopping = true;
		unparkAntigravityProcess(this);
		if (this.client && this.acpSessionId && !this.client.isClosed()) {
			try {
				this.client.cancel(this.acpSessionId);
			} catch {
				// ignore cancel write error
			}
		}
		return this.cleanup(true);
	}

	forceCleanupSync(): void {
		this.clearPromptIdleTimer();
		if (this.closed) return;
		this.closed = true;
		this.stopping = true;
		this.lifecycle.abort();
		this.profileLease?.release();
		this.profileLease = null;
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
			if (child.exitCode === null && child.signalCode === null) {
				try {
					child.kill("SIGKILL");
				} catch {
					// ignore
				}
			}
		}
		if (this.ephemeralProfileDir) {
			const ephemeralDir = this.ephemeralProfileDir;
			this.ephemeralProfileDir = null;
			releaseEphemeralGeminiDir(ephemeralDir, true);
		}
		if (
			this.runDir &&
			!(this.preserveRunDir && this.runDir === (this.checkpointRunDir ?? this.runDir)) &&
			!this.sharedRunDir &&
			!(this.persistSession && this.profileDir && this.sessionId && isAntigravityRunDirReferenced(this.profileDir, this.sessionId, this.runDir))
		) {
			const dir = this.runDir;
			this.runDir = null;
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				// ignore
			}
		}
	}

	private clearPromptIdleTimer(): void {
		clearTimeout(this.promptIdleTimer);
		this.promptIdleTimer = undefined;
	}

	private resetPromptIdleTimer(): void {
		this.clearPromptIdleTimer();
		if (this.stopping || this.closed || this.turn.finished) return;
		this.promptIdleTimer = setTimeout(() => {
			this.promptIdleTimer = undefined;
			this.turn.fail(
				`Antigravity stopped responding for ${Math.round(this.promptIdleTimeoutMs / 1000)} seconds. The request timed out. Please retry.`,
				"error",
			);
			void this.kill();
		}, this.promptIdleTimeoutMs);
		this.promptIdleTimer.unref();
	}

	private readonly onAbort = () => {
		void this.kill();
	};

	private setSignal(signal: AbortSignal | undefined): void {
		this.signal?.removeEventListener("abort", this.onAbort);
		this.signal = signal;
		signal?.addEventListener("abort", this.onAbort, { once: true });
		if (signal?.aborted) this.onAbort();
	}

	private cleanup(forceGrace = false, keepRegistered = false): Promise<void> {
		if (this.cleanupPromise) return this.cleanupPromise;
		this.stopping = true;
		this.lifecycle.abort();
		unparkAntigravityProcess(this);
		this.setSignal(undefined);
		this.cleanupPromise = this.cleanupResources(forceGrace).finally(() => {
			if (!keepRegistered) unregisterActiveAntigravityProcess(this);
		});
		return this.cleanupPromise;
	}

	private async cleanupResources(forceGrace: boolean): Promise<void> {
		this.clearPromptIdleTimer();
		if (this.closed) return;
		this.closed = true;
		this.stopping = true;

		const tasks: Promise<unknown>[] = [];
		if (this.bridge) {
			const bridge = this.bridge;
			this.bridge = null;
			tasks.push(bridge.close().catch(() => {}));
		}
		if (this.client) {
			const client = this.client;
			this.client = null;
			tasks.push(
				client
					.close({
						eofGraceMs: forceGrace ? this.cancelGraceMs : 400,
					})
					.catch(() => {}),
			);
		}
		await Promise.allSettled(tasks);
		this.profileLease?.release();
		this.profileLease = null;
		if (this.ephemeralProfileDir) {
			const ephemeralDir = this.ephemeralProfileDir;
			this.ephemeralProfileDir = null;
			// The bridge credentials expire with this worker; a resumed worker gets a new profile.
			releaseEphemeralGeminiDir(ephemeralDir);
		}
		if (
			this.runDir &&
			!(this.preserveRunDir && this.runDir === (this.checkpointRunDir ?? this.runDir)) &&
			!this.sharedRunDir &&
			!(this.persistSession && this.profileDir && this.sessionId && isAntigravityRunDirReferenced(this.profileDir, this.sessionId, this.runDir))
		) {
			const dir = this.runDir;
			this.runDir = null;
			try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); }
			catch (error) { console.warn("Could not remove Antigravity scratch directory:", error); }
		}
	}
}

export interface AntigravityStreamDeps {
	isEnabled?: () => boolean;
	allowBackgroundUse?: () => boolean;
	allowPluginInference?: () => boolean;
	binaryPath?: () => string | undefined;
	disableTelemetry?: () => boolean;
	ackContextPreloading?: () => boolean;
	autoRetryEmptyResponses?: () => boolean;
	resolveRuntime?: (binaryPath?: string) => ResolvedAntigravityRuntime | null;
	isSignedIn?: () => boolean;
	ensureProfile?: () => string;
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
	spawnProcess?: typeof spawn;
	cancelGraceMs?: number;
	/** Test seam for the generation-silence deadline. */
	promptIdleTimeoutMs?: number;
	/** Test seam for the quota read after a failed prompt. */
	readUsage?: typeof readAntigravityUsage;
}

function conversationSession(options: SimpleStreamOptions | undefined): boolean {
	return !!options?.sessionId && options.metadata?.lhConversation === true && !options.disableContinuation;
}

/** Side-chat storage retains only trimmed visible reply text, dropping thinking
 *  blocks and surrounding whitespace. Normalize both stored checkpoints and
 *  subsequent side-turn prefixes so native session/fork hashes stay aligned. */
function conversationForAntigravityReuse(messages: readonly Message[], sideChat: boolean): unknown[] {
	const base = conversationForReuse(messages);
	if (!sideChat) return base;
	return base.map((entry) => {
		if (
			typeof entry === "object" &&
			entry !== null &&
			(entry as { role?: unknown }).role === "assistant" &&
			Array.isArray((entry as { content?: unknown }).content)
		) {
			const text = (entry as { content: Array<{ type?: unknown; text?: unknown }> }).content
				.filter((block) => block?.type === "text" && typeof block.text === "string")
				.map((block) => block.text as string)
				.join("")
				.trim();
			return { role: "assistant", content: [{ type: "text", text }] };
		}
		return entry;
	});
}

function checkpointModelIdentity(model: ReturnType<typeof configurationForReuse>["model"]) {
	return { provider: model.provider, id: model.id, api: model.api };
}

/** CLI session/resume and session/fork apply the current system append, MCP
 *  declarations, and thought_level before the next prompt (verified with
 *  agy 1.5.26). Keep model identity changes isolated to cold starts without
 *  invalidating checkpoints on catalog metadata refreshes; parked tool
 *  requests still require exact configuration equality. */
function checkpointConfigurationHash(configuration: ReturnType<typeof configurationForReuse>): string {
	const { model, runtime, profileDir, disableTelemetry } = configuration;
	const modelId = checkpointModelIdentity(model);
	return antigravityStateHash(
		runtime.kind === "cli"
			? { model: modelId, runtime, profileDir, disableTelemetry }
			: { ...configuration, model: modelId },
	);
}

function isCompatibleCheckpointHash(checkpointHash: string, configuration: ReturnType<typeof configurationForReuse>): boolean {
	if (checkpointHash === checkpointConfigurationHash(configuration)) return true;
	const { model, reasoning, runtime, profileDir, disableTelemetry } = configuration;
	const modelId = checkpointModelIdentity(model);
	const candidates: unknown[] =
		runtime.kind === "cli"
			? [
					{ model: modelId, runtime, profileDir, disableTelemetry },
					{ model, runtime, profileDir, disableTelemetry },
					{ model, reasoning, runtime, profileDir, disableTelemetry },
					configuration,
				]
			: [{ ...configuration, model: modelId }, configuration];
	return candidates.some(
		(candidate) =>
			checkpointHash === antigravityStateHash(candidate) ||
			checkpointHash === legacyAntigravityStateHash(candidate),
	);
}

function compatibleCheckpoints(
	profileDir: string,
	configuration: ReturnType<typeof configurationForReuse>,
	conversation: unknown[],
	options?: SimpleStreamOptions,
): AntigravityCheckpoint[] {
	if (!conversationSession(options)) return [];
	const entries = readAntigravityCheckpoints(profileDir, options!.sessionId!);
	const matching: Array<{ entry: AntigravityCheckpoint; order: number }> = [];
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		if (!isCompatibleCheckpointHash(entry.configurationHash, configuration)) continue;
		if (conversation.length <= entry.prefixLength) continue;
		const prefix = conversation.slice(0, entry.prefixLength);
		if (antigravityStateHash(prefix) !== entry.prefixHash && legacyAntigravityStateHash(prefix) !== entry.prefixHash) continue;
		matching.push({ entry, order: i });
	}
	matching.sort((a, b) => b.entry.prefixLength - a.entry.prefixLength || b.order - a.order);
	// A clean end_turn has no pending tools. New transcript entries (including
	// completed side exchanges) can be supplied as labelled input, never as
	// replies to old MCP calls. Edited or compacted prefixes match any older intact entry.
	return matching.map((item) => item.entry);
}

export function createAntigravityStream(
	deps: AntigravityStreamDeps = {},
): StreamFunction<Api, SimpleStreamOptions> {
	const owner = Symbol("antigravity stream owner");
	const platform = deps.platform ?? process.platform;
	const cancelGraceMs = deps.cancelGraceMs ?? ANTIGRAVITY_CANCEL_GRACE_MS;

	const findMatchingParked = (context: TranscriptContext, options?: SimpleStreamOptions) => {
		const assistantIndex = context.messages.findLastIndex((m) => m.role === "assistant");
		const assistant = context.messages[assistantIndex];
		if (assistant?.role !== "assistant") return null;
		const ids = assistant.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
		const existing = findParkedAntigravityProcess(ids, owner, options?.sessionId);
		return existing instanceof AcpSessionProcess ? { existing, assistantIndex } : null;
	};
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new AcpTurn(stream, model, platform);

		if (options?.signal?.aborted) {
			const match = findMatchingParked(context, options);
			if (match) void match.existing.kill();
			turn.fail(ABORT_MESSAGE, "aborted");
			return stream;
		}

		if (deps.isEnabled && !deps.isEnabled()) {
			const match = findMatchingParked(context, options);
			if (match) void match.existing.kill();
			turn.fail("Antigravity is disabled. Enable it in Settings → Providers.", "error");
			return stream;
		}

		if (options?.metadata?.lhBackground === true && deps.allowBackgroundUse && !deps.allowBackgroundUse()) {
			const match = findMatchingParked(context, options);
			if (match) void match.existing.kill();
			turn.fail(
				"Antigravity background use is off in this app. Enable Allow background use in Settings → Providers to run this work.",
				"error",
			);
			return stream;
		}

		if (options?.metadata?.lhPluginInference === true && deps.allowPluginInference && !deps.allowPluginInference()) {
			const match = findMatchingParked(context, options);
			if (match) void match.existing.kill();
			turn.fail(
				"Antigravity plugin inference is off in this app. Enable Allow plugin inference in Settings → Providers → Antigravity → Advanced to run this work.",
				"error",
			);
			return stream;
		}

		const baseEnv = deps.env ?? process.env;
		const signedIn = deps.isSignedIn ? deps.isSignedIn() : isAntigravityProfileSignedIn({ env: baseEnv });
		if (!signedIn) {
			const match = findMatchingParked(context, options);
			if (match) void match.existing.kill();
			turn.fail("Antigravity is not signed in. Sign in with Google in Settings → Providers.", "error");
			return stream;
		}

		const binaryPath = deps.binaryPath?.();
		const runtime = deps.resolveRuntime ? deps.resolveRuntime(binaryPath)
			: resolveAntigravityRuntimeSync({ binaryPath, env: baseEnv, platform });
		if (!runtime) {
			const match = findMatchingParked(context, options);
			if (match) void match.existing.kill();
			turn.fail("Antigravity runtime could not be found. Install or configure it in Settings → Providers.", "error");
			return stream;
		}

		const profileDir = deps.ensureProfile ? deps.ensureProfile() : ensureAntigravityProfile({ env: baseEnv, platform });
		const disableTelemetry = deps.disableTelemetry ? deps.disableTelemetry() : true;
		const ackContextPreloading = deps.ackContextPreloading ? deps.ackContextPreloading() : false;
		const autoRetryEmptyResponses = deps.autoRetryEmptyResponses ? deps.autoRetryEmptyResponses() : false;
		const configuration = configurationForReuse(model, context, options?.reasoning, runtime, profileDir, disableTelemetry);

		// Check if a parked ACP process is waiting on LearnHarness tool execution.
		let priorKill: Promise<void> | undefined;
		const match = findMatchingParked(context, options);
		if (match) {
			const trailing = context.messages.slice(match.assistantIndex + 1);
			const results = trailing.filter((m): m is ToolResultMessage => m.role === "toolResult");
			if (trailing.length === results.length && match.existing.canContinue(owner, options?.sessionId, configuration, context.messages, results)) {
				match.existing.continueTurn(turn, context.messages, results, options?.signal);
				return stream;
			}
			priorKill = match.existing.kill();
		}

		const isSideChat = options?.metadata?.lhSideChat === true;
		const conversation = conversationForAntigravityReuse(context.messages, isSideChat);
		const proc = new AcpSessionProcess(
			turn,
			owner,
			options?.sessionId,
			configuration,
			structuredClone(conversation),
			platform,
			cancelGraceMs,
			deps.promptIdleTimeoutMs ?? ANTIGRAVITY_PROMPT_IDLE_TIMEOUT_MS,
			isSideChat,
		);

		void proc
			.start({
				runtime,
				model,
				context,
				options,
				profileDir,
				disableTelemetry,
				ackContextPreloading,
				autoRetryEmptyResponses,
				baseEnv,
				spawnProcess: deps.spawnProcess,
				readUsage: deps.readUsage,
				checkpoints: compatibleCheckpoints(profileDir, configuration, conversation, options),
				persistSession: conversationSession(options),
				priorKill,
			})
			.catch((error: unknown) => {
				const msg = error instanceof Error ? error.message : String(error);
				proc.fail(formatAntigravityError(msg, "", platform));
			});

		return stream;
	};
}
