import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { getSupportedThinkingLevels, type Tool } from "@earendil-works/pi-ai";
import { cliContextWindowOf, type LhMessage } from "../src/core/native-messages.ts";
import { sideContextWindow } from "../src/server/side-context-budget.ts";
import { Type } from "typebox";
import { parseLocalCliOptions, parseLocalCliSettings } from "../src/core/local-cli.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { codexModel } from "../src/agent/codex/provider.ts";
import { codexThreadOptions, createCodexStream } from "../src/agent/codex/stream.ts";
import { prepareAntigravityArgs } from "../src/agent/antigravity/local-options.ts";
import { toClaudeArgs } from "../src/agent/claude-code/stream.ts";

test("CLI configuration rejects commands, invalid paths and malformed native access", () => {
	assert.equal(parseLocalCliOptions({ executable: "claude -p" }).ok, false);
	assert.equal(parseLocalCliOptions({ executable: "/bin/claude\n--flag" }).ok, false);
	assert.equal(parseLocalCliOptions({ additionalDirectories: ["relative"] }).ok, false);
	assert.equal(parseLocalCliOptions({ nativeTools: "true" }).ok, false);
	assert.equal(parseLocalCliOptions({ args: ["--dangerous"] }).ok, false);
	assert.equal(parseLocalCliSettings({ unknown: {} }).ok, false);
	assert.deepEqual(parseLocalCliOptions({ executable: "/Applications/My CLI/claude", nativeTools: false }), { ok: true, settings: { executable: "/Applications/My CLI/claude", nativeTools: false } });
	assert.deepEqual(sanitizeUserSettings({ version: 1, localCli: { "codex-cli": { nativeTools: "true" } } })?.localCli, {});
});

test("Codex exposes only advertised effort levels and modalities", () => {
	const model = codexModel({ model: "fixture", displayName: "Fixture", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }], inputModalities: ["text"] });
	assert.deepEqual(getSupportedThinkingLevels(model), ["low", "high"]);
	assert.deepEqual(model.input, ["text"]);
});

test("native CLI settings require explicit opt-in", async () => {
	const options = { cwd: "/workspace", sandbox: "danger-full-access" as const, additionalDirectories: ["/allowed"] };
	assert.equal(codexThreadOptions(options, "/scratch").sandbox, "read-only");
	assert.equal(codexThreadOptions(options, "/scratch").cwd, "/scratch");
	assert.equal(codexThreadOptions({ ...options, nativeTools: true }, "/scratch").sandbox, "danger-full-access");
	const input = { model: "opus", effort: "high" as const, systemPromptFile: "/prompt", mcpConfigFile: "/mcp", allowedTools: ["mcp__learnharness__lookup"] };
	const defaults = toClaudeArgs({ ...input, cli: { permissionMode: "bypassPermissions" } });
	assert.equal(defaults[defaults.indexOf("--tools") + 1], "");
	assert.equal(defaults.includes("--permission-mode"), false);
	const native = toClaudeArgs({ ...input, cli: { nativeTools: true, permissionMode: "plan", additionalDirectories: ["/allowed"] } });
	assert.equal(native[native.indexOf("--tools") + 1], "default");
	assert.equal(native[native.indexOf("--permission-mode") + 1], "plan");
	const scratch = mkdtempSync(join(tmpdir(), "lh-agy-options-"));
	try {
		const args = await prepareAntigravityArgs(scratch, {});
		assert.ok(args.includes("--sandbox")); assert.ok(args.includes("--agent"));
		const definition = readFileSync(join(scratch, ".agents/agents/learnharness.md"), "utf8");
		assert.match(definition, /excludeDefaultComponents: true/); assert.match(definition, /tools: \[\]/);
		const native = await prepareAntigravityArgs(scratch, { nativeTools: true, sandbox: "danger-full-access" });
		assert.equal(native.includes("--agent"), false); assert.equal(native.includes("--sandbox"), false);
	} finally { rmSync(scratch, { recursive: true, force: true }); }
});

const model = codexModel({ model: "fixture", displayName: "Fixture", supportedReasoningEfforts: [{ reasoningEffort: "high" }] });
const user = { role: "user" as const, content: "Hello", timestamp: 1 };
const tool: Tool = { name: "lookup", description: "Look up a value", parameters: Type.Object({ value: Type.String() }) };
const fixture = fileURLToPath(new URL("./fixtures/codex/fake-codex.mjs", import.meta.url));
function streamFor(scenario: string, directories: string[]) {
	return createCodexStream((_binary, _args, cwd) => { directories.push(cwd); return spawn(process.execPath, [fixture, scenario], { cwd, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" }); });
}
for (const scenario of ["text", "approvals", "crash", "bad-json", "failed-turn", "undeclared", "hang"]) {
	test(`Codex ${scenario}: terminal state and subprocess cleanup`, async () => {
		const directories: string[] = [];
		const stream = streamFor(scenario, directories)(model, normalizeContext({ messages: [user], tools: [tool] }), { signal: AbortSignal.timeout(scenario === "hang" ? 250 : 5000) });
		const events = []; for await (const event of stream) events.push(event);
		const result = await stream.result();
		assert.equal(result.stopReason, (scenario === "text" || scenario === "approvals") ? "stop" : scenario === "hang" ? "aborted" : "error");
		assert.equal(events.filter(event => event.type === "done" || event.type === "error").length, 1);
		for (const cwd of directories) assert.equal(existsSync(cwd), false);
		if (scenario === "text") { assert.equal(result.usage.input, 15); assert.equal(result.usage.cacheRead, 5); }
	});
}

test("Codex tool calls return to LearnHarness and replay results on the next step", async () => {
	const directories: string[] = [];
	const run = streamFor("tool", directories);
	const first = await run(model, normalizeContext({ messages: [user], tools: [tool] })).result();
	assert.equal(first.stopReason, "toolUse");
	const call = first.content.find(block => block.type === "toolCall");
	assert.equal(call?.name, "lookup");
	const result = await run(model, normalizeContext({ messages: [user, first, { role: "toolResult", toolCallId: call!.id, toolName: "lookup", content: [{ type: "text", text: "result" }], isError: false, timestamp: 2 }], tools: [tool] })).result();
	assert.equal(result.stopReason, "stop");
	assert.ok(result.content.some(block => block.type === "text" && block.text === "Received tool result"));
});


test("Codex context budgets use the runtime report instead of catalog placeholders", async () => {
	const result = await streamFor("text", [])(model, normalizeContext({ messages: [user] })).result();
	const message = { ...result, id: "codex-report" } as LhMessage;
	assert.deepEqual(cliContextWindowOf([message]), { model: `codex-cli:${model.id}`, tokens: 200000 });
	assert.equal(sideContextWindow([message], model, 999999, false), 200000);
	assert.equal(sideContextWindow([], model, 999999, false), undefined);
});
