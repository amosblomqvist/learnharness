import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";
import type { AgentBuildOptions } from "../src/agent/teacher-agent.ts";
import type { PluginAgentService } from "../src/core/plugin-agents.ts";
import type { PluginWorkerService } from "../src/core/plugin-workers.ts";
import type { PluginInference, PluginLearningData } from "../src/core/plugins.ts";
import type { StateView } from "../plugins/mcp-servers/src/backend.ts";
import { CREDENTIALS_FILE, CredentialStore } from "../plugins/mcp-servers/src/credentials.ts";
import { temporaryFile } from "../plugins/mcp-servers/src/storage.ts";
import { GENERIC_NOTE } from "../plugins/mcp-servers/src/tools.ts";

// Redirect storage before importing the host/agents. No provider or user data is used.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mcp-servers-"));
process.env.LH_DATA_DIR = path.join(root, "app-data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const { createPluginHost } = await import("../src/server/plugin-host.ts");
const { createProberAgent, createTeacherAgent, createPracticeAgent, createFreeAgent } = await import("../src/agent/teacher-agent.ts");
const { isSensitivePath, resolveSourcePath } = await import("../src/agent/tools/fs-shared.ts");

const source = path.resolve("plugins/mcp-servers");
const fixture = path.join(source, "tests/fixtures/fake-server.mjs");

test("MCP servers backend gives a stdio server's tools and instructions to the selected agents only", async t => {
  const directory = path.join(root, "plugins");
  const dist = path.join(directory, "mcp-servers", "dist");
  fs.mkdirSync(dist, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(source, "manifest.json"), "utf8"));
  // Import the actual backend source through the test's TS loader, not an old dist build.
  fs.writeFileSync(path.join(dist, "backend.cjs"), `exports.activate = async ctx => (await import(${JSON.stringify(pathToFileURL(path.join(source, "src/backend.ts")).href)})).activate(ctx);`);
  fs.writeFileSync(path.join(dist, "main.js"), "export function activate() {}");
  fs.copyFileSync(path.join(source, "src/styles.css"), path.join(dist, "styles.css"));
  fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(manifest));
  const host = createPluginHost({ directory, appVersion: manifest.minAppVersion, createServices: () => ({
    learning: {} as PluginLearningData, inference: {} as PluginInference,
    agents: { dispose: async () => {} } as PluginAgentService,
    workers: { dispose: async () => {} } as PluginWorkerService,
    createBackgroundTool() { throw new Error("Unexpected background tool"); },
  }) });
  t.after(() => host.dispose());
  await host.initialize();
  await host.setCommunityEnabled(true);
  await host.setEnabled("mcp-servers", true);
  assert.equal(host.list()[0]?.status, "active", JSON.stringify(host.list()));

  const faux = createFauxCore({});
  const build = (role: "prober" | "teacher" | "practice" | "free") => {
    const opts: AgentBuildOptions = { chatId: `synthetic-${role}`, engine: { model: faux.getModel(), streamFn: faux.streamSimple }, toolToggles: { research: false, pdf: false }, pluginContributions: host.agentContributions };
    return role === "prober" ? createProberAgent({ chatId: opts.chatId } as never, opts)
      : role === "teacher" ? createTeacherAgent(undefined, opts)
      : role === "free" ? createFreeAgent({ chatId: opts.chatId } as never, opts)
      : createPracticeAgent({ chatId: opts.chatId, chatStore: { getChat: () => null } } as never, opts);
  };
  const mcpTools = (role: "prober" | "teacher" | "practice" | "free") => build(role).state.tools.map(tool => tool.name).filter(name => name.startsWith("fx_")).sort();
  const call = (operation: string, input: unknown) => host.call("mcp-servers", operation, input);
  const waitForTools = async () => {
    const deadline = Date.now() + 15_000;
    while (!mcpTools("teacher").length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  };

  assert.deepEqual(mcpTools("teacher"), [], "no servers by default");
  const server = { key: "fx", label: "Fixture", transport: { type: "stdio", command: process.execPath, args: [fixture, "--stdio"] } };
  await assert.rejects(call("add-server", { server }), /trust/, "adding requires the trust acknowledgement");
  await call("add-server", { server, acknowledged: true });
  await waitForTools();

  // Read-only by default: only tools with readOnlyHint.
  assert.deepEqual(mcpTools("teacher"), ["fx_big", "fx_echo", "fx_env", "fx_fail"]);
  assert.deepEqual(mcpTools("practice"), ["fx_big", "fx_echo", "fx_env", "fx_fail"]);
  assert.deepEqual(mcpTools("prober"), [], "the prober is off by default");
  assert.deepEqual(mcpTools("free"), [], "the free agent is off by default");
  const teacher = build("teacher");
  assert.ok(teacher.state.systemPrompt.includes(GENERIC_NOTE));
  assert.ok(teacher.state.systemPrompt.includes("Fixture instructions: be kind."));
  assert.equal(build("prober").state.systemPrompt.includes(GENERIC_NOTE), false);
  assert.equal(build("free").state.systemPrompt.includes(GENERIC_NOTE), false);
  await call("update-server", { key: "fx", patch: { agents: ["teacher", "practice", "free"] } });
  assert.deepEqual(mcpTools("free"), ["fx_big", "fx_echo", "fx_env", "fx_fail"], "switching the free toggle on offers the server to free sessions");
  assert.ok(build("free").state.systemPrompt.includes(GENERIC_NOTE));
  await call("update-server", { key: "fx", patch: { agents: ["teacher", "practice"] } });
  assert.equal(teacher.state.tools.some(tool => tool.name === "mcp_servers_sign_in"), false, "no sign-in tool without HTTP servers");
  const echo = teacher.state.tools.find(tool => tool.name === "fx_echo")!;
  const result = await echo.execute("call-1", { text: "from the teacher" } as never, new AbortController().signal);
  assert.deepEqual(result.content, [{ type: "text", text: "echo: from the teacher" }]);

  // The plugin does not pre-validate schemas: a switched-on tool the host rejects drops
  // the plugin's tools for the turn with a warning, until the learner switches it off.
  await call("update-server", { key: "fx", patch: { toolMode: "all", agents: ["teacher"] } });
  assert.deepEqual(mcpTools("teacher"), []);
  assert.match(host.list()[0]?.error ?? "", /fx_bad_schema/);
  await call("update-server", { key: "fx", patch: { toolOverrides: { bad_schema: false } } });
  assert.deepEqual(mcpTools("teacher"), ["fx_add_tool", "fx_big", "fx_echo", "fx_env", "fx_fail", "fx_write_note"]);
  assert.deepEqual(mcpTools("practice"), []);

  await host.setEnabled("mcp-servers", false);
  assert.deepEqual(mcpTools("teacher"), [], "disabling the plugin removes its tools");
  await host.setEnabled("mcp-servers", true);
  await waitForTools();

  // A tool a running turn still holds must not reopen a removed server.
  const held = build("teacher").state.tools.find(tool => tool.name === "fx_echo")!;
  await call("remove-server", { key: "fx" });
  assert.deepEqual(mcpTools("teacher"), [], "removal applies before the operation returns");
  await assert.rejects(held.execute("call-2", { text: "after removal" } as never, new AbortController().signal), /removed/);

  // A failed credential write leaves no half-added servers; settings still open and the import can be retried.
  const { dataDirectory } = await call("state", null) as StateView;
  const credentials = path.join(dataDirectory, CREDENTIALS_FILE);
  fs.rmSync(credentials, { force: true });
  fs.mkdirSync(credentials);
  const json = JSON.stringify({ mcpServers: {
    one: { type: "http", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer synthetic-1" } },
    two: { type: "http", url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer synthetic-2" } },
  } });
  await assert.rejects(call("import", { json, acknowledged: true }));
  assert.deepEqual((await call("state", null) as StateView).servers, []);
  fs.rmSync(credentials, { recursive: true });
  await call("import", { json, acknowledged: true });
  assert.deepEqual((await call("state", null) as StateView).servers.map(item => item.config.key), ["one", "two"]);
  assert.equal(faux.state.callCount, 0, "no model is called");
});

test("agent file tools refuse the MCP servers credentials and their temp files", () => {
  const data = path.join(process.env.LH_DATA_DIR!, "core-plugin-data", "mcp-servers");
  new CredentialStore(data).update("synthetic", current => ({ ...current, headers: { Authorization: "Bearer synthetic" } }));
  const file = path.join(data, CREDENTIALS_FILE);
  assert.ok(fs.existsSync(file));
  assert.equal(isSensitivePath(temporaryFile(file)), true, "atomic-write temp");
  assert.throws(() => resolveSourcePath(file), /Access denied/);
});
