import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAssistantMessageEventStream, type Api, type AssistantMessageEventStream, type Model, type SimpleStreamOptions, type StreamFunction, type TranscriptContext } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

import packageMetadata from "../../../package.json" with { type: "json" };
import { externalCliEnv } from "../../core/auth-env.ts";
import { markUnadmittedUsage } from "../subscription-request-cycle.ts";
import { ACP_ARGS, acpStopReason, acpUsage, createAssistantSnapshot, defaultRunAcp, type RunAcpBinary, type RunAcpBinaryOptions } from "./acp-agent.ts";
import { AcpClient, type AcpPromptResult } from "./acp-client.ts";
import { AntigravityError } from "./constants.ts";
import { assertAntigravityRuntime } from "./installation.ts";
import { selectAntigravityModel } from "./model-selection.ts";
import { ensureNonEmptyAcpPrompt, toAcpPromptBlocks } from "./transcript.ts";

export type RunAntigravityOptions = RunAcpBinaryOptions;
export type RunAntigravity = RunAcpBinary;

/** Tool-free requests (side questions, compaction, etc.) do not need a native
 * MCP frontend. The stream still uses the same official AGY ACP protocol. */
export function createAntigravityStream(runAgy: RunAntigravity = defaultRunAcp): StreamFunction<Api, SimpleStreamOptions> {
	return (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream => {
		const stream = createAssistantMessageEventStream();
		const output = createAssistantSnapshot(model);
		const signal = options?.signal;
		let started = false;
		let dispatched = false;
		let currentIndex: number | undefined;
		const ensureStarted = () => { if (!started) { started = true; stream.push({ type: "start", partial: output }); } };
		const finishBlock = () => {
			if (currentIndex === undefined) return;
			const block = output.content[currentIndex];
			if (block?.type === "text") stream.push({ type: "text_end", contentIndex: currentIndex, content: block.text, partial: output });
			if (block?.type === "thinking") stream.push({ type: "thinking_end", contentIndex: currentIndex, content: block.thinking, partial: output });
			currentIndex = undefined;
		};
		const run = async () => {
			let tempDir: string | undefined;
			let client: AcpClient | undefined;
			let sessionId: string | undefined;
			const onAbort = () => {
				if (sessionId) client?.notify("session/cancel", { sessionId });
				client?.close();
			};
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				signal?.throwIfAborted();
				if (getCurrentTools(context.messages).length) throw new Error("Antigravity (ACP) runs tool-enabled sessions through its native frontend.");
				tempDir = await mkdtemp(join(tmpdir(), "lh-agy-"));
				signal?.throwIfAborted();
				const child = runAgy([...ACP_ARGS], { cwd: tempDir, env: externalCliEnv() });
				if (!child) throw new Error(AntigravityError.NotInstalled);
				client = new AcpClient(child);
				const initialized = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: packageMetadata.name, version: packageMetadata.version } }, { signal, timeoutMs: 90_000 });
				assertAntigravityRuntime(initialized);
				const systemPrompt = getCurrentSystemPrompt(context.messages) ?? "";
				const created = await client.request<{ sessionId?: string }>("session/new", { cwd: tempDir, mcpServers: [], ...(systemPrompt ? { _meta: { antigravity: { systemPrompt: { append: systemPrompt } } } } : {}) }, { signal, timeoutMs: 90_000 });
				if (!created?.sessionId || typeof created.sessionId !== "string") throw new Error("agy acp returned no session id");
				sessionId = created.sessionId;
				await selectAntigravityModel(client, created, model.id, options?.reasoning, { signal });
				client.onUpdate((update, id) => {
					if (id !== sessionId || signal?.aborted || !dispatched) return;
					if (update.sessionUpdate === "usage_update") {
						if (typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0) output.cliContextWindow = update.size;
						if (typeof update.used === "number" && Number.isSafeInteger(update.used) && update.used > 0) output.cliContextUsed = update.used;
						return;
					}
					if (update.sessionUpdate !== "agent_thought_chunk" && update.sessionUpdate !== "agent_message_chunk") return;
					const content = update.content as { type?: string; text?: unknown } | undefined;
					if (content?.type !== "text" || typeof content.text !== "string" || !content.text) return;
					ensureStarted();
					const type = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
					if (currentIndex !== undefined && output.content[currentIndex]?.type !== type) finishBlock();
					if (currentIndex === undefined) {
						currentIndex = output.content.length;
						output.content.push(type === "text" ? { type, text: "" } : { type, thinking: "" });
						stream.push({ type: type === "text" ? "text_start" : "thinking_start", contentIndex: currentIndex, partial: output });
					}
					const block = output.content[currentIndex];
					if (block?.type === "text") block.text += content.text;
					else if (block?.type === "thinking") block.thinking += content.text;
					stream.push({ type: type === "text" ? "text_delta" : "thinking_delta", contentIndex: currentIndex, delta: content.text, partial: output });
				});
				signal?.throwIfAborted();
				dispatched = true;
				const result = await client.request<AcpPromptResult>("session/prompt", { sessionId, prompt: ensureNonEmptyAcpPrompt(toAcpPromptBlocks(context.messages)) }, { signal });
				ensureStarted();
				finishBlock();
				if (result?.usage) output.usage = acpUsage(result.usage);
				output.stopReason = signal?.aborted ? "aborted" : acpStopReason(result?.stopReason);
				if (output.stopReason === "error" || output.stopReason === "aborted") {
					output.errorMessage = output.stopReason === "aborted" ? "Request was aborted" : "Antigravity did not complete the request";
					stream.push({ type: "error", reason: output.stopReason, error: output });
				} else stream.push({ type: "done", reason: output.stopReason, message: output });
			} catch (error) {
				finishBlock();
				if (!dispatched) markUnadmittedUsage(output.usage);
				output.stopReason = signal?.aborted ? "aborted" : "error";
				output.errorMessage = error instanceof Error ? error.message : String(error);
				stream.push({ type: "error", reason: output.stopReason, error: output });
			} finally {
				signal?.removeEventListener("abort", onAbort);
				const stopped = client ? await client.closeAndWait() : true;
				if (tempDir && stopped) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
				stream.end();
			}
		};
		void run();
		return stream;
	};
}

export const streamAntigravity: StreamFunction<Api, SimpleStreamOptions> = createAntigravityStream();
