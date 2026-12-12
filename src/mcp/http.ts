import http from "node:http";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "./server.ts";

export interface McpHttpOptions {
	port: number;
	token: string;
	dataDir: string;
}

export interface McpHttpServer {
	port: number;
	url: string;
	close: () => Promise<void>;
}

/** Start the read-only MCP Streamable HTTP listener bound strictly to 127.0.0.1. */
export async function startMcpHttp(options: McpHttpOptions): Promise<McpHttpServer> {
	const { port, token, dataDir } = options;
	if (!token || token.length < 32 || /\s/.test(token)) {
		throw new Error("Set LH_MCP_TOKEN to at least 32 non-whitespace characters");
	}
	if (!Number.isInteger(port) || port < 0 || port > 65535) {
		throw new Error("Invalid port");
	}
	const expectedDataDir = path.resolve(/* turbopackIgnore: true */ dataDir);
	const expectedAuth = Buffer.from(`Bearer ${token}`);
	const active = new Set<ReturnType<typeof createMcpServer>>();

	const listener = http.createServer(async (request, response) => {
		const supplied = Buffer.from(request.headers.authorization ?? "");
		if (supplied.length !== expectedAuth.length || !timingSafeEqual(supplied, expectedAuth)) {
			response.writeHead(401, { "WWW-Authenticate": "Bearer", "Cache-Control": "no-store" }).end();
			return;
		}
		// No browser cross-origin access.
		if (request.headers.origin) {
			response.writeHead(403).end();
			return;
		}
		if (request.url !== "/mcp") {
			response.writeHead(404).end();
			return;
		}
		if (request.method !== "POST") {
			response.writeHead(405, { Allow: "POST" }).end();
			return;
		}
		const server = createMcpServer(expectedDataDir);
		const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
		active.add(server);
		response.on("close", () => {
			active.delete(server);
			void server.close();
		});
		try {
			await server.connect(transport);
			await transport.handleRequest(request, response);
		} catch (error) {
			console.error("[mcp] HTTP request failed", error);
			if (!response.headersSent) response.writeHead(500).end();
		}
	});
	listener.requestTimeout = 30000;
	listener.headersTimeout = 10000;

	await new Promise<void>((resolve, reject) => {
		const onError = (error: Error) => {
			listener.off("listening", onListening);
			reject(error);
		};
		const onListening = () => {
			listener.off("error", onError);
			resolve();
		};
		listener.once("error", onError);
		listener.once("listening", onListening);
		listener.listen(port, "127.0.0.1");
	});
	listener.on("error", (error) => {
		console.error("[mcp] HTTP listener error:", error);
	});

	const boundPort = (listener.address() as { port: number }).port;
	const url = `http://127.0.0.1:${boundPort}/mcp`;

	let closing: Promise<void> | undefined;
	const close = (): Promise<void> => {
		if (closing) return closing;
		closing = new Promise<void>((resolve) => {
			for (const server of active) void server.close();
			if (!listener.listening) {
				listener.closeAllConnections();
				resolve();
				return;
			}
			listener.close(() => resolve());
			listener.closeAllConnections();
		});
		return closing;
	};

	return { port: boundPort, url, close };
}
