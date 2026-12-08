import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import type { ImageContent, JsonObject, TextContent, Tool, ToolResultMessage } from "@earendil-works/pi-ai";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
	CallToolRequestSchema,
	ErrorCode,
	ListToolsRequestSchema,
	McpError,
	type CallToolResult,
	type Tool as McpTool,
} from "@modelcontextprotocol/sdk/types.js";

export const ANTIGRAVITY_BRIDGE_SERVER_NAME = "learnharness";

const CALL_MCP_TOOL_NAME = "call_mcp_tool";

function serverPrefixes(serverName: string): readonly string[] {
	return [
		`mcp_${serverName}_`,
		`mcp__${serverName}__`,
		`${serverName}__`,
		`${serverName}/`,
	];
}

/**
 * Derive a deterministic MCP server name scoped to the turn's tool set.
 * `agy 1.5.26+` caches MCP tool schemas in a shared `~/.gemini/antigravity-cli/mcp/<serverName>/`
 * directory; scoping by sorted tool names isolates concurrent teacher, pdf-reader,
 * extractor, and auditor processes from clobbering each other's schemas while keeping
 * directory count bounded to the small fixed set of LearnHarness tool groups.
 */
export function resolveAntigravityBridgeServerName(tools: readonly Tool[]): string {
	const names = [...new Set(tools.map((tool) => tool.name))].sort();
	if (names.length === 0) return ANTIGRAVITY_BRIDGE_SERVER_NAME;
	const digest = createHash("sha256").update(names.join("\0")).digest("hex").slice(0, 8);
	return `${ANTIGRAVITY_BRIDGE_SERVER_NAME}_${digest}`;
}

const LOOPBACK_HOST = "127.0.0.1";
const TOKEN_BYTES = 32;
const requestDisconnectSignal = new AsyncLocalStorage<AbortSignal>();

export type AntigravityPendingToolCall = {
	id: string;
	name: string;
	arguments: JsonObject;
};

export type AntigravityMcpServerConfig = {
	type: "http";
	name: string;
	url: string;
	headers: Array<{ name: string; value: string }>;
};

type BridgeCallbacks = {
	onCall(): void;
	onError(error: Error): void;
	onCancel?(call: AntigravityPendingToolCall): void;
};

export type AntigravityToolBridge = {
	serverName: string;
	mcpServerConfig: AntigravityMcpServerConfig;
	declaredToolNames: ReadonlySet<string>;
	waitForToolCalls(count: number): Promise<AntigravityPendingToolCall[]>;
	resolveToolCall(call: AntigravityPendingToolCall, result: ToolResultMessage): void;
	getPendingToolCalls(): AntigravityPendingToolCall[];
	cancelPending(): void;
	close(): Promise<void>;
};

export function normalizeAntigravityToolName(
	name: string,
	serverName: string = ANTIGRAVITY_BRIDGE_SERVER_NAME,
): string {
	for (const prefix of serverPrefixes(serverName)) {
		if (name.startsWith(prefix)) return name.slice(prefix.length);
	}
	return name;
}

export type AntigravityPermissionToolCall = {
	name?: string;
	args?: unknown;
	rawInput?: unknown;
};

/**
 * Only approve ACP permission prompts for LearnHarness MCP tools explicitly declared
 * for this turn. Built-in `agy` file/shell tools always fail closed.
 */
export function isAllowedLearnHarnessMcpTool(
	name: string | undefined,
	declaredToolNames: ReadonlySet<string>,
	serverName: string = ANTIGRAVITY_BRIDGE_SERVER_NAME,
): boolean {
	if (!name) return false;
	const hasMcpPrefix = name.startsWith(`mcp_${serverName}_`)
		|| name.startsWith(`mcp__${serverName}__`)
		|| name.startsWith(`${serverName}/`);
	if (!hasMcpPrefix) return false;
	return declaredToolNames.has(normalizeAntigravityToolName(name, serverName));
}

