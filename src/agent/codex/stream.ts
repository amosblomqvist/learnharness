import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type JsonObject, type SimpleStreamOptions, type StreamFunction, type ToolCall } from "@earendil-works/pi-ai";
import type { LocalCliOptions } from "../../core/local-cli.ts";
import { localCliOptions } from "../local-cli-options.ts";
import { toClaudeInput } from "../claude-code/transcript.ts";
import { CodexClient, codexBinary, type CodexRunner, type RpcMessage } from "./client.ts";

/** Restrict native execution independently of prompt wording. Internal plan
 * tools may remain; patch attempts are confined by read-only + denied approvals. */
export function codexThreadOptions(options: LocalCliOptions, cwd: string, mcpNames: string[] = []) {
	const native = options.nativeTools === true;
	const disabled = ["apps", "connectors", "plugins", "plugin_hooks", "codex_hooks", "memory_tool", "multi_agent", "multi_agent_v2", "collab", "browser_use", "computer_use", "image_generation", "shell_tool", "view_image", "search_tool", "web_search", "shell_snapshot"];
	return {
		cwd: native && options.cwd ? options.cwd : cwd,
		ephemeral: true,
		approvalPolicy: "never",
		sandbox: native ? options.sandbox ?? "read-only" : "read-only",
		config: {
			...(!native ? Object.fromEntries(disabled.map(name => [`features.${name}`, false])) : {}),
			...(!native ? { web_search: "disabled", "skills.config": [], "features.skip_host_skill_discovery": true, "features.external_agent_memory_import": false } : {}),
			...Object.fromEntries(mcpNames.map(name => [`mcp_servers.${JSON.stringify(name)}.enabled`, false])),
			...(native && options.additionalDirectories?.length ? { "sandbox_workspace_write.writable_roots": options.additionalDirectories } : {}),
		},
	};
}

