import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { validateToolArguments, type ImageContent, type JsonObject, type TextContent } from "@earendil-works/pi-ai";
import type { CallToolResult, Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";

export const ACP_MCP_SERVER_NAME = "learnharness";

const LOOPBACK_HOST = "127.0.0.1";
const TOKEN_BYTES = 32;

export type AcpMcpServerConfig = {
	type: "http";
	name: string;
	url: string;
	headers: Array<{ name: string; value: string }>;
};

export type DirectMcpCallbacks = {
	onToolStart?: (toolCallId: string, toolName: string, args: JsonObject) => void;
	onToolEnd?: (toolCallId: string, toolName: string, result: AgentToolResult<unknown>, isError: boolean) => void;
};

export type DirectMcpServer = {
	mcpServer: AcpMcpServerConfig;
	updateHandlers(tools: readonly AgentTool<any, any>[], callbacks?: DirectMcpCallbacks): void;
	close(): Promise<void>;
};

function toMcpContent(block: TextContent | ImageContent): CallToolResult["content"][number] {
	switch (block.type) {
		case "text":
			return { type: "text", text: block.text };
		case "image":
			return { type: "image", data: block.data, mimeType: block.mimeType };
	}
}

function isPlainObject(value: unknown): value is JsonObject {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toolHasParameters(tool: AgentTool<any, any>): boolean {
	const schema = tool.parameters as { properties?: Record<string, unknown>; anyOf?: unknown[]; oneOf?: unknown[]; allOf?: unknown[] } | undefined;
	const props = schema?.properties;
	return (props !== undefined && Object.keys(props).length > 0)
		|| Array.isArray(schema?.anyOf)
		|| Array.isArray(schema?.oneOf)
		|| Array.isArray(schema?.allOf);
}

function toolHasRequiredParameters(tool: AgentTool<any, any>): boolean {
	const schema = tool.parameters as { required?: unknown[] } | undefined;
	return Array.isArray(schema?.required) && schema.required.length > 0;
}

/**
 * Unwrap Antigravity's `{ args, toolSummary }` MCP call envelope while keeping
 * direct unwrapped payloads working for backwards compatibility.
 */
export function unwrapMcpArguments(raw: unknown): unknown {
	if (!isPlainObject(raw)) return raw ?? {};
	if (Object.hasOwn(raw, "args")) {
		const wrapped = raw.args;
		if (isPlainObject(wrapped)) return { ...wrapped };
		if (typeof wrapped === "string") {
			try {
				const parsed = JSON.parse(wrapped) as unknown;
				if (isPlainObject(parsed)) return parsed;
			} catch {
				// Fall through so schema validation reports the malformed string payload.
			}
			return wrapped;
		}
		if (wrapped !== undefined && wrapped !== null) return wrapped;
	}
	const rest = { ...raw };
	delete rest.toolSummary;
	delete rest.args;
	return rest;
}

/**
 * Keep MCP declarations under agy 1.5.x's ~335-byte per-tool filter threshold so
 * every LearnHarness tool loads eagerly, while conveying full schemas in the
 * system prompt. Parameterized tools accept their payload under `args`.
 */
function toMcpTool(tool: AgentTool<any, any>): McpTool {
	if (!toolHasParameters(tool)) {
		return {
			name: tool.name,
			description: `LearnHarness ${tool.name} tool.`,
			inputSchema: { type: "object", properties: {} },
		};
	}
	return {
		name: tool.name,
		description: `LearnHarness ${tool.name} tool; pass parameters in args per prompt.`,
		inputSchema: {
			type: "object",
			properties: { args: { type: "object" } },
			...(toolHasRequiredParameters(tool) ? { required: ["args"] } : {}),
		},
	};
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
		req.on("data", (chunk: string) => {
			data += chunk;
		});
		req.on("end", () => resolve(data));
		req.on("error", reject);
	});
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
	if (res.writableEnded) return;
	res.writeHead(status, { "Content-Type": "application/json" });
	res.end(JSON.stringify(payload));
}

/**
 * Standard, direct-execution MCP server for LearnHarness domain tools.
 *
 * Unlike a bridge that pauses the agent to drive an outer tool loop, this
 * server executes each LearnHarness tool directly inside `tools/call` and
 * returns the real result immediately to `agy acp`, leaving `agy` in full
 * control of its own agent loop.
 */