function extractCallMcpTarget(payload: unknown): { serverName?: string; toolName?: string } | null {
	let parsed: unknown = payload;
	if (typeof parsed === "string") {
		try {
			parsed = JSON.parse(parsed);
		} catch {
			return null;
		}
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	const record = parsed as Record<string, unknown>;
	const rawServer = record.ServerName ?? record.serverName ?? record.server_name;
	const rawTool = record.ToolName ?? record.toolName ?? record.tool_name;
	const serverName = typeof rawServer === "string" ? rawServer : undefined;
	const toolName = typeof rawTool === "string" ? rawTool : undefined;
	if (serverName === undefined && toolName === undefined) return null;
	return { serverName, toolName };
}

/**
 * Validate an ACP `session/request_permission` toolCall payload against this turn's
 * declared LearnHarness MCP tools. Supports both direct `mcp_learnharness_<tool>` names
 * (agy <= 1.5.25) and the `call_mcp_tool` wrapper introduced in agy 1.5.26.
 */
export function isAllowedLearnHarnessPermissionToolCall(
	toolCall: AntigravityPermissionToolCall | undefined,
	declaredToolNames: ReadonlySet<string>,
	serverName: string = ANTIGRAVITY_BRIDGE_SERVER_NAME,
): boolean {
	if (!toolCall?.name) return false;
	if (isAllowedLearnHarnessMcpTool(toolCall.name, declaredToolNames, serverName)) return true;
	if (toolCall.name !== CALL_MCP_TOOL_NAME) return false;

	const rawTarget = extractCallMcpTarget(toolCall.rawInput);
	const argsTarget = extractCallMcpTarget(toolCall.args);
	if (!rawTarget && !argsTarget) return false;
	if (
		rawTarget?.serverName !== undefined
		&& argsTarget?.serverName !== undefined
		&& rawTarget.serverName !== argsTarget.serverName
	) {
		return false;
	}
	if (
		rawTarget?.toolName !== undefined
		&& argsTarget?.toolName !== undefined
		&& rawTarget.toolName !== argsTarget.toolName
	) {
		return false;
	}

	const targetServer = rawTarget?.serverName ?? argsTarget?.serverName;
	const toolName = rawTarget?.toolName ?? argsTarget?.toolName;
	if (targetServer !== serverName || !toolName) return false;
	return declaredToolNames.has(normalizeAntigravityToolName(toolName, serverName));
}

function toMcpContent(block: TextContent | ImageContent): CallToolResult["content"][number] {
	return block.type === "text"
		? { type: "text", text: block.text }
		: { type: "image", data: block.data, mimeType: block.mimeType };
}

function toCallToolResult(result: ToolResultMessage): CallToolResult {
	return { content: result.content.map(toMcpContent), isError: result.isError };
}

function toMcpTool(tool: Tool): McpTool {
	return {
		name: tool.name,
		description: tool.description,
		inputSchema: tool.parameters as McpTool["inputSchema"],
	};
}

class ToolCallQueue {
	private readonly results = new Map<AntigravityPendingToolCall, (result: CallToolResult) => void>();
	private waiters: Array<{ count: number; resolve: (calls: AntigravityPendingToolCall[]) => void; reject: (error: Error) => void }> = [];

	add(call: AntigravityPendingToolCall, signal: AbortSignal, onCancel?: (call: AntigravityPendingToolCall) => void): Promise<CallToolResult> {
		const result = new Promise<CallToolResult>((resolve) => {
			const cancel = () => {
				const settle = this.results.get(call);
				if (!settle) return;
				settle({ content: [{ type: "text", text: "MCP request cancelled" }], isError: true });
				onCancel?.(call);
			};
			this.results.set(call, (value) => {
				this.results.delete(call);
				signal.removeEventListener("abort", cancel);
				resolve(value);
			});
			signal.addEventListener("abort", cancel, { once: true });
			if (signal.aborted) cancel();
		});
		this.wakeWaiters();
		return result;
	}

	waitFor(count: number): Promise<AntigravityPendingToolCall[]> {
		return new Promise((resolve, reject) => {
			this.waiters.push({ count, resolve, reject });
			this.wakeWaiters();
		});
	}

	resolve(call: AntigravityPendingToolCall, result: ToolResultMessage): void {
		this.results.get(call)?.(toCallToolResult(result));
	}

	list(): AntigravityPendingToolCall[] {
		return [...this.results.keys()];
	}

	cancelAll(): void {
		for (const settle of [...this.results.values()]) {
			settle({ content: [{ type: "text", text: "MCP tool wait cancelled" }], isError: true });
		}
	}

	clear(): void {
		this.cancelAll();
		for (const waiter of this.waiters) {
			waiter.reject(new Error("antigravity-cli tool bridge closed"));
		}
		this.waiters = [];
	}

	private wakeWaiters(): void {
		const calls = this.list();
		const ready = this.waiters.filter((waiter) => calls.length >= waiter.count);
		this.waiters = this.waiters.filter((waiter) => calls.length < waiter.count);
		for (const waiter of ready) waiter.resolve(calls);
	}
}

function createMcpServer(
	serverName: string,
	tools: Tool[],
	queue: ToolCallQueue,
	callbacks?: BridgeCallbacks,
): Server {
	const server = new Server({ name: serverName, version: "1.0.0" }, { capabilities: { tools: {} } });
	server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map(toMcpTool) }));

	const seenIds = new Set<string>();
	let nextCallNumber = 0;

	server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
		const name = normalizeAntigravityToolName(request.params.name, serverName);
		if (!tools.some((tool) => tool.name === name)) {
			const error = new McpError(ErrorCode.InvalidParams, "antigravity CLI requested an undeclared harness tool");
			callbacks?.onError(error);
			throw error;
		}
		const metaId = request.params._meta?.["toolUseId"] ?? request.params._meta?.["progressToken"];
		let id = typeof metaId === "string" && metaId.trim()
			? `agy_tool_${metaId.trim().replace(/[^a-zA-Z0-9_-]/g, "_")}`
			: `agy_tool_${++nextCallNumber}_${randomUUID().slice(0, 8)}`;
		while (seenIds.has(id)) {
			id = `agy_tool_${++nextCallNumber}_${randomUUID().slice(0, 8)}`;
		}
		seenIds.add(id);

		const httpDisconnect = requestDisconnectSignal.getStore();
		const callSignal = httpDisconnect
			? AbortSignal.any([extra.signal, httpDisconnect])
			: extra.signal;
		const result = queue.add(
			{ id, name, arguments: (request.params.arguments ?? {}) as JsonObject },
			callSignal,
			callbacks?.onCancel,
		);
		callbacks?.onCall();
		return result;
	});

	return server;
}

