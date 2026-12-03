/**
 * One Antigravity PROMPT (an ACP session/prompt) across its tool rounds: the
 * session it runs on (fresh, or the chat's parked one), the fail-closed checks
 * before it is sent (approval mode "default", the model, the thinking level),
 * routing of the agent's updates, permission requests and MCP calls, and every
 * way it can stop. When the agent calls a LearnHarness tool the pi stream ends
 * with "toolUse" and the prompt waits for the next stream call to bring that
 * call's result (resume), or expires.
 */
import type { Api, Model, ThinkingLevel, Tool } from "@earendil-works/pi-ai";

import { AcpTransportError, isRecord, stripUrls } from "./acp-client.ts";
import { AntigravityMessage, breachMessage, toolBreachMessage } from "./constants.ts";
import type { AntigravityHost } from "./host.ts";
import { canUsePromptImages, findConfigOption, levelsFrom, modelsFromOptions } from "./models.ts";
import { antigravityTimeouts, describeAgentError, isValueRefusal, rejectOnce, type AgentConnection, type SessionListener } from "./runtime.ts";
import { AgentSession, openRawSession, registryOf, saysSomething, setSessionOption, type SessionPark } from "./session.ts";
import type { PiStreamAdapter } from "./stream.ts";
import { agentToolName, type EndpointHooks, type HeldCall, type SessionEndpoint } from "./tool-bridge.ts";
import { fingerprintHash, firstMessageHash, replayableMessages, replayAssistant, ReplyMarkerGuard, reuseTailParts, toAntigravityInput, toPromptBlocks, type AntigravityInput, type Part, type PromptBlock, type SeenFingerprint } from "./transcript.ts";
import { antigravityReuseOn, antigravityToolsOn } from "../../core/fork-config.ts";
import { offerWorkerContinuation } from "../worker-request-admission.ts";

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

export type AgentMessages = Parameters<typeof toAntigravityInput>[0];

/**
 * One ACP session/prompt, across its tool rounds: setup, the prompt, routing and every way it can stop. A prompt
 * streams into one pi stream at a time: when the agent calls a LearnHarness tool, that stream ends
 * with "toolUse" and the prompt WAITS (open, no stream attached, holding the process) until the
 * next stream call for the chat brings exactly that call's result and attaches (resume), or it
 * expires.
 */
export class PromptRun {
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
	/**
	 * Set while waiting, from the MCP call's arrival until its result is handed over (or the wait ends):
	 * the held call and the tool call id its permission was granted for, what the agent has seen, and
	 * the expiry timer.
	 */
	private waiting: { call: HeldCall; toolCallId: unknown; seen: SeenFingerprint; timer: NodeJS.Timeout } | undefined;
	private expired = false;
	/** Tool rounds this prompt has had (each ended a pi stream with "toolUse"). */
	private toolRounds = 0;
	/** The context size (usage_update.used) the agent last reported: in the attached stream, and in the whole prompt. */
	private streamUsed: number | undefined;
	private promptUsed: number | undefined;
	/** Detects leaked replay/harness markers at line start in assistant text chunks. */
	private readonly replyGuard = new ReplyMarkerGuard();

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

