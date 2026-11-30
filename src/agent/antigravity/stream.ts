/**
 * One Antigravity turn as a pi stream function (the shape of
 * claude-code/stream.ts): the doors a call passes before anything starts
 * (admitTurn), then either the chat's prompt that waits for this call's tool
 * result, or a new prompt (prompt-run.ts) on the shared process, streaming
 * text back through a PiStreamAdapter. The agent gets no tool of its own: any
 * attempt to use one stops the reply. A lesson's declared LearnHarness tools
 * reach it through the loopback MCP bridge (tool-bridge.ts); a call it makes
 * ends the pi stream with "toolUse" while the agent's prompt stays open,
 * waiting for the result.
 */
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type Tool,
	type ToolCall,
} from "@earendil-works/pi-ai";

import { isRecord } from "./acp-client.ts";
import { AntigravityMessage } from "./constants.ts";
import { antigravityHost, type AntigravityHost } from "./host.ts";
import { canUsePromptImages } from "./models.ts";
import { PromptRun, type AgentMessages, type TurnPlan } from "./prompt-run.ts";
import { antigravityRuntime, describeAgentError, type AgentConnection, type AntigravityRuntime } from "./runtime.ts";
import { registryOf } from "./session.ts";
import { declaredTools, firstMessageHash, hashStrings, messagesHaveImages, toAntigravityInput, toolsHash, type AntigravityInput, type SeenFingerprint } from "./transcript.ts";
import { antigravityToolsOn } from "../../core/fork-config.ts";
import { ANTIGRAVITY_LESSONS_ONLY } from "../../core/contracts/antigravity.ts";

export { expireWaitingTurns, MAX_PARKED_SESSIONS, parkedSessionCount, toolBridgeOf, waitingTurnCount } from "./session.ts";
export { antigravityLimits } from "./prompt-run.ts";

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export class PiStreamAdapter {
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
function toolPlan(messages: AgentMessages, key: string | undefined, toolChoice: unknown, lesson: boolean): TurnPlan | { refusal: string } {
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
function helperRefusal(plan: TurnPlan, messages: AgentMessages, model: Model<Api>, host: AntigravityHost, live: AgentConnection | undefined): string | undefined {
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
	| { kind: "refuse"; message: string; reason: "error" | "aborted"; waiting: PromptRun | undefined }
	| {
		kind: "admit";
		/** The prompt waiting under the call's key, which this call continues or expires. */
		waiting: PromptRun | undefined;
		plan: TurnPlan;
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
		const privateKey = `${key}\u0000${hashStrings([shape.systemText, shape.toolsHash])}`;
		// With nothing of the lesson's left to compare with (its parked session was closed meanwhile), a
		// prompt of this shape already waiting under its private key still claims the call.
		if (foreignTo(lessonSeen, shape) || (lessonSeen === undefined && registry.waiting.has(privateKey))) {
			key = privateKey;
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
		let session: PromptRun | undefined;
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
					session = new PromptRun(connection, turn, currentHost);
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