function isAuthorized(header: string | undefined, expected: Buffer): boolean {
	if (header === undefined) return false;
	const actual = Buffer.from(header);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		const LIMIT = 4 * 1024 * 1024;
		req.on("data", (chunk: Buffer) => {
			total += chunk.length;
			if (total > LIMIT) {
				reject(new Error("MCP HTTP body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			const raw = Buffer.concat(chunks).toString("utf8").trim();
			if (!raw) {
				resolve(undefined);
				return;
			}
			try {
				resolve(JSON.parse(raw));
			} catch (err) {
				reject(err);
			}
		});
		req.on("error", reject);
	});
}

function createHttpServer(transport: StreamableHTTPServerTransport, authorization: string): http.Server {
	const expected = Buffer.from(authorization);
	return http.createServer(async (req, res) => {
		if (req.url?.startsWith("/.well-known/")) {
			res.writeHead(404).end();
			return;
		}
		if (!isAuthorized(req.headers.authorization, expected)) {
			res.writeHead(401).end();
			return;
		}
		try {
			const parsed = req.method === "POST" ? await readJsonBody(req) : undefined;
			if (
				parsed &&
				typeof parsed === "object" &&
				!Array.isArray(parsed) &&
				(parsed as Record<string, unknown>).method === "server/discover"
			) {
				const rpcId = (parsed as Record<string, unknown>).id ?? null;
				res.writeHead(200, { "content-type": "application/json" }).end(
					JSON.stringify({ jsonrpc: "2.0", id: rpcId, error: { code: -32601, message: "Method not found" } }),
				);
				return;
			}
			const disconnectController = new AbortController();
			const onClose = () => {
				if (!res.writableEnded) disconnectController.abort();
			};
			res.once("close", onClose);
			try {
				await requestDisconnectSignal.run(disconnectController.signal, () => transport.handleRequest(req, res, parsed));
			} finally {
				res.removeListener("close", onClose);
			}
		} catch (error) {
			console.error("antigravity-cli tool bridge request failed", error);
			if (!res.headersSent) res.writeHead(500);
			res.end();
		}
	});
}

function listen(server: http.Server): Promise<AddressInfo> {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, LOOPBACK_HOST, () => resolve(server.address() as AddressInfo));
	});
}

function closeHttpServer(server: http.Server): Promise<void> {
	server.closeAllConnections();
	return new Promise((resolve, reject) => {
		server.close((error) => {
			if (error) reject(error);
			else resolve();
		});
	});
}

export async function createAntigravityToolBridge(
	tools: Tool[],
	callbacks?: BridgeCallbacks,
): Promise<AntigravityToolBridge> {
	const serverName = resolveAntigravityBridgeServerName(tools);
	const authorization = `Bearer ${randomBytes(TOKEN_BYTES).toString("hex")}`;
	const queue = new ToolCallQueue();
	const mcpServer = createMcpServer(serverName, tools, queue, callbacks);
	const transport = new StreamableHTTPServerTransport({
		sessionIdGenerator: () => randomUUID(),
		enableJsonResponse: true,
	});
	await mcpServer.connect(transport);

	const httpServer = createHttpServer(transport, authorization);
	// Disable Node's default 5-minute HTTP timeouts so held interactive tool calls
	// are governed by our explicit ACP lifecycle instead of socket timeouts.
	httpServer.requestTimeout = 0;
	httpServer.headersTimeout = 0;
	let port: number;
	try {
		({ port } = await listen(httpServer));
	} catch (error) {
		await mcpServer.close();
		throw error;
	}

	return {
		serverName,
		mcpServerConfig: {
			type: "http",
			name: serverName,
			url: `http://${LOOPBACK_HOST}:${port}/mcp`,
			headers: [{ name: "Authorization", value: authorization }],
		},
		declaredToolNames: new Set(tools.map((tool) => tool.name)),
		waitForToolCalls: (count) => queue.waitFor(count),
		resolveToolCall: (call, result) => queue.resolve(call, result),
		getPendingToolCalls: () => queue.list(),
		cancelPending: () => queue.cancelAll(),
		close: async () => {
			queue.clear();
			await mcpServer.close();
			await closeHttpServer(httpServer);
		},
	};
}
