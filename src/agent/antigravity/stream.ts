/**
 * One Antigravity turn as a pi stream function (the shape of
 * claude-code/stream.ts): an agent session on the shared process (fresh, or
 * the chat's parked one), approval mode pinned to "default" (fail closed),
 * the requested model, the replayed transcript as text, and streamed text
 * back. The agent gets no tool of its own: any attempt to use one stops the
 * reply. A lesson's declared LearnHarness tools reach it through the
 * loopback MCP bridge (tool-bridge.ts); a call it makes ends the pi stream
 * with "toolUse" while the agent's prompt stays open, waiting for the result.
 */
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type ThinkingLevel,
	type Tool,
	type ToolCall,
} from "@earendil-works/pi-ai";

import { AcpTransportError, isRecord, stripUrls } from "./acp-client.ts";
import { AntigravityMessage, breachMessage, toolBreachMessage } from "./constants.ts";
import { antigravityHost, type AntigravityHost } from "./host.ts";
import { canUsePromptImages, findConfigOption, levelsFrom, modelsFromOptions } from "./models.ts";
import { antigravityRuntime, antigravityTimeouts, describeAgentError, isValueRefusal, rejectOnce, type AgentConnection, type AntigravityRuntime, type SessionListener } from "./runtime.ts";
import { AgentSession, openRawSession, registryOf, saysSomething, setSessionOption, type SessionPark } from "./session.ts";
import { antigravityReuseOn, antigravityToolsOn } from "../../core/fork-config.ts";
import { ANTIGRAVITY_LESSONS_ONLY } from "../../core/contracts/antigravity.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";

import { agentToolName, type EndpointHooks, type HeldCall, type SessionEndpoint } from "./tool-bridge.ts";
import { declaredTools, fingerprintHash, firstMessageHash, hashStrings, messagesHaveImages, replayAssistant, reuseTailParts, toAntigravityInput, toolsHash, toPromptBlocks, type AntigravityInput, type Part, type PromptBlock, type SeenFingerprint } from "./transcript.ts";

export { expireWaitingTurns, MAX_PARKED_SESSIONS, parkedSessionCount, toolBridgeOf, waitingTurnCount } from "./session.ts";

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

class PiStreamAdapter {
	readonly output: AssistantMessage;
	finished = false;
	private started = false;
	private open: { kind: "text" | "thinking"; index: number } | null = null;
	private readonly ended: (() => void)[] = [];

	constructor(private readonly stream: AssistantMessageEventStream, model: Model<Api>) {
		this.output = {
			role: "assistant",
			content: [],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "pending",
			timestamp: Date.now(),
		};
	}

	delta(kind: "text" | "thinking", delta: string): void {
		if (this.finished || !delta) return;
		this.start();
		if (this.open?.kind !== kind) {
			this.closeBlock();
			const index = this.output.content.length;
			this.output.content.push(kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" });
			this.open = { kind, index };
			this.stream.push({ type: kind === "text" ? "text_start" : "thinking_start", contentIndex: index, partial: this.output });
		}
		const block = this.output.content[this.open.index]!;
		if (block.type === "text") block.text += delta;
		else if (block.type === "thinking") block.thinking += delta;
		this.stream.push({ type: kind === "text" ? "text_delta" : "thinking_delta", contentIndex: this.open.index, delta, partial: this.output });
	}

	/** Per-turn counts. The agent's inputTokens leaves out cached reads; outputTokens includes thought tokens. */
	setUsage(usage: unknown): void {
		if (!isRecord(usage)) return;
		const target = this.output.usage;
		target.input = count(usage.inputTokens);
		target.output = count(usage.outputTokens);
		target.cacheRead = count(usage.cachedReadTokens);
		target.cacheWrite = count(usage.cachedWriteTokens);
		target.totalTokens = target.input + target.output + target.cacheRead + target.cacheWrite;
	}

	/**
	 * After tool rounds: the prompt's output and cache reads, with input making the message's total the
	 * context size the agent last reported (never negative). LearnHarness reads the last message's
	 * buckets as the context size, so a sum over the prompt's model rounds must never land on one message.
	 */
	setContextUsage(usage: unknown, used: number): void {
		const target = this.output.usage;
		const record = isRecord(usage) ? usage : {};
		// The result's counts are sums over the prompt's rounds (measured: cache reads 64,557 against a
		// context of 18,846): clamp them so the buckets always add up to exactly `used`.
		target.output = Math.min(count(record.outputTokens), used);
		target.cacheRead = Math.min(count(record.cachedReadTokens), used - target.output);
		target.input = used - target.output - target.cacheRead;
		target.cacheWrite = 0;
		target.totalTokens = used;
	}

	finish(reason: "stop" | "length"): void {
		if (this.finished) return;
		this.start();
		this.closeBlock();
		this.finished = true;
		this.output.stopReason = reason;
		this.stream.push({ type: "done", reason, message: this.output });
		this.end();
	}

	/** End this stream with one tool call for pi to run. */
	toolUse(call: ToolCall): void {
		if (this.finished) return;
		this.start();
		this.closeBlock();
		const contentIndex = this.output.content.length;
		this.output.content.push(call);
		this.stream.push({ type: "toolcall_start", contentIndex, partial: this.output });
		this.stream.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: this.output });
		this.finished = true;
		this.output.stopReason = "toolUse";
		this.stream.push({ type: "done", reason: "toolUse", message: this.output });
		this.end();
	}

	/** Run `fn` once the stream has ended (at once if it has). */
	onEnd(fn: () => void): void {
		if (this.finished) fn();
		else this.ended.push(fn);
	}

	/** Text already streamed stays in the partial message. */
	fail(message: string, reason: "aborted" | "error" = "error"): void {
		if (this.finished) return;
		this.finished = true;
		this.output.stopReason = reason;
		this.output.errorMessage = message;
		this.stream.push({ type: "error", reason, error: this.output });
		this.end();
	}

	private end(): void {
		this.stream.end();
		for (const fn of this.ended.splice(0)) fn();
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private closeBlock(): void {
		if (!this.open) return;
		const { kind, index } = this.open;
		const block = this.output.content[index]!;
		this.open = null;
		if (kind === "text" && block.type === "text") this.stream.push({ type: "text_end", contentIndex: index, content: block.text, partial: this.output });
		if (kind === "thinking" && block.type === "thinking") this.stream.push({ type: "thinking_end", contentIndex: index, content: block.thinking, partial: this.output });
	}
}

