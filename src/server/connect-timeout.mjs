/** Raise the connect timeout of the process-wide fetch dispatcher.
 *
 * Node's undici defaults to a 10s connect timeout, counted from the start of
 * the request, so it also covers DNS resolution. On networks where resolving a
 * provider host takes ~11s, every request fails with UND_ERR_CONNECT_TIMEOUT
 * ("fetch failed") even though the endpoint is healthy.
 *
 * Best-effort by design: a throw here would stop the app from booting. If
 * `undici` is missing (for example a pruned install), keep the default
 * dispatcher and log instead. */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** Applied only when the process has not configured a larger connect timeout itself. */
export const CONNECT_TIMEOUT_MS = 60_000;

/**
 * The connect timeout a dispatcher was configured with, if any. undici keeps
 * its constructor options on a private symbol, so read them the only way a
 * caller can: from that symbol's value.
 * @param {object} dispatcher
 * @returns {number | undefined}
 */
function connectTimeoutOf(dispatcher) {
	for (const key of Object.getOwnPropertySymbols(dispatcher)) {
		const timeout = dispatcher[key]?.connect?.timeout;
		if (typeof timeout === "number") return timeout;
	}
	return undefined;
}

/**
 * Replace the global dispatcher unless something already set a larger connect
 * timeout (NODE_OPTIONS, a proxy agent, or a test dispatcher), which must not be
 * silently discarded.
 * @returns {boolean} whether the global dispatcher was replaced
 */
export function raiseConnectTimeout() {
	const { Agent, getGlobalDispatcher, setGlobalDispatcher } = require("undici");
	const existing = connectTimeoutOf(getGlobalDispatcher());
	if (existing !== undefined && existing >= CONNECT_TIMEOUT_MS) return false;
	setGlobalDispatcher(new Agent({ connect: { timeout: CONNECT_TIMEOUT_MS } }));
	return true;
}

try {
	raiseConnectTimeout();
} catch (error) {
	console.warn("[connect-timeout] undici unavailable; keeping the default connect timeout:", error instanceof Error ? error.message : error);
}
