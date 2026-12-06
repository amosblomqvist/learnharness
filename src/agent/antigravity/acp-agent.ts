import { type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Agent, AgentEvent, AgentMessage, AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, JsonObject, Model, StopReason, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";

import packageMetadata from "../../../package.json" with { type: "json" };
import { externalCliEnv } from "../../core/auth-env.ts";
import { toLlmMessages, type LhMessage } from "../../core/native-messages.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import { AcpClient, type AcpContentBlock, type AcpPromptResult, type AcpSessionUpdate } from "./acp-client.ts";
import { ACP_SETUP_TIMEOUT_MS, AntigravityError } from "./constants.ts";
import { ACP_MCP_SERVER_NAME, createDirectMcpServer, type DirectMcpServer } from "./mcp-server.ts";
import { antigravityLaunch, spawnSignedInAgy } from "./profile.ts";
import { applyAcpModel, sessionModelState, sessionOptionsUpdated, type AcpModelState, type AcpSessionSetup } from "./session-models.ts";
import { ensureNonEmptyAcpPrompt, hasAcpPromptContent, toAcpPromptBlocks } from "./transcript.ts";

export type RunAcpBinaryOptions = { cwd: string; env: NodeJS.ProcessEnv };
export type RunAcpBinary = (args: string[], options: RunAcpBinaryOptions) => ChildProcessWithoutNullStreams | null;

const SESSION_IDLE_MS = 15 * 60_000;

const STOP_REASONS: Record<string, StopReason> = {
	end_turn: "stop",
	stop_sequence: "stop",
	max_tokens: "length",
	max_turn_requests: "length",
	refusal: "error",
	cancelled: "aborted",
};

const defaultRunAcp: RunAcpBinary = spawnSignedInAgy;

function createAssistantSnapshot(model: Model<Api>): AssistantMessage & Pick<LhMessage, "cliContextWindow"> {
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

/**
 * Convert LearnHarness agent messages (including custom markers like
 * `subagent-steer`, `probe-handoff`, `practice-thinking`, and compaction cuts)
 * into ACP prompt blocks via the single model-facing projection (`toLlmMessages`).
 */
export function buildAcpPromptBlocks(messages: readonly AgentMessage[]): AcpContentBlock[] {
	const llmMessages = toLlmMessages(messages).filter(
		(message) => (message as { role?: string }).role !== "system",
	);
	return toAcpPromptBlocks(llmMessages);
}

/** How agy titles a call to a tool of LearnHarness's MCP server (agy 1.5.8+ names the server). */
const LEARNHARNESS_MCP_TITLE = new RegExp(`^Run mcp_${ACP_MCP_SERVER_NAME}_(?<tool>[A-Za-z0-9_]+)\\??$`);
/** agy's proxy call: the one call whose rawInput names the server and tool. */
const PROXIED_MCP_TITLE = /^MCP Tool (?<tool>[A-Za-z0-9_]+)\??$/;

/**
 * Approve only LearnHarness's own MCP tools that this turn offers, matched by
 * exact name. Everything else agy asks about (shell, file edits, its own web
 * search, other MCP servers) is declined. Matching follows T3 Code's
 * Antigravity provider (MIT, https://github.com/pingdotgg/t3code).
 */
export function learnHarnessToolPermitted(params: Record<string, unknown>, offered: ReadonlySet<string>): boolean {
	const toolCall = params.toolCall as { title?: unknown; rawInput?: unknown } | undefined;
	const title = typeof toolCall?.title === "string" ? toolCall.title.trim() : "";
	const rawInput = toolCall?.rawInput !== null && typeof toolCall?.rawInput === "object"
		? toolCall.rawInput as Record<string, unknown>
		: undefined;
	const proxied = PROXIED_MCP_TITLE.exec(title)?.groups?.tool;
	if (proxied !== undefined) {
		return rawInput?.ServerName === ACP_MCP_SERVER_NAME && rawInput.ToolName === proxied && offered.has(proxied);
	}
	if (typeof rawInput?.CommandLine === "string") return false;
	const tool = LEARNHARNESS_MCP_TITLE.exec(title)?.groups?.tool;
	return tool !== undefined && offered.has(tool);
}

/**
 * Append full LearnHarness MCP tool schemas and calling conventions to the ACP
 * system prompt because `tools/list` declarations are kept compact (<335 bytes)
 * so agy 1.5.x loads them eagerly instead of silently dropping them.
 */
export function buildAcpSystemPrompt(
	basePrompt: string,
	tools: readonly AgentTool<any, any>[],
): string {
	if (tools.length === 0) return basePrompt;
	const lines = [
		"## LearnHarness MCP Tools",
		"IMPORTANT: Use ONLY the `mcp_learnharness_*` tools listed below. NEVER call Antigravity's built-in tools (such as shell, file, search, browser, or research tools) — they are blocked in this session and will abort your turn.",
		"Because Antigravity drops large MCP schemas, every parameterized `mcp_learnharness_<name>` tool declares a compact `{ args }` inputSchema (tools with no parameters take no `args`). Pass all parameters from the schemas below inside `args`.",
		"",
	];
	for (const tool of tools) {
		lines.push(`### mcp_learnharness_${tool.name} (MCP tool name: \`${tool.name}\`)`);
		if (tool.description) lines.push(tool.description.trim());
		lines.push(`Parameters for \`args\`: ${JSON.stringify(tool.parameters)}`);
		lines.push("");
	}
	const guide = lines.join("\n").trimEnd();
	return basePrompt ? `${basePrompt}\n\n${guide}` : guide;
}

function describePermissionTool(params: Record<string, unknown>): string {
	const toolCall = params.toolCall as { title?: unknown; toolCallId?: unknown } | undefined;
	const title = typeof toolCall?.title === "string" ? toolCall.title.trim() : "";
	if (title) return title;
	const id = typeof toolCall?.toolCallId === "string" ? toolCall.toolCallId.trim() : "";
	return id || "non-LearnHarness tool";
}

interface AcpSessionHooks {
	onPermissionDenied?: (toolLabel: string) => void;
}

interface LiveAcpChatSession {
	chatId: string;
	client: AcpClient;
	sessionId: string;
	mcpServer: DirectMcpServer | null;
	tempDir: string;
	/** The model and thinking level this session is on, and agy's options as last reported. */
	selection: string;
	modelState: AcpModelState;
	systemPrompt: string;
	toolSignature: string;
	/** The LearnHarness tool names agy may be approved to call; refreshed every turn. */
	offeredTools: Set<string>;
	hooks: AcpSessionHooks;
	syncedMessageCount: number;
	latestContextWindow: number | undefined;
	idleTimer: ReturnType<typeof setTimeout> | null;
	cleanup: () => Promise<void>;
}

const LIVE_SESSIONS_KEY = Symbol.for("lh.antigravity.live-acp-sessions");
const globalSessions = globalThis as typeof globalThis & { [LIVE_SESSIONS_KEY]?: Map<string, LiveAcpChatSession> };
const liveChatSessions: Map<string, LiveAcpChatSession> = globalSessions[LIVE_SESSIONS_KEY]
	?? (globalSessions[LIVE_SESSIONS_KEY] = new Map<string, LiveAcpChatSession>());

function clearSessionIdleTimer(session: LiveAcpChatSession): void {
	if (session.idleTimer) {
		clearTimeout(session.idleTimer);
		session.idleTimer = null;
	}
}

function scheduleSessionIdleExpiry(session: LiveAcpChatSession): void {
	clearSessionIdleTimer(session);
	session.idleTimer = setTimeout(() => {
		if (liveChatSessions.get(session.chatId) === session) {
			liveChatSessions.delete(session.chatId);
		}
		void session.cleanup();
	}, SESSION_IDLE_MS);
	session.idleTimer.unref?.();
}

export async function closeLiveAcpSession(chatId: string): Promise<void> {
	const session = liveChatSessions.get(chatId);
	if (!session) return;
	liveChatSessions.delete(chatId);
	await session.cleanup();
}

/** Ends every warm agy session, e.g. before the profile they run on is removed. */
export async function closeAllLiveAcpSessions(): Promise<void> {
	await Promise.all([...liveChatSessions.keys()].map(closeLiveAcpSession));
}

export interface AcpFrontendOptions {
	/** When provided, keeps one persistent `agy acp` session alive across turns for this chat. */
	chatId?: string;
	onUsage?: (usage: AssistantMessage["usage"], model: string) => void;
	runAcp?: RunAcpBinary;
}

/**
 * True ACP Frontend Adapter for LearnHarness.
 *
 * Lets the unmodified `agy acp` binary own the entire agent loop end-to-end.
 * LearnHarness acts purely as:
 *   1. An ACP frontend rendering `session/update` events onto the UI stream
 *   2. A standard MCP server (`createDirectMcpServer`) executing LearnHarness's
 *      domain tools directly and returning results immediately to `agy`.
 *
 * When `chatId` is supplied, the ACP session stays warm across follow-up turns
 * (15-minute idle expiry) so subsequent turns skip cold start and keep prompt
 * caching hot.
 */
export function createAcpFrontendAgent(
	base: Agent,
	onUsageOrOpts?: ((usage: AssistantMessage["usage"], model: string) => void) | AcpFrontendOptions,
	runAcpArg?: RunAcpBinary,
): Agent {
	const opts: AcpFrontendOptions = typeof onUsageOrOpts === "function"
		? { onUsage: onUsageOrOpts, runAcp: runAcpArg }
		: (onUsageOrOpts ?? {});
	const onUsage = opts.onUsage;
	const runAcp = opts.runAcp ?? defaultRunAcp;
	const chatId = opts.chatId;

	const listeners = new Set<(event: AgentEvent) => void>();
	let aborted = false;
	let activeClient: AcpClient | null = null;
	let activeSessionId: string | null = null;

	const emit = (event: AgentEvent) => {
		for (const listener of listeners) listener(event);
	};

	const proxy = new Proxy(base, {
		get(target, prop, receiver) {
			if (prop === "subscribe") {
				return (listener: (event: AgentEvent) => void) => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				};
			}

			if (prop === "abort") {
				return () => {
					aborted = true;
					if (activeClient && activeSessionId) {
						activeClient.notify("session/cancel", { sessionId: activeSessionId });
					}
					activeClient?.close();
				};
			}

			if (prop === "prompt") {
				return async (input: string | AgentMessage | AgentMessage[]) => {
					const toAdd: AgentMessage[] = typeof input === "string"
						? [{ role: "user", content: input, timestamp: Date.now() } as AgentMessage]
						: Array.isArray(input)
							? input
							: [input];
					target.state.messages.push(...toAdd);
					await (proxy as Agent).continue();
				};
			}

			if (prop === "continue") {
				return async () => {
					aborted = false;
					const state = target.state;
					const model = state.model as Model<Api>;
					const level = state.thinkingLevel === "off" ? undefined : state.thinkingLevel;
					const selection = `${model.id}|${level ?? "off"}`;
					const tools = state.tools ?? [];
					const toolSignature = tools.map((t) => t.name).sort().join(",");
					const systemPrompt = state.systemPrompt ?? "";
					const effectiveSystemPrompt = buildAcpSystemPrompt(systemPrompt, tools);
					const initialCount = state.messages.length;

					let currentAssistant: (AssistantMessage & Pick<LhMessage, "cliContextWindow">) | null = null;
					let thinkingIndex: number | null = null;
					let textIndex: number | null = null;
					let latestContextWindow: number | undefined;
					let stoppedForQuestion = false;
					let receivedText = false;
					let receivedToolCall = false;
					const deniedTools: string[] = [];
					let unsubscribeUpdate: (() => void) | null = null;
					let liveSession: LiveAcpChatSession | null = null;
					let promptBlocks: AcpContentBlock[] | null = null;

					const ensureAssistantMessage = (): AssistantMessage & Pick<LhMessage, "cliContextWindow"> => {
						if (!currentAssistant) {
							currentAssistant = createAssistantSnapshot(model);
							if (latestContextWindow !== undefined) {
								currentAssistant.cliContextWindow = latestContextWindow;
							}
							thinkingIndex = null;
							textIndex = null;
							emit({ type: "message_start", message: currentAssistant });
						}
						return currentAssistant;
					};

					const flushAssistantMessage = (reason: StopReason, usage?: AcpPromptResult["usage"], errorMessage?: string) => {
						if (!currentAssistant) return;
						currentAssistant.stopReason = reason;
						if (errorMessage) currentAssistant.errorMessage = errorMessage;
						if (latestContextWindow !== undefined) {
							currentAssistant.cliContextWindow = latestContextWindow;
						}
						if (usage) {
							const input = usage.inputTokens ?? 0;
							const output = (usage.outputTokens ?? 0) + (usage.thoughtTokens ?? 0);
							const cacheRead = usage.cachedReadTokens ?? 0;
							const cacheWrite = usage.cachedWriteTokens ?? 0;
							currentAssistant.usage = {
								input,
								output,
								cacheRead,
								cacheWrite,
								totalTokens: usage.totalTokens ?? (input + output + cacheRead + cacheWrite),
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							};
							onUsage?.(currentAssistant.usage, `${model.provider}:${model.id}`);
						}
						const settled = currentAssistant;
						currentAssistant = null;
						thinkingIndex = null;
						textIndex = null;
						state.messages.push(settled as AgentMessage);
						emit({ type: "message_end", message: settled });
					};

					const mcpCallbacks = {
						onToolStart: (toolCallId: string, toolName: string, args: JsonObject) => {
							if (stoppedForQuestion) return;
							const msg = ensureAssistantMessage();
							receivedToolCall = true;
							const call: ToolCall = {
								type: "toolCall",
								id: toolCallId,
								name: toolName,
								arguments: args,
							};
							msg.content.push(call);
							emit({ type: "message_update", message: msg, assistantMessageEvent: { type: "toolcall_end", contentIndex: msg.content.length - 1, toolCall: call, partial: msg } });
							flushAssistantMessage("toolUse");
							emit({ type: "tool_execution_start", toolCallId, toolName, args });
						},
						onToolEnd: (toolCallId: string, toolName: string, result: AgentToolResult<unknown>, isError: boolean) => {
							if (stoppedForQuestion) return;
							emit({ type: "tool_execution_end", toolCallId, toolName, result, isError });
							const isQuestionPose = !isError && ((QUESTION_TOOLS as readonly string[]).includes(toolName) || toolName === "problem");
							if (isQuestionPose) {
								stoppedForQuestion = true;
								if (activeClient && activeSessionId) {
									activeClient.notify("session/cancel", { sessionId: activeSessionId });
								}
								return;
							}
							const toolResultMsg: ToolResultMessage = {
								role: "toolResult",
								toolCallId,
								toolName,
								content: result.content,
								details: result.details as ToolResultMessage["details"],
								isError,
								timestamp: Date.now(),
							};
							state.messages.push(toolResultMsg as AgentMessage);
							emit({ type: "message_start", message: toolResultMsg });
							emit({ type: "message_end", message: toolResultMsg });
						},
					};

					emit({ type: "agent_start" });
					emit({ type: "turn_start" });

					let shouldKeepAlive = false;

					try {
						// 1. Reuse a warm persistent ACP session for this chat if compatible.
						if (chatId) {
							const existing = liveChatSessions.get(chatId);
							if (existing) {
								const deltaMessages = initialCount > existing.syncedMessageCount
									? state.messages.slice(existing.syncedMessageCount)
									: [];
								const hasCompaction = deltaMessages.some(
									(m) => (m as { role?: string; customType?: string }).role === "custom"
										&& (m as { customType?: string }).customType === "compaction",
								);
								const deltaBlocks = deltaMessages.length > 0 && !hasCompaction
									? buildAcpPromptBlocks(deltaMessages)
									: [];
								const compatible = !existing.client.isClosed
									&& existing.systemPrompt === effectiveSystemPrompt
									&& existing.toolSignature === toolSignature
									&& initialCount > existing.syncedMessageCount
									&& !hasCompaction
									&& hasAcpPromptContent(deltaBlocks);
								if (compatible) {
									clearSessionIdleTimer(existing);
									liveSession = existing;
									liveSession.hooks.onPermissionDenied = (label) => { deniedTools.push(label); };
									promptBlocks = deltaBlocks;
									latestContextWindow = existing.latestContextWindow;
									existing.mcpServer?.updateHandlers(tools, mcpCallbacks);
									existing.offeredTools.clear();
									for (const tool of tools) existing.offeredTools.add(tool.name);
								} else {
									liveChatSessions.delete(chatId);
									await existing.cleanup();
								}
							}
						}

						// 2. Otherwise spin up a fresh `agy acp --sandbox` session on the LearnHarness profile.
						if (!liveSession) {
							const tempDir = await mkdtemp(join(tmpdir(), "lh-agy-acp-"));
							let mcpServer: DirectMcpServer | null = null;
							let client: AcpClient | null = null;
							let cleaned = false;

							const cleanup = async () => {
								if (cleaned) return;
								cleaned = true;
								if (liveSession) clearSessionIdleTimer(liveSession);
								if (chatId && liveChatSessions.get(chatId) === liveSession) {
									liveChatSessions.delete(chatId);
								}
								client?.close();
								if (mcpServer) await mcpServer.close().catch(() => {});
								await rm(tempDir, { recursive: true, force: true }).catch(() => {});
							};

							try {
								if (tools.length > 0) {
									mcpServer = await createDirectMcpServer(tools, mcpCallbacks);
								}

								const launch = antigravityLaunch({ baseEnv: externalCliEnv() });
								const child = runAcp(launch.args, { cwd: tempDir, env: launch.env });
								if (!child) {
									throw new Error(AntigravityError.NotInstalled);
								}

								const offeredTools = new Set(tools.map((tool) => tool.name));
								const hooks: AcpSessionHooks = {
									onPermissionDenied: (label) => { deniedTools.push(label); },
								};
								client = new AcpClient(child, (params) => {
									const permitted = learnHarnessToolPermitted(params, offeredTools);
									if (!permitted) {
										hooks.onPermissionDenied?.(describePermissionTool(params));
									}
									return permitted;
								});

								await client.request("initialize", {
									protocolVersion: 1,
									// No file system or terminal is offered to agy.
									clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
									clientInfo: { name: packageMetadata.name, version: packageMetadata.version },
								}, { timeoutMs: ACP_SETUP_TIMEOUT_MS });

								const sessionParams: Record<string, unknown> = {
									cwd: tempDir,
									mcpServers: mcpServer ? [mcpServer.mcpServer] : [],
								};
								if (effectiveSystemPrompt) {
									sessionParams._meta = {
										antigravity: {
											systemPrompt: { append: effectiveSystemPrompt },
										},
									};
								}

								const created = await client.request<AcpSessionSetup>("session/new", sessionParams, { timeoutMs: ACP_SETUP_TIMEOUT_MS });
								// agy 1.4+ takes the model and thinking level as session options; older agy a model id.
								const modelState = await applyAcpModel(client, created.sessionId, sessionModelState(created), model, level);

								liveSession = {
									chatId: chatId ?? "",
									client,
									sessionId: created.sessionId,
									mcpServer,
									tempDir,
									selection,
									modelState,
									systemPrompt: effectiveSystemPrompt,
									toolSignature,
									offeredTools,
									hooks,
									syncedMessageCount: 0,
									latestContextWindow: undefined,
									idleTimer: null,
									cleanup,
								};
							} catch (setupError) {
								await cleanup();
								throw setupError;
							}
						} else if (liveSession.selection !== selection) {
							// Model or thinking level changed on a warm session: switch in place.
							liveSession.modelState = await applyAcpModel(liveSession.client, liveSession.sessionId, liveSession.modelState, model, level);
							liveSession.selection = selection;
						}

						activeClient = liveSession.client;
						activeSessionId = liveSession.sessionId;

						unsubscribeUpdate = liveSession.client.onUpdate((update: AcpSessionUpdate) => {
							if (stoppedForQuestion) return;
							if (update.sessionUpdate === "usage_update") {
								const size = typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0 ? update.size : undefined;
								if (size !== undefined) {
									latestContextWindow = size;
									if (liveSession) liveSession.latestContextWindow = size;
									if (currentAssistant) currentAssistant.cliContextWindow = size;
								}
								return;
							}

							if (update.sessionUpdate === "config_option_update") {
								const next = sessionOptionsUpdated(update);
								if (next && liveSession) liveSession.modelState = next;
								return;
							}

							if (update.sessionUpdate === "agent_thought_chunk") {
								const content = update.content as { type?: string; text?: string } | undefined;
								const text = content?.type === "text" ? content.text : undefined;
								if (!text) return;
								const msg = ensureAssistantMessage();
								textIndex = null;
								if (thinkingIndex === null) {
									thinkingIndex = msg.content.length;
									msg.content.push({ type: "thinking", thinking: "" });
								}
								const block = msg.content[thinkingIndex];
								if (block?.type === "thinking") {
									block.thinking += text;
									emit({ type: "message_update", message: msg, assistantMessageEvent: { type: "thinking_delta", contentIndex: thinkingIndex, delta: text, partial: msg } });
								}
								return;
							}

							if (update.sessionUpdate === "agent_message_chunk") {
								const content = update.content as { type?: string; text?: string } | undefined;
								const text = content?.type === "text" ? content.text : undefined;
								if (!text) return;
								const msg = ensureAssistantMessage();
								thinkingIndex = null;
								if (textIndex === null) {
									textIndex = msg.content.length;
									msg.content.push({ type: "text", text: "" });
								}
								const block = msg.content[textIndex];
								if (block?.type === "text") {
									receivedText = true;
									block.text += text;
									emit({ type: "message_update", message: msg, assistantMessageEvent: { type: "text_delta", contentIndex: textIndex, delta: text, partial: msg } });
								}
							}
						});

						// Send only new delta messages when reusing a warm session; full history on cold start.
						const resolvedPrompt = ensureNonEmptyAcpPrompt(
							promptBlocks ?? buildAcpPromptBlocks(state.messages),
						);

						const result = await liveSession.client.request<AcpPromptResult>("session/prompt", {
							sessionId: liveSession.sessionId,
							prompt: resolvedPrompt,
						});

						const reason = stoppedForQuestion
							? "stop"
							: aborted
								? "aborted"
								: (result?.stopReason && STOP_REASONS[result.stopReason]) || "stop";

						const blockedToolError = !stoppedForQuestion
							&& !aborted
							&& !receivedText
							&& !receivedToolCall
							&& deniedTools.length > 0;

						if (blockedToolError) {
							const blockedList = [...new Set(deniedTools)].join(", ");
							ensureAssistantMessage();
							flushAssistantMessage(
								"error",
								result?.usage,
								`Antigravity tried to run blocked non-LearnHarness tool(s) (${blockedList}) instead of LearnHarness MCP tools and ended the turn without a response.`,
							);
						} else if (currentAssistant && !stoppedForQuestion) {
							flushAssistantMessage(reason, result?.usage);
						} else if (result?.usage) {
							const lastAssistant = [...state.messages]
								.slice(initialCount)
								.reverse()
								.find((m): m is AssistantMessage => m.role === "assistant");
							if (lastAssistant) {
								const input = result.usage.inputTokens ?? 0;
								const output = (result.usage.outputTokens ?? 0) + (result.usage.thoughtTokens ?? 0);
								const cacheRead = result.usage.cachedReadTokens ?? 0;
								const cacheWrite = result.usage.cachedWriteTokens ?? 0;
								lastAssistant.usage = {
									input,
									output,
									cacheRead,
									cacheWrite,
									totalTokens: result.usage.totalTokens ?? (input + output + cacheRead + cacheWrite),
									cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
								};
								onUsage?.(lastAssistant.usage, `${model.provider}:${model.id}`);
							}
						}

						if (chatId && !aborted && !blockedToolError && !liveSession.client.isClosed) {
							liveSession.syncedMessageCount = state.messages.length;
							liveChatSessions.set(chatId, liveSession);
							scheduleSessionIdleExpiry(liveSession);
							shouldKeepAlive = true;
						}

						const newMessages = state.messages.slice(initialCount);
						const lastMessage = newMessages[newMessages.length - 1] ?? createAssistantSnapshot(model);
						emit({ type: "turn_end", message: lastMessage, toolResults: [] });
						emit({ type: "agent_end", messages: newMessages });
					} catch (error) {
						if (stoppedForQuestion) {
							if (chatId && liveSession && !liveSession.client.isClosed) {
								liveSession.syncedMessageCount = state.messages.length;
								liveChatSessions.set(chatId, liveSession);
								scheduleSessionIdleExpiry(liveSession);
								shouldKeepAlive = true;
							}
							const newMessages = state.messages.slice(initialCount);
							const lastMessage = newMessages[newMessages.length - 1] ?? createAssistantSnapshot(model);
							emit({ type: "turn_end", message: lastMessage, toolResults: [] });
							emit({ type: "agent_end", messages: newMessages });
						} else {
							const errMsg = error instanceof Error ? error.message : String(error);
							const msg = ensureAssistantMessage();
							flushAssistantMessage(aborted ? "aborted" : "error", undefined, errMsg);
							const newMessages = state.messages.slice(initialCount);
							emit({ type: "turn_end", message: msg, toolResults: [] });
							emit({ type: "agent_end", messages: newMessages });
						}
					} finally {
						unsubscribeUpdate?.();
						if (liveSession) liveSession.hooks.onPermissionDenied = undefined;
						activeClient = null;
						activeSessionId = null;
						if (liveSession && !shouldKeepAlive) {
							await liveSession.cleanup();
						}
					}
				};
			}

			return Reflect.get(target, prop, receiver);
		},
	});

	return proxy;
}