class StopTurn extends Error {}

/** Test seam: the most text + thinking one reply may stream. */
export const antigravityLimits = { replyBytes: 4 * 1024 * 1024 };

let saveFailureLogged = false;

/** A tool's title or kind for the breach message: no links, no control characters, capped. */
function safeLabel(value: unknown): string {
	if (typeof value !== "string") return "";
	const text = stripUrls(value).replace(/\[link removed\]/g, " ").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
	return text.slice(0, 120).trim();
}

/** A tool call id the agent must give for LearnHarness to tell its calls apart: a non-empty string. */
function isCallId(value: unknown): value is string {
	return typeof value === "string" && value !== "";
}

type AgentMessages = Parameters<typeof toAntigravityInput>[0];

/**
 * The session part of one PROMPT: setup, the prompt, routing and every way it can stop. A prompt
 * streams into one pi stream at a time: when the agent calls a LearnHarness tool, that stream ends
 * with "toolUse" and the prompt WAITS (open, no stream attached, holding the process) until the
 * next stream call for the chat brings exactly that call's result and attaches (resume), or it
 * expires.
 */
export class TurnSession {
	private sessionId: string | undefined;
	private prompt: Promise<unknown> | undefined;
	private cancelling = false;
	/** run() has returned: nothing more may be sent for this session. */
	private done = false;
	private replyBytes = 0;
	private inactivity: NodeJS.Timeout | undefined;
	/** The agent session this turn uses (fresh or reused). */
	private agent: AgentSession | undefined;
	/** This turn is on a reused session and has not sent its prompt yet. */
	private reusing = false;
	/** The reused session spoke before this turn's prompt: abandon it for a fresh one. */
	private abandonReuse = false;
	/** The agent produced something this turn did not capture: the session is not parked. */
	private unseenOutput = false;
	/** The request the attached stream answers (replaced on resume). */
	private model!: Model<Api>;
	private input!: AntigravityInput;
	private key: string | undefined;
	/** This prompt is a lesson's turn (a chat's), not a helper's. */
	private lesson = true;

	/** Decided once, when the turn started; resume never looks it up again. */
	get isLesson(): boolean { return this.lesson; }

	/** What a waiting prompt's agent has seen (undefined unless waiting). */
	get waitingSeen(): SeenFingerprint | undefined { return this.waiting?.seen; }
	/** The tools this prompt's session is given (none: text-only, exactly as without tools support). */
	private tools: readonly Tool[] = [];
	/** A permission LearnHarness granted, for the one MCP call it allows. */
	private allowance: { name: string; toolCallId: unknown } | undefined;
	/** The MCP call the agent is blocked on, from its arrival until its result is handed over. */
	private held: { call: HeldCall; toolCallId: unknown } | undefined;
	/** Set while waiting: what the agent has seen, and the expiry timer. */
	private waiting: { seen: SeenFingerprint; timer: NodeJS.Timeout } | undefined;
	private expired = false;
	/** Tool rounds this prompt has had (each ended a pi stream with "toolUse"). */
	private toolRounds = 0;
	/** The context size (usage_update.used) the agent last reported: in the attached stream, and in the whole prompt. */
	private streamUsed: number | undefined;
	private promptUsed: number | undefined;

	constructor(
		private readonly connection: AgentConnection,
		/** The pi stream the prompt streams into now. */
		private turn: PiStreamAdapter,
		private readonly host: AntigravityHost,
	) {}

	/** The learner pressed Stop on `turn`'s request. A stream this prompt has moved past is ignored. */
	abortFrom(turn: PiStreamAdapter): void {
		if (turn !== this.turn) return;
		if (this.waiting) { this.expire(); return; }
		this.turn.fail(AntigravityMessage.Aborted, "aborted");
		if (this.prompt) this.cancel();
	}

	async run(model: Model<Api>, messages: AgentMessages, reasoning: ThinkingLevel | undefined, plan: ToolPlan): Promise<void> {
		const { connection } = this;
		const key = plan.key;
		this.key = key;
		this.model = model;
		this.tools = plan.tools;
		this.lesson = plan.lesson;
		this.input = toAntigravityInput(messages, this.tools);
		const input = this.input;
		// Reuse only for a lesson (its turns recur under the chat key) with the switch on; otherwise one fresh session per turn.
		const park = plan.lesson && antigravityReuseOn() ? registryOf(connection).park : undefined;
		try {
			let prompt = await this.setUp(model, input, reasoning, park ? { park, key: key! } : undefined);
			if (prompt === null) {
				// The reused session spoke before this turn's prompt: close it and run this turn fresh, once.
				this.agent?.close();
				this.agent = undefined;
				this.sessionId = undefined;
				this.reusing = false;
				this.abandonReuse = false;
				prompt = (await this.setUp(model, input, reasoning, undefined))!;
			}
			const sessionId = this.sessionId!;
			// A reused session gets no session/new to discover a dead connection: check right before its prompt.
			if (this.reusing && !connection.alive) throw connection.failure ?? new AcpTransportError("closed", AntigravityMessage.Exited);
			this.reusing = false;
			this.prompt = connection.request("session/prompt", { sessionId, prompt });
			this.touch();
			const result = await this.prompt;
			this.settle(result);
		} catch (error) {
			if (error instanceof StopTurn) { if (error.message) this.turn.fail(error.message); }
			else this.turn.fail(describeAgentError(error));
		} finally {
			this.done = true;
			clearTimeout(this.inactivity);
			this.leaveWaiting();
			this.detachStreams();
			const session = this.agent;
			if (session) {
				// Parked only after a clean "stop" with nothing unseen or held, on a live, unpoisoned session;
				// anything else is closed. The last attached stream's request is what the session has seen.
				if (park && this.turn.output.stopReason === "stop" && !this.unseenOutput && !this.held && !session.poisoned && !session.closed && connection.alive) {
					const seen = [...this.input.messages, replayAssistant(this.turn.output.content)];
					session.seen = { systemText: this.input.systemText, modelId: this.model.id, messages: seen.length, hash: fingerprintHash(seen), toolsHash: this.input.toolsHash, firstHash: firstMessageHash(seen) };
					park.put(key!, session);
				} else session.close();
			}
		}
	}

