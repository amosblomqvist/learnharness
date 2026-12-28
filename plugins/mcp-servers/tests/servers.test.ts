import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { parseServerInput, type ServerInput } from "../src/config.ts";
import { AuthRequiredError, Connection } from "../src/connection.ts";
import { CredentialStore } from "../src/credentials.ts";
import { McpToolError } from "../src/results.ts";
import { createTools, planTools } from "../src/tools.ts";
import { createFakeServer } from "./fixtures/fake-server.mjs";

const fixture = fileURLToPath(new URL("./fixtures/fake-server.mjs", import.meta.url));
const roots: string[] = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

function setup(input: ServerInput, secrets: { env?: Record<string, string>; headers?: Record<string, string> } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mcp-test-"));
  roots.push(root);
  const store = new CredentialStore(root);
  const { server } = parseServerInput(input);
  store.update(server.key, current => ({ ...current, env: secrets.env ?? {}, headers: secrets.headers ?? {} }));
  let changes = 0;
  const connection = new Connection(server, { store, clientVersion: "0.0.0-test", onChange: () => { changes++; } });
  return { root, store, connection, changes: () => changes };
}
async function until(check: () => boolean, what: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const text = (result: { content: { type: string; text?: string }[] }) => result.content.map(part => part.text ?? "").join("");

test("stdio: connects, lists and calls tools, passes only configured env, follows list changes", async t => {
  process.env.LH_FIXTURE_PARENT_ONLY = "must-not-leak";
  t.after(() => { delete process.env.LH_FIXTURE_PARENT_ONLY; });
  const { connection } = setup({ key: "fx", transport: { type: "stdio", command: process.execPath, args: [fixture, "--stdio"] }, toolMode: "all" }, { env: { FIXTURE_SECRET: "s3cret" } });
  t.after(() => connection.close());
  await connection.connect();
  assert.equal(connection.status, "ready", connection.error);
  assert.equal(connection.instructions, "Fixture instructions: be kind.");
  const { offered } = planTools([connection]);
  const tools = new Map(createTools(offered, "teacher").map(tool => [tool.name, tool]));
  assert.equal(createTools(offered, "prober").length, 0, "the prober gets no tools by default");
  assert.equal(createTools(offered, "free").length, 0, "the free agent gets no tools by default");
  const run = (name: string, input: unknown = {}) => tools.get(name)!.execute("call-1", input as never, new AbortController().signal);
  assert.equal(text(await run("fx_echo", { text: "hi" })), "echo: hi");
  assert.deepEqual(JSON.parse(text(await run("fx_env"))), { secret: "s3cret", leaked: null });
  assert.match(text(await run("fx_big")), /Truncated/);
  await assert.rejects(run("fx_fail"), McpToolError);
  await run("fx_add_tool");
  await until(() => connection.tools.some(tool => tool.name === "late"), "tools/list_changed");
});

test("stdio: cached tools survive a server that cannot start; calls fail clearly", async t => {
  const { connection: first } = setup({ key: "fx", transport: { type: "stdio", command: process.execPath, args: [fixture, "--stdio"] } });
  await first.connect();
  const cached = { tools: first.tools, instructions: first.instructions };
  await first.close();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mcp-test-"));
  roots.push(root);
  const { server } = parseServerInput({ key: "fx", transport: { type: "stdio", command: path.join(root, "missing-command") } });
  const broken = new Connection(server, { store: new CredentialStore(root), clientVersion: "0", onChange() {} }, cached);
  t.after(() => broken.close());
  assert.ok(planTools([broken]).offered.some(item => item.name === "fx_echo"), "agents keep cached tools before connecting");
  await broken.connect();
  assert.equal(broken.status, "error");
  await assert.rejects(broken.callTool("echo", { text: "x" }, new AbortController().signal), /unavailable/);
});

/** A fake streamable-HTTP MCP server protected by a fake OAuth authorisation server. */
async function oauthServer() {
  const state = { access: "", refresh: "R1", issued: 0, refreshMode: "ok" as "ok" | "fail" | "invalid", registrations: 0 };
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url!, base);
    const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const form = async () => new URLSearchParams(await new Promise<string>(resolve => { let body = ""; request.on("data", c => body += c); request.on("end", () => resolve(body)); }));
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (url.pathname === "/.well-known/oauth-authorization-server") return json(200, {
      issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
    });
    if (url.pathname === "/register") {
      state.registrations++;
      const body = JSON.parse(await new Promise<string>(resolve => { let b = ""; request.on("data", c => b += c); request.on("end", () => resolve(b)); }));
      return json(201, { ...body, client_id: `client-${state.registrations}` });
    }
    if (url.pathname === "/authorize") {
      const target = new URL(url.searchParams.get("redirect_uri")!);
      target.searchParams.set("code", "CODE");
      target.searchParams.set("state", url.searchParams.get("state")!);
      return response.writeHead(302, { location: target.href }).end();
    }
    if (url.pathname === "/token") {
      const params = await form();
      if (params.get("grant_type") === "refresh_token") {
        if (state.refreshMode === "fail") return json(500, { error: "server_error" });
        if (state.refreshMode === "invalid" || params.get("refresh_token") !== state.refresh) return json(400, { error: "invalid_grant" });
      } else if (params.get("code") !== "CODE") return json(400, { error: "invalid_grant" });
      state.access = `A${++state.issued}`;
      return json(200, { access_token: state.access, refresh_token: state.refresh, token_type: "Bearer", expires_in: 3600 });
    }
    if (url.pathname === "/mcp") {
      if (!state.access || request.headers.authorization !== `Bearer ${state.access}`) {
        return response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end();
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const mcp = createFakeServer();
      await mcp.connect(transport);
      response.on("close", () => { void transport.close(); void mcp.close(); });
      return transport.handleRequest(request, response);
    }
    response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { base, state, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

/** Stand in for the learner's browser: follow the authorisation redirect to the loopback callback. */
async function browser(url: string) {
  const redirect = await fetch(url, { redirect: "manual" });
  const callback = redirect.headers.get("location")!;
  const page = await fetch(callback);
  assert.equal(page.status, 200, await page.text());
}

test("http + OAuth: sign-in through the SDK flow, refresh on 401, keep tokens on a transient failure, re-sign-in on invalid_grant", async t => {
  const fake = await oauthServer();
  t.after(fake.close);
  const { connection, store } = setup({ key: "remote", transport: { type: "http", url: `${fake.base}/mcp` } });
  t.after(() => connection.close());

  await connection.connect();
  assert.equal(connection.status, "auth-required", "connecting without tokens asks for sign-in, without opening anything");
  await assert.rejects(connection.callTool("echo", { text: "x" }, new AbortController().signal), AuthRequiredError);

  const url = await connection.signIn();
  assert.ok(url?.startsWith(`${fake.base}/authorize`), url ?? "");
  assert.equal(await connection.signIn(), url, "a second click reuses the pending sign-in");
  await browser(url!);
  await until(() => connection.status === "ready", "ready after sign-in");
  assert.equal(store.get("remote").oauth?.tokens?.access_token, "A1");
  assert.equal(text(await connection.callTool("echo", { text: "ok" }, new AbortController().signal) as never), "echo: ok");

  // The access token is revoked server-side: the SDK refreshes on 401 and retries.
  fake.state.access = "revoked";
  assert.equal(text(await connection.callTool("echo", { text: "again" }, new AbortController().signal) as never), "echo: again");
  assert.equal(store.get("remote").oauth?.tokens?.access_token, "A2");

  // A transient refresh failure keeps the tokens, so a later call can still refresh silently.
  fake.state.access = "revoked";
  fake.state.refreshMode = "fail";
  await assert.rejects(connection.callTool("echo", { text: "x" }, new AbortController().signal), AuthRequiredError);
  assert.equal(store.get("remote").oauth?.tokens?.refresh_token, "R1");
  fake.state.refreshMode = "ok";
  assert.equal(text(await connection.callTool("echo", { text: "back" }, new AbortController().signal) as never), "echo: back");
  assert.equal(connection.status, "ready");

  // invalid_grant: the SDK drops the tokens and the learner is asked to sign in again.
  fake.state.access = "revoked";
  fake.state.refreshMode = "invalid";
  await assert.rejects(connection.callTool("echo", { text: "x" }, new AbortController().signal), AuthRequiredError);
  assert.equal(store.get("remote").oauth?.tokens, undefined);
  assert.equal(connection.status, "auth-required");
  assert.equal(fake.state.registrations, 1, "the registered client is kept");
});