	async run(model: Model<Api>, messages: AgentMessages, reasoning: ThinkingLevel | undefined, plan: TurnPlan): Promise<void> {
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
			// The chat's parked session when it may continue; otherwise (or when it spoke during setup) a fresh one.
			const prompt = (park ? await this.prepareReused(model, input, reasoning, park, key!) : null) ?? await this.prepareFresh(model, input, reasoning);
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
			this.signals.detachAll();
			const session = this.agent;
			if (session) {
				// Parked only after a clean "stop" with nothing unseen or held, on a live, unpoisoned session;
				// anything else is closed. The last attached stream's request is what the session has seen.
				// (A prompt that ended while waiting is never parked: its last stream ended with "toolUse".)
				if (park && this.turn.output.stopReason === "stop" && !this.unseenOutput && !session.poisoned && !session.closed && connection.alive) {
					const seen = [...this.input.messages, replayAssistant(this.turn.output.content)];
					session.seen = { systemText: this.input.systemText, modelId: this.model.id, messages: seen.length, hash: fingerprintHash(seen), toolsHash: this.input.toolsHash, firstHash: firstMessageHash(seen) };
					park.put(key!, session);
				} else session.close();
			}
		}
	}

	/**
	 * The parked session made ready for the prompt, when `park` holds one under `key` that may continue
	 * this conversation; returns the prompt blocks (only the tail the agent has not seen). Null when there
	 * is none, or when it spoke during setup: then it is closed and this turn runs fresh, once.
	 */
	private async prepareReused(model: Model<Api>, input: AntigravityInput, reasoning: ThinkingLevel | undefined, park: SessionPark, key: string): Promise<PromptBlock[] | null> {
		this.checkPictures(model, input);
		const reused = park.take(key, (session) => this.fits(session, input, model.id, reasoning));
		if (!reused) return null;
		// The agent already has the system text and everything but the tail.
		this.agent = reused.session;
		this.reusing = true;
		reused.session.target = this.listener;
		reused.session.calls = this.callRoute;
		this.sessionId = reused.session.sessionId;
		const prompt = toPromptBlocks(reused.tail, this.promptImages());
		await this.confirmOptions(model, reasoning, true);
		if (this.abandonReuse) {
			reused.session.close();
			this.agent = undefined;
			this.sessionId = undefined;
			this.reusing = false;
			this.abandonReuse = false;
			return null;
		}
		// This turn may refresh the levels of the model it selected (only that one), from what it already received.
		this.refreshModels(this.view(), model.id);
		return prompt;
	}

	/** A fresh session made ready for the prompt; returns the prompt blocks (the whole conversation). */
	private async prepareFresh(model: Model<Api>, input: AntigravityInput, reasoning: ThinkingLevel | undefined): Promise<PromptBlock[]> {
		this.checkPictures(model, input);
		const append = this.connection.handshake.systemPromptAppend;
		const images = this.promptImages();
		const session = await this.openSession(input, append);
		this.sessionId = session.sessionId;
		const transcript = toPromptBlocks(input.transcriptParts, images);
		const prompt: PromptBlock[] = append ? transcript : [{ type: "text", text: input.systemText }, ...transcript];
		await this.confirmOptions(model, reasoning, false);
		// This turn may refresh the levels of the model it selected (only that one), from what it already received.
		this.refreshModels(this.view(), model.id);
		return prompt;
	}

	/** Learner images go out as image blocks only with the tools switch on and an agent that takes them. */
	private promptImages(): boolean {
		return antigravityToolsOn() && this.connection.handshake.promptImages;
	}

	/** A helper that hands over pictures must have them seen (a vision task on a placeholder would be half-working). */
	private checkPictures(model: Model<Api>, input: AntigravityInput): void {
		if (!this.lesson && !canUsePromptImages(model, this.connection.handshake) && input.messages.some((message) => message.images?.length)) throw new StopTurn(AntigravityMessage.HelperNeedsImages);
		this.checkpoint();
	}

	/** The fail-closed checks every prompt passes, on a reused session or a fresh one, from the freshest view. */
	private async confirmOptions(model: Model<Api>, reasoning: ThinkingLevel | undefined, reused: boolean): Promise<void> {
		const session = this.agent!;
		this.checkpoint();
		await this.pinDefaultMode();
		this.checkpoint();
		await this.selectModel(model.id);
		this.checkpoint();
		// A fresh session's own level for this model, before LearnHarness sets one.
		if (!reused) session.defaultLevel = findConfigOption(this.view(), "thought_level")?.currentValue;
		const level = await this.pinThinkingLevel(reasoning);
		this.checkpoint();
		session.appliedLevel = level;
		// The freshest view decides: a change made while setting another option is caught here.
		if (findConfigOption(this.view(), "mode")?.currentValue !== "default") throw new StopTurn(AntigravityMessage.ModeNotSet);
		if (findConfigOption(this.view(), "model")?.currentValue !== model.id) throw new StopTurn(AntigravityMessage.ModelUnavailable);
		if (level !== undefined && findConfigOption(this.view(), "thought_level")?.currentValue !== level) throw new StopTurn(AntigravityMessage.LevelNotSet);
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
		// Said before this turn's prompt, between session/new's answer and the watch: as for any text before the prompt.
		onEarlySpeech: () => { if (this.reusing) this.abandonReuse = true; else this.unseenOutput = true; },
	};

	/** This turn's routing for its session's MCP endpoint. */
	private readonly callRoute: EndpointHooks = {
		onCall: (call) => this.onToolCall(call),
		onAbort: (call) => {
			// The agent gave up on the held call (its own limit, or a cancel): the round can't complete.
			if (this.waiting?.call.id !== call.id) return;
			this.expire();
		},
		onInvalid: () => this.refuseCall(),
	};

	/** One session/set_config_option as a setup request; its answer updates the view. A refusal of the
	 *  value fails the turn with `refused`; sign-in and account problems keep their own message. */
	private async setOption(configId: string, value: string, refused: string): Promise<void> {
		try {
			// Killed while the answer was in flight (the sign-in line, a bad line): that is reported, nothing from it is used.
			const { configOptions, frame } = await setSessionOption(this.connection, this.sessionId!, configId, value);
			this.observe(configOptions, frame);
		} catch (error) {
			if (isValueRefusal(error)) throw new StopTurn(refused);
			throw error;
		}
	}

	/** Mode "default" from a mode config option, or the turn fails closed. */
	private async pinDefaultMode(): Promise<void> {
		const mode = findConfigOption(this.view(), "mode");
		if (!mode || !mode.values.some((value) => value.id === "default")) throw new StopTurn(AntigravityMessage.ModeNotSet);
		if (mode.currentValue !== "default") await this.setOption(mode.configId, "default", AntigravityMessage.ModeNotSet);
	}

	/** The requested model from a model config option, or the turn fails closed. */
	private async selectModel(modelId: string): Promise<void> {
		const option = findConfigOption(this.view(), "model");
		if (!option || !option.values.some((value) => value.id === modelId)) throw new StopTurn(AntigravityMessage.ModelUnavailable);
		if (option.currentValue !== modelId) await this.setOption(option.configId, modelId, AntigravityMessage.ModelUnavailable);
	}

	/**
	 * The thinking level pi asked for, by its own name, when the current view offers it for the
	 * selected model. Not offered: nothing is sent and the agent's default stays. Returns the
	 * value that must be confirmed before the prompt, if any.
	 */
	private async pinThinkingLevel(requested: ThinkingLevel | undefined): Promise<string | undefined> {
		if (!requested) return undefined;
		const option = findConfigOption(this.view(), "thought_level");
		if (!option || !option.values.some((value) => value.id === requested)) return undefined;
		if (option.currentValue !== requested) await this.setOption(option.configId, requested, AntigravityMessage.LevelNotSet);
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
		if (this.waiting) { this.whileWaiting(this.waiting, update, frame); return; }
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
				if (update.sessionUpdate === "agent_message_chunk") {
					const checked = this.replyGuard.push(text);
					if (checked.safe) this.turn.delta("text", checked.safe);
					if (checked.breach) { this.stopReply(AntigravityMessage.SimulatedToolCall); return; }
				} else {
					const flushed = this.replyGuard.flush();
					if (flushed.safe) this.turn.delta("text", flushed.safe);
					if (flushed.breach) { this.stopReply(AntigravityMessage.SimulatedToolCall); return; }
					this.turn.delta("thinking", text);
				}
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
	private whileWaiting(held: NonNullable<PromptRun["waiting"]>, update: Record<string, unknown>, frame: number): void {
		switch (update.sessionUpdate) {
			case "agent_message_chunk":
			case "agent_thought_chunk":
				if (saysSomething(update)) this.expire();
				return;
			case "tool_call":
			case "tool_call_update": {
				// Only the held call's own status updates: its id AND its exact tool name.
				const endpoint = this.agent?.tools?.endpoint;
				const own = endpoint !== undefined && isCallId(held.toolCallId) && update.toolCallId === held.toolCallId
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
		if (this.prompt && !this.turn.finished && !this.allowance && this.agent?.isOurs(call.name) && isCallId(call.toolCallId)) {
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
		if (this.waiting || !this.prompt || this.turn.finished || this.done || allowance?.name !== call.name) {
			this.refuseCall();
			return false;
		}
		const flushed = this.replyGuard.flush();
		if (flushed.safe) this.turn.delta("text", flushed.safe);
		if (flushed.breach) {
			this.stopReply(AntigravityMessage.SimulatedToolCall);
			return false;
		}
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
		this.waiting = { call, toolCallId: allowance.toolCallId, seen: { systemText: this.input.systemText, modelId: this.model.id, messages: seen.length, hash: fingerprintHash(seen), toolsHash: this.input.toolsHash, firstHash: firstMessageHash(seen) }, timer };
		const registry = registryOf(this.connection).waiting;
		const other = registry.get(this.key!);
		if (other && other !== this) other.expire();
		registry.set(this.key!, this);
		// Offered only now that the turn is registered as waiting (the scope hands it over on the stream's end).
		this.signals.offerContinuation(parked, () => this.turn === parked && !!this.waiting, () => this.expire());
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
	resume(turn: PiStreamAdapter, model: Model<Api>, messages: AgentMessages, plan: TurnPlan, admitted?: AntigravityInput): boolean {
		const waiting = this.waiting;
		if (!waiting || this.done || !this.connection.alive) { this.expire(); return false; }
		const input = admitted ?? toAntigravityInput(messages, plan.tools);
		const conversation = replayableMessages(messages);
		const assistant = conversation[waiting.seen.messages - 1];
		const [result, ...after] = conversation.slice(waiting.seen.messages);
		const ids = assistant?.role === "assistant" ? assistant.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])) : [];
		// Only a helper's result may be followed (by user messages), and never an error result.
		const followers = after.length === 0 || (!this.lesson && result?.role === "toolResult" && !result.isError && after.every((message) => message.role === "user"));
		const matches = model.id === this.model.id
			&& input.systemText === waiting.seen.systemText && input.toolsHash === waiting.seen.toolsHash
			&& conversation.length >= waiting.seen.messages + 1 && followers
			&& ids.length === 1 && ids[0] === waiting.call.id
			&& result?.role === "toolResult" && result.toolCallId === waiting.call.id
			&& fingerprintHash(input.messages.slice(0, waiting.seen.messages)) === waiting.seen.hash;
		if (!matches || result?.role !== "toolResult") { this.expire(); return false; }
		// A helper's pictures (in the result or what follows it) are seeable here: admission refused any it couldn't see.
		// The answer must really go out on a live response; otherwise the ordinary path replays it (never lost).
		const endpoint = this.agent?.tools?.endpoint;
		if (!endpoint?.canResolve(waiting.call.id)) { this.expire(); return false; }
		this.leaveWaiting();
		// Attach, then answer, in one synchronous step: the agent's next updates find the new stream.
		this.signals.detachAll();
		this.turn = turn;
		this.model = model;
		this.input = input;
		this.streamUsed = undefined;
		this.replyGuard.reset();
		this.touch();
		const extra = after.flatMap((message) => (message.role !== "user" ? [] : typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content));
		endpoint.resolve(waiting.call.id, extra.length ? { ...result, content: [...result.content, ...extra] } : result);
		return true;
	}

	/** The request signals of the streams this prompt has streamed into, and a worker run's own. */
	private readonly signals = new SignalBinding(() => this.abortFrom(this.turn));

	/** `turn` streams for a request with `signal`; `remove` stops listening on it (when the prompt moves past `turn`, or ends). */
	bindStream(turn: PiStreamAdapter, signal: AbortSignal | undefined, remove: () => void): void {
		this.signals.bind(turn, signal, remove);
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
			case "end_turn":
			case "max_tokens": {
				const flushed = this.replyGuard.flush();
				if (flushed.safe) this.turn.delta("text", flushed.safe);
				if (flushed.breach) { this.turn.fail(AntigravityMessage.SimulatedToolCall); return; }
				this.turn.finish(reason === "end_turn" ? "stop" : "length");
				return;
			}
			case "cancelled": this.turn.fail(AntigravityMessage.Aborted, "aborted"); return;
			case "refusal": this.turn.fail(AntigravityMessage.Refusal); return;
			default:
				this.turn.fail(typeof reason === "string" && /^[a-z_]{1,40}$/.test(reason) ? `Antigravity stopped early (${reason}).` : AntigravityMessage.NoStopReason);
		}
	}
}

