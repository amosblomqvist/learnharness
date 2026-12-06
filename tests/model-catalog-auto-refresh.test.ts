import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { AUTH_PROVIDER_ENV_VARS } from "../src/core/auth-keys.ts";

// #1041: the pi.dev catalog check is opt-in. Off (the default) the server
// never contacts pi.dev on its own; on, it checks at launch and once a day.

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-auto-catalog-"));
const checkFile = path.join(scratch, "model-catalog-check.json");
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
for (const key of AUTH_PROVIDER_ENV_VARS) delete process.env[key];
process.env.ZAI_API_KEY = "synthetic-zai-key";
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { autoRefreshModelCatalogIfDue, refreshModelCatalog, startModelCatalogAutoRefresh } = await import("../src/server/remote-model-catalog.ts");
const { piModels } = await import("../src/agent/models.ts");
const { writeSettings, readSettings } = await import("../src/store/settings.ts");
const { parseAgentSettingsBody } = await import("../src/server/settings-body.ts");

const DAY = 24 * 3600 * 1000;
const glm = (id: string) => ({
	id, name: id.toUpperCase(), api: "openai-completions", provider: "zai", baseUrl: "https://api.z.ai/api/coding/paas/v4", type: "chat",
	input: ["text"], reasoning: true, cost: { input: 1, output: 3, cacheRead: 0.2, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 32_000,
	compat: { supportsStore: false, supportsReasoningEffort: true, maxTokensField: "max_tokens", thinkingFormat: "zai", supportsStrictMode: true, zaiToolStream: true },
});
let feed: unknown[] = [];
let fail = false;
const requests: string[] = [];
globalThis.fetch = (async (input: URL) => {
	requests.push(input.href);
	return fail ? new Response("down", { status: 503 }) : Response.json(feed);
}) as typeof fetch;

const optIn = (autoRefresh?: boolean) => writeSettings({ ...readSettings(), version: 1, agent: autoRefresh === undefined ? {} : { modelCatalog: { autoRefresh } } });
const checkedAt = () => fs.existsSync(checkFile) ? JSON.parse(fs.readFileSync(checkFile, "utf-8")).checkedAt as number : undefined;

beforeEach(() => {
	requests.length = 0; fail = false; feed = [];
	if (fs.existsSync(checkFile)) fs.unlinkSync(checkFile);
});

test("absent or off never contacts pi.dev, at launch or on a tick", async () => {
	optIn(undefined);
	assert.equal(await autoRefreshModelCatalogIfDue(), "off");
	optIn(false);
	assert.equal(await autoRefreshModelCatalogIfDue(), "off");
	startModelCatalogAutoRefresh();
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(requests, []);
	assert.equal(checkedAt(), undefined);
});

test("opted in: the first check imports new models and records the time; a second within 24h is skipped", async () => {
	optIn(true);
	feed = [glm("glm-auto-1")];
	const before = Date.now();
	assert.equal(await autoRefreshModelCatalogIfDue(), "updated");
	assert.deepEqual(requests, ["https://pi.dev/api/models/providers/zai?types=chat"]);
	assert.ok(piModels().getModel("zai", "glm-auto-1"));
	assert.ok(checkedAt()! >= before);

	requests.length = 0;
	assert.equal(await autoRefreshModelCatalogIfDue(Date.now() + DAY - 60_000), "not-due");
	assert.deepEqual(requests, []);

	feed = [glm("glm-auto-1"), glm("glm-auto-2")];
	assert.equal(await autoRefreshModelCatalogIfDue(Date.now() + DAY + 1), "updated");
	assert.ok(piModels().getModel("zai", "glm-auto-2"));
});

test("a manual refresh counts as the day's check", async () => {
	optIn(true);
	assert.equal(await refreshModelCatalog(), "unchanged");
	requests.length = 0;
	assert.equal(await autoRefreshModelCatalogIfDue(), "not-due");
	assert.deepEqual(requests, []);
});

test("a failed check is not recorded, so the next tick retries", async () => {
	optIn(true);
	fail = true;
	await assert.rejects(autoRefreshModelCatalogIfDue());
	assert.equal(checkedAt(), undefined);
	fail = false;
	assert.equal(await autoRefreshModelCatalogIfDue(), "unchanged");
	assert.ok(checkedAt());
});

test("a check time in the future (clock moved back) does not suppress checks", async () => {
	optIn(true);
	fs.writeFileSync(checkFile, JSON.stringify({ checkedAt: Date.now() + 10 * DAY }));
	assert.equal(await autoRefreshModelCatalogIfDue(), "unchanged");
});

test("the agent section accepts only a boolean autoRefresh and keeps it on disk", () => {
	assert.deepEqual(parseAgentSettingsBody({ modelCatalog: { autoRefresh: true } }), { ok: true, settings: { modelCatalog: { autoRefresh: true } } });
	assert.deepEqual(parseAgentSettingsBody({ modelCatalog: {} }), { ok: true, settings: { modelCatalog: {} } });
	assert.equal(parseAgentSettingsBody({ modelCatalog: { autoRefresh: "yes" } }).ok, false);
	assert.equal(parseAgentSettingsBody({ modelCatalog: true }).ok, false);
	optIn(true);
	assert.deepEqual(readSettings()?.agent?.modelCatalog, { autoRefresh: true });
	writeSettings({ version: 1, agent: { modelCatalog: { autoRefresh: "yes" } } });
	assert.equal(readSettings()?.agent?.modelCatalog, undefined, "a malformed stored value reads as the default OFF");
});