export async function createDirectMcpServer(
	tools: readonly AgentTool<any, any>[],
	callbacks?: DirectMcpCallbacks,
): Promise<DirectMcpServer> {
	const authorization = `Bearer ${randomBytes(TOKEN_BYTES).toString("hex")}`;
	const expected = Buffer.from(authorization);
	let byName = new Map(tools.map((tool) => [tool.name, tool]));
	let mcpTools = tools.map(toMcpTool);
	let activeCallbacks = callbacks;

	const httpServer = http.createServer(async (req, res) => {
		if (req.url?.startsWith("/.well-known/")) {
			res.writeHead(404).end();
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

		let rpc: { id?: string | number | null; method?: string; params?: Record<string, unknown> };
		try {
			const raw = await readBody(req);
			rpc = JSON.parse(raw) as typeof rpc;
		} catch {
			sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
			return;
		}

		const { id, method, params } = rpc;
		if (typeof method !== "string") {
			sendJson(res, 400, { jsonrpc: "2.0", id: id ?? null, error: { code: -32600, message: "Invalid Request" } });
			return;
		}

		// Notifications (no id) get 202 Accepted immediately.
		if (id === undefined) {
			res.writeHead(202).end();
			return;
		}

		if (method === "initialize") {
			const requestedVersion = typeof params?.protocolVersion === "string" ? params.protocolVersion : "2024-11-05";
			sendJson(res, 200, {
				jsonrpc: "2.0",
				id,
				result: {
					protocolVersion: requestedVersion,
					capabilities: { tools: {} },
					serverInfo: { name: ACP_MCP_SERVER_NAME, version: "1.0.0" },
				},
			});
			return;
		}

		if (method === "ping") {
			sendJson(res, 200, { jsonrpc: "2.0", id, result: {} });
			return;
		}

		if (method === "tools/list") {
			sendJson(res, 200, { jsonrpc: "2.0", id, result: { tools: mcpTools } });
			return;
		}

		if (method === "tools/call") {
			const name = typeof params?.name === "string" ? params.name : "";
			const tool = byName.get(name);
			if (!tool) {
				sendJson(res, 200, {
					jsonrpc: "2.0",
					id,
					error: { code: -32602, message: `Unknown LearnHarness tool: ${name}` },
				});
				return;
			}

			const toolCallId = `agy_${randomUUID()}`;
			const controller = new AbortController();
			res.on("close", () => {
				if (!res.writableEnded) controller.abort();
			});

			let args: JsonObject;
			try {
				const unwrapped = unwrapMcpArguments(params?.arguments);
				const prepared = tool.prepareArguments ? tool.prepareArguments(unwrapped) : unwrapped;
				args = validateToolArguments(tool, {
					type: "toolCall",
					id: toolCallId,
					name,
					arguments: isPlainObject(prepared) ? prepared : {},
					...(isPlainObject(prepared) ? {} : { argumentsError: 'Expected a JSON object under "args"' }),
				}) as JsonObject;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				sendJson(res, 200, {
					jsonrpc: "2.0",
					id,
					result: {
						content: [{ type: "text", text: message }],
						isError: true,
					} satisfies CallToolResult,
				});
				return;
			}

			activeCallbacks?.onToolStart?.(toolCallId, name, args);

			try {
				const result = await tool.execute(toolCallId, args, controller.signal);
				activeCallbacks?.onToolEnd?.(toolCallId, name, result, false);
				sendJson(res, 200, {
					jsonrpc: "2.0",
					id,
					result: {
						content: result.content.map(toMcpContent),
						isError: false,
					} satisfies CallToolResult,
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				const errorResult: AgentToolResult<unknown> = {
					content: [{ type: "text", text: message }],
					details: null,
				};
				activeCallbacks?.onToolEnd?.(toolCallId, name, errorResult, true);
				sendJson(res, 200, {
					jsonrpc: "2.0",
					id,
					result: {
						content: [{ type: "text", text: message }],
						isError: true,
					} satisfies CallToolResult,
				});
			}
			return;
		}

		sendJson(res, 200, {
			jsonrpc: "2.0",
			id,
			error: { code: -32601, message: `Method not found: ${method}` },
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
		updateHandlers: (nextTools, nextCallbacks) => {
			byName = new Map(nextTools.map((tool) => [tool.name, tool]));
			mcpTools = nextTools.map(toMcpTool);
			activeCallbacks = nextCallbacks;
		},
		close: async () => {
			httpServer.closeAllConnections();
			await new Promise<void>((resolve, reject) => {
				httpServer.close((error) => (error ? reject(error) : resolve()));
			});
		},
	};
}