	/**
	 * Get a session ready for the prompt: the parked one when it may continue (`reuse`), else a fresh
	 * one; then the fail-closed checks every prompt passes. Returns the prompt blocks, or null when a
	 * reused session spoke during setup and must be abandoned.
	 */
	private async setUp(model: Model<Api>, input: AntigravityInput, reasoning: ThinkingLevel | undefined, reuse: { park: SessionPark; key: string } | undefined): Promise<PromptBlock[] | null> {
		const { connection } = this;
		const append = connection.handshake.systemPromptAppend;
		// Learner images go out as image blocks only with the tools switch on and an agent that takes them.
		const images = antigravityToolsOn() && connection.handshake.promptImages;
		// A helper that hands over pictures must have them seen (a vision task on a placeholder would be half-working).
		if (!this.lesson && !canUsePromptImages(model, connection.handshake) && input.messages.some((message) => message.images?.length)) throw new StopTurn(AntigravityMessage.HelperNeedsImages);
		this.checkpoint();
		const reused = reuse?.park.take(reuse.key, (session) => this.fits(session, input, model.id, reasoning));
		let prompt: PromptBlock[];
		if (reused) {
			// The agent already has the system text and everything but the tail.
			this.agent = reused.session;
			this.reusing = true;
			reused.session.target = this.listener;
			reused.session.calls = this.callRoute;
			this.sessionId = reused.session.sessionId;
			prompt = toPromptBlocks(reused.tail, images);
		} else {
			const session = await this.openSession(input, append);
			this.sessionId = session.sessionId;
			const transcript = toPromptBlocks(input.transcriptParts, images);
			prompt = append ? transcript : [{ type: "text", text: input.systemText }, ...transcript];
		}
		const sessionId = this.sessionId!;
		const session = this.agent!;
		this.checkpoint();

		// Every prompt, reused session or not, passes the same fail-closed checks from the freshest view.
		await this.pinDefaultMode(sessionId);
		this.checkpoint();
		await this.selectModel(sessionId, model.id);
		this.checkpoint();
		// A fresh session's own level for this model, before LearnHarness sets one.
		if (!reused) session.defaultLevel = findConfigOption(this.view(), "thought_level")?.currentValue;
		const level = await this.pinThinkingLevel(sessionId, reasoning);
		this.checkpoint();
		session.appliedLevel = level;
		// The freshest view decides: a change made while setting another option is caught here.
		if (findConfigOption(this.view(), "mode")?.currentValue !== "default") throw new StopTurn(AntigravityMessage.ModeNotSet);
		if (findConfigOption(this.view(), "model")?.currentValue !== model.id) throw new StopTurn(AntigravityMessage.ModelUnavailable);
		if (level !== undefined && findConfigOption(this.view(), "thought_level")?.currentValue !== level) throw new StopTurn(AntigravityMessage.LevelNotSet);
		if (this.abandonReuse) return null;
		// This turn may refresh the levels of the model it selected (only that one), from what it already received.
		this.refreshModels(this.view(), model.id);
		return prompt;
	}

	/** session/new, with this prompt's tools on a new bridge endpoint when it has any; the session becomes this turn's. */
	private async openSession(input: AntigravityInput, append: boolean): Promise<AgentSession> {
		const { connection } = this;
		let endpoint: SessionEndpoint | undefined;
		// The endpoint routes through the session once there is one; nothing is accepted before.
		let owner: AgentSession | undefined;
		if (this.tools.length) {
			endpoint = await (await registryOf(connection).bridge()).open(this.tools, {
				onCall: (call) => owner?.calls?.onCall(call) ?? false,
				onAbort: (call) => owner?.calls?.onAbort(call),
				onInvalid: (reason) => owner?.calls?.onInvalid(reason),
			});
		}
		try {
			this.checkpoint();
			// A malformed answer breaks the protocol for the whole connection, not just this turn; killed
			// while the answer was in flight: nothing from it is saved.
			const created = await openRawSession(connection, {
				mcpServers: endpoint ? [endpoint.mcpServer] : [],
				...(append ? { systemPromptAppend: input.systemText } : {}),
			});
			const session = new AgentSession(connection, created.sessionId);
			session.observe(created.configOptions, created.frame);
			this.refreshModels(created.configOptions);
			if (endpoint) session.tools = { endpoint, names: new Map(this.tools.map((tool) => [agentToolName(endpoint.serverName, tool.name), tool.name])) };
			session.calls = this.callRoute;
			// Replays what arrived before this point (a breach, newer options), so an early tool_call still
			// stops the turn. Throws for an id another turn already watches: this turn then owns nothing.
			this.agent = session;
			try { session.watch(this.listener); }
			catch (error) { this.agent = undefined; throw error; }
			owner = session;
			return session;
		} catch (error) {
			void endpoint?.close();
			throw error;
		}
	}

	/**
	 * The tail to send when `session` may continue this conversation, else null. Besides the transcript
	 * rule (reuseTail), the thinking level in force must be what a fresh session would run at: the
	 * requested level when the session offers it (it is then set and confirmed), otherwise the
	 * agent's own default for the model.
	 */
	private fits(session: AgentSession, input: AntigravityInput, modelId: string, reasoning: ThinkingLevel | undefined): Part[] | null {
		if (!session.seen) return null;
		const tail = reuseTailParts(session.seen, input, modelId);
		if (tail === null) return null;
		const option = findConfigOption(session.view(), "thought_level");
		const offered = reasoning !== undefined && !!option?.values.some((value) => value.id === reasoning);
		if (!offered) {
			if (session.appliedLevel !== undefined && session.appliedLevel !== session.defaultLevel) return null;
			if (option?.currentValue !== session.defaultLevel) return null;
		}
		return tail;
	}

	/** Between setup steps: stop quietly if the turn already ended (abort, crash, breach). */
	private checkpoint(): void {
		if (this.turn.finished) throw new StopTurn("");
	}

