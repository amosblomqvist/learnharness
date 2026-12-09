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
import type { CallToolResult, Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";

export const ACP_MCP_SERVER_NAME = "learnharness";

const LOOPBACK_HOST = "127.0.0.1";
const TOKEN_BYTES = 32;

type RpcId = string | number | null;
type MaybePromise<T> = T | Promise<T>;

export type AcpMcpServerConfig = {
	type: "http";
	name: string;
	url: string;
	headers: Array<{ name: string; value: string }>;
};

export type DirectMcpCallbacks = ToolCallHooks & {
	/** Record the raw call before preparation, and supply the issuing message/context for Pi's hooks. */
	onToolStart(toolCall: ToolCall): MaybePromise<{ assistantMessage: AssistantMessage; context: AgentContext }>;
	onToolUpdate?(toolCall: ToolCall, partialResult: AgentToolResult<unknown>): MaybePromise<void>;
	/** Record the finalized result and return true if the app's turn policy ends the turn. */
	onToolEnd(outcome: AgentToolCallOutcome): MaybePromise<boolean | void>;
	/** After sending a non-stopping admitted call's MCP response, allow the app to advance its steering boundary. */
	onToolResponse?(): void;
	/** After revoking call admission and sending the stopping tool's real MCP response, cancel the ACP prompt. */
	onStop?(): void;
};

export type DirectMcpServer = {
	mcpServer: AcpMcpServerConfig;
	/** The server advertises tools while idle but executes them only during an explicitly admitted turn. */
	beginTurn(tools: readonly AgentTool<any, any>[], callbacks: DirectMcpCallbacks): void;
	/** Revoke admission immediately, cancel calls and await settlement of started tool events. */
	endTurn(): Promise<void>;
	close(): Promise<void>;
};

interface Turn {
	tools: ReadonlyMap<string, AgentTool<any, any>>;
	callbacks: DirectMcpCallbacks;
	controller: AbortController;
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
	let outcome: AgentToolCallOutcome;
	try {
		const { assistantMessage, context } = await callbacks.onToolStart(toolCall);
		signal.throwIfAborted();
		// Pi's public single-call runner provides exactly the native argument
		// healing, validation, hook, error, duration and result-override rules.
		// Guard execute and hook entry too: abortion may happen at an await
		// inside that runner, not just before we invoke it.
		const guardedTool: AgentTool<any, any> = {
			...tool,
			...(tool.prepareArguments ? { prepareArguments: (args: unknown) => tool.prepareArguments!(args) } : {}),
			execute: (...args) => {
				signal.throwIfAborted();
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
				return callbacks.beforeToolCall?.(hookContext, hookSignal);
			},
			afterToolCall: async (hookContext, hookSignal) => {
				signal.throwIfAborted();
				return callbacks.afterToolCall?.(hookContext, hookSignal);
			},
			onUpdate: (partialResult) => {
				if (signal.aborted) return;
				const update = Promise.resolve(callbacks.onToolUpdate?.(toolCall, partialResult));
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
	await Promise.allSettled(pendingUpdates);
	return signal.aborted ? errorOutcome(toolCall, "Operation aborted") : outcome;
}

function isAuthorized(header: string | undefined, expected: Buffer): boolean {
	if (header === undefined) return false;
	const actual = Buffer.from(header);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function readBody(req: http.IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		let data = "";
		req.setEncoding("utf8");
		req.on("data", (chunk: string) => { data += chunk; });
		req.on("end", () => resolve(data));
		req.on("error", reject);
	});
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
	let mcpTools = tools.map(toMcpTool);
	let currentTurn: Turn | undefined;
	let closed = false;

	const endTurn = async () => {
		const turn = currentTurn;
		if (!turn) return;
		turn.controller.abort();
		await turn.tail;
		if (currentTurn === turn) currentTurn = undefined;
	};

	async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		if (req.url !== "/mcp") {
			res.writeHead(404).end();
			return;
		}
		// MCP HTTP clients are local native processes. When an Origin is
		// present, refuse foreign browser origins in addition to requiring
		// the private bearer token on every protocol request.
		if (req.headers.origin !== undefined && req.headers.origin !== `http://${LOOPBACK_HOST}:${req.socket.localPort}`) {
			res.writeHead(403).end();
			return;
		}
		if (!isAuthorized(req.headers.authorization, expected)) {
			res.writeHead(401).end();
			return;
		}
		if (req.method !== "POST") {
			res.writeHead(405).end();
			return;
		}

		// Bind to the turn at request arrival, not after reading the body or
		// waiting behind another call. A replaced handler must never receive it.
		const turn = currentTurn;
		let rpc: unknown;
		try {
			rpc = JSON.parse(await readBody(req));
		} catch {
			sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
			return;
		}

		if (!isObject(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string" ||
			(rpc.id !== undefined && !isRpcId(rpc.id))) {
			sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
			return;
		}
		const { id, method } = rpc;
		const params = isObject(rpc.params) ? rpc.params : undefined;
		const isActive = () => turn !== undefined && currentTurn === turn && !turn.controller.signal.aborted;

		// Notifications (no id) get 202 Accepted immediately.
		if (id === undefined) {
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
			reply({ tools: mcpTools });
			return;
		}
		if (method !== "tools/call") {
			sendJson(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
			return;
		}
		if (!turn || !isActive()) {
			callError("No active LearnHarness turn");
			return;
		}
		const name = typeof params?.name === "string" ? params.name : "";
		const tool = turn.tools.get(name);
		if (!tool) {
			invalidParams(`Unknown LearnHarness tool: ${name}`);
			return;
		}
		const args = params?.arguments === undefined ? {} : params.arguments;
		if (!isObject(args)) {
			invalidParams("Tool arguments must be an object");
			return;
		}
		if (turn.requests.has(id)) {
			invalidParams("Duplicate active request id");
			return;
		}
		const controller = new AbortController();
		turn.requests.set(id, controller);
		const signal = AbortSignal.any([turn.controller.signal, controller.signal]);
		res.on("close", () => { if (!res.writableEnded) controller.abort(); });
		if (res.destroyed) controller.abort();
		const toolCall: ToolCall = { type: "toolCall", id: `agy_${randomUUID()}`, name, arguments: args as JsonObject };
		const work = turn.tail.then(async () => {
			if (!isActive() || signal.aborted) {
				callError("Operation aborted");
				return;
			}
			const outcome = await executeToolCall(turn, tool, toolCall, signal);
			const stop = await turn.callbacks.onToolEnd(outcome);
			// A clean pose already recorded by the app closes the turn even if
			// that individual HTTP response disconnected during settlement.
			const shouldStop = stop === true && !turn.controller.signal.aborted;
			if (shouldStop) turn.controller.abort();
			try {
				const sent = reply(toMcpResult(outcome));
				if (sent && !shouldStop && isActive()) turn.callbacks.onToolResponse?.();
			} finally {
				// Hand off the result before asking ACP to stop, not vice versa.
				if (shouldStop) turn.callbacks.onStop?.();
			}
		});
		// An observer failure must not allow another tool to run against an
		// incompletely recorded transcript. Stop admission; the request itself
		// reports the internal error via the outer handler.
		turn.tail = work.catch(() => { turn.controller.abort(); });
		try {
			await work;
		} finally {
			turn.requests.delete(id);
		}
	}

	const httpServer = http.createServer((req, res) => {
		void handleRequest(req, res).catch(() => {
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
		beginTurn: (nextTools, callbacks) => {
			if (closed || currentTurn) throw new Error("LearnHarness MCP turn is not idle");
			mcpTools = nextTools.map(toMcpTool);
			currentTurn = {
				tools: new Map(nextTools.map((tool) => [tool.name, tool])), callbacks,
				controller: new AbortController(), requests: new Map(), tail: Promise.resolve(),
			};
		},
		endTurn,
		close: async () => {
			if (closed) return;
			closed = true;
			await endTurn();
			httpServer.closeAllConnections();
			await new Promise<void>((resolve, reject) => {
				httpServer.close((error) => (error ? reject(error) : resolve()));
			});
		},
	};
}
