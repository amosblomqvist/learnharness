import { createAssistantMessageEventStream, type Api, type AssistantMessage, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";

const INSTRUCTIONS = "**Finish the already delivered teaching turn.** The last assistant prose is already visible. Finish only the missing next action. If the learner asked to pause or stop, an exercise is already open, or the agreed block is explicitly finished, output exactly NO_FOLLOW_UP and make no tool call. Otherwise call exactly one available question tool now, using the last learner input and your delivered prose to choose the next task. Use the enabled explain or quiz for a graded question, a question plugin for its exercise, or ask_user_question for a decision with no right answer. Emit no additional explanation or announcement.";
const RECOVERY_TIMEOUT_MS = 45_000;

// The SDK emits a normal completion even when the optional request is silent.
// Content identity survives its shallow event copies. Nothing internal is saved.
const silent = new WeakSet<unknown[]>();
const candidates = new WeakMap<AssistantMessage["content"], AbortController>();
export function isSilentLessonQuestionRecovery(message: { role: string; content?: unknown }): boolean {
	return Array.isArray(message.content) && silent.has(message.content);
}

export function isLessonQuestionRecoveryCandidate(message: { role: string; content?: unknown }): boolean {
	return message.role === "assistant" && Array.isArray(message.content) && candidates.has(message.content);
}

/** A rejected optional question must leave neither a malformed card nor a
 * trailing failed tool result that would restart the turn after a reload. */
export function discardLessonQuestionRecovery(message: AssistantMessage, toolResults: { content: unknown[] }[]): void {
	candidates.get(message.content)?.abort();
	silent.add(message.content);
	for (const result of toolResults) silent.add(result.content);
}

export function recoverLessonQuestion(
	inner: StreamFunction<Api, SimpleStreamOptions>,
	questionNames: ReadonlySet<string>,
): StreamFunction<Api, SimpleStreamOptions> {
	return (model, context, options) => {
		const outer = createAssistantMessageEventStream();
		const controller = new AbortController();
		const signal = options?.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
		// Clear this once a question is received. A provider may park the tool
		// process while the learner reads and answers, beyond this request limit.
		const timer = setTimeout(() => controller.abort(), RECOVERY_TIMEOUT_MS);
		timer.unref?.();
		const toolsRemoved = getCurrentTools(context.messages).filter(tool => !questionNames.has(tool.name)).map(tool => ({ name: tool.name }));
		const recoveryContext = { ...context, messages: [...context.messages, { role: "system" as const, content: INSTRUCTIONS, toolsRemoved, timestamp: Date.now() }] };
		void (async () => {
			try {
				const source = await inner(model, recoveryContext, { ...options, signal });
				// Buffer the response until we know it is a single question. Never expose
				// the private opt-out, another explanation, or a proposed non-question call.
				for await (const event of source) {
					if (event.type === "done" || event.type === "error") break;
				}
				const message = await source.result();
				const calls = message.content.filter(block => block.type === "toolCall");
				if (!signal.aborted && message.stopReason === "toolUse" && calls.length === 1 &&
					questionNames.has(calls[0]!.name) && !message.content.some(block => block.type === "text" && block.text.trim())) {
					candidates.set(message.content, controller);
					outer.push({ type: "done", reason: "toolUse", message });
					return;
				}
				controller.abort(); // release any provider tool call that was parked but will not execute
				const discarded: AssistantMessage = { ...message, content: [], stopReason: options?.signal?.aborted ? "aborted" : "stop", errorMessage: undefined };
				if (discarded.stopReason === "aborted") outer.push({ type: "error", reason: "aborted", error: discarded });
				else {
					silent.add(discarded.content);
					outer.push({ type: "done", reason: "stop", message: discarded });
				}
			} catch (error) {
				controller.abort();
				// Keep the already delivered explanation even if the transport itself throws.
				const message: AssistantMessage = {
					role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [],
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: options?.signal?.aborted ? "aborted" : "stop", timestamp: Date.now(),
				};
				if (message.stopReason === "aborted") outer.push({ type: "error", reason: "aborted", error: message });
				else {
					console.warn("Lesson question recovery failed:", error instanceof Error ? error.message : String(error));
					silent.add(message.content);
					outer.push({ type: "done", reason: "stop", message });
				}
			} finally {
				clearTimeout(timer);
				outer.end();
			}
		})();
		return outer;
	};
}
