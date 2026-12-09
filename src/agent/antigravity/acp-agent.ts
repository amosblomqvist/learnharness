import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { Agent, AgentContext, AgentEvent, AgentMessage, AgentState, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, ImageContent, Model, StopReason, ToolResultMessage } from "@earendil-works/pi-ai";

import packageMetadata from "../../../package.json" with { type: "json" };
import { externalCliEnv } from "../../core/auth-env.ts";
import type { AntigravityResumeReference } from "../../core/antigravity-resume.ts";
import { danglingQuestionOf, toLlmMessages, type LhMessage } from "../../core/native-messages.ts";
import { QUESTION_TOOLS } from "../../core/pending.ts";
import { markUnadmittedUsage } from "../subscription-request-cycle.ts";
import { AcpClient, type AcpContentBlock, type AcpPromptResult, type AcpUsage } from "./acp-client.ts";
import { getAntigravityBinary } from "./binary.ts";
import { AntigravityError } from "./constants.ts";
import { assertAntigravityRuntime } from "./installation.ts";
import { ACP_MCP_SERVER_NAME, createDirectMcpServer, type DirectMcpServer } from "./mcp-server.ts";
import { selectAntigravityModel } from "./model-selection.ts";
import { ensureNonEmptyAcpPrompt, hasAcpPromptContent, toAcpPromptBlocks } from "./transcript.ts";

export type RunAcpBinaryOptions = { cwd: string; env: NodeJS.ProcessEnv };
export type RunAcpBinary = (args: string[], options: RunAcpBinaryOptions) => ChildProcessWithoutNullStreams | null;

const SESSION_IDLE_MS = 15 * 60_000;
const CANCEL_GRACE_MS = 5_000;
export const ACP_ARGS = ["acp", "--stdio", "--include-default-customizations=false", "--sandbox"];

export function acpStopReason(reason: string | undefined): Exclude<StopReason, "pending" | "toolUse"> {
	switch (reason) {
		case "end_turn": case "stop_sequence": return "stop";
		case "max_tokens": case "max_turn_requests": return "length";
		case "cancelled": return "aborted";
		default: return "error";
	}
}

export function defaultRunAcp(args: string[], options: RunAcpBinaryOptions): ChildProcessWithoutNullStreams | null {
	const binary = getAntigravityBinary();
	return binary ? spawn(binary, args, { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }) : null;
}

export function createAssistantSnapshot(model: Model<Api>): AssistantMessage & Pick<LhMessage, "cliContextWindow" | "cliContextUsed"> {
	return {
		role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "pending", timestamp: Date.now(),
	};
}

