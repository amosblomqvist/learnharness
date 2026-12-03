import type { Agent, AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import { ToolCallIdUniquifier } from "./call-ids.ts";
import type { ChatGPTRequestCycle } from "../../agent/chatgpt-request-cycle.ts";

// Streams pi's own AgentEvents to every view as SSE. The only rewrite is tool-call id
// uniquifying, for providers that reuse ids across responses (DeepSeek's `call_0`).
// Every message_update carries the full partial message, so views replace rather than append,
// and the log keeps settled events plus only the latest update per in-flight message or tool call.
// Without that, memory and replay cost grow quadratically with message length.
// A view that disconnects never stops the turn; only abort() does.

// message_update is sent without pi's duplicate `assistantMessageEvent`, which doubled every frame.
export type TurnWireEvent =
	| AgentEvent
	| { type: "message_update"; message: AgentMessage }
	| { type: "error"; errorText: string };

export interface PiTurnSpec {
	// Never schedules a run itself.
	beforeCycle?: () => void;
	requestCycle?: ChatGPTRequestCycle;
	agent: Agent;
	// Loop-level failures only; provider errors pass through on the message's stopReason.
	onError?: (error: unknown) => string;
	onSettleError?: (error: unknown) => string;
	// Must release liveness even when onFinish throws.
	onSettleFailure?: (error: unknown, reportedErrorText?: string) => void;
	// Receives the agent's full final state; the caller persists the slice past its own base count.
	onFinish: (messages: AgentMessage[], isAborted: boolean) => void;
	// Colliding ids are reminted once here, so views, the record and the next turn's context all agree.
	usedToolCallIds?: ReadonlySet<string>;
}

export interface PiTurnSubscriber {
	push(event: TurnWireEvent): void;
	done(): void;
}

export interface PiTurnHandle {
	// Replays the log, then streams live. Cancelling detaches the view only.
	subscribe(): ReadableStream<Uint8Array>;
	// The only way a running turn ends early; the partial transcript is still persisted.
	abort(): void;
}

const UPDATE_FLUSH_MS = 100;

export function runPiTurn(spec: PiTurnSpec): PiTurnHandle {
	const { agent, onError, onFinish, onSettleError, onSettleFailure, usedToolCallIds, requestCycle } = spec;
	const uniquifier = usedToolCallIds ? new ToolCallIdUniquifier(usedToolCallIds) : undefined;

	let settled = false;
	let sawAbort = false;
	let reportedErrorText: string | undefined;

	const log: TurnWireEvent[] = [];
	// Key → log index. One assistant message streams at a time, so messages share a slot;
	// parallel tool executions each have their own.
	const updateSlots = new Map<string, number>();
	// Map insertion order keeps concurrent keys chronological.
	const pending = new Map<string, TurnWireEvent>();
	const subscribers = new Set<PiTurnSubscriber>();

	const coalesceKey = (event: TurnWireEvent): string | null => {
		if (event.type === "message_update") return "message";
		if (event.type === "tool_execution_update") return `tool:${event.toolCallId}`;
		return null;
	};

	const send = (event: TurnWireEvent) => {
		if (settled) return;
		const key = coalesceKey(event);
		if (key !== null) {
			const idx = updateSlots.get(key);
			if (idx !== undefined) log[idx] = event;
			else {
				updateSlots.set(key, log.length);
				log.push(event);
			}
			pending.set(key, event);
			armFlush();
			return;
		}
		if (event.type === "message_end") updateSlots.delete("message");
		if (event.type === "tool_execution_end") updateSlots.delete(`tool:${event.toolCallId}`);
		// Pending updates must precede this boundary event on the wire.
		flushPending();
		log.push(event);
		for (const sub of subscribers) sub.push(event);
	};

	let flushTimer: ReturnType<typeof setTimeout> | undefined;
	const flushPending = () => {
		if (flushTimer !== undefined) {
			clearTimeout(flushTimer);
			flushTimer = undefined;
		}
		if (pending.size === 0) return;
		const batch = [...pending.values()];
		pending.clear();
		for (const sub of subscribers) for (const event of batch) sub.push(event);
	};
	const armFlush = () => {
		if (flushTimer !== undefined) return;
		flushTimer = setTimeout(() => {
			flushTimer = undefined;
			flushPending();
		}, UPDATE_FLUSH_MS);
		(flushTimer as { unref?: () => void }).unref?.();
	};
	const closeAll = () => {
		if (settled) return;
		flushPending();
		settled = true;
		for (const sub of subscribers) sub.done();
		subscribers.clear();
	};
	// pi seeds a system message from the prompt each turn; persisting it would bloat the record and
	// suppress the next turn's fresh prompt. The app makes no system messages of its own.
	const settleWith = () => {
		try {
			const settled_ = [...agent.state.messages].filter((m) => (m as { role?: string }).role !== "system");
			const mapped = (uniquifier?.remapSettled(settled_) as AgentMessage[]) ?? settled_;
			onFinish(mapped, sawAbort);
		} catch (err) {
			console.error("[turn] settlement failed:", err);
			try { onSettleFailure?.(err, reportedErrorText); }
			catch (cleanupError) { console.error("[turn] settlement cleanup failed:", cleanupError); }
			if (reportedErrorText === undefined) {
				reportedErrorText = onSettleError?.(err) ?? "An error occurred.";
				send({ type: "error", errorText: reportedErrorText });
			}
		}
	};

	const handle = (event: AgentEvent) => {
		if (settled) return;
		const mapped = uniquifier ? uniquifier.event(event) : event;
		const wire: TurnWireEvent = mapped.type === "message_update"
			? { type: "message_update", message: mapped.message } : mapped;
		send(wire);
		if (event.type === "message_end") {
			const m = event.message as { role?: string; stopReason?: string } | undefined;
			if (m?.role === "assistant" && m.stopReason === "aborted") sawAbort = true;
		}
		if (event.type === "agent_end") {
			// Persist before the terminal event closes every view.
			settleWith();
			closeAll();
		}
	};
	requestCycle?.bindRelease(handle);
	agent.subscribe((event) => {
		if (!requestCycle?.hold(event)) handle(event);
	});

	void (async () => {
		try {
			do {
				spec.beforeCycle?.();
				await agent.continue();
				if (!requestCycle) break;
				const denied = requestCycle.deniedBeforeDispatch;
				const locallyRejected = requestCycle.locallyRejected;
				const outcome = requestCycle.finishNativeCycle(agent.state.messages);
				if (denied || locallyRejected) agent.state.messages = outcome.messages;
				if (outcome.action !== "resumeForeground") {
					handle({ type: "agent_end", messages: [...agent.state.messages] });
					break;
				}
			} while (!sawAbort);
		} catch (err) {
			// Never settle twice: agent_end may already have run.
			if (settled) {
				console.error("[turn] error after settlement:", err);
				return;
			}
			console.error("[turn] agent loop failed:", err);
			reportedErrorText = onError?.(err) ?? "An error occurred.";
			send({ type: "error", errorText: reportedErrorText });
			settleWith();
			closeAll();
		}
	})();

	return {
		subscribe() {
			let sub: PiTurnSubscriber | undefined;
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					const encoder = new TextEncoder();
					let closed = false;
					sub = {
						push(event) {
							if (closed) return;
							try {
								controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
							} catch {
								// Reader cancelled: stop emitting, keep the turn running.
								closed = true;
							}
						},
						done() {
							if (closed) return;
							closed = true;
							try {
								controller.enqueue(encoder.encode("data: [DONE]\n\n"));
								controller.close();
							} catch {
								/* already cancelled */
							}
						},
					};
					// Attach then replay, synchronously, so no event falls between replay and live.
					subscribers.add(sub);
					for (const event of log) sub.push(event);
					if (settled) sub.done();
				},
				cancel() {
					if (sub) subscribers.delete(sub);
				},
			});
			return stream;
		},
		abort() {
			if (settled) return;
			sawAbort = true;
			requestCycle?.abort();
			agent.abort();
		},
	};
}

export function piTurnResponse(handle: PiTurnHandle): Response {
	return new Response(handle.subscribe(), {
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache, no-transform",
			"X-Accel-Buffering": "no",
		},
	});
}
