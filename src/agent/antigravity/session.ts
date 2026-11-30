/**
 * The agent sessions of one `agy` process: an ACP session with its config view
 * and routing (AgentSession), the parked ones a lesson's next turn may continue
 * (SessionPark), what the process keeps between turns (its registry: the park,
 * the prompts waiting for a tool result, its tool bridge), and the plain ACP
 * session requests the turn and the "Check connection" share.
 */
import { AcpTransportError, isRecord } from "./acp-client.ts";
import { AntigravityMessage } from "./constants.ts";
import { withModeOverride } from "./models.ts";
import { antigravityRuntime, antigravityTimeouts, rejectOnce, type AgentConnection, type AntigravityRuntime, type SessionListener } from "./runtime.ts";
import type { PromptRun } from "./prompt-run.ts";
import { agentToolName, ToolBridge, type EndpointHooks, type McpServerEntry, type SessionEndpoint } from "./tool-bridge.ts";
import type { Part, SeenFingerprint } from "./transcript.ts";

/**
 * session/new as a setup request (the process's working folder, `mcpServers`, and the system text
 * through the agent's documented hook when given). A malformed answer breaks the protocol for the
 * whole connection; a connection killed while the answer was in flight reports that, and nothing
 * from the answer is used.
 */
export async function openRawSession(
	connection: AgentConnection,
	params: { mcpServers?: McpServerEntry[]; systemPromptAppend?: string } = {},
): Promise<{ sessionId: string; configOptions: unknown; frame: number }> {
	const { result, frame } = await connection.setupRequestStamped("session/new", {
		cwd: connection.workspace,
		mcpServers: params.mcpServers ?? [],
		...(params.systemPromptAppend !== undefined ? { _meta: { antigravity: { systemPrompt: { append: params.systemPromptAppend } } } } : {}),
	});
	if (!isRecord(result) || typeof result.sessionId !== "string" || !result.sessionId) throw connection.failProtocol();
	if (!connection.alive) throw connection.failure ?? new AcpTransportError("closed", AntigravityMessage.Exited);
	return { sessionId: result.sessionId, configOptions: result.configOptions, frame };
}

/**
 * One session/set_config_option as a setup request: the options its answer states, and the frame it
 * arrived in. Killed while the answer was in flight (the sign-in line, a bad line): reports that.
 */
export async function setSessionOption(connection: AgentConnection, sessionId: string, configId: string, value: string): Promise<{ configOptions: unknown; frame: number }> {
	const { result, frame } = await connection.setupRequestStamped("session/set_config_option", { sessionId, configId, value });
	if (!connection.alive) throw connection.failure ?? new AcpTransportError("closed", AntigravityMessage.Exited);
	return { configOptions: isRecord(result) ? result.configOptions : undefined, frame };
}

/** session/close, when the agent supports it and the process is alive; its answer is not awaited. */
export function closeRawSession(connection: AgentConnection, sessionId: string): void {
	if (connection.handshake.sessionClose && connection.alive) {
		connection.request("session/close", { sessionId }, antigravityTimeouts.startupMs).catch(() => { /* dropped either way */ });
	}
}

/** At most this many parked sessions per agent process; the least recently used is closed first. */
export const MAX_PARKED_SESSIONS = 8;

/**
 * One agent session: its config view (kept while parked, so a later turn starts from the freshest
 * state) and its routing. The connection routes the session to `target`: the turn using it, or
 * the parked handler between turns. A session is used by one turn at a time.
 */
export class AgentSession {
	/** The session's config options as the agent last stated them (session/new, every set answer, every update). */
	private options: unknown[] = [];
	/** The frame `options` came from: an answer read before a later update never overwrites it. */
	private optionsFrame = -1;
	/** A current_mode_update, kept apart with its own frame: it changes the view only while it is newer than `options`. */
	private modeOverride: { value: string; frame: number } | undefined;
	target: SessionListener | undefined;
	/** What the agent has seen, set when the session is parked. */
	seen: SeenFingerprint | undefined;
	/** The thinking level the agent picks for this session's model by itself (read before any level was set). */
	defaultLevel: string | undefined;
	/** The level the last turn set and confirmed, or undefined when it left the agent's default. */
	appliedLevel: string | undefined;
	poisoned = false;
	closed = false;
	/** The session's MCP endpoint and its tools, agent name → plain name, if any (fixed for its life). */
	tools: { endpoint: SessionEndpoint; names: ReadonlyMap<string, string> } | undefined;
	/** Where the endpoint's calls go: the turn using the session, or the park. */
	calls: EndpointHooks | undefined;
	private stopWatching: (() => void) | undefined;

