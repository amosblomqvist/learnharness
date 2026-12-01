import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Agent, AgentEvent, AgentMessage, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, JsonObject, Message, Model, StopReason, ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";

import packageMetadata from "../../../package.json" with { type: "json" };
import { externalCliEnv } from "../../core/auth-env.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import { AcpClient, type AcpPromptResult, type AcpSessionUpdate } from "./acp-client.ts";
import { getAntigravityBinary } from "./binary.ts";
import { AntigravityError } from "./constants.ts";
import { createDirectMcpServer, type DirectMcpServer } from "./mcp-server.ts";
import { toAcpModelId } from "./provider.ts";
import { toAcpPromptBlocks } from "./transcript.ts";

export type RunAcpBinaryOptions = { cwd: string; env: NodeJS.ProcessEnv };
export type RunAcpBinary = (args: string[], options: RunAcpBinaryOptions) => ChildProcessWithoutNullStreams | null;

const STOP_REASONS: Record<string, StopReason> = {
	end_turn: "stop",
	stop_sequence: "stop",
	max_tokens: "length",
	max_turn_requests: "length",
	refusal: "error",
	cancelled: "aborted",
};

function defaultRunAcp(args: string[], options: RunAcpBinaryOptions): ChildProcessWithoutNullStreams | null {
	const binary = getAntigravityBinary();
	if (!binary) return null;
	return spawn(binary, args, {
		cwd: options.cwd,
		env: options.env,
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
}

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
 * True ACP Frontend Adapter for LearnHarness.
 *
 * Unlike a `pi-ai` StreamFunction bridge that pauses `agy` on every tool call
 * to drive `pi-agent-core`'s loop, this adapter lets the unmodified `agy acp`
 * binary own the entire agent loop end-to-end. LearnHarness acts purely as:
 *   1. An ACP frontend rendering `session/update` events onto the UI stream
 *   2. A standard MCP server (`createDirectMcpServer`) that executes
 *      LearnHarness's domain tools directly and returns results to `agy`.
 */
export function createAcpFrontendAgent(
	base: Agent,
	onUsage?: (usage: AssistantMessage["usage"], model: string) => void,
	runAcp: RunAcpBinary = defaultRunAcp,
): Agent {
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
					const acpModelId = toAcpModelId(model.id, state.thinkingLevel === "off" ? undefined : state.thinkingLevel);
					const tools = state.tools ?? [];
					const systemPrompt = state.systemPrompt ?? "";
					const initialCount = state.messages.length;

					const tempDir = await mkdtemp(join(tmpdir(), "lh-agy-acp-"));
					let mcpServer: DirectMcpServer | null = null;
					let client: AcpClient | null = null;
					let currentAssistant: (AssistantMessage & Pick<LhMessage, "cliContextWindow">) | null = null;
					let thinkingIndex: number | null = null;
					let textIndex: number | null = null;
					let latestContextWindow: number | undefined;
					let stoppedForQuestion = false;
					let cleaned = false;

					const cleanup = async () => {
						if (cleaned) return;
						cleaned = true;
						activeClient = null;
						activeSessionId = null;
						client?.close();
						if (mcpServer) await mcpServer.close().catch(() => {});
						await rm(tempDir, { recursive: true, force: true }).catch(() => {});
					};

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

					emit({ type: "agent_start" });
					emit({ type: "turn_start" });

					try {
						if (tools.length > 0) {
							mcpServer = await createDirectMcpServer(tools, {
								onToolStart: (toolCallId: string, toolName: string, args: JsonObject) => {
									if (stoppedForQuestion) return;
									const msg = ensureAssistantMessage();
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
										// Mirror LearnHarness's makeQuestionStopper: end the turn cleanly once
										// a learner-facing question/problem is posed so the question card mounts
										// immediately and `agy` does not continue with extra tool calls or prose.
										stoppedForQuestion = true;
										if (client && activeSessionId) {
											client.notify("session/cancel", { sessionId: activeSessionId });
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
							});
						}

						const child = runAcp(
							[
								"acp",
								"--stdio",
								"--include-default-customizations=false",
								"--dangerously-skip-permissions",
							],
							{ cwd: tempDir, env: externalCliEnv() },
						);
						if (!child) {
							throw new Error(AntigravityError.NotInstalled);
						}

						client = new AcpClient(child);
						activeClient = client;

						client.onUpdate((update: AcpSessionUpdate) => {
							if (stoppedForQuestion) return;
							if (update.sessionUpdate === "usage_update") {
								const size = typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0 ? update.size : undefined;
								if (size !== undefined) {
									latestContextWindow = size;
									if (currentAssistant) currentAssistant.cliContextWindow = size;
								}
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
									block.text += text;
									emit({ type: "message_update", message: msg, assistantMessageEvent: { type: "text_delta", contentIndex: textIndex, delta: text, partial: msg } });
								}
							}
						});

						await client.request("initialize", {
							protocolVersion: 1,
							clientCapabilities: {},
							clientInfo: { name: packageMetadata.name, version: packageMetadata.version },
						});

						const sessionParams: Record<string, unknown> = {
							cwd: tempDir,
							mcpServers: mcpServer ? [mcpServer.mcpServer] : [],
						};
						if (systemPrompt) {
							sessionParams._meta = {
								antigravity: {
									systemPrompt: { append: systemPrompt },
								},
							};
						}

						const created = await client.request<{ sessionId: string }>("session/new", sessionParams);
						activeSessionId = created.sessionId;

						await client.request("session/set_model", {
							sessionId: created.sessionId,
							modelId: acpModelId,
						});

						const promptBlocks = toAcpPromptBlocks(state.messages as unknown as readonly Message[]);
						const result = await client.request<AcpPromptResult>("session/prompt", {
							sessionId: created.sessionId,
							prompt: promptBlocks,
						});

						const reason = stoppedForQuestion
							? "stop"
							: aborted
								? "aborted"
								: (result?.stopReason && STOP_REASONS[result.stopReason]) || "stop";

						if (currentAssistant && !stoppedForQuestion) {
							flushAssistantMessage(reason, result?.usage);
						} else if (result?.usage) {
							// Attach final usage to the last assistant message if tools finished without trailing text.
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

						const newMessages = state.messages.slice(initialCount);
						const lastMessage = newMessages[newMessages.length - 1] ?? createAssistantSnapshot(model);
						emit({ type: "turn_end", message: lastMessage, toolResults: [] });
						emit({ type: "agent_end", messages: newMessages });
					} catch (error) {
						if (stoppedForQuestion) {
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
						await cleanup();
					}
				};
			}

			return Reflect.get(target, prop, receiver);
		},
	});

	return proxy;
}
