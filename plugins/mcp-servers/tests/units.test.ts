import assert from "node:assert/strict";
import { test } from "node:test";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { parseConfig, parseMcpServersJson, parseServerInput, type ServerConfig } from "../src/config.ts";
import { NATIVE_TOOL_NAME, toolName } from "../src/naming.ts";
import { MAX_IMAGE_BYTES, MAX_TEXT_BYTES, McpToolError, toNativeResult } from "../src/results.ts";
import { GENERIC_NOTE, instructionsFor, planTools } from "../src/tools.ts";
import type { Connection } from "../src/connection.ts";

test("server input keeps secrets out of the stored config and applies the agreed defaults", () => {
  const { server, secrets } = parseServerInput({ key: "notes", transport: { type: "stdio", command: " node ", args: ["s.js"], env: { TOKEN: "abc" } } });
  assert.deepEqual(server.transport, { type: "stdio", command: "node", args: ["s.js"], envKeys: ["TOKEN"] });
  assert.deepEqual(secrets.env, { TOKEN: "abc" });
  assert.equal(JSON.stringify(server).includes("abc"), false);
  assert.deepEqual(server.agents, ["teacher", "practice"], "the prober and free agent are off by default");
  assert.equal(server.toolMode, "read-only");
  assert.equal(server.prefix, "notes");
  assert.equal(server.timeoutMs, 120_000);
  const http = parseServerInput({ key: "web-tools", transport: { type: "http", url: "https://example.com/mcp", headers: { "X-Key": "k" } } });
  assert.deepEqual(http.server.transport, { type: "http", url: "https://example.com/mcp", headerKeys: ["X-Key"] });
  assert.equal(http.server.prefix, "web_tools");
  const free = parseServerInput({ key: "free-tools", transport: { type: "stdio", command: "x" }, agents: ["free"] });
  assert.deepEqual(free.server.agents, ["free"]);
  assert.throws(() => parseServerInput({ key: "bad-agent", transport: { type: "stdio", command: "x" }, agents: ["unknown"] }), /prober, teacher, practice or free/);
  assert.throws(() => parseServerInput({ key: "Bad Key", transport: { type: "stdio", command: "x" } }), /key/);
  assert.throws(() => parseServerInput({ key: "a", transport: { type: "http", url: "ftp://x" } }), /http/);
  assert.throws(() => parseServerInput({ key: "a", transport: { type: "http", url: "https://u:p@x" } }), /credentials/);
});

test("servers.json rejects duplicate keys and prefixes instead of dropping a server", () => {
  const one = parseServerInput({ key: "a-b", transport: { type: "stdio", command: "x" } }).server;
  const two = parseServerInput({ key: "a_b", transport: { type: "stdio", command: "y" } }).server;
  assert.throws(() => parseConfig({ version: 1, servers: [one, two] }), /prefix/);
  assert.throws(() => parseConfig({ version: 1, servers: [one, one] }), /key/);
  assert.deepEqual(parseConfig({ version: 1, servers: [one] }).servers, [one]);
});

test("mcpServers import reads Claude Desktop/Code JSON and reports what it skips", () => {
  const json = JSON.stringify({ mcpServers: {
    "Tentti Arkisto": { command: "ssh", args: ["home", "run"], env: { DSN: "secret" } },
    remote: { type: "http", url: "https://example.com/mcp", headers: { Authorization: "Bearer t" } },
    legacy: { type: "sse", url: "https://example.com/sse" },
    broken: { args: [] },
  } });
  const result = parseMcpServersJson(json, { toolMode: "all", existingKeys: ["remote"] });
  assert.deepEqual(result.servers.map(server => [server.key, server.label, server.transport.type, server.toolMode]),
    [["tentti-arkisto", "Tentti Arkisto", "stdio", "all"], ["remote-2", "remote", "http", "all"]]);
  assert.deepEqual(result.skipped.map(item => item.name), ["legacy", "broken"]);
  assert.throws(() => parseMcpServersJson("{", { toolMode: "read-only", existingKeys: [] }), /JSON/);
});

