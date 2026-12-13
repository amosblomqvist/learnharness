import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage, type StreamFunction } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { quizInputObject, explainInputObject } from "../core/question-core.ts";
import { isSideQuestionMarker } from "../core/native-messages.ts";
import { parseQuestionInput } from "../core/tool-parts.ts";
import { markUnadmittedUsage } from "./subscription-request-cycle.ts";

const marker = {
	name: "next_question",
	description: "Prefer asking the actual question alongside your feedback. Only if this lesson is continuing and you need a separate step to write the next graded question: give visible feedback now, then call this tool alone with its role and exact plan node. Never use for a pause, wrap-up, or repair-only reaction.",
	parameters: Type.Object({
		type: Type.Union([Type.Literal("predict"), Type.Literal("check")]),
		nodeId: Type.String({ minLength: 1 }),
	}, { additionalProperties: false }),
};
type Intent = Static<typeof marker.parameters>;
export interface LessonAnswer {
	id: string;
	newer: AbortSignal;
	allowed: () => boolean;
	deadlineMs?: number;
}

// Identity only: a declined optional response must not become transcript data.
const silent = new WeakSet<object>();
export function silentFollowUp(m: { role: string; content?: unknown }): boolean {
	return m.role === "assistant" && Array.isArray(m.content) && silent.has(m.content);
}

/** State belongs to this one accepted answer, never to the session. A transient
 * output control is not a callable tool. Consume it before the SDK can execute
 * it, park a tool result in the transcript or trigger a retry on reload. */
