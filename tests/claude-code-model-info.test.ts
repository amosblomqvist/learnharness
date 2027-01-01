/** Claude model names, versions and thinking levels, from the CLI's own list
 * to the menu. initialize-models.json is trimmed from the real answers of the
 * two CLI versions it names; 2.1.259 is the minimum LearnHarness supports. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";

const testData = fs.mkdtempSync(path.join(os.tmpdir(), "lh-claude-model-info-"));
process.env.LH_DATA_DIR = testData;
after(() => fs.rmSync(testData, { recursive: true, force: true }));

const { claudeModels, parseInitializeModels, readClaudeModels, setClaudeModels } = await import("../src/agent/claude-code/model-info.ts");
const { refreshClaudeCodeModels } = await import("../src/server/claude-code-models.ts");
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
const { toModelDto } = await import("../src/server/model-catalog.ts");
const { claudeModelVersionLabel } = await import("../src/core/contracts/claude-code.ts");
const { cliModelField } = await import("../src/core/native-messages.ts");
const { modelHint, modelLabel, turnModelLabel } = await import("../components/usage-format.ts");

const ANSWERS = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/claude-code/initialize-models.json"), "utf8"));
const CURRENT = parseInitializeModels({ models: ANSWERS["2.1.358"] });
const MINIMUM = parseInitializeModels({ models: ANSWERS["2.1.259"] });

const entry = (id: string) => {
	const model = piModels().getModel("claude-code", id);
	assert.ok(model, id);
	return toModelDto(model);
};

beforeEach(() => setClaudeModels([]));

test("the CLI's versions become the names, and aliases show their full ID", () => {
	setClaudeModels(CURRENT);
	assert.equal(entry("opus").name, "Claude Opus 5.6");
	assert.equal(modelLabel("opus", entry("opus")), "Opus 5.6");
	assert.equal(modelHint("claude-code", "opus", entry("opus")), "claude-code:opus → claude-opus-5-6");
	assert.equal(modelHint("claude-code", "claude-opus-5-5", entry("claude-opus-5-5")), "claude-code:claude-opus-5-5");
});

test("a CLI that only says \"Opus\" gets the version from the full ID", () => {
	assert.deepEqual(MINIMUM.map((model) => model.label), ["Sonnet 5", "Opus 5", "Haiku 4.5"]);
	assert.equal(claudeModelVersionLabel("claude-opus-5-6[1m]"), "Opus 5.6");
	assert.equal(claudeModelVersionLabel("us.anthropic.claude-opus"), null);
});

test("without an answer the four aliases look as they did before", () => {
	const models = piModels().getModels("claude-code").map(toModelDto);
	assert.deepEqual(models.map((model) => model.id), ["opus", "sonnet", "haiku", "fable"]);
	assert.equal(modelLabel("opus", models[0]), "opus");
	assert.equal(models[0]!.name, "Claude Opus");
	assert.deepEqual(models[0]!.supportedLevels, ["low", "medium", "high", "xhigh", "max"]);
});

test("each model offers only the levels the CLI lists for it", () => {
	setClaudeModels(CURRENT);
	assert.deepEqual(entry("opus").supportedLevels, ["low", "medium", "high", "xhigh", "max"]);
	assert.deepEqual(entry("claude-opus-4-6").supportedLevels, ["low", "medium", "high", "max"]);
	assert.deepEqual(entry("claude-haiku-4-5-20251001").supportedLevels, []);
	setClaudeModels(MINIMUM);
	assert.deepEqual(entry("haiku").supportedLevels, [], "an alias follows its current model");
	setClaudeModels(parseInitializeModels({ models: [{ value: "opus", resolvedModel: "claude-opus-5" }] }));
	assert.equal(entry("opus").supportedLevels.length, 5, "a CLI that reports no levels at all leaves them unchanged");
});

test("only older versions are marked older, and default is not a model", () => {
	setClaudeModels(CURRENT);
	const models = piModels().getModels("claude-code").map(toModelDto);
	assert.deepEqual(models.filter((model) => model.older).map((model) => model.id), ["claude-opus-5-5", "claude-haiku-4-5-20251001", "claude-opus-4-6"]);
	assert(!models.some((model) => model.id === "default"));
});

test("odd rows are skipped", () => {
	const row = (value: unknown, resolvedModel: unknown = "claude-opus-5") => ({ value, resolvedModel });
	assert.deepEqual(parseInitializeModels({ models: [null, row("--model"), row("a b"), row(3), row("opus", ""), "x"] }), []);
	for (const body of [null, {}, { models: "nope" }]) assert.deepEqual(parseInitializeModels(body), []);
});

test("a saved model runs before the CLI has listed it, but is not offered", () => {
	assert.equal(piEngineForSpec({ provider: "claude-code", id: "claude-opus-4-6", thinkingLevel: "high" }).model.id, "claude-opus-4-6");
	assert.equal(piModels().getModel("claude-code", "claude-opus-4-6"), undefined);
	assert.throws(() => piEngineForSpec({ provider: "claude-code", id: "--dangerously-skip-permissions" }), /no model/);
});

/** Stands in for the CLI and answers `initialize` as told. */
function fakeClaude(mode: "ok" | "error" | "wrong-id" | "silent", sent: unknown[] = []) {
	const script = `require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
		if (${JSON.stringify(mode)} === "silent") return;
		const id = ${JSON.stringify(mode)} === "wrong-id" ? "other" : JSON.parse(line).request_id;
		console.log("not json");
		console.log(JSON.stringify({ type: "control_response", response: { request_id: id, subtype: ${JSON.stringify(mode)} === "error" ? "error" : "success", response: { models: ${JSON.stringify(ANSWERS["2.1.358"])} } } }));
	});`;
	return { timeoutMs: mode === "ok" || mode === "error" ? 5_000 : 300, spawnProcess: (_binary: string, _args: string[], options: object) => {
		const child = spawn(process.execPath, ["-e", script], { ...options, stdio: "pipe" });
		const write = child.stdin.write.bind(child.stdin);
		child.stdin.write = ((chunk: string) => { sent.push(JSON.parse(chunk)); return write(chunk); }) as typeof child.stdin.write;
		return child;
	} };
}