test("tool names follow the host rule, stay stable when long, and never collide", () => {
  assert.equal(toolName("tentti", "search_questions"), "tentti_search_questions");
  assert.equal(toolName("x", "a.b/c"), "x_a_b_c");
  const long = toolName("prefix", "y".repeat(100));
  assert.equal(long.length, 64);
  assert.equal(long, toolName("prefix", "y".repeat(100)));
  assert.ok(NATIVE_TOOL_NAME.test(long));
  const connection = fakeConnection({ key: "s", toolMode: "all" }, [tool("a.b"), tool("a_b")]);
  const { offered, entries } = planTools([connection]);
  assert.equal(new Set(offered.map(item => item.name)).size, 2, JSON.stringify(entries));
});

test("read-only mode offers only readOnlyHint tools; overrides switch single tools", () => {
  const tools = [tool("look", undefined, true), tool("change"), tool("constructor"), tool("toString")];
  const names = (config: Partial<ServerConfig>) => planTools([fakeConnection({ key: "s", ...config }, tools)]).offered.map(item => item.name);
  assert.deepEqual(names({}), ["s_look"], "inherited object properties are not overrides");
  assert.deepEqual(names({ toolOverrides: { constructor: true } }), ["s_constructor", "s_look"]);
  assert.deepEqual(names({ toolMode: "all" }), ["s_change", "s_constructor", "s_look", "s_toString"]);
  assert.deepEqual(names({ toolOverrides: { change: true, look: false } }), ["s_change"]);
});

test("instructions name each server and include its own text only when enabled", () => {
  const a = fakeConnection({ key: "a", label: "Alpha" }, [tool("x", undefined, true)], "Use alpha wisely.");
  const b = fakeConnection({ key: "b", label: "Beta", instructions: false }, [tool("y", undefined, true)], "Hidden text.");
  const plan = planTools([a, b]);
  const text = instructionsFor([a, b], plan.offered, "teacher");
  assert.ok(text.startsWith(GENERIC_NOTE));
  assert.match(text, /## Alpha \(tools prefixed `a_`\)\nUse alpha wisely\./);
  assert.match(text, /## Beta/);
  assert.equal(text.includes("Hidden text."), false);
  assert.equal(instructionsFor([a, b], plan.offered, "prober"), "", "no servers serve the prober by default");
  assert.equal(instructionsFor([a, b], plan.offered, "free"), "", "no servers serve the free agent by default");
  const c = fakeConnection({ key: "c", label: "Gamma", agents: ["free"] }, [tool("z", undefined, true)], "Use gamma freely.");
  const freePlan = planTools([a, b, c]);
  assert.match(instructionsFor([a, b, c], freePlan.offered, "free"), /## Gamma \(tools prefixed `c_`\)\nUse gamma freely\./);
});

test("results are mapped and capped, and isError becomes a failed call", () => {
  const big = toNativeResult({ content: [{ type: "text", text: "é".repeat(MAX_TEXT_BYTES) }] }, { server: "s", tool: "t" });
  assert.ok(Buffer.byteLength((big.content[0] as { text: string }).text) < MAX_TEXT_BYTES + 200);
  assert.match((big.content[0] as { text: string }).text, /Truncated/);
  assert.equal(big.details.truncated, true);
  const huge = "A".repeat(Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8);
  const images = toNativeResult({ content: [{ type: "image", data: "AAAA", mimeType: "image/png" }, { type: "image", data: huge, mimeType: "image/png" }, { type: "audio", data: "", mimeType: "audio/wav" }] }, { server: "s", tool: "t" });
  assert.equal(images.content.filter(part => part.type === "image").length, 1);
  assert.match((images.content[0] as { text: string }).text, /Not shown: audio, image over the 5 MB limit/);
  assert.deepEqual(toNativeResult({ content: [], structuredContent: { a: 1 } }, { server: "s", tool: "t" }).content, [{ type: "text", text: "{\n  \"a\": 1\n}" }]);
  assert.throws(() => toNativeResult({ content: [{ type: "text", text: "nope" }], isError: true }, { server: "s", tool: "t" }), McpToolError);
});

function tool(name: string, inputSchema: unknown = { type: "object", properties: {} }, readOnly = false): Tool {
  return { name, inputSchema: inputSchema as Tool["inputSchema"], ...(readOnly ? { annotations: { readOnlyHint: true } } : {}) };
}
function fakeConnection(config: Partial<ServerConfig> & { key: string }, tools: Tool[], instructions?: string): Connection {
  const server = parseServerInput({ key: config.key, transport: { type: "stdio", command: "x" } }).server;
  return { config: { ...server, ...config }, tools, instructions } as unknown as Connection;
}