export function acpUsage(usage: AcpUsage): AssistantMessage["usage"] {
	const input = usage.inputTokens ?? 0;
	const output = (usage.outputTokens ?? 0) + (usage.thoughtTokens ?? 0);
	const cacheRead = usage.cachedReadTokens ?? 0;
	const cacheWrite = usage.cachedWriteTokens ?? 0;
	return { input, output, cacheRead, cacheWrite, totalTokens: usage.totalTokens ?? (input + output + cacheRead + cacheWrite), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

export function buildAcpPromptBlocks(messages: readonly AgentMessage[]): AcpContentBlock[] {
	return toAcpPromptBlocks(toLlmMessages(messages));
}

/** Only explicitly identified LearnHarness MCP tools may receive permission. */
export function isLearnHarnessPermissionRequest(params: Record<string, unknown>): boolean {
	const toolCall = params.toolCall as { name?: unknown; title?: unknown } | undefined;
	const prefix = `mcp_${ACP_MCP_SERVER_NAME}_`;
	if (typeof toolCall?.name === "string") return toolCall.name.startsWith(prefix);
	return typeof toolCall?.title === "string" && toolCall.title.startsWith(`Run ${prefix}`);
}

interface LiveAcpChatSession {
	client: AcpClient;
	sessionId: string;
	mcp: DirectMcpServer | null;
	modelId: string;
	thinkingLevel: ThinkingLevel;
	systemPrompt: string;
	toolSignature: string;
	/** The run's expected canonical model-facing content, before disk settlement. */
	expected?: AgentMessage[];
	/** Set only by the owner after canonical settlement succeeds. */
	committed?: AgentMessage[];
	pendingQuestion?: { toolCallId: string; tool: string };
	idleTimer?: ReturnType<typeof setTimeout>;
	idleWatch?: () => void;
	cleanup(): Promise<void>;
}

const LIVE_SESSIONS_KEY = Symbol.for("lh.antigravity.live-acp-sessions");
const RETIRING_SESSIONS_KEY = Symbol.for("lh.antigravity.retiring-acp-sessions");
const UNSAFE_SESSIONS_KEY = Symbol.for("lh.antigravity.unsynchronized-acp-sessions");
const globalSessions = globalThis as typeof globalThis & { [LIVE_SESSIONS_KEY]?: Map<string, LiveAcpChatSession>; [RETIRING_SESSIONS_KEY]?: Map<string, Promise<boolean>>; [UNSAFE_SESSIONS_KEY]?: Map<string, string> };
const liveChatSessions = globalSessions[LIVE_SESSIONS_KEY] ??= new Map();
const retiringSessions = globalSessions[RETIRING_SESSIONS_KEY] ??= new Map();
const unsafeSessions = globalSessions[UNSAFE_SESSIONS_KEY] ??= new Map();

function canonicalMessages(messages: readonly AgentMessage[]): AgentMessage[] {
	return messages.filter(message => message.role !== "system");
}
function equalProjection(a: readonly AgentMessage[], b: readonly AgentMessage[]): boolean {
	return isDeepStrictEqual(toLlmMessages(canonicalMessages(a)), toLlmMessages(canonicalMessages(b)));
}

function projectionFingerprint(session: Pick<LiveAcpChatSession, "modelId" | "thinkingLevel" | "systemPrompt" | "toolSignature">, messages: readonly AgentMessage[]): string {
	const encoded = JSON.stringify({ version: 1, model: session.modelId, thinking: session.thinkingLevel, prompt: session.systemPrompt, tools: session.toolSignature, messages: toLlmMessages(canonicalMessages(messages)) }, (_key, value) => {
		if (value && typeof value === "object" && !Array.isArray(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
		return value;
	});
	return createHash("sha256").update(encoded).digest("hex");
}

export function commitLiveAcpSession(chatId: string, messages: readonly AgentMessage[]): AntigravityResumeReference | undefined {
	const session = liveChatSessions.get(chatId);
	if (!session?.expected) return;
	const canonical = canonicalMessages(messages);
	if (!equalProjection(session.expected, canonical)) {
		void session.cleanup();
		return;
	}
	session.committed = structuredClone(canonical);
	session.expected = undefined;
	return { sessionId: session.sessionId, messageCount: canonical.length, fingerprint: projectionFingerprint(session, canonical) };
}

export async function closeLiveAcpSession(chatId: string): Promise<void> {
	await liveChatSessions.get(chatId)?.cleanup();
	await retiringSessions.get(chatId);
}

function reusableDelta(session: LiveAcpChatSession, messages: readonly AgentMessage[]): AgentMessage[] | null {
	if (!session.committed || session.client.isClosed) return null;
	const canonical = canonicalMessages(messages);
	const prefix = canonical.slice(0, session.committed.length);
	if (!equalProjection(session.committed, prefix)) return null;
	return synchronizedDelta(prefix, canonical.slice(prefix.length), session.pendingQuestion);
}

function synchronizedDelta(prefix: AgentMessage[], delta: AgentMessage[], pendingQuestion: LiveAcpChatSession["pendingQuestion"]): AgentMessage[] | null {
	if (delta.some(message => message.role === "assistant" || (message.role === "custom" && (message as LhMessage & { customType?: string }).customType === "compaction"))) return null;
	const results = delta.filter(message => message.role === "toolResult");
	// A question's acknowledged MCP call was already delivered to AGY; only
	// the actual, occurrence-bound learner result may enter its next prompt.
	if (pendingQuestion) {
		const pending = danglingQuestionOf(prefix as LhMessage[]);
		if (!pending || pending.toolCallId !== pendingQuestion.toolCallId || pending.tool !== pendingQuestion.tool) return null;
		if (results.length !== 1 || !results.some(message => message.toolCallId === pending.toolCallId && message.toolName === pending.tool && !message.isError && message.details != null)) return null;
	} else if (results.length) return null;
	return hasAcpPromptContent(buildAcpPromptBlocks(delta)) ? delta : null;
}

export interface AcpFrontendOptions {
	chatId?: string;
	onUsage?: (usage: AssistantMessage["usage"], model: string) => void;
	runAcp?: RunAcpBinary;
	/** Permit for each native inference span. Local MCP execution does not hold it. */
	acquireRequest?: (signal: AbortSignal) => Promise<() => void>;
	resume?: AntigravityResumeReference;
	invalidateResume?: () => void;
	normalizeAssistant?: (message: AssistantMessage) => AssistantMessage;
	onPromptDispatched?: (messages: readonly AgentMessage[]) => void;
}

type Listener = (event: AgentEvent, signal: AbortSignal) => void | Promise<void>;

/** Native ACP owns model scheduling. The wrapper uses only Pi's public state,
 * hooks and event contract, and owns its own queues/liveness. No Pi agent loop
 * is run in parallel with AGY. */
export function createAcpFrontendAgent(base: Agent, onUsageOrOpts?: ((usage: AssistantMessage["usage"], model: string) => void) | AcpFrontendOptions, runAcpArg?: RunAcpBinary): Agent {
	const opts: AcpFrontendOptions = typeof onUsageOrOpts === "function" ? { onUsage: onUsageOrOpts, runAcp: runAcpArg } : onUsageOrOpts ?? {};
	const { chatId, onUsage, acquireRequest } = opts;
	const runAcp = opts.runAcp ?? defaultRunAcp;
	let resumeReference = opts.resume;
	const listeners = new Set<Listener>();
	const steering: AgentMessage[] = [];
	const followUps: AgentMessage[] = [];
	let active: { controller: AbortController; done: Promise<void>; steer: () => void } | undefined;
	let streamingMessage: AgentMessage | undefined;
	let errorMessage: string | undefined;
	const pendingToolCalls = new Set<string>();
	const state = new Proxy(base.state, {
		get(target, prop) {
			switch (prop) {
				case "isStreaming": return !!active;
				case "streamingMessage": return streamingMessage;
				case "errorMessage": return errorMessage;
				case "pendingToolCalls": return pendingToolCalls;
				default: return Reflect.get(target, prop, target);
			}
		},
		set(target, prop, value) { return Reflect.set(target, prop, value, target); },
	});
	const drain = (queue: AgentMessage[], mode: "all" | "one-at-a-time") => queue.splice(0, mode === "all" ? queue.length : 1);
	const context = (): AgentContext => ({ messages: [...state.messages], tools: [...state.tools] });

	const run = async (input: AgentMessage[], signal: AbortSignal, registerSteer: (callback: () => void) => void) => {
		const initialCount = state.messages.length;
		let model = state.model as Model<Api>;
		let level = state.thinkingLevel;
		let live: LiveAcpChatSession | undefined;
		let current: ReturnType<typeof createAssistantSnapshot> | undefined;
		let blockIndex: number | undefined;
		let contextWindow: number | undefined;
		let contextUsed: number | undefined;
		let toolAssistant: AssistantMessage | undefined;
		let pendingQuestion: LiveAcpChatSession["pendingQuestion"];
		let appStopped = false;
		let lateWork = false;
		let turnOpen = false;
		let dispatched = false;
		let promptAdmitted = false;
		let keepAlive = false;
		let releasePermit: (() => void) | undefined;
		let cancelTimer: ReturnType<typeof setTimeout> | undefined;
		let unsubscribe: (() => void) | undefined;
		let detachClose: (() => void) | undefined;
		let updateTail = Promise.resolve();
		let updateError: unknown;
		let steeringTask: Promise<void> | undefined;
		let inTool = false;
		let terminal = false;
		const bufferedUpdates: Array<() => void> = [];
		const connection = new AbortController();
		let latest: Promise<AcpPromptResult> | undefined;
		const outstanding = new Set<Promise<AcpPromptResult>>();
		const serialize = <T>(work: () => Promise<T>): Promise<T> => {
			const task = updateTail.then(work);
			updateTail = task.then(() => {}, error => { updateError = error; live?.client.close(); });
			return task;
		};
		const promptUsages: AcpUsage[] = [];
		const emit = async (event: AgentEvent) => {
			switch (event.type) {
				case "message_start": case "message_update": streamingMessage = event.message; break;
				case "message_end": streamingMessage = undefined; state.messages.push(event.message); break;
				case "tool_execution_start": pendingToolCalls.add(event.toolCallId); break;
				case "tool_execution_end": pendingToolCalls.delete(event.toolCallId); break;
				case "turn_end": if (event.message.role === "assistant" && event.message.stopReason === "error") errorMessage = event.message.errorMessage; break;
			}
			for (const listener of listeners) await listener(event, signal);
		};
		const append = async (message: AgentMessage) => { await emit({ type: "message_start", message }); await emit({ type: "message_end", message }); };
		const startTurn = async () => { if (!turnOpen) { turnOpen = true; await emit({ type: "turn_start" }); } };
		const ensureAssistant = async () => {
			if (!current) {
				await startTurn();
				current = createAssistantSnapshot(model);
				if (contextWindow !== undefined) current.cliContextWindow = contextWindow;
				if (contextUsed !== undefined) current.cliContextUsed = contextUsed;
				await emit({ type: "message_start", message: current });
			}
			return current;
		};
		const finishBlock = async () => {
			if (!current || blockIndex === undefined) return;
			const block = current.content[blockIndex];
			if (block?.type === "text") await emit({ type: "message_update", message: current, assistantMessageEvent: { type: "text_end", contentIndex: blockIndex, content: block.text, partial: current } });
			if (block?.type === "thinking") await emit({ type: "message_update", message: current, assistantMessageEvent: { type: "thinking_end", contentIndex: blockIndex, content: block.thinking, partial: current } });
			blockIndex = undefined;
		};
		const flushAssistant = async (reason: StopReason, error?: string, usage?: AcpUsage) => {
			const assistant = await ensureAssistant();
			await finishBlock();
			assistant.stopReason = reason;
			if (error) assistant.errorMessage = error;
			if (usage) assistant.usage = acpUsage(usage);
			if (!promptAdmitted) markUnadmittedUsage(assistant.usage);
			current = undefined;
			const normalized = opts.normalizeAssistant?.(assistant) ?? assistant;
			await emit({ type: "message_end", message: normalized });
			return normalized;
		};
		const finishTurn = async (assistant: AssistantMessage, toolResults: ToolResultMessage[] = []) => {
			const turn = { message: assistant, toolResults, context: context(), newMessages: state.messages.slice(initialCount) };
			const decision = await base.finishTurn?.(turn, signal);
			await emit({ type: "turn_end", message: assistant, toolResults });
			turnOpen = false;
			return decision;
		};
		const release = () => { releasePermit?.(); releasePermit = undefined; };
		const permitSignal = AbortSignal.any([signal, connection.signal]);
		const acquire = async () => { if (!releasePermit && acquireRequest) releasePermit = await acquireRequest(permitSignal); permitSignal.throwIfAborted(); };
		const cancel = () => {
			if (!live) return;
			live.client.notify("session/cancel", { sessionId: live.sessionId });
			cancelTimer ??= setTimeout(() => live?.client.close(), CANCEL_GRACE_MS);
		};
		const onAbort = () => { release(); cancel(); void live?.mcp?.endTurn(); };
		signal.addEventListener("abort", onAbort, { once: true });
		const applyPreparation = async () => {
			const prepared = await base.prepareRequest?.({ context: context(), model, thinkingLevel: level }, signal);
			if (prepared?.context) {
				state.messages = prepared.context.messages;
				if (prepared.context.tools) state.tools = prepared.context.tools;
			}
			if (prepared?.model) model = prepared.model;
			if (prepared?.thinkingLevel) level = prepared.thinkingLevel;
			signal.throwIfAborted();
		};
		const sendPrompt = (blocks: AcpContentBlock[]) => {
			if (!live) throw new Error("Missing ACP session");
			dispatched = true;
			const source = [...state.messages];
			const request = live.client.request<AcpPromptResult>("session/prompt", { sessionId: live.sessionId, prompt: ensureNonEmptyAcpPrompt(blocks) }, {
				onSent: () => { promptAdmitted = true; opts.onPromptDispatched?.(source); },
			}).then(async result => {
				// Superseded prompt responses do not end the run; their usage, if
				// actually reported, is still accounted for once per response.
				if (result?.usage) { promptUsages.push(result.usage); onUsage?.(acpUsage(result.usage), `${model.provider}:${model.id}`); }
				await base.onProviderStreamEvent?.({ stopReason: result?.stopReason, usage: result?.usage }, model);
				return result;
			});
			latest = request;
			outstanding.add(request);
			void request.then(() => { outstanding.delete(request); }, () => { outstanding.delete(request); });
			return request;
		};
		const scheduleSteer = () => {
			if (!latest || !steering.length || steeringTask || inTool || appStopped || terminal || signal.aborted) return;
			steeringTask = serialize(async () => {
				if (appStopped || terminal || signal.aborted || inTool) return;
				if (current) {
					const decision = await finishTurn(await flushAssistant("stop"));
					if (decision?.action === "end") { appStopped = true; cancel(); return; }
				}
				const messages = drain(steering, base.steeringMode);
				const before = state.messages.length;
				for (const message of messages) await append(message);
				promptAdmitted = false;
				await applyPreparation();
				if (live && (model.id !== live.modelId || level !== live.thinkingLevel)) throw new Error("Antigravity cannot change a model during a running prompt");
				const blocks = buildAcpPromptBlocks(state.messages.slice(before));
				if (!hasAcpPromptContent(blocks)) return;
				await acquire();
				if (!signal.aborted && !appStopped) sendPrompt(blocks);
			}).catch(() => {}).finally(() => { steeringTask = undefined; scheduleSteer(); });
		};
		registerSteer(scheduleSteer);
		try {
			await emit({ type: "agent_start" });
			for (const message of [...input, ...drain(steering, base.steeringMode)]) await append(message);
			await applyPreparation();
			const tools = state.tools;
			const toolSignature = JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters, outputSchema: t.outputSchema })));
			const systemPrompt = state.systemPrompt;
			const config = { modelId: model.id, thinkingLevel: level, systemPrompt, toolSignature };
			let resumeRef = resumeReference;
			resumeReference = undefined;
			// Invalidate the durable writer reference *before* any native mutation.
			// Only successful canonical settlement can publish a replacement.
			opts.invalidateResume?.();
			if (chatId && resumeRef?.sessionId === unsafeSessions.get(chatId)) resumeRef = undefined;
			if (chatId) unsafeSessions.delete(chatId);
			let blocks = buildAcpPromptBlocks(state.messages);
			const existing = chatId ? liveChatSessions.get(chatId) : undefined;
			if (existing) {
				const durableMatch = !opts.invalidateResume || !!(resumeRef && existing.committed && resumeRef.sessionId === existing.sessionId && resumeRef.messageCount === existing.committed.length && resumeRef.fingerprint === projectionFingerprint(existing, existing.committed));
				const delta = durableMatch && existing.modelId === model.id && existing.thinkingLevel === level && existing.systemPrompt === systemPrompt && existing.toolSignature === toolSignature
					? reusableDelta(existing, state.messages) : null;
				if (delta && existing) {
					live = existing;
					clearTimeout(existing.idleTimer);
					existing.idleWatch?.();
					existing.idleWatch = undefined;
					existing.committed = undefined;
					existing.pendingQuestion = undefined;
					blocks = buildAcpPromptBlocks(delta);
				} else {
					if (!durableMatch && resumeRef?.sessionId === existing.sessionId) resumeRef = undefined;
					await existing.cleanup();
				}
			}
			if (!live) {
				if (chatId && await retiringSessions.get(chatId) === false) throw new Error("The previous Antigravity process did not stop; its session cannot be safely resumed");
				const tempDir = await mkdtemp(join(tmpdir(), "lh-agy-acp-"));
				let client: AcpClient | undefined;
				let mcp: DirectMcpServer | null = null;
				let cleanPromise: Promise<void> | undefined;
				const cleanup = () => {
					if (cleanPromise) return cleanPromise;
					const registered = chatId ? liveChatSessions.get(chatId) : undefined;
					if (registered?.client === client && registered && chatId) {
						clearTimeout(registered.idleTimer);
						registered.idleWatch?.();
						liveChatSessions.delete(chatId);
					}
					const retiring = Promise.resolve().then(async () => client ? client.closeAndWait() : true);
					if (chatId) {
						retiringSessions.set(chatId, retiring);
						void retiring.then(stopped => { if (stopped && retiringSessions.get(chatId) === retiring) retiringSessions.delete(chatId); });
					}
					cleanPromise = Promise.resolve().then(async () => {
						await mcp?.close().catch(() => {});
						if (await retiring) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
					});
					return cleanPromise;
				};
				try {
					if (tools.length) mcp = await createDirectMcpServer(tools);
					signal.throwIfAborted();
					const child = runAcp([...ACP_ARGS], { cwd: tempDir, env: externalCliEnv() });
					if (!child) throw new Error(AntigravityError.NotInstalled);
					client = new AcpClient(child);
					const initialized = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: packageMetadata.name, version: packageMetadata.version } }, { signal, timeoutMs: 90_000 });
					assertAntigravityRuntime(initialized);
					const setup = { cwd: tempDir, mcpServers: mcp ? [mcp.mcpServer] : [], ...(systemPrompt ? { _meta: { antigravity: { systemPrompt: { append: systemPrompt } } } } : {}) };
					let persistedDelta: AgentMessage[] | null = null;
					if (resumeRef && resumeRef.messageCount > 0) {
						const canonical = canonicalMessages(state.messages);
						const prefix = canonical.slice(0, resumeRef.messageCount);
						if (prefix.length === resumeRef.messageCount && projectionFingerprint(config, prefix) === resumeRef.fingerprint) {
							persistedDelta = synchronizedDelta(prefix, canonical.slice(prefix.length), danglingQuestionOf(prefix as LhMessage[]) ?? undefined);
						}
					}
					let created: { sessionId?: string };
					if (persistedDelta && resumeRef) {
						// Native AGY 1.5.x implements session/resume, not session/load.
						// No subscribers are installed during history replay.
						let restored: Record<string, unknown>;
						try { restored = await client.request<Record<string, unknown>>("session/resume", { ...setup, sessionId: resumeRef.sessionId }, { signal, timeoutMs: 90_000 }); }
						catch (error) {
							if (signal.aborted) throw error;
							throw new Error("Antigravity could not resume the saved session. Retry to start a fresh session.");
						}
						if (!restored || typeof restored !== "object" || (restored.sessionId !== undefined && restored.sessionId !== resumeRef.sessionId)) throw new Error("Antigravity did not confirm the restored session");
						created = { ...restored, sessionId: resumeRef.sessionId };
						blocks = buildAcpPromptBlocks(persistedDelta);
					} else {
						created = await client.request<{ sessionId?: string }>("session/new", setup, { signal, timeoutMs: 90_000 });
					}
					if (typeof created?.sessionId !== "string" || !created.sessionId) throw new Error("agy acp returned no session id");
					await selectAntigravityModel(client, created, model.id, level, { signal });
					live = { client, sessionId: created.sessionId, mcp, ...config, cleanup };
					client.onClose(() => { void cleanup(); });
				} catch (error) { await cleanup(); throw error; }
			}
			if (chatId) liveChatSessions.set(chatId, live);
			detachClose = live.client.onClose(() => connection.abort());
			live.client.setPermissionHandler(params => !!live && dispatched && !appStopped && !signal.aborted && params.sessionId === live.sessionId && isLearnHarnessPermissionRequest(params));
			signal.throwIfAborted();
			unsubscribe = live.client.onUpdate((update, sessionId) => {
				if (sessionId !== live?.sessionId || !dispatched) return;
				if (terminal) {
					if (["agent_message_chunk", "agent_thought_chunk", "tool_call"].includes(update.sessionUpdate)) lateWork = true;
					return;
				}
				if (base.onProviderStreamEvent && ["usage_update", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update"].includes(update.sessionUpdate)) {
					void serialize(async () => { await base.onProviderStreamEvent?.(update, model); }).catch(() => {});
				}
				if (update.sessionUpdate === "usage_update") {
					if (typeof update.size === "number" && Number.isSafeInteger(update.size) && update.size > 0) contextWindow = update.size;
					if (typeof update.used === "number" && Number.isSafeInteger(update.used) && update.used > 0) contextUsed = update.used;
					if (current) {
						if (contextWindow !== undefined) current.cliContextWindow = contextWindow;
						if (contextUsed !== undefined) current.cliContextUsed = contextUsed;
					}
					return;
				}
				if (appStopped && update.sessionUpdate === "tool_call") lateWork = true;
				if (update.sessionUpdate !== "agent_message_chunk" && update.sessionUpdate !== "agent_thought_chunk") return;
				const content = update.content as { type?: string; text?: unknown } | undefined;
				if (content?.type !== "text" || typeof content.text !== "string" || !content.text) return;
				const text = content.text;
				if (appStopped) { lateWork = true; return; }
				if (signal.aborted) return;
				const accept = () => { void serialize(async () => {
					const assistant = await ensureAssistant();
					const type = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
					if (blockIndex !== undefined && assistant.content[blockIndex]?.type !== type) await finishBlock();
					if (blockIndex === undefined) {
						blockIndex = assistant.content.length;
						assistant.content.push(type === "text" ? { type, text: "" } : { type, thinking: "" });
						await emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: type === "text" ? "text_start" : "thinking_start", contentIndex: blockIndex, partial: assistant } });
					}
					const block = assistant.content[blockIndex];
					if (block?.type === "text") block.text += text;
					else if (block?.type === "thinking") block.thinking += text;
					await emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: type === "text" ? "text_delta" : "thinking_delta", contentIndex: blockIndex, delta: text, partial: assistant } });
				}).catch(() => {}); };
				if (inTool) bufferedUpdates.push(accept);
				else accept();
			});
			await acquire();
			live.mcp?.beginTurn(tools, {
				beforeToolCall: base.beforeToolCall,
				afterToolCall: base.afterToolCall,
				onToolStart: toolCall => {
					inTool = true;
					release();
					return serialize(async () => {
						const assistant = await ensureAssistant();
						await finishBlock();
						assistant.content.push(toolCall);
						await emit({ type: "message_update", message: assistant, assistantMessageEvent: { type: "toolcall_end", contentIndex: assistant.content.length - 1, toolCall, partial: assistant } });
						toolAssistant = await flushAssistant("toolUse");
						await emit({ type: "tool_execution_start", toolCallId: toolCall.id, toolName: toolCall.name, args: toolCall.arguments });
						return { assistantMessage: toolAssistant, context: context() };
					});
				},
				onToolUpdate: (toolCall, partialResult) => serialize(() => emit({ type: "tool_execution_update", toolCallId: toolCall.id, toolName: toolCall.name, args: toolCall.arguments, partialResult })),
				onToolEnd: outcome => serialize(async () => {
					const { toolCall, result, isError, durationMs } = outcome;
					await emit({ type: "tool_execution_end", toolCallId: toolCall.id, toolName: toolCall.name, result, isError, durationMs });
					const message: ToolResultMessage = { role: "toolResult", toolCallId: toolCall.id, toolName: toolCall.name, content: result.content, details: result.details, isError, timestamp: Date.now() };
					await append(message);
					const assistant = toolAssistant;
					const decision = assistant ? await finishTurn(assistant, [message]) : undefined;
					toolAssistant = undefined;
					if (!signal.aborted && (decision?.action === "end" || (decision?.action !== "continue" && result.terminate))) {
						appStopped = true;
						if (bufferedUpdates.length) lateWork = true;
						bufferedUpdates.length = 0;
						if (!isError && (QUESTION_TOOLS as readonly string[]).includes(toolCall.name)) pendingQuestion = { toolCallId: toolCall.id, tool: toolCall.name };
						return true;
					}
					if (!signal.aborted) {
						if (assistant) {
							const next = await base.prepareNextTurnWithContext?.({ message: assistant, toolResults: [message], context: context(), newMessages: state.messages.slice(initialCount) }, signal) ?? await base.prepareNextTurn?.(signal);
							if (next?.context || next?.model || next?.thinkingLevel) throw new Error("Antigravity cannot replace a live native session context");
							if (next?.messages) steering.push(...next.messages);
						}
						await acquire();
					}
					return false;
				}),
				onToolResponse: () => {
					inTool = false;
					for (const accept of bufferedUpdates.splice(0)) accept();
					scheduleSteer();
				},
				onStop: cancel,
			});
			sendPrompt(blocks);
			scheduleSteer();
			let result: AcpPromptResult;
			for (;;) {
				const request = latest!;
				try { result = await request; }
				catch (error) { if (!appStopped) throw error; result = {}; lateWork = true; }
				await steeringTask;
				if (request !== latest) continue;
				await updateTail;
				if (updateError) throw updateError;
				if (!appStopped && !signal.aborted && (steering.length || followUps.length) && acpStopReason(result?.stopReason) === "stop") {
					const decision = current ? await finishTurn(await flushAssistant("stop", undefined, result?.usage)) : undefined;
					if (decision?.action === "end") { appStopped = true; break; }
					if (!steering.length) steering.push(...drain(followUps, base.followUpMode));
					scheduleSteer();
					await steeringTask;
					if (request !== latest) continue;
				}
				break;
			}
			terminal = true;
			await live.mcp?.endTurn();
			await updateTail;
			// AGY ends the replaced prompt before the current steer completes.
			// A runtime that violates that contract cannot be safely resumed.
			if (outstanding.size) { lateWork = true; live.client.close(); await Promise.allSettled(outstanding); }
			const reason = signal.aborted ? "aborted" : appStopped ? "stop" : acpStopReason(result?.stopReason);
			if (current || !state.messages.slice(initialCount).some(message => message.role === "assistant") || (!appStopped && (reason === "error" || reason === "aborted" || reason === "length"))) {
				await finishTurn(await flushAssistant(reason, reason === "error" ? "Antigravity did not complete the request" : reason === "aborted" ? "Request was aborted" : undefined, result?.usage));
			} else {
				const assistant = state.messages.slice(initialCount).findLast((message): message is ReturnType<typeof createAssistantSnapshot> => message.role === "assistant");
				if (assistant) {
					const usage = promptUsages.at(-1);
					if (usage) assistant.usage = acpUsage(usage);
					if (contextWindow !== undefined) assistant.cliContextWindow = contextWindow;
					if (contextUsed !== undefined) assistant.cliContextUsed = contextUsed;
				}
			}
			if (chatId && !signal.aborted && !lateWork && !live.client.isClosed && reason === "stop" && (!appStopped || result?.stopReason === "cancelled" || result?.stopReason === "end_turn")) {
				live.pendingQuestion = pendingQuestion;
				live.expected = structuredClone(canonicalMessages(state.messages).filter(message => !(pendingQuestion && message.role === "toolResult" && message.toolCallId === pendingQuestion.toolCallId && message.toolName === pendingQuestion.tool)));
				live.idleTimer = setTimeout(() => { void live?.cleanup(); }, SESSION_IDLE_MS);
				live.idleTimer.unref?.();
				keepAlive = true;
			}
		} catch (error) {
			terminal = true;
			connection.abort();
			await live?.mcp?.endTurn();
			await updateTail;
			if (!appStopped || signal.aborted) await finishTurn(await flushAssistant(signal.aborted ? "aborted" : "error", error instanceof Error ? error.message : String(error)));
		} finally {
			release();
			clearTimeout(cancelTimer);
			signal.removeEventListener("abort", onAbort);
			unsubscribe?.();
			detachClose?.();
			live?.client.setPermissionHandler(() => false);
			if (keepAlive && live && chatId) {
				const idleSession = live;
				idleSession.idleWatch = live.client.onUpdate((update, sessionId) => {
					if (liveChatSessions.get(chatId) !== idleSession || sessionId !== idleSession.sessionId || !["agent_message_chunk", "agent_thought_chunk", "tool_call"].includes(update.sessionUpdate)) return;
					// A native agent that continues after a confirmed end may have
					// mutated its history. This session is no longer synchronized.
					unsafeSessions.set(chatId, idleSession.sessionId);
					try { opts.invalidateResume?.(); }
					catch { console.error("Antigravity could not clear an unsynchronized resume reference"); }
					void idleSession.cleanup();
				});
			} else await live?.cleanup();
		}
		await emit({ type: "agent_end", messages: state.messages.slice(initialCount) });
	};

	function start(input: AgentMessage[] = []): Promise<void> {
		if (active) return Promise.reject(new Error("Agent is already running"));
		const controller = new AbortController();
		const currentRun = { controller, done: Promise.resolve(), steer: () => {} };
		active = currentRun;
		errorMessage = undefined;
		currentRun.done = Promise.resolve().then(() => run(input, controller.signal, callback => { currentRun.steer = callback; })).finally(() => {
			active = undefined;
			streamingMessage = undefined;
			pendingToolCalls.clear();
		});
		return currentRun.done;
	}

	return new Proxy(base, {
		get(target, prop, receiver) {
			switch (prop) {
				case "state": return state as AgentState;
				case "signal": return active?.controller.signal;
				case "subscribe": return (listener: Listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
				case "abort": return () => active?.controller.abort();
				case "waitForIdle": return () => active?.done ?? Promise.resolve();
				case "steer": return (message: AgentMessage) => { steering.push(message); active?.steer(); };
				case "followUp": return (message: AgentMessage) => { followUps.push(message); };
				case "clearSteeringQueue": return () => { steering.length = 0; };
				case "clearFollowUpQueue": return () => { followUps.length = 0; };
				case "clearAllQueues": return () => { steering.length = followUps.length = 0; };
				case "hasQueuedMessages": return () => !!(steering.length || followUps.length);
				case "peekQueuedMessages": return () => steering.length ? steering.slice(0, base.steeringMode === "all" ? undefined : 1) : followUps.slice(0, base.followUpMode === "all" ? undefined : 1);
				case "reset": return () => { if (active) throw new Error("Agent is already running"); steering.length = followUps.length = 0; base.reset(); if (chatId) void closeLiveAcpSession(chatId); };
				case "prompt": return (input: string | AgentMessage | AgentMessage[], images: ImageContent[] = []) => start(typeof input === "string" ? [{ role: "user", content: [{ type: "text", text: input }, ...images], timestamp: Date.now() }] : Array.isArray(input) ? input : [input]);
				case "continue": return () => start();
				default: return Reflect.get(target, prop, receiver);
			}
		},
	});
}
