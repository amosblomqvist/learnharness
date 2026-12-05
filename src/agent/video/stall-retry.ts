import type { AssistantMessage, AssistantMessageEvent, StreamFunction } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { PiEngine } from "../models.ts";

/** How long a video's model call may stream nothing before it counts as stalled. */
export const STALL_SECONDS = 180;

export const STALLED_MESSAGE = `The connection to the model stalled: nothing arrived for ${STALL_SECONDS / 60} minutes, twice in a row. Check your connection and try again.`;

type Attempt = { stalled: false; events: AssistantMessageEvent[] } | { stalled: true };

// Resolves when the attempt ends, or as soon as it streams nothing for `stallMs` or `stop` fires: then its request is
// aborted and left behind, since a hung request may never end on its own.
async function attempt(source: AssistantMessageEventStream, controller: AbortController, stallMs: number, stop?: AbortSignal): Promise<Attempt> {
	const events: AssistantMessageEvent[] = [];
	const it = source[Symbol.asyncIterator]();
	const stopped = new Promise<"stall">((resolve) => {
		if (stop?.aborted) resolve("stall");
		stop?.addEventListener("abort", () => resolve("stall"), { once: true });
	});
	for (;;) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const stall = new Promise<"stall">((resolve) => { timer = setTimeout(() => resolve("stall"), stallMs); });
		const next = await Promise.race([it.next(), stall, stopped]);
		clearTimeout(timer);
		if (next === "stall") {
			controller.abort();
			return { stalled: true };
		}
		if (next.done) return { stalled: false, events };
		const event = next.value;
		events.push(event);
		if (event.type === "done" || event.type === "error") return { stalled: false, events };
	}
}

/**
 * The engine with one retry for a stalled call: a request that streams nothing for STALL_SECONDS is abandoned and sent
 * again once. An attempt's events are held back until it ends, so a retry never shows the agent a half-streamed message.
 */
export function withStallRetry(engine: PiEngine, stallMs = STALL_SECONDS * 1000): PiEngine {
	const inner = engine.streamFn;
	const streamFn: StreamFunction = (model, context, options) => {
		const output = new AssistantMessageEventStream();
		void (async () => {
			for (let tries = 1; tries <= 2; tries++) {
				const controller = new AbortController();
				const signal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
				const result = await attempt(inner(model, context, { ...options, signal }), controller, stallMs, options?.signal);
				if (!result.stalled) {
					for (const event of result.events) output.push(event);
					output.end();
					return;
				}
				if (options?.signal?.aborted) break;
			}
			const aborted = options?.signal?.aborted === true;
			const error: AssistantMessage = {
				role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], timestamp: Date.now(),
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: aborted ? "aborted" : "error",
				...(aborted ? {} : { errorMessage: STALLED_MESSAGE }),
			};
			output.push({ type: "error", reason: aborted ? "aborted" : "error", error });
			output.end();
		})();
		return output;
	};
	return { ...engine, streamFn };
}
