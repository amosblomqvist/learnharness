import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import type { Agent } from "@earendil-works/pi-agent-core";
import { getSupportedThinkingLevels, normalizeContext, type Api, type Model } from "@earendil-works/pi-ai";

// The cache lives on the LearnHarness profile beside auth.json: keep it in a temp directory.
const root = mkdtempSync(path.join(tmpdir(), "lh-agy-models-"));
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
after(() => rmSync(root, { recursive: true, force: true }));

const { antigravityModels, discoverAntigravityModels } = await import("../src/agent/antigravity/session-models.ts");
const { createAcpFrontendAgent } = await import("../src/agent/antigravity/acp-agent.ts");
const { createAntigravityStream } = await import("../src/agent/antigravity/stream.ts");
const { createAntigravitySignIn } = await import("../src/agent/antigravity/sign-in.ts");

const FAKE_AGY = path.resolve("tests/fixtures/fake-agy-models.mjs");
let logs = 0;

/** Runs the fake agy and returns the requests it received, in order. */
function fakeAgy() {
	const log = path.join(root, `agy-${logs++}.jsonl`);
	const run = (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) =>
		spawn(process.execPath, [FAKE_AGY, ...args], { cwd: options.cwd, env: { ...options.env, FAKE_AGY_LOG: log }, stdio: ["pipe", "pipe", "pipe"] });
	const requests = () => existsSync(log)
		? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> | null })
		: [];
	return { run, requests };
}

const ids = () => antigravityModels().map((m) => m.id);
const model = (id: string) => antigravityModels().find((m) => m.id === id)!;
const levels = (id: string) => getSupportedThinkingLevels(model(id));

async function turn(choice: Model<Api>, thinkingLevel: string, run: ReturnType<typeof fakeAgy>["run"]): Promise<string | undefined> {
	const base = { state: { model: choice, thinkingLevel, systemPrompt: "", tools: [], messages: [{ role: "user", content: "Hi", timestamp: 1 }] } } as unknown as Agent;
	await createAcpFrontendAgent(base, { runAcp: run }).continue();
	const last = base.state.messages.at(-1) as { content: Array<{ type: string; text?: string }> };
	return last.content.find((block) => block.type === "text")?.text;
}

test("until Antigravity reports this account's models, the built-in list is offered", () => {
	assert.ok(ids().includes("gemini-4-neon"));
});

test("a session's report replaces the built-in list, and a model switch reveals that model's thinking levels", { timeout: 20_000 }, async () => {
	const agy = fakeAgy();
	// gemini-4-carbon is on both lists. The turn selects its thinking level through agy's options.
	assert.equal(await turn(model("gemini-4-carbon"), "high", agy.run), "model=gemini-4-carbon;thinking=high");
	assert.deepEqual(agy.requests().filter((r) => r.method === "session/set_config_option").map((r) => r.params), [
		{ sessionId: "sess_models", configId: "thought_level", value: "high" },
	]);
	assert.equal(agy.requests().some((r) => r.method === "session/set_model"), false);
	assert.deepEqual(ids(), ["gemini-4-carbon", "gemini-4-argon", "gemini-3.8-flash"]);
	assert.deepEqual(levels("gemini-4-carbon"), ["low", "medium", "high"]);
	// Not selected yet, so agy has not said which thinking levels it has.
	assert.deepEqual(levels("gemini-4-argon"), ["off"]);
	assert.equal(await turn(model("gemini-4-argon"), "off", fakeAgy().run), "model=gemini-4-argon;thinking=high");
	assert.deepEqual(levels("gemini-4-argon"), ["high", "xhigh"]);
});

test("after sign-in every model's thinking levels are read at once, and agy is left on its own default", { timeout: 20_000 }, async () => {
	const agy = fakeAgy();
	const found = await discoverAntigravityModels({ baseEnv: process.env, run: agy.run });
	assert.equal(found.length, 3);
	assert.deepEqual(antigravityModels().map((m) => [m.id, m.name]), [
		["gemini-4-carbon", "Gemini 4 Carbon"], ["gemini-4-argon", "Gemini 4 Argon"], ["gemini-3.8-flash", "Gemini 3.8 Flash"],
	]);
	assert.deepEqual(levels("gemini-4-carbon"), ["low", "medium", "high"]);
	assert.deepEqual(levels("gemini-4-argon"), ["high", "xhigh"]);
	assert.deepEqual(levels("gemini-3.8-flash"), ["off"]);
	const switches = agy.requests().filter((r) => r.method === "session/set_config_option" && r.params?.configId === "model").map((r) => r.params!.value);
	assert.equal(switches.at(-1), "gemini-4-carbon");
	assert.equal(agy.requests().some((r) => r.method === "session/prompt"), false);
});

test("a one-shot call chooses the model and thinking level the same way", { timeout: 20_000 }, async () => {
	const agy = fakeAgy();
	const stream = createAntigravityStream(agy.run)(model("gemini-4-argon"), normalizeContext({ messages: [{ role: "user", content: "Hi", timestamp: 1 }] }), { reasoning: "xhigh" });
	const result = await stream.result();
	const text = result.content.find((block): block is { type: "text"; text: string } => block.type === "text")?.text;
	assert.equal(text, "model=gemini-4-argon;thinking=xhigh");
	assert.deepEqual(agy.requests().filter((r) => r.method === "session/set_config_option").map((r) => [r.params!.configId, r.params!.value]), [["model", "gemini-4-argon"], ["thought_level", "xhigh"]]);
});

test("signing out goes back to the built-in list", async () => {
	await createAntigravitySignIn({ baseEnv: () => ({}), findBinary: () => null }).signOut();
	assert.ok(ids().includes("gemini-4-neon"));
});
