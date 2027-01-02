import { getGlobalDispatcher, type Dispatcher } from "undici";

/**
 * The OpenAI SDK defaults to 10 minutes per attempt. Node fetch can stop
 * waiting for response headers after 5 minutes, before the SDK or caller
 * can exercise its existing timeout or cancellation policy.
 */
export const MODEL_SDK_DEFAULT_TIMEOUT_MS = 600_000;
const MODEL_HEADERS_TIMEOUT_GRACE_MS = 30_000;
const DEFAULT_HEADERS_TIMEOUT_MS = MODEL_SDK_DEFAULT_TIMEOUT_MS + MODEL_HEADERS_TIMEOUT_GRACE_MS;
const MAX_TIMER_MS = 2 ** 31 - 1;

export function modelHeadersTimeoutMs(timeoutMs?: number): number {
	// Never overflow a Node timer. The caller's actual SDK options are not changed.
	if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= MODEL_SDK_DEFAULT_TIMEOUT_MS || timeoutMs > MAX_TIMER_MS) {
		return DEFAULT_HEADERS_TIMEOUT_MS;
	}
	return Math.min(MAX_TIMER_MS, Math.ceil(timeoutMs) + MODEL_HEADERS_TIMEOUT_GRACE_MS);
}

function requestDispatcher(init: RequestInit | undefined): unknown {
	return init && "dispatcher" in init ? init.dispatcher : undefined;
}

/** Override only the header wait on the installed dispatcher, looking it up
 * at send time so the usual proxy, trust and pool still apply. A caller-owned
 * dispatcher keeps its own policy. */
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

/** Default and shorter SDK timeouts share one stable fetch; longer caller
 * deadlines get a matching header wait. */
export function modelFetch(timeoutMs?: number): typeof fetch {
	const headersTimeout = modelHeadersTimeoutMs(timeoutMs);
	return headersTimeout === DEFAULT_HEADERS_TIMEOUT_MS ? defaultModelFetch : createModelFetch(headersTimeout);
}

/** Scope the override to Pi's OpenAI SDK HTTP adapters, including compatible
 * endpoints. Other adapters keep their own transport and timeout defaults. */
export function modelRequestFetch(api: string, options?: { fetch?: typeof fetch; timeoutMs?: number }): typeof fetch | undefined {
	if (options?.fetch) return options.fetch;
	if (api !== "openai-completions" && api !== "openai-responses") return undefined;
	return modelFetch(options?.timeoutMs);
}
