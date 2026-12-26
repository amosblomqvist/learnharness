import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { getSupportedThinkingLevels, normalizeContext } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { AUTH_PROVIDER_ENV_VARS } from "../src/core/auth-keys.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-openrouter-catalog-"));
const snapshot = path.join(scratch, "model-catalog.json");
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
for (const key of AUTH_PROVIDER_ENV_VARS) delete process.env[key];
process.env.OPENROUTER_API_KEY = "synthetic-openrouter-key";
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { modelCatalog, validateModelsSettings } = await import("../src/server/model-catalog.ts");
const { refreshModelCatalog } = await import("../src/server/remote-model-catalog.ts");
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
const { callCost } = await import("../src/server/pricing.ts");

const bundled = getBuiltinModels("openrouter");
const completions = bundled.filter((m) => m.api === "openai-completions" && m.id.includes("/"));
const free = completions.find((m) => m.id.endsWith(":free"))!;
const paid = completions.find((m) => m.cost.input > 0 && !m.id.includes(":") && !m.cost.tiers)!;
const perToken = (perMillion: number) => String(perMillion / 1_000_000);

interface Row { id: string; [field: string]: unknown }
const listed = (m: (typeof bundled)[number]): Row => ({
	id: m.id, name: m.name, context_length: m.contextWindow,
	top_provider: { context_length: m.contextWindow, max_completion_tokens: m.maxTokens },
	pricing: {
		prompt: perToken(m.cost.input), completion: perToken(m.cost.output),
		input_cache_read: perToken(m.cost.cacheRead), input_cache_write: perToken(m.cost.cacheWrite),
		overrides: m.cost.tiers?.map((tier) => ({
			min_prompt_tokens: tier.inputTokensAbove, prompt: perToken(tier.input), completion: perToken(tier.output),
			input_cache_read: perToken(tier.cacheRead), input_cache_write: perToken(tier.cacheWrite),
		})),
	},
});
const fresh: Row = {
	id: "test-vendor/brand-new:free", name: "Test Vendor: Brand New (free)", context_length: 1_000_000,
	top_provider: { context_length: 900_000, max_completion_tokens: 64_000 },
	architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] },
	pricing: { prompt: "0", completion: "0" },
	supported_parameters: ["max_tokens", "reasoning", "tools"],
	reasoning: { mandatory: true, supported_efforts: ["max", "high", "low"] },
	endpoints: ["/api/v1/chat/completions", "/api/v1/responses"],
};
const everything = () => bundled.map(listed);

let reply: () => Response;
let requests: { url: string; init: RequestInit }[] = [];
const reset = () => { requests = []; };
beforeEach((t) => {
	reset();
	(t as import("node:test").TestContext).mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
		requests.push({ url: url.href, init });
		return reply();
	});
});
const refreshWith = (data: unknown[]) => { reply = () => Response.json({ data }); return refreshModelCatalog(); };
const offered = (id: string) => modelCatalog().models.find((m) => m.provider === "openrouter" && m.id === id);