	constructor(readonly connection: AgentConnection, readonly sessionId: string) {}

	/** Whether `name` (as the agent reports it) is EXACTLY mcp_<this session's server>_<a tool it was given>. */
	isOurs(name: unknown): boolean {
		return typeof name === "string" && !!this.tools?.names.has(name);
	}

	/** The plain name of one of this session's tools, by its agent name. */
	plainName(name: unknown): string | undefined {
		return typeof name === "string" ? this.tools?.names.get(name) : undefined;
	}

	/** For a breach message: the rest of `name` when it carries this session's server segment. */
	underOurServer(name: unknown): string | undefined {
		const prefix = this.tools ? agentToolName(this.tools.endpoint.serverName, "") : undefined;
		return prefix && typeof name === "string" && name.startsWith(prefix) ? name.slice(prefix.length) : undefined;
	}

	/** Start routing (throws for an id another turn already watches; then nothing was taken). Early updates replay into `target`. */
	watch(target: SessionListener): void {
		this.target = target;
		this.stopWatching = this.connection.watch(this.sessionId, {
			onUpdate: (update, frame) => this.target?.onUpdate(update, frame),
			onPermissionRequest: (params) => (this.target ? this.target.onPermissionRequest(params) : rejectOnce(params)),
			onClosed: (error) => this.target?.onClosed(error),
			onEarlySpeech: () => this.target?.onEarlySpeech?.(),
		});
	}

	/** The options as the agent last stated them, with a newer mode update applied on top. */
	view(): unknown[] {
		const override = this.modeOverride;
		if (!override || override.frame < this.optionsFrame) return this.options;
		return withModeOverride(this.options, override.value);
	}

	/** Returns whether the options were taken (false: not options, or older than the current view). */
	observe(configOptions: unknown, frame: number): boolean {
		if (!Array.isArray(configOptions) || frame < this.optionsFrame) return false;
		this.options = configOptions;
		this.optionsFrame = frame;
		return true;
	}

	observeMode(modeId: unknown, frame: number): void {
		if (typeof modeId === "string" && frame >= (this.modeOverride?.frame ?? -1)) this.modeOverride = { value: modeId, frame };
	}

	/** Stop routing and close it on the agent (when the agent supports that). Never parked again. */
	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.target = undefined;
		this.calls = undefined;
		this.stopWatching?.();
		// The endpoint closes at once: nothing more is accepted for this session (the agent's own DELETE then gets 404).
		void this.tools?.endpoint.close();
		closeRawSession(this.connection, this.sessionId);
	}
}

/** The parked sessions of one agent process, by pi session id (the chat), least recently used first. */
export class SessionPark {
	private readonly parked = new Map<string, AgentSession>();

	/** Take the session parked under `key` if `fits` says it can continue; any other parked one is closed. */
	take(key: string, fits: (session: AgentSession) => Part[] | null): { session: AgentSession; tail: Part[] } | undefined {
		const session = this.parked.get(key);
		if (!session) return undefined;
		this.parked.delete(key);
		const tail = !session.poisoned && !session.closed && session.connection.alive ? fits(session) : null;
		if (tail === null) { session.close(); return undefined; }
		return { session, tail };
	}

	/** Park after a clean turn. The last clean finisher for a key wins; the one it replaces is closed. */
	put(key: string, session: AgentSession): void {
		const previous = this.parked.get(key);
		if (previous && previous !== session) previous.close();
		this.parked.delete(key);
		this.parked.set(key, session);
		session.target = {
			onUpdate: (update, frame) => this.whileParked(key, session, update, frame),
			// The reject answer is written when this returns; the close follows after it (poison defers it).
			onPermissionRequest: (params) => { this.poison(key, session); return rejectOnce(params); },
			onClosed: () => this.drop(key, session),
		};
		// A parked session has no open prompt: any MCP call is the agent acting on its own.
		session.calls = {
			onCall: () => { this.poison(key, session); return false; },
			onAbort: () => {},
			onInvalid: () => this.poison(key, session),
		};
		while (this.parked.size > MAX_PARKED_SESSIONS) {
			const [oldestKey, oldest] = this.parked.entries().next().value!;
			this.parked.delete(oldestKey);
			oldest.close();
		}
	}

