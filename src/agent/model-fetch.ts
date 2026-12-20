import { getGlobalDispatcher, type Dispatcher } from "undici";

/**
 * OpenAI and Anthropic SDKs default their request timeout to 10 minutes, while
 * Node's fetch (undici) aborts waiting for response headers after 5 minutes.
 * Model requests get a dispatcher whose headers timeout outlasts the SDK
 * timeout, so the SDK's own timeout and abort signals stay authoritative.
 */
export const MODEL_SDK_DEFAULT_TIMEOUT_MS = 600_000;
const MODEL_HEADERS_TIMEOUT_GRACE_MS = 30_000;
const DEFAULT_HEADERS_TIMEOUT_MS = MODEL_SDK_DEFAULT_TIMEOUT_MS + MODEL_HEADERS_TIMEOUT_GRACE_MS;

export function modelHeadersTimeoutMs(timeoutMs?: number): number {
	const sdkTimeoutMs = typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
		? timeoutMs
		: MODEL_SDK_DEFAULT_TIMEOUT_MS;
	return Math.max(MODEL_SDK_DEFAULT_TIMEOUT_MS, sdkTimeoutMs) + MODEL_HEADERS_TIMEOUT_GRACE_MS;
}

function requestDispatcher(init: RequestInit | undefined): unknown {
	return init && "dispatcher" in init ? init.dispatcher : undefined;
}

/** Fetch with an undici dispatcher that enforces `headersTimeout`; an existing
 *  init.dispatcher is left in place. Dispatches delegate to the global undici
 *  dispatcher so proxy and transport settings keep working. Exported with an
 *  injectable timeout so tests can verify it. */
export function createModelFetch(headersTimeout: number): typeof fetch {
	const dispatcher = {
		dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) {
			return getGlobalDispatcher().dispatch({ ...options, headersTimeout }, handler);
		},
	} as Dispatcher;
	return (input, init) => {
		const requestInit: RequestInit & { dispatcher?: unknown } = {
			...init,
			dispatcher: requestDispatcher(init) ?? dispatcher,
		};
		return globalThis.fetch(input, requestInit);
	};
}

const defaultModelFetch = createModelFetch(DEFAULT_HEADERS_TIMEOUT_MS);

/** Default and shorter SDK timeouts share one stable fetch identity, so SDK
 *  clients that cache by fetch implementation (e.g. Anthropic federation)
 *  reuse their client. Longer caller timeouts get a matching headers timeout. */
export function modelFetch(timeoutMs?: number): typeof fetch {
	const headersTimeout = modelHeadersTimeoutMs(timeoutMs);
	return headersTimeout === DEFAULT_HEADERS_TIMEOUT_MS ? defaultModelFetch : createModelFetch(headersTimeout);
}

/** The fetch for one model request: caller overrides win, and Bedrock keeps
 *  the global fetch because its adapter rejects custom fetch implementations. */
export function modelRequestFetch(api: string, options?: { fetch?: typeof fetch; timeoutMs?: number }): typeof fetch | undefined {
	if (options?.fetch) return options.fetch;
	if (api === "bedrock-converse-stream") return undefined;
	return modelFetch(options?.timeoutMs);
}