export function createCodexStream(runner?: CodexRunner): StreamFunction<Api, SimpleStreamOptions> {
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const cli = localCliOptions("codex-cli");
		const output: AssistantMessage & { cliContextWindow?: number } = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], stopReason: "pending", timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
		void (async () => {
			let client: CodexClient | undefined;
			let scratch: string | undefined;
			let settled = false;
			let resolveTurn!: () => void;
			let rejectTurn!: (error: Error) => void;
			const completed = new Promise<void>((resolve, reject) => { resolveTurn = resolve; rejectTurn = reject; });
			// A startup error can settle before the turn wait is reached.
			void completed.catch(() => {});
			const fail = (error: Error) => { if (!settled) { settled = true; rejectTurn(error); } };
			const abort = () => { fail(new Error("Request was aborted")); void client?.close(); };
			options?.signal?.addEventListener("abort", abort, { once: true });
			try {
				options?.signal?.throwIfAborted();
				const binary = codexBinary();
				if (!binary && !runner) throw new Error("Codex executable not found");
				scratch = await mkdtemp(join(tmpdir(), "lh-codex-turn-"));
				options?.signal?.throwIfAborted();
				client = new CodexClient(binary ?? "codex", scratch, runner);
				client.onError = fail;
				await client.initialize();
				// Read only names; never print or persist the CLI's private configuration.
				const configuration = await client.request<{ config?: { mcp_servers?: Record<string, unknown> } }>("config/read", { includeLayers: false });
				const input = toClaudeInput(context.messages);
				const thread = await client.request<{ thread: { id: string } }>("thread/start", {
					...codexThreadOptions(cli, scratch, Object.keys(configuration.config?.mcp_servers ?? {})),
					model: model.id,
					allowProviderModelFallback: false,
					baseInstructions: input.systemPrompt,
					dynamicTools: input.tools.map(tool => ({ type: "function", name: tool.name, description: tool.description, inputSchema: tool.parameters })),
				});
				if (!thread?.thread?.id) throw new Error("Codex returned no thread ID");
				const indexes = new Map<string, number>();
				let admittedCall: ToolCall | undefined;
				client.onMessage = (message: RpcMessage) => {
					if (settled) return;
					const params = message.params ?? {};
					if (params.threadId !== undefined && params.threadId !== thread.thread.id) return;
					if (message.id !== undefined && message.method) {
						if (message.method === "item/tool/call") {
							if (typeof params.callId !== "string" || (params.namespace !== undefined && params.namespace !== null) || !input.tools.some(tool => tool.name === params.tool) || !params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments)) { fail(new Error("Codex requested an invalid or undeclared LearnHarness tool")); return; }
							admittedCall = { type: "toolCall", id: params.callId, name: params.tool as string, arguments: params.arguments as JsonObject };
							settled = true; resolveTurn();
						} else if (message.method.endsWith("/requestApproval")) {
							client!.send({ id: message.id, result: message.method === "item/permissions/requestApproval" ? { permissions: {}, scope: "turn" } : { decision: "decline" } });
						} else {
							client!.send({ id: message.id, error: { code: -32601, message: "This interaction is not supported by LearnHarness. Use LearnHarness tools." } });
						}
						return;
					}
					if (message.method === "item/agentMessage/delta" || message.method === "item/reasoning/summaryTextDelta") {
						if (typeof params.delta !== "string") return;
						const thinking = message.method === "item/reasoning/summaryTextDelta";
						const key = `${params.itemId}:${thinking ? "thinking" : "text"}`;
						let index = indexes.get(key);
						if (index === undefined) {
							index = output.content.length; indexes.set(key, index);
							output.content.push(thinking ? { type: "thinking", thinking: "" } : { type: "text", text: "" });
							stream.push({ type: thinking ? "thinking_start" : "text_start", contentIndex: index, partial: output });
						}
						const block = output.content[index]!;
						if (block.type === "text") block.text += params.delta;
						if (block.type === "thinking") block.thinking += params.delta;
						stream.push({ type: thinking ? "thinking_delta" : "text_delta", contentIndex: index, delta: params.delta, partial: output });
					} else if (message.method === "thread/tokenUsage/updated") {
						const usage = params.tokenUsage as { total?: { inputTokens?: number; cachedInputTokens?: number; outputTokens?: number; totalTokens?: number }; modelContextWindow?: number } | undefined;
						const total = usage?.total;
						if (total) {
							const tokens = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
							output.usage.cacheRead = tokens(total.cachedInputTokens);
							output.usage.input = Math.max(0, tokens(total.inputTokens) - output.usage.cacheRead);
							output.usage.output = tokens(total.outputTokens);
							output.usage.totalTokens = tokens(total.totalTokens);
							if (tokens(usage?.modelContextWindow)) output.cliContextWindow = usage!.modelContextWindow;
						}
					} else if (message.method === "turn/completed") {
						const turn = params.turn as { status?: string; error?: { message?: string } } | undefined;
						if (turn?.status !== "completed") fail(new Error(turn?.error?.message ?? "Codex did not complete the turn"));
						else { settled = true; resolveTurn(); }
					} else if (message.method === "error" && params.willRetry !== true) fail(new Error("Codex reported a runtime error"));
				};
				stream.push({ type: "start", partial: output });
				await client.request("turn/start", { threadId: thread.thread.id, effort: options?.reasoning ?? null, input: input.userContent.map(block => block.type === "text" ? { type: "text", text: block.text, text_elements: [] } : { type: "image", url: `data:${block.source.media_type};base64,${block.source.data}` }) });
				await completed;
				// Retire the native process before handing executable intent to Pi.
				// The next step replays LearnHarness's authoritative transcript, including images.
				await client.close();
				options?.signal?.throwIfAborted();
				for (const [contentIndex, block] of output.content.entries()) {
					if (block.type === "text") stream.push({ type: "text_end", contentIndex, content: block.text, partial: output });
					if (block.type === "thinking") stream.push({ type: "thinking_end", contentIndex, content: block.thinking, partial: output });
				}
				if (admittedCall) {
					const contentIndex = output.content.length; output.content.push(admittedCall);
					stream.push({ type: "toolcall_start", contentIndex, partial: output });
					stream.push({ type: "toolcall_end", contentIndex, toolCall: admittedCall, partial: output });
				}
				output.stopReason = admittedCall ? "toolUse" : "stop";
			} catch (error) {
				output.stopReason = options?.signal?.aborted ? "aborted" : "error";
				output.errorMessage = error instanceof Error ? error.message : "Codex request failed";
			} finally {
				options?.signal?.removeEventListener("abort", abort);
				try {
					await client?.close();
					if (scratch) await rm(scratch, { recursive: true, force: true });
				} catch {
					output.stopReason = "error"; output.errorMessage = "Codex process cleanup failed";
				}
				if (output.stopReason === "error" || output.stopReason === "aborted") stream.push({ type: "error", reason: output.stopReason, error: output });
				else stream.push({ type: "done", reason: output.stopReason === "toolUse" ? "toolUse" : "stop", message: output });
				stream.end();
			}
		})();
		return stream;
	};
}

export const streamCodex = createCodexStream();