	private view(): unknown[] {
		return this.agent?.view() ?? [];
	}

	private observe(configOptions: unknown, frame: number): boolean {
		return this.agent?.observe(configOptions, frame) ?? false;
	}

	/** This turn's routing for its agent session. */
	private readonly listener: SessionListener = {
		onUpdate: (update, frame) => this.onUpdate(update, frame),
		onPermissionRequest: (params) => this.onPermission(params),
		onClosed: (error) => this.turn.fail(error.message),
	};

	/** This turn's routing for its session's MCP endpoint. */
	private readonly callRoute: EndpointHooks = {
		onCall: (call) => this.onToolCall(call),
		onAbort: (call) => {
			// The agent gave up on the held call (its own limit, or a cancel): the round can't complete.
			if (this.held?.call.id !== call.id) return;
			this.held = undefined;
			if (this.waiting) this.expire();
		},
		onInvalid: () => this.refuseCall(),
	};

	/** One session/set_config_option as a setup request; its answer updates the view. A refusal of the
	 *  value fails the turn with `refused`; sign-in and account problems keep their own message. */
	private async setOption(sessionId: string, configId: string, value: string, refused: string): Promise<void> {
		try {
			// Killed while the answer was in flight (the sign-in line, a bad line): that is reported, nothing from it is used.
			const { configOptions, frame } = await setSessionOption(this.connection, sessionId, configId, value);
			this.observe(configOptions, frame);
		} catch (error) {
			if (isValueRefusal(error)) throw new StopTurn(refused);
			throw error;
		}
	}

	/** Mode "default" from a mode config option, or the turn fails closed. */
	private async pinDefaultMode(sessionId: string): Promise<void> {
		const mode = findConfigOption(this.view(), "mode");
		if (!mode || !mode.values.some((value) => value.id === "default")) throw new StopTurn(AntigravityMessage.ModeNotSet);
		if (mode.currentValue !== "default") await this.setOption(sessionId, mode.configId, "default", AntigravityMessage.ModeNotSet);
	}

	/** The requested model from a model config option, or the turn fails closed. */
	private async selectModel(sessionId: string, modelId: string): Promise<void> {
		const option = findConfigOption(this.view(), "model");
		if (!option || !option.values.some((value) => value.id === modelId)) throw new StopTurn(AntigravityMessage.ModelUnavailable);
		if (option.currentValue !== modelId) await this.setOption(sessionId, option.configId, modelId, AntigravityMessage.ModelUnavailable);
	}

	/**
	 * The thinking level pi asked for, by its own name, when the current view offers it for the
	 * selected model. Not offered: nothing is sent and the agent's default stays. Returns the
	 * value that must be confirmed before the prompt, if any.
	 */
	private async pinThinkingLevel(sessionId: string, requested: ThinkingLevel | undefined): Promise<string | undefined> {
		if (!requested) return undefined;
		const option = findConfigOption(this.view(), "thought_level");
		if (!option || !option.values.some((value) => value.id === requested)) return undefined;
		if (option.currentValue !== requested) await this.setOption(sessionId, option.configId, requested, AntigravityMessage.LevelNotSet);
		return requested;
	}

	/** Save the models these options list; with `selected`, also that model's levels as the options show them now. */
	private refreshModels(configOptions: unknown, selected?: string): void {
		const listed = modelsFromOptions(configOptions);
		if (!listed?.length) return;
		const models = selected === undefined ? listed : listed.map((model) => (model.id === selected ? { ...model, ...levelsFrom(configOptions) } : model));
		try { this.host.saveModels(models); }
		catch {
			// A full disk must not fail the turn; the list is refreshed again on the next session.
			if (!saveFailureLogged) { saveFailureLogged = true; console.error("Antigravity: could not save the model list."); }
		}
	}

