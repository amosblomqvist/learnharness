import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import {
	runToolCall,
	type AgentContext,
	type AgentTool,
	type AgentToolCallOutcome,
	type AgentToolResult,
	type ToolCallHooks,
} from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, JsonObject, TextContent, ToolCall } from "@earendil-works/pi-ai";
import { ListToolsResultSchema, type CallToolResult, type Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { agyDiagnostic, agyDiagnosticEnabled } from "./diagnostics.ts";

export const ACP_MCP_SERVER_NAME = "learnharness";

const LOOPBACK_HOST = "127.0.0.1";
const TOKEN_BYTES = 32;
// Tool arguments are JSON, not learner file uploads. Allow large generated
// text/SVG inputs while bounding allocations for even authenticated clients.
const MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024;
const TOOL_LIST_SETUP_TIMEOUT_MS = 5_000;
class RequestBodyTooLarge extends Error {}

type RpcId = string | number | null;
type MaybePromise<T> = T | Promise<T>;

export type AcpMcpServerConfig = {
	type: "http";
	name: string;
	url: string;
	headers: Array<{ name: string; value: string }>;
};

export type DirectMcpCallbacks = ToolCallHooks & {
	/** The host's current saved-work authority, not the native client's identity token. */
	/** A native steering write may have uncertain delivery. Hold the call
	 * before validation, execution, or a reply until the write resolves. */
	waitForAuthority?(): Promise<void> | undefined;
	assertCurrent?(): void;
	/** Record the raw call before preparation, and supply the issuing message/context for Pi's hooks. */
	onToolStart(toolCall: ToolCall): MaybePromise<{ assistantMessage: AssistantMessage; context: AgentContext }>;
	onToolUpdate?(toolCall: ToolCall, partialResult: AgentToolResult<unknown>): MaybePromise<void>;
	/** Record the finalized result and return true if the app's turn policy ends the turn. */
	onToolEnd(outcome: AgentToolCallOutcome): MaybePromise<boolean | void>;
	/** Settle a started call's response boundary, including an unsuccessful delivery. */
	onToolResponse?(sent: boolean): void;
	/** Uncertain transport/observer failures revoke admission and require native-run invalidation. */
	onTransportFailure?(error: Error): void;
	/** Authenticated tool work or a protocol fault observed after admission closed. */
	onInactiveToolActivity?(): void;
	/** After revoking call admission and sending the stopping tool's real MCP response, cancel the ACP prompt. */
	onStop?(): void;
};

export type DirectMcpServer = {
	mcpServer: AcpMcpServerConfig;
	/** Wait for the native client to fetch this server's exact tool list during setup. */
	waitForToolList(signal: AbortSignal, timeoutMs?: number): Promise<void>;
	/** Admit exactly one app run per server/token, after successful tool discovery. */
	beginTurn(tools: readonly AgentTool<any, any>[], callbacks: DirectMcpCallbacks): void;
	/** Revoke admission immediately, cancel calls and await settlement of started tool events. */
	endTurn(): Promise<void>;
	close(): Promise<void>;
};

interface Turn {
	tools: ReadonlyMap<string, AgentTool<any, any>>;
	callbacks: DirectMcpCallbacks;
	controller: AbortController;
	accepting: boolean;
	failureReported: boolean;
	requests: Map<RpcId, AbortController>;
	tail: Promise<void>;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRpcId(value: unknown): value is RpcId {
	return value === null || typeof value === "number" || typeof value === "string";
}

function toMcpContent(block: TextContent | ImageContent): CallToolResult["content"][number] {
	switch (block.type) {
		case "text":
			return { type: "text", text: block.text };
		case "image":
			return { type: "image", data: block.data, mimeType: block.mimeType };
	}
}

function toMcpTool(tool: AgentTool<any, any>): McpTool {
	return {
		name: tool.name,
		description: tool.description,
		inputSchema: tool.parameters as McpTool["inputSchema"],
		// MCP structured content and its schema must be objects; Pi can also
		// represent scalar/array structured data, retained in the local result.
		...(isObject(tool.outputSchema) && tool.outputSchema.type === "object"
			? { outputSchema: tool.outputSchema as McpTool["outputSchema"] }
			: {}),
	};
}

function toMcpResult(outcome: AgentToolCallOutcome): CallToolResult {
	return {
		content: (outcome.result.content ?? []).map(toMcpContent),
		isError: outcome.isError,
		...(isObject(outcome.result.structuredContent) ? { structuredContent: outcome.result.structuredContent } : {}),
	};
}

function errorOutcome(toolCall: ToolCall, error: unknown): AgentToolCallOutcome {
	return {
		toolCall,
		result: { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], details: {} },
		isError: true,
	};
}

/** Don't wait indefinitely for a tool that ignores its signal. The underlying
 * JS invocation cannot be forcibly killed; its signal stays aborted, and no
 * late update, hook entry, or final result can be admitted to a later turn. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const abort = () => reject(new Error("Operation aborted"));
		signal.addEventListener("abort", abort, { once: true });
		if (signal.aborted) abort();
		void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}

async function executeToolCall(
	turn: Turn,
	tool: AgentTool<any, any>,
	toolCall: ToolCall,
	signal: AbortSignal,
): Promise<AgentToolCallOutcome> {
	const { callbacks } = turn;
	const pendingUpdates: Promise<void>[] = [];
	// An observer failing to record a tool call is not a retryable tool
	// failure: the host transcript may be incomplete. Let the server revoke
	// native admission rather than silently continue with an error result.
	callbacks.assertCurrent?.();
	const { assistantMessage, context } = await callbacks.onToolStart(toolCall);
	callbacks.assertCurrent?.();
	let outcome: AgentToolCallOutcome;
	try {
		signal.throwIfAborted();
		// Pi's public single-call runner provides exactly the native argument
		// healing, validation, hook, error, duration and result-override rules.
		// Guard execute and hook entry too: abortion may happen at an await
		// inside that runner, not just before we invoke it.
		const guardedTool: AgentTool<any, any> = {
			...tool,
			...(tool.prepareArguments ? { prepareArguments: (args: unknown) => {
				callbacks.assertCurrent?.();
				return tool.prepareArguments!(args);
			} } : {}),
			execute: (...args) => {
				signal.throwIfAborted();
				callbacks.assertCurrent?.();
				return tool.execute(...args);
			},
		};
		outcome = await untilAborted(runToolCall(toolCall, {
			tools: [guardedTool],
			assistantMessage,
			context,
			signal,
			beforeToolCall: async (hookContext, hookSignal) => {
				signal.throwIfAborted();
				callbacks.assertCurrent?.();
				return callbacks.beforeToolCall?.(hookContext, hookSignal);
			},
			afterToolCall: async (hookContext, hookSignal) => {
				signal.throwIfAborted();
				callbacks.assertCurrent?.();
				return callbacks.afterToolCall?.(hookContext, hookSignal);
			},
			onUpdate: (partialResult) => {
				if (signal.aborted) return;
				const update = Promise.resolve().then(() => {
					if (!signal.aborted) {
						callbacks.assertCurrent?.();
						return callbacks.onToolUpdate?.(toolCall, partialResult);
					}
				});
				// Pi awaits these after execute returns. Handle early rejection
				// immediately as well (execute may still be pending on abort).
				void update.catch(() => undefined);
				pendingUpdates.push(update);
				return update;
			},
		}), signal);
	} catch (error) {
		outcome = errorOutcome(toolCall, error);
	}
	// Await already admitted app observers even on abort: they must not emit
	// after the matching end event or into the following turn.
	const updateError = (await Promise.allSettled(pendingUpdates)).find(result => result.status === "rejected");
	if (updateError?.status === "rejected") throw updateError.reason;
	return signal.aborted ? errorOutcome(toolCall, "Operation aborted") : outcome;
}

function isAuthorized(header: string | undefined, expected: Buffer): boolean {
	if (header === undefined) return false;
	const actual = Buffer.from(header);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function readBody(req: http.IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		req.on("error", reject);
		if (Number(req.headers["content-length"]) > MAX_REQUEST_BODY_BYTES) {
			req.resume();
			reject(new RequestBodyTooLarge());
			return;
		}
		let bytes = 0;
		let exceeded = false;
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => {
			if (exceeded) return;
			bytes += chunk.length;
			if (bytes > MAX_REQUEST_BODY_BYTES) {
				exceeded = true;
				chunks.length = 0;
				reject(new RequestBodyTooLarge());
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => { if (!exceeded) resolve(Buffer.concat(chunks).toString("utf8")); });
	});
}

/** A queued res.end is not a finished response. A disconnect before finish
 * leaves native tool execution uncertain; an ending turn must not hang on it. */
function responseFinished(res: http.ServerResponse, signal: AbortSignal): Promise<boolean> {
	return new Promise(resolve => {
		const settle = (sent: boolean) => {
			res.off("finish", finish);
			res.off("close", close);
			res.off("error", close);
			signal.removeEventListener("abort", close);
			resolve(sent);
		};
		const finish = () => settle(true);
		const close = () => settle(res.writableFinished);
		res.once("finish", finish);
		res.once("close", close);
		res.once("error", close);
		signal.addEventListener("abort", close, { once: true });
		if (res.writableFinished) finish();
		else if (res.destroyed || signal.aborted) close();
	});
}

function failTurn(turn: Turn, error: unknown): void {
	turn.accepting = false;
	turn.controller.abort();
	if (turn.failureReported) return;
	turn.failureReported = true;
	// This notification may run inside an HTTP close/error listener. Even a
	// failing observer cannot reopen admission or throw through Node's emitter.
	try { turn.callbacks.onTransportFailure?.(error instanceof Error ? error : new Error(String(error))); }
	catch { /* admission already revoked */ }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): boolean {
	if (res.writableEnded || res.destroyed) return false;
	const body = JSON.stringify(payload);
	res.writeHead(status, { "Content-Type": "application/json" });
	res.end(body);
	return true;
}

/**
 * Standard, direct-execution MCP server for LearnHarness domain tools.
 * Each admitted call executes inside its MCP request; agy remains in full
 * control of model inference and its agent loop. Calls are serialized because
 * LearnHarness tools share run-local state and a successful question pose
 * closes admission even if other MCP requests are queued. MCP does not expose
 * a reliable model-issued batch boundary, so queued calls cannot be treated
 * as sibling calls after a clean stop.
 */
export async function createDirectMcpServer(tools: readonly AgentTool<any, any>[]): Promise<DirectMcpServer> {
	const authorization = `Bearer ${randomBytes(TOKEN_BYTES).toString("hex")}`;
	const expected = Buffer.from(authorization);
	// Snapshot the precise wire registry once. The native client discovers it
	// during session setup; beginTurn must not replace the advertised schema
	// or silently substitute a different set of executable tools.
	const registryJson = JSON.stringify(tools.map(toMcpTool));
	const mcpTools = JSON.parse(registryJson) as McpTool[];
	if (new Set(mcpTools.map(tool => tool.name)).size !== mcpTools.length || !ListToolsResultSchema.safeParse({ tools: mcpTools }).success) {
		throw new Error("LearnHarness cannot advertise an invalid MCP tool registry");
	}
	// Opt-in aggregate diagnostics, once per setup/admission/retirement. Never
	// include tool names, wire data, arguments, messages, IDs, headers or URLs.
	const diagnostics = agyDiagnosticEnabled();
	type Rejection = "outsideEndpoint" | "foreignOrigin" | "unauthorized" | "wrongMethod" | "bodyLimit" | "parseError" | "invalidEnvelope" | "beforeAdmission" | "missingRequestId" | "invalidListParams" | "listDisconnected" | "inactive" | "unknownTool" | "nonObjectArguments" | "duplicateRequest" | "responseDisconnected" | "queuedAborted" | "observerOrResponseFailure" | "internalError";
	const rejections: Partial<Record<Rejection, number>> = {};
	const reject = (kind: Rejection) => { if (diagnostics) rejections[kind] = (rejections[kind] ?? 0) + 1; };
	const log = (event: "mcp.setup" | "mcp.admission" | "mcp.summary", fields: Record<string, string | number | boolean | null>) => {
		if (diagnostics) agyDiagnostic(event, fields);
	};
	const registryTools = mcpTools.length;
	let listRequests = 0;
	let listResponses = 0;
	let callRequests = 0;
	let callStarts = 0;
	let callOutcomes = 0;
	let callOk = 0;
	let callErrors = 0;
	let callPreExecutionErrors = 0;
	let callAborted = 0;
	let callResponses = 0;

	const serverController = new AbortController();
	let listed = false;
	let setupFailure: Error | undefined;
	let pendingSetupRequests = 0;
	const setupWaiters = new Set<() => void>();
	let currentTurn: Turn | undefined;
	let admitted = false;
	let closed = false;
	// Retirement may still observe authenticated requests after endTurn has
	// drained and forgotten the handler. This single-turn token never reopens.
	let onInactiveToolActivity: (() => void) | undefined;
	const noteInactiveToolActivity = () => { if (!closed) onInactiveToolActivity?.(); };

	const notifySetup = () => { for (const check of setupWaiters) check(); };
	const failSetup = (message: string) => {
		setupFailure ??= new Error(`Antigravity MCP setup failed: ${message}`);
		notifySetup();
	};

	const waitForToolList = (signal: AbortSignal, timeoutMs = TOOL_LIST_SETUP_TIMEOUT_MS): Promise<void> => new Promise((resolve, reject) => {
		const settle = (error?: Error) => {
			clearTimeout(timer);
			setupWaiters.delete(check);
			signal.removeEventListener("abort", check);
			log("mcp.setup", { result: error ? "rejected" : "ready", registryTools, listRequests, listResponses, pendingSetupRequests });
			if (error) reject(error);
			else resolve();
		};
		const check = () => {
			if (signal.aborted) settle(new Error("Operation aborted"));
			else if (closed) settle(new Error("LearnHarness MCP server closed during setup"));
			else if (setupFailure) settle(setupFailure);
			else if (listed && pendingSetupRequests === 0) settle();
		};
		const timer = setTimeout(() => settle(new Error(listed
			? "Antigravity MCP setup requests did not finish before admission"
			: "Antigravity did not fetch the current LearnHarness MCP tool list during session setup")), timeoutMs);
		setupWaiters.add(check);
		signal.addEventListener("abort", check, { once: true });
		check();
	});

	const endTurn = async () => {
		const turn = currentTurn;
		if (!turn) return;
		turn.accepting = false;
		turn.controller.abort();
		await turn.tail;
		if (currentTurn === turn) currentTurn = undefined;
	};

	async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		if (req.url !== "/mcp") {
			reject("outsideEndpoint");
			res.writeHead(404).end();
			return;
		}
		// MCP HTTP clients are local native processes. When an Origin is
		// present, refuse foreign browser origins in addition to requiring
		// the private bearer token on every protocol request.
		if (req.headers.origin !== undefined && req.headers.origin !== `http://${LOOPBACK_HOST}:${req.socket.localPort}`) {
			reject("foreignOrigin");
			res.writeHead(403).end();
			return;
		}
		if (!isAuthorized(req.headers.authorization, expected)) {
			reject("unauthorized");
			res.writeHead(401).end();
			return;
		}
		if (req.method !== "POST") {
			reject("wrongMethod");
			res.writeHead(405).end();
			return;
		}

		// A setup request whose body is still arriving could contain an early
		// tools/call. Don't admit on an unrelated successful list until every
		// authenticated setup POST has been classified and handled.
		const beforeAdmission = !admitted;
		if (beforeAdmission) pendingSetupRequests++;
		try {
			await handleRpc(req, res, beforeAdmission);
		} catch (error) {
			if (beforeAdmission) failSetup("MCP setup request could not be handled");
			throw error;
		} finally {
			if (beforeAdmission) {
				pendingSetupRequests--;
				notifySetup();
			}
		}
	}

	async function handleRpc(req: http.IncomingMessage, res: http.ServerResponse, beforeAdmission: boolean): Promise<void> {
		// Bind to the turn at request arrival, not after reading the body or
		// waiting behind another call. A replaced handler must never receive it.
		const turn = currentTurn;
		const isActive = () => turn !== undefined && currentTurn === turn && turn.accepting && !turn.controller.signal.aborted;
		const observeIfInactive = () => { if (!beforeAdmission && !isActive()) noteInactiveToolActivity(); };
		const failTransport = (message: string) => {
			if (beforeAdmission) failSetup(message);
			else if (turn && isActive()) failTurn(turn, new Error(message));
			else noteInactiveToolActivity();
		};
		// Even a malformed request can affect the run via failTransport.
		// Check after reading the body, immediately before classifying it.
		const held = () => turn?.callbacks.waitForAuthority?.();
		let rpc: unknown;
		try {
			const body = await readBody(req);
			const wait = held();
			if (wait) {
				await wait;
				try { turn?.callbacks.assertCurrent?.(); }
				catch { res.destroy(); return; }
			}
			rpc = JSON.parse(body);
		} catch (error) {
			const wait = held();
			if (wait) {
				await wait;
				try { turn?.callbacks.assertCurrent?.(); }
				catch { res.destroy(); return; }
			}
			if (error instanceof RequestBodyTooLarge) {
				reject("bodyLimit");
				failTransport("Antigravity MCP request body too large");
				res.setHeader("Connection", "close");
				sendJson(res, 413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large" } });
				return;
			}
			reject("parseError");
			failTransport("Antigravity MCP request could not be parsed");
			sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
			return;
		}

		if (isObject(rpc) && rpc.method === "tools/list") listRequests++;
		else if (isObject(rpc) && rpc.method === "tools/call") callRequests++;
		if (!isObject(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string" ||
			(rpc.id !== undefined && (!isRpcId(rpc.id) || rpc.id === null))) {
			reject("invalidEnvelope");
			if (!isObject(rpc) || rpc.method === "tools/call" || typeof rpc.method !== "string") failTransport("Invalid Antigravity MCP request envelope");
			else observeIfInactive();
			sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
			return;
		}
		const { id, method } = rpc;
		const params = isObject(rpc.params) ? rpc.params : undefined;
		if (method === "tools/call" && beforeAdmission) {
			reject("beforeAdmission");
			failSetup("Antigravity sent an MCP tool call before prompt admission");
		}

		// Notifications (no id) get 202 Accepted immediately.
		if (id === undefined) {
			if (method === "tools/call") {
				reject("missingRequestId");
				failTransport("Antigravity sent an MCP tool call without a request id");
			}
			if (method === "notifications/cancelled" && isActive() && isRpcId(params?.requestId)) {
				turn?.requests.get(params.requestId)?.abort();
			}
			res.writeHead(202).end();
			return;
		}

		const reply = (result: unknown) => sendJson(res, 200, { jsonrpc: "2.0", id, result });
		const invalidParams = (message: string) => sendJson(res, 200, { jsonrpc: "2.0", id, error: { code: -32602, message } });
		const callError = (message: string) => reply({ content: [{ type: "text", text: message }], isError: true } satisfies CallToolResult);

		if (method === "initialize") {
			const requestedVersion = typeof params?.protocolVersion === "string" ? params.protocolVersion : "2024-11-05";
			reply({ protocolVersion: requestedVersion, capabilities: { tools: {} }, serverInfo: { name: ACP_MCP_SERVER_NAME, version: "1.0.0" } });
			return;
		}
		if (method === "ping") {
			reply({});
			return;
		}
		if (method === "tools/list") {
			if ((rpc.params !== undefined && !params) || params?.cursor !== undefined) {
				reject("invalidListParams");
				observeIfInactive();
				invalidParams("Invalid MCP tools/list parameters");
				return;
			}
			if (reply({ tools: mcpTools }) && await responseFinished(res, serverController.signal)) {
				listed = true;
				listResponses++;
			} else reject("listDisconnected");
			return;
		}
		if (method !== "tools/call") {
			observeIfInactive();
			sendJson(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
			return;
		}
		try { turn?.callbacks.assertCurrent?.(); }
		catch { res.destroy(); return; }
		if (!turn || !isActive()) {
			reject("inactive");
			observeIfInactive();
			callError("No active LearnHarness turn");
			return;
		}
		// These are broken MCP transport calls, not normal tool/schema
		// errors that the model can fix through Pi's execution pipeline.
		const invalidCall = (message: string) => {
			failTransport(message);
			invalidParams(message);
		};
		const name = typeof params?.name === "string" ? params.name : "";
		const tool = turn.tools.get(name);
		if (!tool) {
			reject("unknownTool");
			invalidCall(`Unknown LearnHarness tool: ${name}`);
			return;
		}
		const args = params?.arguments === undefined ? {} : params.arguments;
		if (!isObject(args)) {
			reject("nonObjectArguments");
			invalidCall("MCP tool arguments must be an object");
			return;
		}
		if (turn.requests.has(id)) {
			reject("duplicateRequest");
			invalidCall("Duplicate active MCP request id");
			return;
		}
		const controller = new AbortController();
		turn.requests.set(id, controller);
		const signal = AbortSignal.any([turn.controller.signal, controller.signal]);
		let started = false;
		const onDisconnect = () => {
			if (res.writableFinished) return;
			reject("responseDisconnected");
			controller.abort();
			if (!turn.controller.signal.aborted && (started || turn.accepting)) failTurn(turn, new Error("Antigravity MCP tool response disconnected"));
		};
		res.on("close", onDisconnect);
		res.on("error", onDisconnect);
		if (res.destroyed) onDisconnect();
		const toolCall: ToolCall = { type: "toolCall", id: `agy_${randomUUID()}`, name, arguments: args as JsonObject };
		const work = turn.tail.then(async () => {
			try {
				const held = turn.callbacks.waitForAuthority?.();
				if (held) await held;
				turn.callbacks.assertCurrent?.();
			} catch { res.destroy(); return; }
			if (!isActive() || signal.aborted) {
				reject("queuedAborted");
				observeIfInactive();
				callError("Operation aborted");
				return;
			}
			started = true;
			callStarts++;
			let sent = false;
			let shouldStop = false;
			try {
				const outcome = await executeToolCall(turn, tool, toolCall, signal);
				turn.callbacks.assertCurrent?.();
				callOutcomes++;
				if (signal.aborted) callAborted++;
				else if (!outcome.isError) callOk++;
				else {
					callErrors++;
					if (outcome.durationMs === undefined) callPreExecutionErrors++;
				}
				const stop = await turn.callbacks.onToolEnd(outcome);
				shouldStop = stop === true && !turn.controller.signal.aborted;
				// A clean pose closes admission immediately, but don't abort
				// the response that the native runtime still needs to receive.
				if (shouldStop) turn.accepting = false;
				const response = toMcpResult(outcome);
				turn.callbacks.assertCurrent?.();
				sent = reply(response) && await responseFinished(res, turn.controller.signal);
				if (sent) callResponses++;
				if (!sent && !turn.controller.signal.aborted) failTurn(turn, new Error("Antigravity MCP tool response was not delivered"));
			} catch (error) {
				try { turn.callbacks.assertCurrent?.(); }
				catch { res.destroy(); return; }
				reject("observerOrResponseFailure");
				failTurn(turn, error);
				throw error;
			} finally {
				// Every started call settles its boundary, even if the socket
				// disappeared or an observer threw. A stop is clean only after
				// the real result is sent; otherwise the native run is uncertain.
				if (shouldStop && sent && !turn.controller.signal.aborted) turn.callbacks.onStop?.();
				else turn.callbacks.onToolResponse?.(sent && !turn.failureReported);
			}
		});
		// Observer failures may not admit later calls against an incompletely
		// recorded transcript. Keep the queue drainable for endTurn.
		turn.tail = work.catch(error => { failTurn(turn, error); });
		try {
			await work;
		} finally {
			turn.requests.delete(id);
		}
	}

	const httpServer = http.createServer((req, res) => {
		void handleRequest(req, res).catch(() => {
			reject("internalError");
			// Invalid request/observer failures must not become unhandled promise
			// rejections on Node's HTTP event emitter.
			sendJson(res, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } });
		});
	});

	const port = await new Promise<number>((resolve, reject) => {
		httpServer.once("error", reject);
		httpServer.listen(0, LOOPBACK_HOST, () => resolve((httpServer.address() as AddressInfo).port));
	});

	return {
		mcpServer: {
			type: "http",
			name: ACP_MCP_SERVER_NAME,
			url: `http://${LOOPBACK_HOST}:${port}/mcp`,
			headers: [{ name: "Authorization", value: authorization }],
		},
		waitForToolList,
		beginTurn: (nextTools, callbacks) => {
			if (closed || admitted) throw new Error("LearnHarness MCP server is single-turn; create a new server for the next turn");
			if (setupFailure) throw setupFailure;
			if (!listed) throw new Error("LearnHarness MCP tool list was not fetched during session setup");
			if (pendingSetupRequests !== 0) throw new Error("LearnHarness MCP setup requests still pending");
			if (JSON.stringify(nextTools.map(toMcpTool)) !== registryJson) throw new Error("LearnHarness MCP tool registry changed after session setup");
			admitted = true;
			onInactiveToolActivity = callbacks.onInactiveToolActivity;
			log("mcp.admission", { registryTools, listRequests, listResponses });
			currentTurn = {
				tools: new Map(nextTools.map((tool) => [tool.name, tool])), callbacks,
				controller: new AbortController(), accepting: true, failureReported: false, requests: new Map(), tail: Promise.resolve(),
			};
		},
		endTurn,
		close: async () => {
			if (closed) return;
			closed = true;
			serverController.abort();
			notifySetup();
			await endTurn();
			httpServer.closeAllConnections();
			await new Promise<void>((resolve, reject) => {
				httpServer.close((error) => (error ? reject(error) : resolve()));
			});
			log("mcp.summary", {
				registryTools, admitted, setupFailed: !!setupFailure, listRequests, listResponses,
				callRequests, callStarts, callOutcomes, callOk, callErrors, callPreExecutionErrors, callAborted,
				callRejected: callRequests - callStarts, callResponses, ...rejections,
			});
		},
	};
}