test("reading the list sends only initialize, and any failure gives an empty list", async () => {
	const sent: { type?: string; request?: unknown }[] = [];
	assert.deepEqual(await readClaudeModels("claude", fakeClaude("ok", sent)), CURRENT);
	assert.deepEqual(sent.map(({ type, request }) => ({ type, request })), [{ type: "control_request", request: { subtype: "initialize" } }]);
	const failures = await Promise.all((["error", "wrong-id", "silent"] as const).map((mode) => readClaudeModels("claude", fakeClaude(mode))));
	assert.deepEqual(failures, [[], [], []]);
	assert.deepEqual(await readClaudeModels(path.join(testData, "missing-claude")), []);
});

test("the list is shared, kept ten minutes, and survives a failed check", async () => {
	let reads = 0;
	let clock = 0;
	let answer = CURRENT;
	const refresh = async (binary = "/a/claude", available = true) => {
		await refreshClaudeCodeModels({ available: () => available, findBinary: () => binary, now: () => clock, read: async () => { reads++; return answer; } });
		await new Promise(setImmediate);
	};
	await refresh("/a/claude", false);
	assert.equal(reads, 0, "nothing is asked while Claude Code is off");
	await Promise.all([refresh(), refresh()]);
	assert.equal(reads, 1);
	clock = 9 * 60_000;
	await refresh();
	assert.equal(reads, 1);
	clock = 11 * 60_000;
	answer = [];
	await refresh();
	assert.equal(reads, 2);
	assert.deepEqual(claudeModels(), CURRENT, "a failed check keeps the last list");
	clock += 61_000;
	await refresh();
	assert.equal(reads, 3, "and is retried after a minute");
	await refresh("/b/claude");
	assert.equal(reads, 4);
	assert.deepEqual(claudeModels(), [], "another installation never shows the first one's models");
});

test("a turn shows the version that wrote it, not what the alias means now", () => {
	setClaudeModels(CURRENT);
	assert.equal(turnModelLabel({ model: "claude-code:opus", cliModel: "claude-opus-5-5" }), "Opus 5.5 · claude-code");
	assert.equal(turnModelLabel({ model: "claude-code:opus" }), "opus · claude-code");
	assert.equal(turnModelLabel({ model: "claude-code:opus", cliModel: "custom/model" }), "model · claude-code");
	assert.deepEqual(cliModelField([{ cliModel: "claude-opus-5-5" }, { cliModel: "claude-opus-5-6" }, { role: "toolResult" }]), { cliModel: "claude-opus-5-6" });
	assert.deepEqual(cliModelField([{ role: "assistant" }]), {});
});