	private onUpdate(update: Record<string, unknown>, frame: number): void {
		if (this.waiting) { this.whileWaiting(update, frame); return; }
		if (this.turn.finished) return;
		const content = isRecord(update.content) ? update.content : undefined;
		switch (update.sessionUpdate) {
			case "agent_message_chunk":
			case "agent_thought_chunk": {
				const text = content?.type === "text" && typeof content.text === "string" ? content.text : undefined;
				// Nothing is shown before this turn's own prompt. Said there, it disqualifies the session:
				// a reused one is abandoned for a fresh one, a fresh one is not parked afterwards.
				if (!this.prompt) {
					if (text !== "") { if (this.reusing) this.abandonReuse = true; else this.unseenOutput = true; }
					return;
				}
				// Non-text content: the turn may finish, but the session saw something its transcript won't hold.
				if (text === undefined) { this.unseenOutput = true; return; }
				// Only non-empty text is progress.
				if (text === "") return;
				this.touch();
				this.replyBytes += Buffer.byteLength(text);
				if (this.replyBytes > antigravityLimits.replyBytes) { this.stopReply(AntigravityMessage.TooLong); return; }
				this.turn.delta(update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking", text);
				return;
			}
			case "tool_call":
			case "tool_call_update":
				// One of this session's LearnHarness tools, during the prompt, with a proper call id: the agent announcing its call.
				if (this.prompt && this.agent?.isOurs(update.name) && isCallId(update.toolCallId)) {
					if (this.allowance && update.toolCallId === this.allowance.toolCallId) {
						// The allowed call ended without reaching the bridge. "failed" ends the allowance; "completed"
						// means something else ran it.
						if (update.status === "completed") { this.breach(update); return; }
						if (update.status === "failed") this.allowance = undefined;
					}
					this.touch();
					return;
				}
				this.breach(update);
				return;
			case "current_mode_update":
				if (typeof update.currentModeId !== "string") { this.unreadableState(); return; }
				this.agent?.observeMode(update.currentModeId, frame);
				if (this.prompt && update.currentModeId !== "default") this.stopReply(AntigravityMessage.ModeChanged);
				return;
			case "config_option_update": {
				// An update LearnHarness can't read leaves the mode unknown.
				if (!Array.isArray(update.configOptions)) { this.unreadableState(); return; }
				// Only an update that was taken may be saved: a stale one would put an old list back.
				if (this.observe(update.configOptions, frame)) this.refreshModels(update.configOptions);
				if (this.prompt && findConfigOption(this.view(), "mode")?.currentValue !== "default") this.stopReply(AntigravityMessage.ModeChanged);
				return;
			}
			case "usage_update":
				this.noteUsed(update.used);
				return; // no progress, no reset
			default:
				return; // available_commands_update, anything unknown: no progress, no reset
		}
	}

	/**
	 * While waiting the agent is blocked on the held call and should say nothing. Anything it does
	 * besides usage reports means the round can't be trusted to resume: expire. Updates for the held
	 * call itself may still arrive (stdout and the MCP request are separate channels).
	 */
	private whileWaiting(update: Record<string, unknown>, frame: number): void {
		switch (update.sessionUpdate) {
			case "agent_message_chunk":
			case "agent_thought_chunk":
				if (saysSomething(update)) this.expire();
				return;
			case "tool_call":
			case "tool_call_update": {
				// Only the held call's own status updates: its id AND its exact tool name.
				const held = this.held;
				const endpoint = this.agent?.tools?.endpoint;
				const own = held !== undefined && endpoint !== undefined && isCallId(held.toolCallId) && update.toolCallId === held.toolCallId
					&& update.name === agentToolName(endpoint.serverName, held.call.name) && (update.status === "pending" || update.status === "in_progress");
				if (!own) this.expire();
				return;
			}
			case "config_option_update":
				// Harmless only when readable and still on this prompt's model in mode "default".
				if (!Array.isArray(update.configOptions)) { this.expire(); return; }
				this.observe(update.configOptions, frame);
				if (findConfigOption(this.view(), "mode")?.currentValue !== "default" || findConfigOption(this.view(), "model")?.currentValue !== this.model.id) this.expire();
				return;
			case "usage_update":
				this.noteUsed(update.used);
				return;
			case "available_commands_update":
			case "session_info_update":
				return; // harmless
			default:
				// A mode update, or anything LearnHarness doesn't know: the round can't be trusted to resume.
				if (update.sessionUpdate === "current_mode_update") this.agent?.observeMode(update.currentModeId, frame);
				this.expire();
				return;
		}
	}

	/** A mode or config update LearnHarness can't read: the mode can't be confirmed, so the turn stops. */
	private unreadableState(): void {
		if (this.turn.finished) return;
		// During setup the next checkpoint stops the turn quietly; with a prompt open it is cancelled.
		if (this.prompt) this.stopReply(AntigravityMessage.ModeChanged);
		else this.turn.fail(AntigravityMessage.ModeNotSet);
	}

	/**
	 * Fail closed: allowed only for one of this session's tools, by its exact agent name, while this
	 * prompt is open and streaming with no call allowed or held, by selecting the allow_once option
	 * (never an "always" one). Everything else is rejected and stops the reply.
	 */
	private onPermission(params: Record<string, unknown>): unknown {
		const call = isRecord(params.toolCall) ? params.toolCall : {};
		if (this.waiting) { this.expire(); return rejectOnce(params); }
		if (this.prompt && !this.turn.finished && !this.held && !this.allowance && this.agent?.isOurs(call.name) && isCallId(call.toolCallId)) {
			const options = Array.isArray(params.options) ? params.options : [];
			const allow = options.find((option) => isRecord(option) && option.kind === "allow_once" && typeof option.optionId === "string") as { optionId: string } | undefined;
			if (allow) {
				this.allowance = { name: this.agent.plainName(call.name)!, toolCallId: call.toolCallId };
				this.touch();
				return { outcome: { outcome: "selected", optionId: allow.optionId } };
			}
		}
		this.breach(call);
		return rejectOnce(params);
	}

	/** Any tool use LearnHarness did not grant stops the reply. */
	private breach(call: Record<string, unknown>): void {
		// Under this session's own server segment, the tool's plain name; otherwise the title, as before.
		const ours = this.agent?.underOurServer(call.name);
		const what = [ours, call.title, call.kind].map(safeLabel).find((value) => value !== "");
		this.stopReply(this.agent?.tools ? toolBreachMessage(what ?? "a tool") : breachMessage(what ?? "a tool"));
	}

	/**
	 * An MCP call for one of this session's tools. Valid only as the call the last permission allowed,
	 * while a stream is attached and nothing is held: it becomes pi's tool call, the stream ends with
	 * "toolUse", and the prompt waits. Anything else is refused and ends the turn.
	 */
	private onToolCall(call: HeldCall): boolean {
		const allowance = this.allowance;
		this.allowance = undefined;
		if (this.waiting || this.held || !this.prompt || this.turn.finished || this.done || allowance?.name !== call.name) {
			this.refuseCall();
			return false;
		}
		this.held = { call, toolCallId: allowance.toolCallId };
		clearTimeout(this.inactivity);
		this.toolRounds++;
		// This stream's message carries only the context size it saw: never a sum over model rounds.
		const usage = this.turn.output.usage;
		usage.input = this.streamUsed ?? 0;
		usage.totalTokens = usage.input;
		const parked = this.turn;
		this.turn.toolUse({ type: "toolCall", id: call.id, name: call.name, arguments: call.arguments });
		const seen = [...this.input.messages, replayAssistant(this.turn.output.content)];
		const timer = setTimeout(() => this.expire(), this.lesson ? antigravityTimeouts.toolWaitMs : antigravityTimeouts.helperToolWaitMs);
		timer.unref();
		this.waiting = { seen: { systemText: this.input.systemText, modelId: this.model.id, messages: seen.length, hash: fingerprintHash(seen), toolsHash: this.input.toolsHash, firstHash: firstMessageHash(seen) }, timer };
		const registry = registryOf(this.connection).waiting;
		const other = registry.get(this.key!);
		if (other && other !== this) other.expire();
		registry.set(this.key!, this);
		// Offered only now that the turn is registered as waiting (the scope hands it over on the stream's end).
		this.offerContinuation(parked);
		// Turned off while the reply streamed: pi has the call (it replays if turned on again), but no wait holds agy.
		if (!this.host.available()) this.expire();
		return true;
	}

	/** A call LearnHarness won't run: the waiting prompt expires, a streaming one stops. */
	private refuseCall(): void {
		if (this.waiting) this.expire();
		else if (!this.turn.finished) this.stopReply(AntigravityMessage.UnexpectedToolCall);
	}

	/**
	 * Continue the waiting prompt into `turn` when this request is exactly the held call's result:
	 * same model, system text and tools; the conversation the agent has seen, then the assistant
	 * message with that one call, then only its result. Otherwise the prompt expires (the caller then
	 * runs the ordinary path, a fresh session with the full replay). Returns whether it attached.
	 * The thinking level is not compared: the open prompt keeps the level it was confirmed at, and
	 * LearnHarness's answer run can ask for another one (measured: "off" on the question turn,
	 * "medium" on the answer run of the same lesson).
	 * A HELPER (not a lesson) may follow the result with user messages: the PDF reader and the
	 * visual maker deliver rendered pages that way. Their content goes out with the call's result,
	 * so the round still resumes. A lesson's result must stand alone (a steer after it replays).
	 */
	resume(turn: PiStreamAdapter, model: Model<Api>, messages: AgentMessages, plan: ToolPlan, admitted?: AntigravityInput): boolean {
		const waiting = this.waiting;
		const held = this.held;
		if (!waiting || !held || this.done || !this.connection.alive) { this.expire(); return false; }
		const input = admitted ?? toAntigravityInput(messages, plan.tools);
		const conversation = messages.filter((message) => message.role !== "system");
		const assistant = conversation[waiting.seen.messages - 1];
		const [result, ...after] = conversation.slice(waiting.seen.messages);
		const ids = assistant?.role === "assistant" ? assistant.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])) : [];
		// Only a helper's result may be followed (by user messages), and never an error result.
		const followers = after.length === 0 || (!this.lesson && result?.role === "toolResult" && !result.isError && after.every((message) => message.role === "user"));
		const matches = model.id === this.model.id
			&& input.systemText === waiting.seen.systemText && input.toolsHash === waiting.seen.toolsHash
			&& conversation.length >= waiting.seen.messages + 1 && followers
			&& ids.length === 1 && ids[0] === held.call.id
			&& result?.role === "toolResult" && result.toolCallId === held.call.id
			&& fingerprintHash(input.messages.slice(0, waiting.seen.messages)) === waiting.seen.hash;
		if (!matches || result?.role !== "toolResult") { this.expire(); return false; }
		// A helper's pictures (in the result or what follows it) are seeable here: admission refused any it couldn't see.
		// The answer must really go out on a live response; otherwise the ordinary path replays it (never lost).
		const endpoint = this.agent?.tools?.endpoint;
		if (!endpoint?.canResolve(held.call.id)) { this.expire(); return false; }
		this.leaveWaiting();
		this.held = undefined;
		// Attach, then answer, in one synchronous step: the agent's next updates find the new stream.
		this.detachStreams();
		this.turn = turn;
		this.model = model;
		this.input = input;
		this.streamUsed = undefined;
		this.touch();
		const extra = after.flatMap((message) => (message.role !== "user" ? [] : typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content));
		endpoint.resolve(held.call.id, extra.length ? { ...result, content: [...result.content, ...extra] } : result);
		return true;
	}

	/** Abort-listener removers of the streams this prompt has streamed into. */
	private readonly detachers: (() => void)[] = [];

	/** Register `remove` to run when the prompt moves past the current stream (resume) or ends. */
	adoptStream(remove: () => void): void {
		this.detachers.push(remove);
	}

	/** The run's own signal a worker scope handed over: at most one listener on it at a time, however many rounds. */
	private owner: { signal: AbortSignal; remove: () => void } | undefined;

	private listenToOwner(signal: AbortSignal): void {
		if (this.owner?.signal === signal) return;
		this.owner?.remove();
		// A job abort: expire a waiting call, or stop the stream it is in, whichever round that is.
		const onAbort = () => this.abortFrom(this.turn);
		signal.addEventListener("abort", onAbort, { once: true });
		const remove = () => signal.removeEventListener("abort", onAbort);
		this.owner = { signal, remove };
		this.adoptStream(() => { remove(); if (this.owner?.signal === signal) this.owner = undefined; });
		if (signal.aborted) onAbort();
	}

	/** Each attached stream's request signal and how its abort listener is removed. */
	private readonly streamSignals = new WeakMap<PiStreamAdapter, { signal: AbortSignal; remove: () => void }>();

	/** `turn` streams for a request with `signal`; `remove` stops listening on it. */
	bindStream(turn: PiStreamAdapter, signal: AbortSignal | undefined, remove: () => void): void {
		this.adoptStream(remove);
		if (signal) this.streamSignals.set(turn, { signal, remove });
	}

	/**
	 * A helper's worker request scope (worker-request-admission.ts) aborts each request's signal once
	 * that request has ended, also when it ended with "toolUse". Offer the parked call the way the
	 * Claude Code provider does: the scope hands it the run's own signal (a job abort then expires the
	 * wait like Stop), and retires it when the run ends without coming back (extraction's submit).
	 */
	private offerContinuation(parked: PiStreamAdapter): void {
		const bound = this.streamSignals.get(parked);
		if (!bound) return;
		offerWorkerContinuation(bound.signal, {
			message: parked.output,
			handoff: (owner) => {
				if (this.turn !== parked || !this.waiting) return undefined;
				bound.remove(); // the request's own cleanup abort is not a Stop
				this.listenToOwner(owner);
				return () => { if (this.turn === parked && this.waiting) this.expire(); };
			},
		});
	}

	private detachStreams(): void {
		for (const remove of this.detachers.splice(0)) remove();
	}

	private noteUsed(used: unknown): void {
		if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return;
		this.promptUsed = used;
		if (!this.waiting) this.streamUsed = used;
	}

	/** No longer waiting (resumed, expired or done). */
	private leaveWaiting(): void {
		if (!this.waiting) return;
		clearTimeout(this.waiting.timer);
		this.waiting = undefined;
		const registry = registryOf(this.connection).waiting;
		if (this.key !== undefined && registry?.get(this.key) === this) registry.delete(this.key);
	}

	/**
	 * The waiting prompt can't resume: cancel it (the agent aborts the held request itself), fail what
	 * is still held, and let run() close the session and release the process. A later request with
	 * the result finds no waiting prompt and gets a fresh session with the full replay.
	 */
	expire(): void {
		if (this.expired || this.done) return;
		this.expired = true;
		this.leaveWaiting();
		this.allowance = undefined;
		this.held = undefined;
		this.cancel();
		this.agent?.tools?.endpoint.failHeld("The tool call expired.");
	}

	/**
	 * Fail the turn now. With a prompt open, session/cancel follows once the
	 * current stdout chunk is processed, so every permission answer in it is
	 * written first. With none open there is nothing to cancel: the process
	 * may already be acting, so it is killed.
	 */
	private stopReply(message: string): void {
		this.turn.fail(message);
		if (!this.prompt) { this.connection.kill(); return; }
		setImmediate(() => { if (!this.done) this.cancel(); });
	}

	/** session/cancel once, then kill the process if the prompt hasn't resolved within the grace period. */
	private cancel(): void {
		if (this.cancelling || !this.sessionId || this.done) return;
		this.cancelling = true;
		clearTimeout(this.inactivity);
		const prompt = this.prompt;
		if (!prompt) return;
		this.connection.notify("session/cancel", { sessionId: this.sessionId });
		let timer: NodeJS.Timeout | undefined;
		const graceOver = new Promise<boolean>((resolve) => {
			timer = setTimeout(() => resolve(false), antigravityTimeouts.cancelGraceMs);
			timer.unref();
		});
		void Promise.race([prompt.then(() => true, () => true), graceOver]).then((settled) => {
			clearTimeout(timer);
			if (!settled) this.connection.kill();
		});
	}

	/** Progress restarts the inactivity timer: the prompt starting or resuming, non-empty text or thinking,
	 *  and this session's own tool being announced or allowed. Usage reports and empty chunks are not progress. */
	private touch(): void {
		if (!this.prompt || this.cancelling) return;
		clearTimeout(this.inactivity);
		this.inactivity = setTimeout(() => {
			this.turn.fail(AntigravityMessage.StoppedResponding);
			this.cancel();
		}, antigravityTimeouts.inactivityMs);
		this.inactivity.unref();
	}

	private settle(result: unknown): void {
		if (this.turn.finished) return;
		if (!isRecord(result)) { this.turn.fail(AntigravityMessage.NoStopReason); return; }
		// After tool rounds the context size the agent last reported decides; never seen one: the result's own counts.
		if (this.toolRounds > 0 && this.promptUsed !== undefined) this.turn.setContextUsage(result.usage, this.promptUsed);
		else this.turn.setUsage(result.usage);
		const reason = result.stopReason;
		switch (reason) {
			case "end_turn": this.turn.finish("stop"); return;
			case "max_tokens": this.turn.finish("length"); return;
			case "cancelled": this.turn.fail(AntigravityMessage.Aborted, "aborted"); return;
			case "refusal": this.turn.fail(AntigravityMessage.Refusal); return;
			default:
				this.turn.fail(typeof reason === "string" && /^[a-z_]{1,40}$/.test(reason) ? `Antigravity stopped early (${reason}).` : AntigravityMessage.NoStopReason);
		}
	}
}

