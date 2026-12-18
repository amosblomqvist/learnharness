import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage, type StreamFunction, type TranscriptContext } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { Value } from "typebox/value";
import { quizInputObject, explainInputObject } from "../core/question-core.ts";
import { isSideQuestionMarker } from "../core/native-messages.ts";
import { parseQuestionInput } from "../core/tool-parts.ts";
import { markUnadmittedUsage } from "./subscription-request-cycle.ts";
import type { ApiLessonFollowUp } from "./lesson-follow-up-api.ts";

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

/** One chance after the initial response to a real teaching answer. No extra
 * request to classify the prose: the same call either asks the next native
 * question or quietly declines. Never put the decision cue into history. */
export function lessonFollowUp(answer: LessonAnswer, name: "quiz" | "explain", nodeExists: (id: string) => boolean, queued: () => boolean, api?: ApiLessonFollowUp) {
	let first = true, answering = false, active = false;
	let pending: AssistantMessage | undefined;
	const eligible = () => {
		try { return !answer.newer.aborted && !queued() && answer.allowed() && (api?.allowed() ?? true); }
		catch { return false; }
	};
	function prepare(messages: AgentMessage[]) {
		const last = messages.findLast(m => !isSideQuestionMarker(m));
		answering = first && (last as { id?: string })?.id === answer.id && eligible();
		first = false;
		// A steer or other input at the boundary owns a normal request, never
		// the hidden decision prompt or the restricted question tool set.
		active = !!pending && last === pending;
		pending = undefined;
		return active;
	}
	function finish(message: AssistantMessage, signal?: AbortSignal) {
		const hasCalls = message.content.some(c => c.type === "toolCall");
		if (answering && !signal?.aborted && message.stopReason === "stop" && !hasCalls &&
			message.content.some(c => c.type === "text" && c.text.trim()) && eligible()) {
			pending = message;
			return { action: "continue" } as const;
		}
		// Even a late native validation failure cannot start a third attempt.
		if (active && hasCalls) return { action: "end" } as const;
	}
	function accept(m: AssistantMessage) {
		const calls = m.content.filter(c => c.type === "toolCall");
		const call = calls[0];
		if (m.stopReason !== "toolUse" || calls.length !== 1 || call?.name !== name) return false;
		if (typeof call.id !== "string" || !call.id.trim() || m.content.some(c => c.type === "text" && c.text.trim())) return false;
		const args = call.arguments;
		return Value.Check(name === "quiz" ? quizInputObject : explainInputObject, args) &&
			args.question.trim().length > 0 && args.nodeId.trim().length > 0 && nodeExists(args.nodeId) &&
			!!parseQuestionInput(name, args);
	}

	const wrap = (inner: StreamFunction): StreamFunction => (model, context, options) => {
		if (!active) return inner(model, context, answering && api ? api.observe(options) : options);
		const tools = getCurrentTools(context.messages);
		const out = createAssistantMessageEventStream();
		// Hold optional output until the entire response passes the ordinary
		// question contract. Cancellation settles our turn even if the provider
		// ignores AbortSignal; any late response is discarded.
		const timeout = new AbortController();
		const signal = AbortSignal.any([answer.newer, timeout.signal, ...(options?.signal ? [options.signal] : [])]);
		const timer = setTimeout(() => timeout.abort(), answer.deadlineMs ?? 45_000);
		timer.unref?.();
		let settled = false;
		let apiDispatch: (() => boolean) | undefined;
		const settle = (result?: AssistantMessage) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
			try {
				if (result && !signal.aborted && eligible() && (!api || apiDispatch?.()) && accept(result)) {
					out.end(result);
					return;
				}
			} catch { /* malformed model output or a disappearing plan: retain only the original feedback */ }
			const content: AssistantMessage["content"] = [];
			silent.add(content);
			out.end({ role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), content,
				usage: apiDispatch && !apiDispatch() ? zero() : result?.usage ?? zero(), stopReason: options?.signal?.aborted ? "aborted" : "stop" });
		};
		function cancel() { settle(); }
		signal.addEventListener("abort", cancel, { once: true });
		if (signal.aborted || !eligible() || !tools.some(t => t.name === name)) cancel();
		else void (async () => {
			try {
				const cue = { role: "system" as const, timestamp: Date.now(),
					content: [
						"Your feedback is already visible. Did you leave out a graded question that the teaching instructions call for now?",
						"If yes, ask it directly: call " + name + " once with a complete predict or check question and a valid plan node. No extra prose.",
						"If not, reply only NO_QUESTION. Decline for a deliberate pause, repair-only feedback, a wrap-up, a question already awaiting an answer, or any uncertainty.",
					].join(" "),
					toolsRemoved: tools.filter(t => t.name !== name).map(t => ({ name: t.name })) };
				let messages: TranscriptContext["messages"] = [...context.messages, cue];
				if (api) {
					// Responses additional_tools only accumulate; toolsRemoved becomes
					// prose on some models. Replay a private declaration set while
					// retaining the actual historical calls and results unchanged.
					const tool = tools.find(t => t.name === name)!;
					messages = messages.map((entry, index) => entry.role === "system"
						? { ...entry, toolsRemoved: undefined, toolsAdded: index === 0 ? [tool] : undefined }
						: entry);
				}
				const scoped = { ...options, signal };
				const request = api?.optional(scoped, name, eligible);
				apiDispatch = request?.dispatched;
				const source = inner(model, { ...context, messages }, request?.options ?? scoped);
				for await (const event of source) {
					if (settled || event.type === "done" || event.type === "error") break;
				}
				if (!settled) settle(await source.result());
			} catch { settle(); }
		})();
		return out;
	};
	return { prepare, finish, wrap, pending: () => pending !== undefined };
}

function zero() {
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	markUnadmittedUsage(usage);
	return usage;
}
