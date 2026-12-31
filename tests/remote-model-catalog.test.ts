import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { AUTH_PROVIDER_ENV_VARS } from "../src/core/auth-keys.ts";
import type { ModelCatalogHttpRefreshResponse } from "../src/core/contracts/model-catalog-http.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-manual-catalog-"));
const snapshot = path.join(scratch, "model-catalog.json");
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}\n");
for (const key of AUTH_PROVIDER_ENV_VARS) delete process.env[key];
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const { modelCatalog, validateModelsSettings } = await import("../src/server/model-catalog.ts");
const { initializeModelCatalog, refreshModelCatalog } = await import("../src/server/remote-model-catalog.ts");
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
const { writeSettings, readSettings } = await import("../src/store/settings.ts");
const row = {
	id: "test-new-vision", name: "Test vision", api: "openai-responses", provider: "openai", baseUrl: "https://api.openai.com/v1",
	input: ["text", "image"], reasoning: true, thinkingLevelMap: { minimal: null, high: "high" },
	cost: { input: 1, output: 3, cacheRead: 0.1, cacheWrite: 0 }, contextWindow: 120_000, maxTokens: 12_000,
};

const baseten = {
	...row, id: "test-baseten-wire", provider: "baseten", api: "openai-completions", baseUrl: "https://inference.baseten.co/v1",
	compat: {
		thinkingFormat: "baseten", chatTemplateArgs: { enable_thinking: { $var: "thinking.enabled" } },
		maxTokensField: "max_tokens", supportsDeveloperRole: false, supportsReasoningEffort: true, supportsUsageInStreaming: false,
	},
};
const xai = {
	...row, id: "test-xai-wire", provider: "xai", baseUrl: "https://api.x.ai/v1",
	compat: { supportsLongCacheRetention: false, supportsReasoningEffort: true },
	inputLimits: { maxRequestBytes: 20_000_000, images: { maxPerRequest: 10, resize: { maxWidth: 1600, maxHeight: 1700, maxBytes: 2_000_000, jpegQuality: 85 } } },
};