/** What one stream call may use: its tools, its key, and whether it is a lesson's turn. */
interface ToolPlan {
	key: string | undefined;
	lesson: boolean;
	tools: readonly Tool[];
}

let lookupFailureLogged = false;

/**
 * Whether a keyed call is a lesson's turn, asked of the host ONCE per turn. A lookup that throws
 * counts as a helper (never parked, never reused), logged once without detail. A host with no
 * lookup counts every keyed call as a lesson (the behaviour before helpers; production has one).
 */
function classify(host: AntigravityHost, key: string | undefined): boolean {
	if (key === undefined) return false;
	if (!host.isLessonKey) return true;
	try { return host.isLessonKey(key) === true; }
	catch {
		if (!lookupFailureLogged) { lookupFailureLogged = true; console.error("Antigravity: the lesson lookup failed; the call runs as a helper."); }
		return false;
	}
}

/**
 * A call under a lesson's key that is not that lesson: its system text or tools differ from what the
 * lesson's agent session has seen AND its conversation does not start with the lesson's first
 * message (a lesson keeps that across its phases, prober to teacher). It must not touch the
 * lesson's session: it runs as a helper under its own private key.
 */
function foreignTo(seen: SeenFingerprint | undefined, input: AntigravityInput): boolean {
	if (!seen) return false;
	if (seen.systemText === input.systemText && seen.toolsHash === input.toolsHash) return false;
	return seen.firstHash !== undefined && seen.firstHash !== firstMessageHash(input.messages);
}