function afterRestart(ids: string[]) {
	const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
		globalThis.fetch = () => { throw new Error("startup must not fetch"); };
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		const { modelCatalog } = await import("./src/server/model-catalog.ts");
		initializeModelCatalog();
		const models = modelCatalog().models.filter((m) => m.provider === "openrouter");
		console.log(JSON.stringify(${JSON.stringify(ids)}.map((id) => models.find((m) => m.id === id) ?? null)));
	`], { env: { ...process.env }, encoding: "utf-8", timeout: 60_000 });
	assert.equal(result.status, 0, result.stderr);
	return JSON.parse(result.stdout);
}

test("refresh adds, reprices and withdraws OpenRouter models, and a restart keeps the result", async () => {
	assert.ok(offered(free.id), "bundled as free");
	const list = everything().filter((row) => row.id !== free.id);
	const repriced = list.find((row) => row.id === paid.id)!;
	repriced.pricing = { prompt: "0.000007", completion: "0.000009" };
	repriced.top_provider = { context_length: 54_321, max_completion_tokens: 4_321 };
	assert.equal(await refreshWith([fresh, ...list]), "updated");

	assert.deepEqual(requests.map(({ url }) => url), ["https://openrouter.ai/api/v1/models"], "pi.dev is not asked about OpenRouter");
	assert.deepEqual([...new Headers(requests[0]!.init.headers)], [["accept", "application/json"]], "no key is sent");

	const added = offered(fresh.id)!;
	assert.deepEqual(added.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	assert.deepEqual([added.name, added.input, added.contextWindow, added.maxTokens], [fresh.name, ["text", "image"], 900_000, 64_000]);
	assert.deepEqual(added.supportedLevels, ["low", "high", "max"]);
	assert.deepEqual(validateModelsSettings({ strong: { model: { provider: "openrouter", id: fresh.id } } }), { ok: true });
	const engine = piEngineForSpec({ provider: "openrouter", id: fresh.id, thinkingLevel: "high" });
	let body: Record<string, unknown> = {};
	await engine.streamFn(engine.model, normalizeContext({ messages: [{ role: "user", content: "Hello", timestamp: 1 }] }), {
		sessionId: "synthetic-session",
		fetch: async (input, init) => {
			assert.equal(String(input), "https://openrouter.ai/api/v1/chat/completions");
			body = JSON.parse(String(init?.body));
			return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
		},
	}).result();
	assert.equal(body.model, fresh.id);
	assert.deepEqual(body.reasoning, { effort: "high" });

	const changed = piModels().getModels("openrouter").filter((m) => m.id === paid.id);
	assert.equal(changed.length, 1);
	assert.deepEqual([changed[0]!.cost.input, changed[0]!.cost.output, changed[0]!.contextWindow, changed[0]!.maxTokens], [7, 9, 54_321, 4_321]);
	assert.deepEqual([changed[0]!.compat, changed[0]!.api, changed[0]!.name], [paid.compat, paid.api, paid.name]);
	assert.equal(callCost({ inputTokens: 1_000_000, outputTokens: 0 }, `openrouter:${paid.id}`), 7);

	assert.equal(offered(free.id), undefined);
	assert.deepEqual(validateModelsSettings({ strong: { model: { provider: "openrouter", id: free.id } } }), { ok: true });
	assert.equal(piEngineForSpec({ provider: "openrouter", id: free.id }).model.id, free.id);

	const [restartedNew, restartedChanged, restartedWithdrawn] = afterRestart([fresh.id, paid.id, free.id]);
	assert.deepEqual(restartedNew, added);
	assert.equal(restartedChanged.cost.input, 7);
	assert.equal(restartedWithdrawn, null);
	assert.equal(await refreshWith([fresh, ...list]), "unchanged");
});

test("a later list can withdraw an imported model and bring a withdrawn one back", async () => {
	assert.equal(await refreshWith(everything()), "updated");
	assert.equal(offered(fresh.id), undefined, "imported, then withdrawn");
	assert.ok(piModels().getModel("openrouter", fresh.id), "a saved pin still resolves");
	assert.ok(offered(free.id), "listed again");
	assert.equal(offered(paid.id)!.cost!.input, paid.cost.input);
	assert.equal(await refreshWith([fresh, ...everything()]), "updated");
	assert.ok(offered(fresh.id));
});

test("Pi's own auto alias is never treated as withdrawn", async () => {
	assert.ok(bundled.some((m) => m.id === "auto"));
	await refreshWith(everything().filter((row) => row.id !== "auto"));
	assert.ok(offered("auto"));
});

test("rows the app cannot use are skipped without hiding bundled models", async () => {
	const broken = everything().map((row) => row.id === paid.id ? { ...row, pricing: "unexpected" } : row);
	await refreshWith([
		{ ...fresh, id: "test-vendor/no-tools", supported_parameters: ["max_tokens"] },
		{ ...fresh, id: "test-vendor/images", architecture: { input_modalities: ["text"], output_modalities: ["image"] } },
		{ ...fresh, id: "test-vendor/offline:batch", endpoints: ["/api/v1/batches"] },
		{ ...fresh, id: "test-vendor/no-context", context_length: null, top_provider: null },
		{ ...fresh, id: "test-vendor/../escape" },
		{ ...fresh, id: "test-vendor/control", name: "bad\u0000name" },
		null, "text", { id: 7 },
		{ ...fresh, id: "test-vendor/usable", reasoning: undefined, supported_parameters: ["tools"] },
		...broken,
	]);
	const imported = modelCatalog().models.filter((m) => m.id.startsWith("test-vendor/")).map((m) => m.id);
	assert.deepEqual(imported, ["test-vendor/usable"]);
	assert.deepEqual(getSupportedThinkingLevels(piModels().getModel("openrouter", "test-vendor/usable")!), ["off"]);
	assert.equal(offered(paid.id)!.cost!.input, paid.cost.input, "keeps the bundled price");
});

test("a new variant of a bundled model keeps that model's wire flags", async () => {
	const special = completions.find((m) => m.compat && "requiresReasoningContentOnAssistantMessages" in m.compat && !m.id.includes(":") && !/-\d{4,8}$/.test(m.id))!;
	await refreshWith([{ ...fresh, id: `${special.id}:test` }, { ...fresh, id: `${special.id}-20991231` }, ...everything()]);
	for (const id of [`${special.id}:test`, `${special.id}-20991231`]) {
		assert.deepEqual(piModels().getModel("openrouter", id)?.compat, special.compat, id);
	}
});

test("tiered prices are read, and time-of-day prices fall back to the base price", async () => {
	const tiered = { prompt: "0.000002", completion: "0.00001", overrides: [{ min_prompt_tokens: 272_000, prompt: "0.000004", completion: "0.000015" }] };
	const timed = { prompt: "0.00000066", completion: "0.00000198", overrides: [{ utc_days: ["monday"], utc_start: 100, utc_end: 400, prompt: "0.00000132", completion: "0.00000396" }] };
	await refreshWith([
		{ ...fresh, id: "test-vendor/tiered", pricing: tiered }, { ...fresh, id: "test-vendor/timed", pricing: timed },
		...everything().map((row) => row.id === paid.id ? { ...row, pricing: tiered } : row),
	]);
	const cost = (id: string) => piModels().getModel("openrouter", id)?.cost;
	const expected = {
		input: 2, output: 10, cacheRead: 0, cacheWrite: 0,
		tiers: [{ inputTokensAbove: 272_000, input: 4, output: 15, cacheRead: 0, cacheWrite: 0 }],
	};
	assert.deepEqual(cost("test-vendor/tiered"), expected);
	assert.deepEqual(cost(paid.id), expected);
	assert.deepEqual(cost("test-vendor/timed"), { input: 0.66, output: 1.98, cacheRead: 0, cacheWrite: 0 });
});

test("a failed or empty reply changes nothing", async () => {
	const saved = fs.readFileSync(snapshot, "utf-8");
	const before = modelCatalog().models;
	for (const bad of [
		() => new Response(null, { status: 503 }),
		() => Response.json({ data: [] }),
		() => Response.json({ data: [{ id: "test-vendor/unreadable" }] }),
		() => Response.json({ error: "unexpected" }),
		() => new Response("not json"),
		() => new Response("x".repeat(8 * 1024 * 1024 + 1)),
	]) {
		reply = bad;
		await assert.rejects(refreshModelCatalog());
		assert.equal(fs.readFileSync(snapshot, "utf-8"), saved);
		assert.deepEqual(modelCatalog().models, before);
	}
});

test("an app update with newer bundled data drops saved changes to bundled models only", async () => {
	const list = everything().filter((row) => row.id !== free.id);
	list.find((row) => row.id === paid.id)!.pricing = { prompt: "0.000007", completion: "0.000009" };
	await refreshWith([fresh, ...list]);
	const saved = JSON.parse(fs.readFileSync(snapshot, "utf-8"));
	assert.ok(saved.openRouter.retired.includes(free.id));
	fs.writeFileSync(snapshot, JSON.stringify({ ...saved, openRouter: { ...saved.openRouter, bundle: "another-version" } }));
	const [imported, changed, withdrawn] = afterRestart([fresh.id, paid.id, free.id]);
	assert.ok(imported, "imported models stay");
	assert.equal(changed.cost.input, paid.cost.input);
	assert.ok(withdrawn, "bundled in the new version");
});