	get size(): number { return this.parked.size; }

	/** What the session parked under `key` has seen, without taking it. */
	peek(key: string): SeenFingerprint | undefined {
		return this.parked.get(key)?.seen;
	}

	private whileParked(key: string, session: AgentSession, update: Record<string, unknown>, frame: number): void {
		switch (update.sessionUpdate) {
			case "tool_call":
			case "tool_call_update":
				this.poison(key, session);
				return;
			case "config_option_update":
				// An update LearnHarness can't read leaves the session's state unknown.
				if (!Array.isArray(update.configOptions)) this.poison(key, session);
				else session.observe(update.configOptions, frame);
				return;
			case "current_mode_update":
				if (typeof update.currentModeId !== "string") this.poison(key, session);
				else session.observeMode(update.currentModeId, frame);
				return;
			case "agent_message_chunk":
			case "agent_thought_chunk":
				// Anything the agent says outside a prompt is something no transcript holds.
				if (saysSomething(update)) this.poison(key, session);
				return;
			default:
				return; // usage and the like: ignored while parked
		}
	}

	/**
	 * The agent acted while nobody was asking: never use this session again. It leaves the park at
	 * once; the close waits until the current stdout chunk is handled, so a permission answer (and
	 * anything else in that chunk for this session) is still routed here and written first.
	 */
	private poison(key: string, session: AgentSession): void {
		session.poisoned = true;
		this.drop(key, session);
		setImmediate(() => session.close());
	}

	private drop(key: string, session: AgentSession): void {
		if (this.parked.get(key) === session) this.parked.delete(key);
	}
}

/** A message or thought chunk with anything in it: non-empty text, or content that isn't text. */
export function saysSomething(update: Record<string, unknown>): boolean {
	const content = isRecord(update.content) ? update.content : undefined;
	return !(content?.type === "text" && content.text === "");
}

/**
 * What one agent process keeps between turns: its parked sessions, the prompts waiting for a tool
 * result, and its tool bridge. Lives as long as the connection object (a WeakMap entry).
 */
class ConnectionRegistry {
	readonly park = new SessionPark();
	/** Prompts waiting for a held tool call's result, by chat key. */
	readonly waiting = new Map<string, PromptRun>();
	/** The tool bridge, started for the process's first tool-carrying session and closed with it. */
	private bridgeStart: Promise<ToolBridge> | undefined;
	/** The tool bridge once it has started (tests). */
	startedBridge: ToolBridge | undefined;

	constructor(private readonly connection: AgentConnection) {}

	bridge(): Promise<ToolBridge> {
		if (!this.bridgeStart) {
			const start = ToolBridge.start();
			this.bridgeStart = start;
			start.then((started) => {
				this.startedBridge = started;
				void this.connection.closed.then(() => started.close());
			}, () => { this.bridgeStart = undefined; });
		}
		return this.bridgeStart;
	}
}

const registries = new WeakMap<AgentConnection, ConnectionRegistry>();
export function registryOf(connection: AgentConnection): ConnectionRegistry {
	let registry = registries.get(connection);
	if (!registry) { registry = new ConnectionRegistry(connection); registries.set(connection, registry); }
	return registry;
}

/** Parked sessions on this connection (tests). */
export function parkedSessionCount(connection: AgentConnection): number {
	return registries.get(connection)?.park.size ?? 0;
}

/** The tool bridge of this connection, if one was started (tests). */
export function toolBridgeOf(connection: AgentConnection): ToolBridge | undefined {
	return registries.get(connection)?.startedBridge;
}

/** Prompts waiting for a tool result on this connection (tests). */
export function waitingTurnCount(connection: AgentConnection): number {
	return registries.get(connection)?.waiting.size ?? 0;
}

/** Expire every prompt waiting for a tool result on this runtime's process (the provider was turned off). */
export function expireWaitingTurns(runtime: AntigravityRuntime = antigravityRuntime()): void {
	const connection = runtime.connection;
	if (!connection) return;
	for (const waiting of [...(registries.get(connection)?.waiting.values() ?? [])]) waiting.expire();
}