/**
 * The tools a call is given. A lesson (a chat's turn) without the tools switch, or a call with
 * toolChoice "none", runs text-only, as before tools were supported. A HELPER (any other caller:
 * jobs, extraction, plugins) that declares tools must get them, or it would run half-working: it
 * is refused when the tools switch is off or it has no session id to resume a held call under.
 */
function toolPlan(messages: AgentMessages, key: string | undefined, toolChoice: unknown, lesson: boolean): ToolPlan | { refusal: string } {
	const declared = toolChoice === "none" ? [] : declaredTools(messages);
	if (!declared.length) return { key, lesson, tools: [] };
	if (key !== undefined && antigravityToolsOn()) return { key, lesson, tools: declared };
	if (lesson) return { key, lesson, tools: [] };
	return { refusal: antigravityToolsOn() ? AntigravityMessage.HelperNeedsSession : AntigravityMessage.HelperNeedsTools };
}

/** The tools a call would be given if it were a lesson (for comparing its shape with a session). */
function toolPlanTools(messages: AgentMessages, key: string | undefined, toolChoice: unknown): readonly Tool[] {
	const plan = toolPlan(messages, key, toolChoice, true);
	return "refusal" in plan ? [] : plan.tools;
}

/**
 * The last door for HELPER calls, before the agent starts: with LH_ANTIGRAVITY_HELPERS=0 any helper
 * that would use tools or pictures is refused (a tool-less, picture-less call, the lesson's own
 * compaction among them, still runs: it always did); pictures the agent or model can't see are
 * refused here when the agent's handshake is already known (otherwise right after initialize).
 */