function startupModels(snapshotPath: string, models: readonly { provider: string; id: string }[] = [row, baseten, xai]) {
	const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
		let fetches = 0;
		globalThis.fetch = () => { fetches++; throw new Error("startup must not fetch"); };
		const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
		const { piModels } = await import("./src/agent/models.ts");
		initializeModelCatalog();
		const coordinates = ${JSON.stringify(models.map(({ provider, id }) => [provider, id]))};
		const models = coordinates.map(([provider, id]) => piModels().getModel(provider, id));
		if (fetches) throw new Error("startup attempted to fetch");
		console.log(JSON.stringify(models));
	`], { env: { ...process.env, LH_DATA_DIR: snapshotPath }, encoding: "utf-8", timeout: 15_000 });
	assert.equal(result.status, 0, result.stderr);
	return JSON.parse(result.stdout);
}

test("the legacy Qwen regional key still enables the original manual refresh shards", async (t) => {
	const requests: string[] = [];
	t.mock.method(globalThis, "fetch", async (input: URL) => {
		requests.push(input.href);
		return Response.json([]);
	});
	process.env.QWEN_TOKEN_PLAN_CN_API_KEY = "synthetic-qwen-regional-key";
	try {
		assert.equal(await refreshModelCatalog(), "unchanged");
		assert.deepEqual(requests.sort(), [
			"https://pi.dev/api/models/providers/qwen-token-plan-cn?types=chat",
			"https://pi.dev/api/models/providers/qwen-token-plan-individual-cn?types=chat",
		]);
	} finally {
		delete process.env.QWEN_TOKEN_PLAN_CN_API_KEY;
	}
});

test("manual catalog refresh extends picker and engine, keeps routes and survives failure/restart", async (t) => {
	const pending: (() => Response | Promise<Response>)[] = [];
	const requests: string[] = [];
	const fetchMock = t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
		requests.push(input.href);
		assert.equal(input.origin, "https://pi.dev");
		assert.equal(input.search, "?types=chat");
		assert.equal(init.redirect, "error");
		assert.equal(init.cache, "no-store");
		assert.equal(init.credentials, "omit");
		assert.deepEqual([...new Headers(init.headers)], [["accept", "application/json"]]);
		assert.ok(init.signal && !init.signal.aborted);
		const next = pending.shift();
		assert.ok(next, "unexpected network request");
		return next();
	});
	initializeModelCatalog();
	assert.equal(await refreshModelCatalog(), "no-providers");
	assert.equal(fetchMock.mock.callCount(), 0);
	assert.equal(fs.existsSync(snapshot), false);

	process.env.OPENAI_API_KEY = "synthetic-openai-test-key";
	process.env.RADIUS_API_KEY = "synthetic-radius-test-key";
	process.env.TYPESAFE_API_KEY = "synthetic-typesafe-test-key";
	const collection = piModels(); // In use before the refresh publishes.
	const bundled = collection.getModels("openai")[0]!;
	writeSettings({ version: 1, models: { strong: { model: { provider: "openai", id: bundled.id } } } });
	const settings = readSettings();
	modelCatalog();
	assert.equal(fetchMock.mock.callCount(), 0);

	pending.push(() => Response.json({ models: [
		{ ...row, headers: { Authorization: "never-retain", Host: "unexpected.invalid" } },
		{ ...row, id: bundled.id, name: "do-not-replace-bundled" },
		{ ...row, id: "bad-host", baseUrl: "https://unexpected.invalid/v1" },
		{ ...row, id: "bad-path", baseUrl: `${row.baseUrl}/other` },
		{ ...row, id: "bad-api", api: "anthropic-messages" },
		{ ...row, id: "bad-kind", type: "image" },
	] }));
	const first = refreshModelCatalog();
	assert.equal(refreshModelCatalog(), first);
	assert.equal(await first, "updated");
	assert.deepEqual(requests, ["https://pi.dev/api/models/providers/openai?types=chat"]);
	const models = modelCatalog().models.filter((model) => model.provider === "openai");
	assert.equal(models.length, collection.getModels("openai").length);
	assert.equal(models.find((m) => m.id === row.id)?.input.includes("image"), true);
	assert.equal(collection.getModel("openai", bundled.id), bundled);
	assert.equal(collection.getModels("openai").filter((m) => m.id.startsWith("bad-")).length, 0);
	const model = piEngineForSpec({ provider: "openai", id: row.id }).model;
	assert.equal(model.baseUrl, row.baseUrl);
	assert.equal(model.headers, undefined);
	assert.equal(model.thinkingLevelMap?.minimal, null);
	assert.deepEqual(validateModelsSettings({ vision: { model: { provider: "openai", id: row.id } } }), { ok: true });
	assert.deepEqual(readSettings(), settings);
	const good = fs.readFileSync(snapshot, "utf-8");
	assert.ok(!good.includes("never-retain") && !good.includes("synthetic-openai"));

	for (const fail of [
		() => new Response(null, { status: 503 }),
		() => Response.json({ notModels: 1 }),
		() => new Response("x".repeat(2 * 1024 * 1024 + 1)),
		...[
			{ provider: "chatgpt" }, { cost: { ...row.cost, input: -1 } }, { maxTokens: 0 },
			{ input: ["audio"] }, { thinkingLevelMap: { high: {} } }, { compat: { supportsLongCacheRetention: "no" } },
			{ inputLimits: { images: { resize: { maxWidth: 20_000 } } } }, { samplingParams: { arbitrary: "unsupported" } },
		].map((overrides) => () => Response.json([{ ...row, ...overrides, id: "bad-eligible" }])),
	]) {
		pending.push(fail);
		await assert.rejects(refreshModelCatalog());
		assert.equal(fs.readFileSync(snapshot, "utf-8"), good);
		assert.equal(collection.getModel("openai", row.id), model);
	}
	pending.push(() => new Response(null, { status: 404 }));
	assert.equal(await refreshModelCatalog(), "unchanged");
	pending.push(() => Response.json([{ ...row, id: "test-second-vision" }]));
	assert.equal(await refreshModelCatalog(), "updated");
	assert.ok(collection.getModel("openai", row.id), "omissions must not invalidate a pin");
	assert.equal(startupModels(scratch)[0]?.name, row.name);
});

test("wire behavior survives validated refresh and offline restore; mixed shard failure is atomic", async (t) => {
	delete process.env.OPENAI_API_KEY;
	process.env.BASETEN_API_KEY = "synthetic-baseten-key";
	process.env.XAI_API_KEY = "synthetic-xai-key";
	const shards = new Map<string, unknown[]>([
		["baseten", [baseten]], ["xai", [{ ...xai, compat: { ...xai.compat, openRouterRouting: { only: ["ignored"] } } }]],
	]);
	const requests: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: URL) => {
		assert.equal(url.origin, "https://pi.dev");
		const provider = url.pathname.split("/").at(-1)!;
		requests.push(provider);
		assert.ok(shards.has(provider));
		return Response.json(shards.get(provider));
	});
	assert.equal(await refreshModelCatalog(), "updated");
	assert.deepEqual(requests.sort(), ["baseten", "xai"]);
	const good = fs.readFileSync(snapshot, "utf-8");
	const live = [baseten, xai].map(({ provider, id }) => piModels().getModel(provider, id));
	const [, restoredBaseten, restoredXai] = startupModels(scratch);
	assert.deepEqual(restoredBaseten.compat, baseten.compat);
	assert.deepEqual(restoredXai.compat, xai.compat);
	assert.deepEqual(restoredXai.inputLimits, xai.inputLimits);

	// A legitimate new xAI row must not become selectable if another keyed
	// shard contains an eligible row requiring an unknown Baseten template.
	shards.set("baseten", [{ ...baseten, id: "test-unreviewed-template", compat: { ...baseten.compat, chatTemplateArgs: { unreviewed: true } } }]);
	shards.set("xai", [{ ...xai, id: "test-xai-pending" }]);
	requests.length = 0;
	await assert.rejects(refreshModelCatalog(), /Unsupported pi.dev model template/);
	assert.deepEqual(requests.sort(), ["baseten", "xai"]);
	assert.equal(fs.readFileSync(snapshot, "utf-8"), good);
	assert.deepEqual([baseten, xai].map(({ provider, id }) => piModels().getModel(provider, id)), live);
	assert.equal(piModels().getModel("xai", "test-xai-pending"), undefined);

	for (const { provider, id, baseUrl } of [baseten, xai]) {
		const engine = piEngineForSpec({ provider, id, thinkingLevel: "high" }, true, undefined, () => "long");
		const requests: { url: string; body: Record<string, unknown> }[] = [];
		const result = await engine.streamFn(engine.model, normalizeContext({
			systemPrompt: "Synthetic review fixture.",
			messages: [{ role: "user", content: "Hello", timestamp: 1 }],
		}), {
			maxTokens: 1234, sessionId: "synthetic-session",
			fetch: async (input, init) => {
				requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
				const chunk = { id: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };
				return new Response(provider === "baseten" ? `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n` : "data: [DONE]\n\n", {
					headers: { "content-type": "text/event-stream" },
				});
			},
		}).result();
		assert.equal(requests.length, 1, result.errorMessage);
		const { url, body } = requests[0]!;
		assert.equal(url, `${baseUrl}/${provider === "baseten" ? "chat/completions" : "responses"}`);
		assert.equal(body.model, id);
		if (provider === "baseten") {
			assert.deepEqual(body.chat_template_args, { enable_thinking: true });
			assert.equal(body.reasoning_effort, "high");
			assert.equal(body.max_tokens, 1234);
			assert.equal(body.max_completion_tokens, undefined);
			assert.equal((body.messages as { role: string }[])[0]?.role, "system");
			assert.equal(body.stream_options, undefined);
		} else {
			assert.equal(body.prompt_cache_retention, undefined);
			assert.equal(body.prompt_cache_options, undefined);
			assert.deepEqual(engine.model.inputLimits, xai.inputLimits);
		}
	}

	fs.writeFileSync(snapshot, "invalid json");
	assert.deepEqual(startupModels(scratch), [null, null, null]);
});

test("Pi 1.7.0 compat flags validate cleanly for Google and Mistral feeds and reject unknown flags atomically", async (t) => {
	for (const envVar of ["OPENAI_API_KEY", "RADIUS_API_KEY", "TYPESAFE_API_KEY", "BASETEN_API_KEY", "XAI_API_KEY"]) {
		delete process.env[envVar];
	}
	process.env.GEMINI_API_KEY = "synthetic-gemini-key";
	process.env.MISTRAL_API_KEY = "synthetic-mistral-key";
	try {
		const googleModel = {
			...row,
			id: "gemini-4.5-test",
			name: "Gemini 4.5 Test",
			provider: "google",
			api: "google-generative-ai",
			baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
			compat: { supportsStrictMode: true },
		};
		const mistralModel = {
			...row,
			id: "mistral-next-test",
			name: "Mistral Next Test",
			provider: "mistral",
			api: "mistral-conversations",
			baseUrl: "https://api.mistral.ai",
			compat: { supportsMidConvoSystemMessages: true, supportsStrictMode: true },
		};
		const shards = new Map<string, unknown[]>([
			["google", [googleModel]],
			["mistral", [mistralModel]],
		]);
		const requests: string[] = [];
		t.mock.method(globalThis, "fetch", async (url: URL) => {
			const provider = url.pathname.split("/").at(-1)!;
			requests.push(provider);
			return Response.json(shards.get(provider) ?? []);
		});

		assert.equal(await refreshModelCatalog(), "updated");
		assert.deepEqual(requests.sort(), ["google", "mistral"]);
		const pickedGoogle = modelCatalog().models.find((m) => m.provider === "google" && m.id === googleModel.id);
		assert.ok(pickedGoogle, "google pi.dev model should surface in modelCatalog()");
		const liveGoogle = piEngineForSpec({ provider: "google", id: googleModel.id }).model;
		const liveMistral = piEngineForSpec({ provider: "mistral", id: mistralModel.id }).model;
		assert.deepEqual(liveGoogle.compat, googleModel.compat);
		assert.deepEqual(liveMistral.compat, mistralModel.compat);
		const [restoredGoogle, restoredMistral] = startupModels(scratch, [googleModel, mistralModel]);
		assert.deepEqual(restoredGoogle.compat, googleModel.compat);
		assert.deepEqual(restoredMistral.compat, mistralModel.compat);

		const saved = fs.readFileSync(snapshot, "utf-8");
		shards.set("mistral", [{ ...mistralModel, id: "mistral-pending" }]);
		for (const compat of [{ unsupportedGoogleFlag: true }, { supportsStrictMode: "true" }]) {
			shards.set("google", [{ ...googleModel, id: "gemini-bad-compat", compat }]);
			await assert.rejects(refreshModelCatalog());
			assert.equal(fs.readFileSync(snapshot, "utf-8"), saved);
			assert.equal(piModels().getModel("google", googleModel.id), liveGoogle);
			assert.equal(piModels().getModel("mistral", mistralModel.id), liveMistral);
			assert.equal(piModels().getModel("google", "gemini-bad-compat"), undefined);
			assert.equal(piModels().getModel("mistral", "mistral-pending"), undefined);
		}
	} finally {
		delete process.env.GEMINI_API_KEY;
		delete process.env.MISTRAL_API_KEY;
	}
});

test("Google feed flags must agree with Pi's inference and never enter the v1 snapshot", async (t) => {
	process.env.GEMINI_API_KEY = "synthetic-gemini-key";
	try {
		const model = {
			...row, provider: "google", api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			thinkingLevelMap: { off: null, high: "high" },
		};
		const level = { ...model, id: "gemini-4-flags-test", compat: { thinkingConfig: "level", requiresToolCallId: true, supportsStrictMode: true } };
		const budget = { ...model, id: "gemini-2.5-flags-test", compat: { thinkingConfig: "budget", requiresToolCallId: false, supportsStrictMode: false } };
		// Pi infers both behaviors from the ID and would drive these incorrectly.
		const wrongThinking = { ...model, id: "gemini-codename-thinking", compat: { thinkingConfig: "level" } };
		const wrongToolCalls = { ...model, id: "gemini-codename-tools", compat: { requiresToolCallId: true } };
		const wrongNoToolIds = { ...model, id: "gemini-4-no-tool-ids", compat: { requiresToolCallId: false } };
		let shard: unknown[] = [wrongThinking, level, wrongToolCalls, budget, wrongNoToolIds];
		t.mock.method(globalThis, "fetch", async (url: URL) => {
			assert.equal(url.href, "https://pi.dev/api/models/providers/google?types=chat");
			return Response.json(shard);
		});

		assert.equal(await refreshModelCatalog(), "updated");
		const legacyRows = [level, budget].map((imported) => ({ ...imported, compat: { supportsStrictMode: imported.compat.supportsStrictMode } }));
		const live = legacyRows.map(({ id }) => piEngineForSpec({ provider: "google", id }).model);
		assert.deepEqual(live.map(({ compat }) => compat), legacyRows.map(({ compat }) => compat));
		for (const skipped of [wrongThinking, wrongToolCalls, wrongNoToolIds]) assert.equal(piModels().getModel("google", skipped.id), undefined);
		const [restoredLevel, restoredBudget] = startupModels(scratch, legacyRows);
		assert.deepEqual([restoredLevel.compat, restoredBudget.compat], legacyRows.map(({ compat }) => compat));

		const saved = fs.readFileSync(snapshot, "utf-8");
		shard = legacyRows;
		assert.equal(await refreshModelCatalog(), "unchanged", "the flagged feed produced the same v1 snapshot as an old-format feed");
		assert.equal(fs.readFileSync(snapshot, "utf-8"), saved);
		for (const compat of [{ thinkingConfig: "unknown" }, { requiresToolCallId: "true" }]) {
			shard = [{ ...level, id: "gemini-4-bad-flags", compat }];
			await assert.rejects(refreshModelCatalog());
			assert.equal(fs.readFileSync(snapshot, "utf-8"), saved);
			assert.deepEqual(legacyRows.map(({ id }) => piModels().getModel("google", id)), live);
		}

		// The feed's accepted wire fields are still invalid in a v1 file.
		const persisted = JSON.parse(saved);
		persisted.providers.google.push({ ...level, id: "gemini-4-flags-on-disk" });
		const invalidSnapshotDir = path.join(scratch, "invalid-snapshot");
		fs.mkdirSync(invalidSnapshotDir);
		fs.writeFileSync(path.join(invalidSnapshotDir, "model-catalog.json"), JSON.stringify(persisted));
		assert.deepEqual(startupModels(invalidSnapshotDir, [level, baseten]), [null, null]);
	} finally {
		delete process.env.GEMINI_API_KEY;
	}
});

test("a Go key can refresh both OpenCode shards without importing incompatible Zen models", async (t) => {
	process.env.OPENCODE_API_KEY = "synthetic-opencode-go-key";
	try {
		const zen = {
			...row, provider: "opencode", api: "google-generative-ai", baseUrl: "https://opencode.ai/inference/google/v1beta",
		};
		// The route and compat claims reported in #1791; all other model metadata is synthetic.
		const helium = { ...zen, id: "gemini-helium", type: "chat", compat: { thinkingConfig: "level", requiresToolCallId: true, supportsStrictMode: true } };
		const compatible = { ...zen, id: "gemini-4-zen-test", compat: { thinkingConfig: "level", requiresToolCallId: true } };
		const go = {
			...row, id: "deepseek-v4.1-flash-fast", provider: "opencode-go",
			api: "openai-completions", baseUrl: "https://opencode.ai/inference/go/openai/v1",
		};
		const pendingGo = { ...go, id: "test-go-pending" };
		const requests: string[] = [];
		let malformed = false;
		t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
			assert.equal(init.credentials, "omit");
			assert.equal(new Headers(init.headers).has("Authorization"), false);
			requests.push(url.href);
			switch (url.href) {
				case "https://pi.dev/api/models/providers/opencode?types=chat":
					return Response.json([malformed ? { ...helium, compat: { requiresToolCallId: "true" } } : helium, compatible]);
				case "https://pi.dev/api/models/providers/opencode-go?types=chat":
					return Response.json([malformed ? pendingGo : go]);
				default: throw new Error(`Unexpected catalog request: ${url.href}`);
			}
		});
		const { POST } = await import("../app/api/models/route.ts");
		const updated = await POST();
		assert.equal(updated.status, 200);
		assert.deepEqual(requests.sort(), [
			"https://pi.dev/api/models/providers/opencode-go?types=chat",
			"https://pi.dev/api/models/providers/opencode?types=chat",
		]);
		const { outcome, catalog } = await updated.json() as ModelCatalogHttpRefreshResponse;
		assert.equal(outcome, "updated");
		for (const { id, provider } of [go, compatible]) assert.ok(catalog.models.some((m) => m.provider === provider && m.id === id));
		assert.equal(catalog.models.some((m) => m.provider === helium.provider && m.id === helium.id), false);
		const [restoredGo, restoredZen, restoredHelium] = startupModels(scratch, [go, compatible, helium]);
		assert.equal(restoredGo.id, go.id);
		assert.equal(restoredZen.id, compatible.id);
		assert.equal(restoredHelium, null);

		const saved = fs.readFileSync(snapshot, "utf-8");
		malformed = true;
		const failed = await POST();
		assert.equal(failed.status, 502);
		assert.deepEqual(await failed.json(), { error: "Model catalog refresh failed" });
		assert.equal(fs.readFileSync(snapshot, "utf-8"), saved);
		assert.ok(piModels().getModel(go.provider, go.id));
		assert.equal(piModels().getModel(pendingGo.provider, pendingGo.id), undefined);
	} finally {
		delete process.env.OPENCODE_API_KEY;
	}
});
