import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { resolveMcpDataDir } from "./data-location.ts";

export async function main() {
	const { values } = parseArgs({
		options: {
			"data-dir": { type: "string" },
			http: { type: "boolean" },
			port: { type: "string", default: "3333" },
			help: { type: "boolean" },
		},
		strict: true,
	});
	if (values.help) {
		console.error(
			"LearnHarness MCP: [--data-dir PATH] [--http --port 3333]\nHTTP requires LH_MCP_TOKEN (at least 32 characters). Read-only. Binds to 127.0.0.1.",
		);
		return;
	}
	const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
	const location = resolveMcpDataDir(repo, values["data-dir"]);
	process.env.LH_DATA_DIR = location.dataDir;
	delete process.env.LH_DESKTOP_SERVER;
	console.error(`[mcp] data directory: ${location.dataDir}`);
	// Resolve and pin the directory BEFORE loading the app's configured adapters.
	if (!values.http) {
		const { createMcpServer } = await import("./server.ts");
		const server = createMcpServer(location.dataDir);
		await server.connect(new StdioServerTransport());
		return;
	}
	const token = process.env.LH_MCP_TOKEN;
	if (!token || token.length < 32 || /\s/.test(token)) {
		throw new Error("Set LH_MCP_TOKEN to at least 32 non-whitespace characters");
	}
	const port = Number(values.port);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
	const { startMcpHttp } = await import("./http.ts");
	const server = await startMcpHttp({ port, token, dataDir: location.dataDir });
	console.error(`[mcp] HTTP: ${server.url}`);
	const close = () => {
		void server.close();
	};
	process.once("SIGINT", close);
	process.once("SIGTERM", close);
}