function helperRefusal(plan: ToolPlan, messages: AgentMessages, model: Model<Api>, host: AntigravityHost, live: AgentConnection | undefined): string | undefined {
	if (plan.lesson) return undefined;
	const pictures = messagesHaveImages(messages);
	if ((host.helpersOn?.() ?? true) === false && (plan.tools.length > 0 || pictures)) return ANTIGRAVITY_LESSONS_ONLY;
	if (!pictures) return undefined;
	// The agent's handshake counts only once it is known (a running process).
	if (!canUsePromptImages(model, live?.handshake)) return AntigravityMessage.HelperNeedsImages;
	return undefined;
}

/** What a stream call may do: refused (expiring a prompt waiting under its key), or admitted as `plan`. */
type Admission =
	| { kind: "refuse"; message: string; reason: "error" | "aborted"; waiting: TurnSession | undefined }
	| {
		kind: "admit";
		/** The prompt waiting under the call's key, which this call continues or expires. */
		waiting: TurnSession | undefined;
		plan: ToolPlan;
		/** The call's input, when admission already built it for `plan.tools` (else built when it is needed). */
		input: AntigravityInput | undefined;
	};

/**
 * Every door a stream call passes before anything starts, in order: lesson or helper (decided once:
 * a waiting prompt keeps its own classification), a foreign call under a lesson's key moved to its
 * own private key, availability, an aborted signal, the tools it may use, the helper rules. `live` is
 * the running process, looked up only for a keyed call.
 */
function admitTurn(model: Model<Api>, messages: AgentMessages, options: SimpleStreamOptions | undefined, currentHost: AntigravityHost, live: AgentConnection | undefined): Admission {
	let key = options?.sessionId ? options.sessionId : undefined;
	const registry = live ? registryOf(live) : undefined;
	let waiting = key !== undefined ? registry?.waiting.get(key) : undefined;
	let lesson = waiting ? waiting.isLesson : classify(currentHost, key);
	let input: AntigravityInput | undefined;
	// A call under a lesson's key that is not that lesson runs under its own private key and never
	// touches the lesson's waiting or parked session.
	if (lesson && key !== undefined && registry) {
		const shape = toAntigravityInput(messages, toolPlanTools(messages, key, options?.toolChoice));
		// A lesson's waiting prompt is what the agent has seen; otherwise the lesson's parked session.
		const lessonSeen = waiting ? waiting.waitingSeen : registry.park.peek(key);
		if (foreignTo(lessonSeen, shape)) {
			key = `${key}\u0000${hashStrings([shape.systemText, shape.toolsHash])}`;
			lesson = false;
			waiting = registry.waiting.get(key);
		}
		input = shape;
	}
	const refuse = (message: string, reason: "error" | "aborted" = "error"): Admission => ({ kind: "refuse", message, reason, waiting });
	// The last door: nothing starts unless the server says this provider is available now.
	if (!currentHost.available()) return refuse(AntigravityMessage.Off);
	if (options?.signal?.aborted) return refuse(AntigravityMessage.Aborted, "aborted");
	// What this call may use; a helper that needs tools it can't have is refused before anything starts.
	const plan = toolPlan(messages, key, options?.toolChoice, lesson);
	if ("refusal" in plan) return refuse(plan.refusal);
	const refusal = helperRefusal(plan, messages, model, currentHost, live);
	if (refusal) return refuse(refusal);
	// The shape built above is this call's input when it was built for the same tools.
	return { kind: "admit", waiting, plan, input: input && input.toolsHash === toolsHash(plan.tools) ? input : undefined };
}

export interface StreamDeps {
	runtime?: () => AntigravityRuntime;
	host?: () => AntigravityHost;
}

export function createAntigravityStreamFunction({ runtime = antigravityRuntime, host = antigravityHost }: StreamDeps = {}): StreamFunction<Api, SimpleStreamOptions> {
	return (model, context, options) => {
		const stream = createAssistantMessageEventStream();
		const turn = new PiStreamAdapter(stream, model);
		const signal = options?.signal;
		let session: TurnSession | undefined;
		// Abort fails the turn at once, whatever stage it is in.
		const onAbort = () => { if (session) session.abortFrom(turn); else turn.fail(AntigravityMessage.Aborted, "aborted"); };
		void (async () => {
			const currentHost = host();
			const live = options?.sessionId ? runtime().connection : undefined;
			const admission = admitTurn(model, context.messages, options, currentHost, live);
			if (admission.kind === "refuse") { admission.waiting?.expire(); turn.fail(admission.message, admission.reason); return; }
			const { waiting, plan } = admission;
			// A prompt of this chat is waiting for a tool result: this request continues it, or it expires.
			if (waiting?.resume(turn, model, context.messages, plan, admission.input)) {
				session = waiting;
				signal?.addEventListener("abort", onAbort, { once: true });
				const remove = () => signal?.removeEventListener("abort", onAbort);
				// Kept while this stream's own tool call waits (Stop then expires that wait); removed when the
				// prompt moves past this stream or ends, and when the stream ends any other way.
				waiting.bindStream(turn, signal, remove);
				turn.onEnd(() => { if (turn.output.stopReason !== "toolUse") remove(); });
				return;
			}
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				let acquired: { connection: AgentConnection; release: () => void };
				// In use from the moment the turn asks, so an opt-out during a cold start waits for it.
				try { acquired = await runtime().acquire(); }
				catch (error) { turn.fail(describeAgentError(error)); return; }
				const { connection, release } = acquired;
				try {
					if (turn.finished) return;
					session = new TurnSession(connection, turn, currentHost);
					session.bindStream(turn, signal, () => signal?.removeEventListener("abort", onAbort));
					await session.run(model, context.messages, options?.reasoning, plan);
				} finally { release(); }
			} finally {
				signal?.removeEventListener("abort", onAbort);
			}
		})().catch((error: unknown) => {
			console.error("Antigravity turn failed:", error instanceof Error ? error.name : "unknown error");
			turn.fail(describeAgentError(error));
		});
		return stream;
	};
}

export const streamAntigravity = createAntigravityStreamFunction();
