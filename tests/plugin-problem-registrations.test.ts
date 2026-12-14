import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test, type TestContext } from "node:test";
import { Type } from "typebox";
import type { PluginBackendContext } from "../src/core/plugins.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

// i18n-wave isolation: serverLocale() reads general.locale from the settings
// record under the LH_DATA_DIR seam, and config.ts resolves DATA_ROOT once at
// module load. Point storage at a fresh scratch dir BEFORE importing any app
// module that reaches plugin-host (→ ./i18n → store/settings → config), so EN
// pins resolve against an empty record (chat-flow.test.ts idiom).
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-plugin-problems-data-"));
process.env.LH_DATA_DIR = DATA;
process.env.LH_AUTH_FILE = path.join(DATA, "auth.json");
after(() => fs.rmSync(DATA, { recursive: true, force: true }));
const { createPluginHost } = await import("../src/server/plugin-host.ts");
const { pluginProblemTools } = await import("../src/agent/plugin-problem-tools.ts");
const { problemTool, concludeTool } = await import("../src/agent/tools/practice.ts");
const { activeProblemOf } = await import("../src/core/native-messages.ts");

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-problems-")), directory = path.join(root, "plugins"), dist = path.join(directory, "example", "dist");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "manifest.json"), JSON.stringify({ apiVersion: 1, id: "example", name: "Example", version: "1.0.0", minAppVersion: "0.4.0", backend: "backend.cjs" }));
  fs.writeFileSync(path.join(dist, "backend.cjs"), "exports.activate = ctx => { ctx.handle('context', () => ctx); };");
  const host = createPluginHost({ directory, appVersion: "0.4.1", createServices: () => ({ learning: {}, inference: {}, agents: { dispose: async () => {} }, workers: { dispose: async () => {} }, createBackgroundTool() { throw Error("Unexpected background tool"); } }) as never });
  t.after(async () => { await host.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  await host.setCommunityEnabled(true); await host.setEnabled("example", true);
  return { host, ctx: await host.call("example", "context") as PluginBackendContext };
}
const definition = () => ({ id: "code", label: "Coding problem", contractVersion: 1, tool: { toolName: "code_problem", description: "Pose code" }, problemSchema: Type.Object({ starter: Type.String() }), submissionSchema: Type.String() });
const input = { statement: "Implement f", mode: "composition", modelSolution: "return 1", payload: { starter: "function f() {}" } };

test("practice-only registrations preserve package atomicity and reject builtin collisions", async t => {
  const { host, ctx } = await fixture(t);
  const off = ctx.registerProblemType({ ...definition(), tool: { toolName: "problem", description: "Collision" } });
  ctx.registerInstructions({ agents: ["practice"], text: "Do not leak a rejected package" });
  assert.deepEqual(host.agentContributions({ chatId: "chat", agent: "practice", sessionKindId: "practice" as const }, ["problem", "conclude"]), { instructions: [], tools: [] });
  assert.match(host.list()[0]!.error!, /collision/); off(); ctx.registerProblemType(definition());
  const contributions = host.agentContributions({ chatId: "chat", agent: "practice", sessionKindId: "practice" as const }, ["problem", "conclude"]);
  assert.equal(contributions.problemTypes?.length, 1); assert.equal(host.list()[0]!.error, undefined);
  for (const agent of ["prober", "teacher"] as const) assert.equal(host.agentContributions({ chatId: "chat", agent, sessionKindId: "teach" }, []).problemTypes, undefined);
});

test("unregister aborts exact registration ownership without reviving captured callbacks", async t => {
  const { host, ctx } = await fixture(t), off = ctx.registerProblemType(definition());
  const captured = host.resolveProblemType("example", "code", 1);
  assert.equal(captured.status, "available"); if (captured.status !== "available") return;
  off(); assert.equal(captured.signal.aborted, true); assert.throws(() => captured.requireActive());
  ctx.registerProblemType(definition()); off();
  assert.equal(host.resolveProblemType("example", "code", 1).status, "available");
  assert.throws(() => captured.requireActive());
  assert.equal(host.resolveProblemType("example", "code", 2).status, "unavailable");
  await host.setEnabled("example", false);
  assert.equal(host.resolveProblemType("example", "code", 1).status, "unavailable");
});

test("native and plugin poses atomically share one gate and the existing conclude tool", async t => {
  const { host, ctx } = await fixture(t); ctx.registerProblemType(definition());
  const contributions = host.agentContributions({ chatId: "chat", agent: "practice", sessionKindId: "practice" as const }, []), gate = { problemActive: false };
  const plugin = pluginProblemTools(contributions.problemTypes!, "chat", gate)[0]!;
  const result = await plugin.execute("code-call", input);
  assert.equal(gate.problemActive, true); assert.equal((result as { terminate?: boolean }).terminate, true);
  const native = problemTool(gate);
  const refused = await native.execute("native-call", { statement: "Native", mode: "recall", modelSolution: "x" });
  assert.equal(refused.isError, true);
  const messages = [{ id: "pose", role: "assistant", content: [{ type: "toolCall", id: "code-call", name: "code_problem", arguments: input }] },
    { id: "ack", role: "toolResult", toolCallId: "code-call", toolName: "code_problem", ...result }] as unknown as LhMessage[];
  assert.equal(activeProblemOf(messages)?.pluginProblem?.typeId, "code");
  await concludeTool(gate).execute("end", { outcome: "solved", verdict: "Done", rung: null, missClass: null, retest: false });
  assert.equal(gate.problemActive, false);
  assert.equal((await native.execute("native-call", { statement: "Native", mode: "recall", modelSolution: "x" })).isError, undefined);
});

test("bad plugin authoring or graph targets never claim the shared problem gate", async t => {
  const { host, ctx } = await fixture(t); ctx.registerProblemType(definition());
  const gate = { problemActive: false }, contributions = host.agentContributions({ chatId: "chat", agent: "practice", sessionKindId: "practice" as const }, []);
  const tool = pluginProblemTools(contributions.problemTypes!, "chat", gate, () => [{ id: "n", name: "Node" }])[0]!;
  assert.equal((await tool.execute("bad", { ...input, payload: { starter: 2 } })).isError, true); assert.equal(gate.problemActive, false);
  assert.equal((await tool.execute("bad-target", { ...input, target: ["absent"] })).isError, true); assert.equal(gate.problemActive, false);
  const prepared = tool.prepareArguments!({ ...input, target: ["Node"] });
  assert.deepEqual((prepared as { target: string[] }).target, ["n"]);
});

test("practice offers plugin problem types across session kinds without donor registration extensions", async t => {
  const { host, ctx } = await fixture(t);
  assert.equal("registerToolFields" in ctx, false);
  const formerlyFiltered = { ...definition(), sessionKinds: ["example:drill"] };
  ctx.registerProblemType(formerlyFiltered);
  const offered = (sessionKindId: "practice" | `${string}:${string}`) => host.agentContributions({ chatId: "chat", agent: "practice", sessionKindId }, ["problem", "conclude"]).problemTypes?.map(type => type.definition.id) ?? [];
  assert.deepEqual(offered("practice"), ["code"]);
  assert.deepEqual(offered("example:other"), ["code"]);
  assert.equal(host.resolveProblemType("example", "code", 1).status, "available");
});
