import type { Api, AssistantMessage, Model, StreamFunction, StreamOptions } from "@earendil-works/pi-ai";
import type { PiEngine, ThinkingLevel } from "./models.ts";

/**
 * The capture half of prompt-cache keep-warm (server/cache-keep-warm.ts owns
 * the schedule). A keep-warm ping must be an exact replay of the last
 * conversation request, only with a one-token output cap — any other byte
 * change makes the provider write the whole prefix again instead of reading
 * it. So the request is never rebuilt: this wrapper hands the scheduler the
 * very model, context and options object the agent loop dispatched, plus the
 * engine's own stream function (which re-applies the slot's retention and
 * the clamped thinking level exactly as it did for the real call).
 *
 * Pure and side-effect free apart from the sink: no settings, no storage.
 * The per-call context is a fresh object the agent loop never mutates after
 * dispatch, so keeping the reference is safe.
 */

/** One dispatched conversation request, kept for an exact replay. */
export interface CapturedRequest {
	/** The engine's OWN stream function — never the capture wrapper, so a
	 *  replay is not captured as a new conversation request. */
	streamFn: StreamFunction;
	model: Model<Api>;
	context: Parameters<StreamFunction>[1];
	options: StreamOptions | undefined;
	/** The engine's clamped thinking level, which its stream function sends
	 *  as `reasoning` ("off" sends none). */
	level: ThinkingLevel | undefined;
	/** When the request was dispatched (ms since epoch): the cache entry's
	 *  lifetime counts from here. */
	startedAt: number;
	/** The request's final message; undefined when the stream could not be
	 *  read. Never rejects. Pi's result promise is shared, so waiting on it
	 *  does not disturb the agent's own iteration of the stream. */
	result: Promise<AssistantMessage | undefined>;
}

/** Wrap a conversation engine so every model request it dispatches is
 * reported to `onRequest` (synchronously, before the stream is returned). */
export function captureRequests(
	engine: PiEngine,
	onRequest: (request: CapturedRequest) => void,
	now: () => number = Date.now,
): PiEngine {
	const inner = engine.streamFn;
	return {
		...engine,
		streamFn: (model, context, options) => {
			const startedAt = now();
			const stream = inner(model, context, options);
			const result = stream.result().then((message) => message, () => undefined);
			// Bookkeeping must never fail the real request it observes.
			try { onRequest({ streamFn: inner, model, context, options, level: engine.level, startedAt, result }); }
			catch (error) { console.error("[keep-warm] request capture failed:", error); }
			return stream;
		},
	};
}
