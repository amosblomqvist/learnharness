import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Model,
	type SimpleStreamOptions,
	type StopReason,
	type StreamFunction,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

import packageMetadata from "../../../package.json" with { type: "json" };
import { externalCliEnv } from "../../core/auth-env.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { AcpClient, type AcpPromptResult, type AcpSessionUpdate } from "./acp-client.ts";
import { getAntigravityBinary } from "./binary.ts";
import { AntigravityError } from "./constants.ts";
import { antigravityLaunch, antigravitySignedIn } from "./profile.ts";
import { toAcpModelId } from "./provider.ts";
import { ensureNonEmptyAcpPrompt, toAcpPromptBlocks } from "./transcript.ts";

export type RunAntigravityOptions = { cwd: string; env: NodeJS.ProcessEnv };
export type RunAntigravity = (args: string[], options: RunAntigravityOptions) => ChildProcessWithoutNullStreams | null;

const STOP_REASONS: Record<string, Exclude<StopReason, "pending">> = {
	end_turn: "stop",
	stop_sequence: "stop",
	max_tokens: "length",
	max_turn_requests: "length",
	refusal: "error",
	cancelled: "aborted",
};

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

function defaultRunAntigravity(args: string[], options: RunAntigravityOptions): ChildProcessWithoutNullStreams | null {
	const binary = getAntigravityBinary();
	if (!binary) return null;
	// Existence check only; a stale sign-in still surfaces as agy's own auth error.
	if (!antigravitySignedIn()) throw new Error(AntigravityError.NotSignedIn);
	return spawn(binary, args, {
		cwd: options.cwd,
		env: options.env,
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
}

/**
 * Tool-free single-turn ACP stream for simple non-tool tasks (e.g., compaction,
 * side questions). Interactive tool-bearing chats run through the True ACP
 * Frontend (`createAcpFrontendAgent`) so `agy acp` owns the full agent loop
 * directly without any MCP tool-loop bridge.
 */
export function createAntigravityStream(runAgy: RunAntigravity = defaultRunAntigravity): StreamFunction<Api, SimpleStreamOptions> {
	return (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream => {
		const stream = createAssistantMessageEventStream();
		const output = createOutput(model);
		const tools = getCurrentTools(context.messages);
		const systemPrompt = getCurrentSystemPrompt(context.messages) ?? "";
		const acpModelId = toAcpModelId(model.id, options?.reasoning);

		let started = false;
		let finished = false;
		let textIndex: number | null = null;
		let thinkingIndex: number | null = null;

		const ensureStarted = () => {
			if (started) return;
			started = true;
			stream.push({ type: "start", partial: output });
		};

		const closeBlocks = () => {
			if (thinkingIndex !== null) {
				const block = output.content[thinkingIndex];
				if (block?.type === "thinking") {
					stream.push({ type: "thinking_end", contentIndex: thinkingIndex, content: block.thinking, partial: output });
				}
				thinkingIndex = null;
			}
			if (textIndex !== null) {
				const block = output.content[textIndex];
				if (block?.type === "text") {
					stream.push({ type: "text_end", contentIndex: textIndex, content: block.text, partial: output });
				}
				textIndex = null;
			}
		};

		const fail = (message: string, reason: "aborted" | "error") => {
			if (finished) return;
			closeBlocks();
			finished = true;
			output.stopReason = reason;
			output.errorMessage = message;
			stream.push({ type: "error", reason, error: output });
			stream.end();
		};

		const run = async () => {
			if (options?.signal?.aborted) {
				fail("Request was aborted", "aborted");
				return;
			}
			if (tools.length > 0) {
				fail("Antigravity (ACP) runs tool-enabled sessions through the ACP frontend, not a pi-ai tool-loop bridge.", "error");
				return;
			}

			const tempDir = await mkdtemp(join(tmpdir(), "lh-agy-"));
			let client: AcpClient | null = null;
			let acpSessionId: string | null = null;
			let cleaned = false;

			const cleanup = async () => {
				if (cleaned) return;
				cleaned = true;
				client?.close();
				await rm(tempDir, { recursive: true, force: true }).catch(() => {});
			};

			try {
				const launch = antigravityLaunch({ baseEnv: externalCliEnv() });
				const child = runAgy(launch.args, { cwd: tempDir, env: launch.env });
				if (!child) {
					fail(AntigravityError.NotInstalled, "error");
					await cleanup();
					return;
				}

				client = new AcpClient(child, () => false);
				const acpClient = client;

				const onAbort = () => {
					if (acpSessionId) acpClient.notify("session/cancel", { sessionId: acpSessionId });
					fail("Request was aborted", "aborted");
					void cleanup();
				};
				options?.signal?.addEventListener("abort", onAbort, { once: true });

				acpClient.onUpdate((update: AcpSessionUpdate) => {
					if (finished) return;
					if (update.sessionUpdate === "usage_update") {
						const size = typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0 ? update.size : undefined;
						if (size !== undefined) output.cliContextWindow = size;
						return;
					}
					if (update.sessionUpdate === "agent_thought_chunk") {
						const content = update.content as { type?: string; text?: string } | undefined;
						const text = content?.type === "text" ? content.text : undefined;
						if (!text) return;
						ensureStarted();
						if (textIndex !== null) closeBlocks();
						if (thinkingIndex === null) {
							thinkingIndex = output.content.length;
							output.content.push({ type: "thinking", thinking: "" });
							stream.push({ type: "thinking_start", contentIndex: thinkingIndex, partial: output });
						}
						const block = output.content[thinkingIndex];
						if (block?.type === "thinking") {
							block.thinking += text;
							stream.push({ type: "thinking_delta", contentIndex: thinkingIndex, delta: text, partial: output });
						}
						return;
					}
					if (update.sessionUpdate === "agent_message_chunk") {
						const content = update.content as { type?: string; text?: string } | undefined;
						const text = content?.type === "text" ? content.text : undefined;
						if (!text) return;
						ensureStarted();
						if (thinkingIndex !== null) closeBlocks();
						if (textIndex === null) {
							textIndex = output.content.length;
							output.content.push({ type: "text", text: "" });
							stream.push({ type: "text_start", contentIndex: textIndex, partial: output });
						}
						const block = output.content[textIndex];
						if (block?.type === "text") {
							block.text += text;
							stream.push({ type: "text_delta", contentIndex: textIndex, delta: text, partial: output });
						}
					}
				});

				await acpClient.request("initialize", {
					protocolVersion: 1,
					clientCapabilities: {},
					clientInfo: { name: packageMetadata.name, version: packageMetadata.version },
				});

				const sessionParams: Record<string, unknown> = { cwd: tempDir, mcpServers: [] };
				if (systemPrompt) {
					sessionParams._meta = { antigravity: { systemPrompt: { append: systemPrompt } } };
				}

				const created = await acpClient.request<{
					sessionId: string;
					models?: { currentModelId?: string };
				}>("session/new", sessionParams);
				acpSessionId = created.sessionId;

				if (created.models?.currentModelId !== acpModelId) {
					await acpClient.request("session/set_model", { sessionId: acpSessionId, modelId: acpModelId });
				}

				const result = await acpClient.request<AcpPromptResult>("session/prompt", {
					sessionId: acpSessionId,
					prompt: ensureNonEmptyAcpPrompt(toAcpPromptBlocks(context.messages)),
				});

				if (!finished) {
					ensureStarted();
					closeBlocks();
					if (result?.usage) {
						const input = result.usage.inputTokens ?? 0;
						const outputTokens = (result.usage.outputTokens ?? 0) + (result.usage.thoughtTokens ?? 0);
						const cacheRead = result.usage.cachedReadTokens ?? 0;
						const cacheWrite = result.usage.cachedWriteTokens ?? 0;
						output.usage = {
							input,
							output: outputTokens,
							cacheRead,
							cacheWrite,
							totalTokens: result.usage.totalTokens ?? (input + outputTokens + cacheRead + cacheWrite),
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
						};
					}
					const reason = (result?.stopReason && STOP_REASONS[result.stopReason]) || "stop";
					finished = true;
					output.stopReason = reason;
					if (reason === "error" || reason === "aborted") {
						output.errorMessage = reason === "aborted" ? "Request was aborted" : "The model refused to complete the request";
						stream.push({ type: "error", reason, error: output });
					} else {
						stream.push({ type: "done", reason, message: output });
					}
					stream.end();
				}
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				fail(msg, options?.signal?.aborted ? "aborted" : "error");
			} finally {
				await cleanup();
			}
		};

		void run();
		return stream;
	};
}

export const streamAntigravity: StreamFunction<Api, SimpleStreamOptions> = createAntigravityStream();