/** What one stream call may use: its tools, its key, and whether it is a lesson's turn (stream.ts decides it). */
export interface TurnPlan {
	key: string | undefined;
	lesson: boolean;
	tools: readonly Tool[];
}

/**
 * The abort signals one prompt listens to. Each stream it streams into has its request's signal (the
 * stream function adds the listener; its remover is kept here). A helper's worker request scope
 * (worker-request-admission.ts) aborts each request's signal once that request has ended, also when it
 * ended with "toolUse": the parked call is offered the way the Claude Code provider does, so the scope
 * hands over the run's own signal (a job abort then stops the prompt like Stop) and retires the wait
 * when the run ends without coming back (extraction's submit).
 */
class SignalBinding {
	/** Abort-listener removers of the streams this prompt has streamed into (and of the run's own signal). */
	private readonly detachers: (() => void)[] = [];
	/** Each attached stream's request signal and how its abort listener is removed. */
	private readonly streams = new WeakMap<PiStreamAdapter, { signal: AbortSignal; remove: () => void }>();
	/** The run's own signal a worker scope handed over: at most one listener on it at a time, however many rounds. */
	private owner: { signal: AbortSignal; remove: () => void } | undefined;

	/** `onOwnerAbort`: a job abort expires a waiting call, or stops the stream it is in, whichever round that is. */
	constructor(private readonly onOwnerAbort: () => void) {}

