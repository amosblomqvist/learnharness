/** Raise the connect timeout of the process-wide fetch dispatcher.
 *
 * Node's undici defaults to a 10s connect timeout, counted from the start of
 * the request, so it also covers DNS resolution. On networks where resolving a
 * provider host takes ~11s, every request fails with UND_ERR_CONNECT_TIMEOUT
 * ("fetch failed") even though the endpoint is healthy.
 *
 * Two rules make this safe to run at boot:
 *
 * 1. Never discard a dispatcher this module did not create. An installed
 *    ProxyAgent (including the one Node builds from proxy environment
 *    variables) carries the only route to the network; replacing it with a
 *    plain Agent would silently bypass the proxy. A dispatcher we cannot
 *    identify is left in place, and the connect timeout stays at its default.
 * 2. Never throw. A failure here must not stop the app from booting: if
 *    `undici` is missing or the global dispatcher cannot be replaced, keep the
 *    current dispatcher and log.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** Environment override for the applied connect timeout, in milliseconds. */
export const CONNECT_TIMEOUT_ENV = "LH_FETCH_CONNECT_TIMEOUT_MS";

/** Applied when the environment does not select a valid timeout. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 60_000;

/** Agent options as undici stores them, restricted to what this module reads. */
type AgentOptions = {
	connect?: ({ timeout?: number } & Record<string, unknown>) | ((...args: unknown[]) => unknown);
	maxOrigins?: number;
	tls?: Record<string, unknown>;
	[key: string]: unknown;
};

/** The connect timeout to apply: the environment value when it is usable. */
export function connectTimeoutMs(env: Record<string, string | undefined> = process.env): number {
	const raw = env[CONNECT_TIMEOUT_ENV];
	if (raw === undefined || raw.trim() === "") return DEFAULT_CONNECT_TIMEOUT_MS;
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_CONNECT_TIMEOUT_MS;
	return Math.floor(parsed);
}

/** The class name of a dispatcher, without depending on undici's exports. */
function constructorName(dispatcher: object): string {
	const proto = Object.getPrototypeOf(dispatcher) as { constructor?: { name?: string } } | null;
	return proto?.constructor?.name ?? "";
}

/**
 * The options bag an undici Agent keeps on a private symbol. `maxOrigins` is
 * the discriminator: only Agent's own options object carries it, so a
 * ProxyAgent (whose symbols hold the inner Agent and the proxy route) is not
 * mistaken for one.
 */
function agentOptionsOf(dispatcher: object): AgentOptions | undefined {
	for (const key of Object.getOwnPropertySymbols(dispatcher)) {
		const candidate = (dispatcher as Record<symbol, unknown>)[key];
		if (typeof candidate !== "object" || candidate === null) continue;
		if (!("maxOrigins" in candidate)) continue;
		return candidate as AgentOptions;
	}
	return undefined;
}

/** A connect timeout already configured on this dispatcher, when visible. */
function configuredConnectTimeout(options: AgentOptions | undefined): number | undefined {
	const connect = options?.connect;
	if (typeof connect !== "object" || connect === null) return undefined;
	const timeout = connect.timeout;
	return typeof timeout === "number" ? timeout : undefined;
}

/**
 * Raise the global dispatcher's connect timeout.
 *
 * @returns whether the global dispatcher was replaced.
 */
export function raiseConnectTimeout(timeout = connectTimeoutMs()): boolean {
	const undici = require("undici") as {
		Agent: new (options: AgentOptions) => object;
		EnvHttpProxyAgent?: new (options: AgentOptions) => object;
		getGlobalDispatcher: () => object;
		setGlobalDispatcher: (dispatcher: object) => void;
	};

	const current = undici.getGlobalDispatcher();
	const name = constructorName(current);

	if (name === "EnvHttpProxyAgent") {
		// Node installs this from proxy environment variables. Rebuild it with the
		// raised timeout rather than replacing it, so proxy routing survives.
		if (typeof undici.EnvHttpProxyAgent !== "function") return false;
		undici.setGlobalDispatcher(new undici.EnvHttpProxyAgent({ connect: { timeout } }));
		return true;
	}

	if (name !== "Agent") {
		// A ProxyAgent, a test dispatcher, or anything else: we do not own it.
		logOnce(
			`[connect-timeout] leaving the installed ${name || "unnamed"} dispatcher in place; connect timeout stays at its configured value`,
		);
		return false;
	}

	const options = agentOptionsOf(current);

	// A custom connector is a function that owns its own connect timeout. It
	// cannot be spread into options and must not be replaced: doing so would
	// disable whatever it was written to do, which is the same class of silent
	// loss this module exists to prevent.
	if (typeof options?.connect === "function") {
		logOnce(
			"[connect-timeout] the installed dispatcher uses a custom connector; leaving it in place",
		);
		return false;
	}

	const existing = configuredConnectTimeout(options);
	if (existing !== undefined && existing >= timeout) return false;

	const connect = { ...(options?.connect ?? {}), timeout };
	undici.setGlobalDispatcher(new undici.Agent({ ...options, connect }));
	return true;
}

let logged = false;

/** Log at most once, so a repeated attempt cannot spam the console. */
function logOnce(message: string): void {
	if (logged) return;
	logged = true;
	console.warn(message);
}

/**
 * Run the raise at boot without letting a failure escape.
 *
 * Called from `instrumentation.register()`. Kept separate from
 * `raiseConnectTimeout` so a caller that wants the outcome can read it, and a
 * boot path that must not fail has a form that cannot throw.
 */
export function raiseConnectTimeoutSafely(timeout = connectTimeoutMs()): boolean {
	try {
		return raiseConnectTimeout(timeout);
	} catch (error) {
		console.warn(
			"[connect-timeout] keeping the current connect timeout:",
			error instanceof Error ? error.message : error,
		);
		return false;
	}
}