export function lessonFollowUp(answer: LessonAnswer, name: "quiz" | "explain", nodeExists: (id: string) => boolean, queued: () => boolean) {
	let first = true, offer = false;
	let pending: { after: AssistantMessage; intent: Intent } | undefined;
	let active: Intent | undefined;
	const eligible = () => {
		try { return !answer.newer.aborted && !queued() && answer.allowed(); }
		catch { return false; }
	};
	function validNode(id: string) {
		try { return !!id.trim() && nodeExists(id); }
		catch { return false; }
	}
	function prepare(messages: AgentMessage[]) {
		const last = messages.findLast(m => !isSideQuestionMarker(m));
		offer = first && (last as { id?: string })?.id === answer.id && eligible();
		first = false;
		active = pending && last === pending.after ? pending.intent : undefined;
		pending = undefined;
		return !!active;
	}
	function finish(message: AssistantMessage, signal?: AbortSignal) {
		if (pending?.after === message && !signal?.aborted && eligible()) return { action: "continue" } as const;
		// Defense in depth: a late validation failure must never drive a
		// speculative third request, even if the plan changed mid-turn.
		if (active && message.content.some(c => c.type === "toolCall")) return { action: "end" } as const;
	}
	function consume(m: AssistantMessage) {
		const markers = m.content.filter(c => c.type === "toolCall" && c.name === marker.name);
		if (markers.length === 0) return m;
		const content = m.content.filter(c => c.type !== "toolCall" || c.name !== marker.name);
		const calls = content.some(c => c.type === "toolCall");
		const visible = content.some(c => c.type === "text" && c.text.trim());
		// A marker is not a reply. If it was the entire response, preserve the
		// saved answer and surface the existing manual Retry, not a silent stop.
		if (!calls && !visible && m.stopReason !== "error" && m.stopReason !== "aborted") {
			return { ...m, content, stopReason: "error" as const, errorMessage: "The teacher did not return feedback. Retry to use your saved answer." };
		}
		const after: AssistantMessage = { ...m, content, stopReason: m.stopReason === "toolUse" && !calls ? "stop" : m.stopReason };
		const call = markers[0];
		if (visible && !calls && m.stopReason === "toolUse" && markers.length === 1 &&
			call?.type === "toolCall" && typeof call.id === "string" && call.id.trim() &&
			Value.Check(marker.parameters, call.arguments) && validNode(call.arguments.nodeId)) {
			pending = { after, intent: call.arguments };
		}
		return after;
	}
	function accept(m: AssistantMessage, intent: Intent) {
		const calls = m.content.filter(c => c.type === "toolCall");
		const call = calls[0];
		if (m.stopReason !== "toolUse" || calls.length !== 1 || call?.name !== name) return false;
		if (typeof call.id !== "string" || !call.id.trim() || m.content.some(c => c.type === "text" && c.text.trim())) return false;
		const args = call.arguments;
		return Value.Check(name === "quiz" ? quizInputObject : explainInputObject, args) &&
			args.question.trim().length > 0 && args.type === intent.type && args.nodeId === intent.nodeId &&
			validNode(intent.nodeId) && !!parseQuestionInput(name, args);
	}

	const wrap = (inner: StreamFunction): StreamFunction => (model, context, options) => {
		const intent = active;
		if (!offer && !intent) return inner(model, context, options);
		const tools = getCurrentTools(context.messages);
		if (offer && (!eligible() || tools.some(t => t.name === marker.name))) return inner(model, context, options);
		const out = createAssistantMessageEventStream();
		if (!intent) {
			const source = inner(model, { ...context, messages: [...context.messages, {
				role: "system", content: "When continuing, include your next question with this feedback. Only if you need a separate step, signal next_question now. Do not signal a repair-only turn, wrap-up or pause.",
				toolsAdded: [marker], timestamp: Date.now(),
			}] }, options);
			void (async () => {
				try {
					for await (const event of source) {
						if (event.type === "done" || event.type === "error") break;
						// Some adapters append blocks in place. Never leave a live
						// reference in the SSE coalescing queue for a later marker.
						if (event.partial.content.some(c => c.type === "toolCall" && marker.name.startsWith(c.name))) continue;
						const content = event.partial.content.map(c => c.type === "toolCall" ? { ...c } : c);
						out.push({ ...event, partial: { ...event.partial, content } });
					}
					out.end(consume(await source.result()));
				} catch (error) {
					out.end({
						role: "assistant", api: model.api, provider: model.provider, model: model.id,
						content: [], timestamp: Date.now(), usage: zero(), stopReason: options?.signal?.aborted ? "aborted" : "error",
						errorMessage: error instanceof Error ? error.message : String(error),
					});
				}
			})();
			return out;
		}
		// Hold optional output until the entire response passes the ordinary
		// question contract. Cancellation settles our turn even if the provider
		// ignores AbortSignal; any late response is discarded.
		const timeout = new AbortController();
		const signal = AbortSignal.any([answer.newer, timeout.signal, ...(options?.signal ? [options.signal] : [])]);
		const timer = setTimeout(() => timeout.abort(), answer.deadlineMs ?? 45_000);
		timer.unref?.();
		let settled = false;
		const settle = (result?: AssistantMessage) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
			try {
				if (result && !signal.aborted && eligible() && accept(result, intent)) {
					out.end(result);
					return;
				}
			} catch { /* malformed model output or a disappearing plan: retain only the original feedback */ }
			const content: AssistantMessage["content"] = [];
			silent.add(content);
			out.end({ role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), content,
				usage: result?.usage ?? zero(), stopReason: options?.signal?.aborted ? "aborted" : "stop" });
		};
		function cancel() { settle(); }
		signal.addEventListener("abort", cancel, { once: true });
		if (signal.aborted || !eligible()) cancel();
		else void (async () => {
			try {
				const source = inner(model, { ...context, messages: [...context.messages, { role: "system", timestamp: Date.now(),
					content: `Your feedback is already visible. Call only ${name} with ${JSON.stringify(intent)}. No additional prose.`,
					toolsRemoved: tools.filter(t => t.name !== name).map(t => ({ name: t.name })) }] }, { ...options, signal });
				for await (const event of source) {
					if (settled || event.type === "done" || event.type === "error") break;
				}
				if (!settled) settle(await source.result());
			} catch { settle(); }
		})();
		return out;
	};
	return { prepare, finish, wrap };
}

function zero() {
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	markUnadmittedUsage(usage);
	return usage;
}
