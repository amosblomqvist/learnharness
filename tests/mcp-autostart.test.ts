import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { renderToStaticMarkup } from "react-dom/server";

const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-mcp-autostart-")));
fs.mkdirSync(path.join(dataDir, "chats"));
fs.mkdirSync(path.join(dataDir, "graph"));
const authFile = path.join(dataDir, "auth.json");
fs.writeFileSync(authFile, "{}\n", { mode: 0o600 });
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = authFile;

after(async () => {
	await stopMcpRuntime();
	fs.rmSync(dataDir, { recursive: true, force: true });
});

const { startMcpHttp } = await import("../src/mcp/http.ts");
const { createMcpServer } = await import("../src/mcp/server.ts");
const { mcpHttpConfigSnippets } = await import("../src/core/mcp-config.ts");
const { IntegrationsSection } = await import("../components/settings/integrations-section.tsx");
const {
	MCP_CREDENTIALS_FILENAME,
	getMcpStatus,
	initializeMcpRuntime,
	regenerateMcpToken,
	revealMcpToken,
	stopMcpRuntime,
} = await import("../src/server/mcp-runtime.ts");
const { integrationsGet, integrationsPost, integrationsPut } = await import("../src/server/mcp-config.ts");

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, "127.0.0.1", () => {
			const port = (srv.address() as { port: number }).port;
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

async function connectAndListSessions(url: string, token: string) {
	const client = new Client({ name: "autostart-test", version: "1" });
	try {
		await client.connect(
			new StreamableHTTPClientTransport(new URL(url), {
				requestInit: { headers: { Authorization: `Bearer ${token}` } },
			}),
		);
		const tools = (await client.listTools()).tools;
		const res = await client.callTool({ name: "list_sessions", arguments: {} });
		assert.ok(!res.isError, JSON.stringify(res));
		const block = (res.content as Array<{ type: string; text: string }>)[0]!;
		const page = JSON.parse(block.text) as { text: string };
		const body = JSON.parse(page.text) as { sessions: Array<{ id: string }> };
		return { tools, sessions: body.sessions };
	} finally {
		await client.close();
	}
}

test("startMcpHttp preserves auth, origin, method, path, and close behavior", async () => {
	const token = "a".repeat(64);
	const server = await startMcpHttp({ port: 0, token, dataDir });
	try {
		assert.equal((await fetch(server.url, { method: "POST" })).status, 401);
		assert.equal((await fetch(server.url, { method: "POST", headers: { Authorization: `Bearer ${"b".repeat(64)}` } })).status, 401);
		assert.equal(
			(await fetch(server.url, { method: "POST", headers: { Authorization: `Bearer ${token}`, Origin: "https://evil.example" } })).status,
			403,
		);
		assert.equal((await fetch(`http://127.0.0.1:${server.port}/other`, { method: "POST", headers: { Authorization: `Bearer ${token}` } })).status, 404);
		assert.equal((await fetch(server.url, { method: "GET", headers: { Authorization: `Bearer ${token}` } })).status, 405);
		const { tools, sessions } = await connectAndListSessions(server.url, token);
		assert.equal(tools.length, 8);
		assert.deepEqual(sessions, []);
	} finally {
		await server.close();
	}
	await assert.rejects(fetch(server.url, { method: "POST" }));
});

test("runtime lifecycle: enable, auth, disable, port move, token regenerate, and port-in-use recovery", async (t) => {
	fs.writeFileSync(
		path.join(dataDir, "chats", "chat_alpha.json"),
		JSON.stringify({ id: "chat_alpha", title: "Alpha", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", messages: [] }),
	);
	const occupied = net.createServer();
	t.after(async () => {
		await stopMcpRuntime();
		await new Promise<void>((resolve) => (occupied.listening ? occupied.close(() => resolve()) : resolve()));
	});

	const initStatus = await initializeMcpRuntime();
	assert.equal(initStatus.enabled, false);
	assert.equal(initStatus.running, false);
	assert.equal(initStatus.hasToken, false);
	assert.equal(initStatus.url, null);

	const port1 = await freePort();
	const putRes = await integrationsPut(
		new Request("http://localhost:3000/api/settings/integrations", {
			method: "PUT",
			headers: { "content-type": "application/json", host: "localhost:3000" },
			body: JSON.stringify({ enabled: true, port: port1 }),
		}),
	);
	assert.equal(putRes.status, 200);
	const enabledBody = (await putRes.json()) as Record<string, unknown>;
	assert.equal(enabledBody.enabled, true);
	assert.equal(enabledBody.port, port1);
	assert.equal(enabledBody.running, true);
	assert.equal(enabledBody.url, `http://127.0.0.1:${port1}/mcp`);
	assert.equal(enabledBody.hasToken, true);
	assert.equal("token" in enabledBody, false);

	const credPath = path.join(dataDir, MCP_CREDENTIALS_FILENAME);
	assert.equal(fs.existsSync(credPath), true);
	assert.equal(fs.statSync(credPath).mode & 0o777, 0o600);
	const token1 = revealMcpToken()!;
	assert.match(token1, /^[0-9a-f]{64}$/);
	const savedSettings = fs.readFileSync(path.join(dataDir, "settings.json"), "utf8");
	assert.doesNotMatch(savedSettings, new RegExp(token1));

	// GET never exposes the actual token
	const getRes = integrationsGet(new Request("http://localhost:3000/api/settings/integrations", { headers: { host: "localhost:3000" } }));
	assert.equal(getRes.status, 200);
	assert.doesNotMatch(await getRes.text(), new RegExp(token1));

	const url1 = `http://127.0.0.1:${port1}/mcp`;
	assert.equal((await fetch(url1, { method: "POST" })).status, 401);
	assert.equal((await fetch(url1, { method: "POST", headers: { Authorization: "Bearer wrong-token" } })).status, 401);
	const firstRead = await connectAndListSessions(url1, token1);
	assert.equal(firstRead.tools.length, 8);
	assert.equal(firstRead.sessions[0]?.id, "chat_alpha");

	// Port change moves listener and closes old port
	const port2 = await freePort();
	const moveRes = await integrationsPut(
		new Request("http://localhost:3000/api/settings/integrations", {
			method: "PUT",
			headers: { "content-type": "application/json", host: "localhost:3000" },
			body: JSON.stringify({ enabled: true, port: port2 }),
		}),
	);
	assert.equal(moveRes.status, 200);
	const url2 = `http://127.0.0.1:${port2}/mcp`;
	await assert.rejects(fetch(url1, { method: "POST", headers: { Authorization: `Bearer ${token1}` } }));
	assert.equal((await connectAndListSessions(url2, token1)).sessions[0]?.id, "chat_alpha");

	// Regenerate rotates token; old token gets 401, new token succeeds
	const regenStatus = await regenerateMcpToken();
	assert.equal(regenStatus.running, true);
	const token2 = revealMcpToken()!;
	assert.match(token2, /^[0-9a-f]{64}$/);
	assert.notEqual(token2, token1);
	await new Promise((r) => setTimeout(r, 20));
	assert.equal((await fetch(url2, { method: "POST", headers: { Authorization: `Bearer ${token1}` } })).status, 401);
	assert.equal((await connectAndListSessions(url2, token2)).sessions[0]?.id, "chat_alpha");

	// Disable closes port and retains mcp-credentials.json
	const disableRes = await integrationsPut(
		new Request("http://localhost:3000/api/settings/integrations", {
			method: "PUT",
			headers: { "content-type": "application/json", host: "localhost:3000" },
			body: JSON.stringify({ enabled: false, port: port2 }),
		}),
	);
	assert.equal(disableRes.status, 200);
	const disabledBody = (await disableRes.json()) as Record<string, unknown>;
	assert.equal(disabledBody.running, false);
	assert.equal(disabledBody.hasToken, true);
	assert.equal(fs.existsSync(credPath), true);
	await assert.rejects(fetch(url2, { method: "POST", headers: { Authorization: `Bearer ${token2}` } }));

	// Port-in-use error does not throw, surfaces error in status, and recovers on valid port
	const busyPort = await freePort();
	await new Promise<void>((resolve) => occupied.listen(busyPort, "127.0.0.1", resolve));
	const busyRes = await integrationsPut(
		new Request("http://localhost:3000/api/settings/integrations", {
			method: "PUT",
			headers: { "content-type": "application/json", host: "localhost:3000" },
			body: JSON.stringify({ enabled: true, port: busyPort }),
		}),
	);
	assert.equal(busyRes.status, 200);
	const busyBody = (await busyRes.json()) as Record<string, unknown>;
	assert.equal(busyBody.running, false);
	assert.match(String(busyBody.error ?? ""), /already in use/i);

	const freeAgain = await freePort();
	const recoveredRes = await integrationsPut(
		new Request("http://localhost:3000/api/settings/integrations", {
			method: "PUT",
			headers: { "content-type": "application/json", host: "localhost:3000" },
			body: JSON.stringify({ enabled: true, port: freeAgain }),
		}),
	);
	const recoveredBody = (await recoveredRes.json()) as Record<string, unknown>;
	assert.equal(recoveredBody.running, true);
	assert.equal(recoveredBody.error, null);
	assert.equal(getMcpStatus().running, true);

	// Reveal token route returns the active token
	const reveal = await integrationsPost(
		new Request("http://localhost:3000/api/settings/integrations", {
			method: "POST",
			headers: { "content-type": "application/json", host: "localhost:3000" },
			body: JSON.stringify({ action: "reveal-token" }),
		}),
	);
	assert.equal(reveal.status, 200);
	const { token } = (await reveal.json()) as { token: string };
	assert.match(token, /^[0-9a-f]{64}$/);
});

test("mcp-credentials.json is unreadable through MCP tools", async () => {
	const secretToken = "deadbeef".repeat(8);
	fs.writeFileSync(path.join(dataDir, MCP_CREDENTIALS_FILENAME), JSON.stringify({ token: secretToken }) + "\n", { mode: 0o600 });
	fs.writeFileSync(
		path.join(dataDir, "chats", "mcp-credentials.json"),
		JSON.stringify({ id: "mcp-credentials", title: secretToken, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", messages: [] }),
	);
	fs.writeFileSync(
		path.join(dataDir, "graph", "sources.json"),
		JSON.stringify({ src_mcp_cred: { id: "src_mcp_cred", filePath: path.join(dataDir, MCP_CREDENTIALS_FILENAME), importedAt: "2026-12-01T00:00:00Z" } }),
	);
	const mcp = createMcpServer(dataDir);
	const port = await freePort();
	const httpServer = await startMcpHttp({ port, token: "f".repeat(64), dataDir });
	const client = new Client({ name: "cred-guard-test", version: "1" });
	try {
		await client.connect(
			new StreamableHTTPClientTransport(new URL(httpServer.url), {
				requestInit: { headers: { Authorization: `Bearer ${"f".repeat(64)}` } },
			}),
		);
		const listed = await client.callTool({ name: "list_sources", arguments: {} });
		assert.doesNotMatch(JSON.stringify(listed), /mcp-credentials/);
		const read = await client.callTool({ name: "read_source", arguments: { id: "src_mcp_cred" } });
		assert.equal(read.isError, true);
		const sessionRead = await client.callTool({ name: "get_session", arguments: { id: "mcp-credentials" } });
		assert.equal(sessionRead.isError, true);
		const sessionList = await client.callTool({ name: "list_sessions", arguments: {} });
		assert.doesNotMatch(JSON.stringify(sessionList), new RegExp(secretToken));
	} finally {
		await client.close();
		await httpServer.close();
		await mcp.close();
	}
});

test("HTTP client snippets and IntegrationsSection SSR markup", () => {
	const snippets = mcpHttpConfigSnippets("http://127.0.0.1:3333/mcp", "tok_123");
	assert.equal(snippets.length, 3);
	assert.equal(snippets[0]!.text, 'claude mcp add --transport http learnharness http://127.0.0.1:3333/mcp --header "Authorization: Bearer tok_123"');
	assert.match(snippets[1]!.text, /\[mcp_servers\.learnharness\]/);
	assert.match(snippets[1]!.text, /\[mcp_servers\.learnharness\.http_headers\]/);
	const gemini = JSON.parse(snippets[2]!.text);
	assert.equal(gemini.mcpServers.learnharness.httpUrl, "http://127.0.0.1:3333/mcp");
	assert.equal(gemini.mcpServers.learnharness.headers.Authorization, "Bearer tok_123");

	const html = renderToStaticMarkup(React.createElement(IntegrationsSection));
	assert.match(html, /data-testid="section-integrations"/);
	assert.match(html, /Loading integrations/);
});