	/** `turn` streams for a request with `signal`; `remove` stops listening on it. */
	bind(turn: PiStreamAdapter, signal: AbortSignal | undefined, remove: () => void): void {
		this.detachers.push(remove);
		if (signal) this.streams.set(turn, { signal, remove });
	}

	/**
	 * `parked` ended with "toolUse" and the prompt waits: offer it to its request's worker scope, if any.
	 * `waiting`: the prompt is still waiting on exactly that stream; `retire`: give up the wait.
	 */
	offerContinuation(parked: PiStreamAdapter, waiting: () => boolean, retire: () => void): void {
		const bound = this.streams.get(parked);
		if (!bound) return;
		offerWorkerContinuation(bound.signal, {
			message: parked.output,
			handoff: (owner) => {
				if (!waiting()) return undefined;
				bound.remove(); // the request's own cleanup abort is not a Stop
				this.listenToOwner(owner);
				return () => { if (waiting()) retire(); };
			},
		});
	}

	/** Stop listening to every signal bound so far (the prompt moved past its stream, or ended). */
	detachAll(): void {
		for (const remove of this.detachers.splice(0)) remove();
	}

	private listenToOwner(signal: AbortSignal): void {
		if (this.owner?.signal === signal) return;
		this.owner?.remove();
		const onAbort = () => this.onOwnerAbort();
		signal.addEventListener("abort", onAbort, { once: true });
		const remove = () => signal.removeEventListener("abort", onAbort);
		this.owner = { signal, remove };
		this.detachers.push(() => { remove(); if (this.owner?.signal === signal) this.owner = undefined; });
		if (signal.aborted) onAbort();
	}
}
