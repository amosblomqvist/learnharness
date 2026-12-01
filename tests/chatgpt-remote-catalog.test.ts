import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { normalizeContext } from "@earendil-works/pi-ai";
import { AUTH_PROVIDER_ENV_VARS } from "../src/core/auth-keys.ts";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chatgpt-remote-catalog-"));
const authFile = path.join(directory, "auth.json");
const snapshotFile = path.join(directory, "model-catalog.json");
const credsFile = path.join(directory, "chatgpt-credentials.json");

const savedEnv = new Map<string, string | undefined>();
for (const key of ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_DESKTOP_SERVER", "LH_DESKTOP_API_SECRET", ...AUTH_PROVIDER_ENV_VARS]) {
	savedEnv.set(key, process.env[key]);
}

process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = authFile;
delete process.env.LH_DESKTOP_SERVER;
delete process.env.LH_DESKTOP_API_SECRET;
for (const key of AUTH_PROVIDER_ENV_VARS) delete process.env[key];

fs.writeFileSync(authFile, "{}\n", { mode: 0o600 });

const require = createRequire(import.meta.url);
const { SCOPES } = require("../electron/chatgpt.cjs");

function writeChatGPTCredentials(targetPath: string) {
	fs.writeFileSync(
		targetPath,
		JSON.stringify({
			version: 1,
			hostId: "fixture-host",
			allowBackgroundUse: true,
			activeId: "fixture-account",
			registrations: [
				{
					id: "fixture-account",
					clientId: "oaiapp_fixture",
					issuer: "https://auth.openai.com",
					subject: "fixture-subject",
					email: "fixture@example.invalid",
					tokens: {
						accessToken: "fixture-chatgpt-access",
						refreshToken: "fixture-chatgpt-refresh",
						idToken: "fixture-id-token",
						scopes: SCOPES,
						expiresAt: Date.now() + 3_600_000,
					},
				},
			],
		}),
		{ mode: 0o600 },
	);
}

writeChatGPTCredentials(credsFile);

const originalFetch = globalThis.fetch;

const { GET, POST } = await import("../app/api/models/route.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { catalogContextLimits } = await import("../src/server/model-catalog.ts");
const { webSubscriptionOwner } = await import("../src/server/web-subscriptions.ts");
const { piEngineForSpec, piModels } = await import("../src/agent/models.ts");
const { readSettings } = await import("../src/store/settings.ts");

function openaiRow(id: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		name: `pi.dev ${id}`,
		api: "openai-responses",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		input: ["text", "image"],
		reasoning: true,
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
		cost: { input: 2.5, output: 10, cacheRead: 0.25, cacheWrite: 0 },
		contextWindow: 272_000,
		maxTokens: 128_000,
		compat: {
			supportsStrictMode: true,
			supportsOpenAIGrammarTools: true,
			supportsAdditionalTools: true,
			supportsToolSearch: true,
			supportsMidConvoSystemMessages: true,
			supportsExplicitPromptCacheMode: true,
			supportsMidConvoEffort: true,
		},
		...overrides,
	};
}

let accountModels = [
	{ slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol (ChatGPT)", visibility: "list" },
	{ slug: "gpt-future-catalog-sol", display_name: "Future Sol (ChatGPT)", visibility: "list" },
	{ slug: "gpt-future-catalog-astra", display_name: "Future Astra (ChatGPT)", visibility: "list" },
	{ slug: "gpt-future-catalog-unknown", display_name: "Future Unknown (ChatGPT)", visibility: "list" },
	{ slug: "gpt-future-catalog-hidden", display_name: "Future Hidden (ChatGPT)", visibility: "hide" },
];

// Synthetic future IDs must stay outside the bundled catalog as Pi is upgraded.
const defaultPiDevPayload = () => ({
	models: [
		openaiRow("gpt-6.1-sol", { name: "Conflicting pi.dev GPT-6.1 Sol", contextWindow: 999_999 }),
		openaiRow("gpt-future-catalog-sol"),
		openaiRow("gpt-future-catalog-astra"),
		openaiRow("gpt-future-catalog-not-offered"),
		openaiRow("gpt-future-catalog-hidden"),
	],
});

let accountModelsFetches = 0;
let piDevFetches = 0;
let piDevResponder: () => Response | Promise<Response> = () => Response.json(defaultPiDevPayload());
const streamRequests: { url: string; authorization: string | null; body: Record<string, any> }[] = [];

const usage = {
	input_tokens: 10,
	output_tokens: 4,
	total_tokens: 14,
	input_tokens_details: { cached_tokens: 0 },
	output_tokens_details: { reasoning_tokens: 0 },
};

globalThis.fetch = async (input, init) => {
	const req = new Request(input, init);
	if (req.url === "https://api.openai.com/v1/models") {
		accountModelsFetches++;
		return Response.json({ models: accountModels });
	}
	if (req.url === "https://pi.dev/api/models/providers/openai?types=chat") {
		piDevFetches++;
		return piDevResponder();
	}
	if (req.url === "https://api.openai.com/v1/responses") {
		streamRequests.push({
			url: req.url,
			authorization: req.headers.get("authorization"),
			body: JSON.parse(await req.text()),
		});
		const completed = {
			type: "response.completed",
			response: {
				id: "resp_fixture",
				status: "completed",
				output: [{ type: "message", id: "msg_1", status: "completed", role: "assistant", content: [{ type: "output_text", text: "ok", annotations: [] }] }],
				usage,
			},
		};
		return new Response(`data: ${JSON.stringify(completed)}\n\n`, {
			headers: { "content-type": "text/event-stream" },
		});
	}
	if (req.url === "https://auth.openai.com/.well-known/openid-configuration") {
		return new Response(null, { status: 404 });
	}
	assert.fail(`Unexpected network request: ${req.url}`);
};

after(() => {
	webSubscriptionOwner().close();
	globalThis.fetch = originalFetch;
	for (const [key, value] of savedEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(directory, { recursive: true, force: true });
});

function childEnv(dataDir: string, authPath: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, LH_DATA_DIR: dataDir, LH_AUTH_FILE: authPath };
	delete env.LH_DESKTOP_SERVER;
	delete env.LH_DESKTOP_API_SECRET;
	for (const key of AUTH_PROVIDER_ENV_VARS) delete env[key];
	return env;
}

test("Case 1: ChatGPT-only end-to-end refresh, selection, clamping, streaming, cache reuse, and offline restart", async () => {
	// Before refresh: GET /api/models does not contact pi.dev, returns bundled gpt-6.1-sol only.
	for (const id of ["gpt-future-catalog-sol", "gpt-future-catalog-astra"]) {
		assert.equal(piModels().getModel("openai", id), undefined, "refresh fixture must not be bundled");
	}
	const initialRes = await GET();
	assert.equal(initialRes.status, 200);
	assert.equal(piDevFetches, 0);
	const initialCatalog = await initialRes.json();
	assert.equal(initialCatalog.models.some((m: { provider: string }) => m.provider === "openai"), false);
	const initialChatGPTIds = initialCatalog.models
		.filter((m: { provider: string }) => m.provider === "chatgpt")
		.map((m: { id: string }) => m.id);
	assert.deepEqual(initialChatGPTIds, ["gpt-6.1-sol"]);

	// POST /api/models fetches pi.dev once, returns outcome: "updated" and immediately surfaces future models.
	const postRes = await POST();
	assert.equal(postRes.status, 200);
	assert.equal(piDevFetches, 1);
	const postBody = await postRes.json();
	assert.equal(postBody.outcome, "updated");

	const models: any[] = postBody.catalog.models;
	assert.equal(models.some((m) => m.provider === "openai"), false);
	const chatgptModels = models.filter((m) => m.provider === "chatgpt");
	assert.deepEqual(chatgptModels.map((m) => m.id), ["gpt-6.1-sol", "gpt-future-catalog-sol", "gpt-future-catalog-astra"]);

	const futureSol = chatgptModels.find((m) => m.id === "gpt-future-catalog-sol");
	const futureAstra = chatgptModels.find((m) => m.id === "gpt-future-catalog-astra");
	assert.equal(futureSol.name, "Future Sol (ChatGPT)");
	assert.equal(futureAstra.name, "Future Astra (ChatGPT)");
	for (const entry of [futureSol, futureAstra]) {
		assert.deepEqual(entry.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
		assert.equal(entry.contextWindow, 272000);
		assert.equal(entry.supportedLevels.includes("off"), false);
		assert.equal(entry.supportedLevels.includes("minimal"), false);
		assert.deepEqual(entry.supportedLevels, ["low", "medium", "high", "xhigh", "max"]);
	}

	// Excluded models stay excluded; bundled gpt-6.1-sol retains bundled metadata.
	for (const excluded of ["gpt-future-catalog-not-offered", "gpt-future-catalog-unknown", "gpt-future-catalog-hidden"]) {
		assert.equal(chatgptModels.some((m) => m.id === excluded), false);
	}
	const bundled61 = piModels().getModel("openai", "gpt-6.1-sol");
	assert.ok(bundled61);
	assert.equal(bundled61.contextWindow, 272000);
	assert.notEqual(bundled61.name, "Conflicting pi.dev GPT-6.1 Sol");
	const chatgpt61 = chatgptModels.find((m) => m.id === "gpt-6.1-sol");
	assert.equal(chatgpt61.contextWindow, 272000);

	const limits = catalogContextLimits();
	assert.equal(limits.get("chatgpt:gpt-future-catalog-sol"), 272000);
	assert.equal(limits.get("chatgpt:gpt-future-catalog-astra"), 272000);

	// PUT /api/settings/models clamps "off" -> "low".
	const putRes = await PUT(
		new Request("http://localhost/api/settings/models", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ strong: { model: { provider: "chatgpt", id: "gpt-future-catalog-sol" }, thinkingLevel: "off" } }),
		}),
		{ params: Promise.resolve({ section: "models" }) },
	);
	assert.equal(putRes.status, 200);
	const putBody = await putRes.json();
	assert.equal(putBody.settings.models.strong.thinkingLevel, "low");
	assert.equal(readSettings()?.models?.strong?.thinkingLevel, "low");

	// piEngineForSpec streams via chatGPTStream with ChatGPT OAuth even when OPENAI_API_KEY is temporarily set.
	process.env.OPENAI_API_KEY = "sk-fixture-must-never-be-used";
	try {
		streamRequests.length = 0;
		const engine = piEngineForSpec({ provider: "chatgpt", id: "gpt-future-catalog-sol", thinkingLevel: "medium" }, false);
		const result = await engine.streamFn(
			engine.model,
			normalizeContext({
				systemPrompt: "Fixture instructions",
				messages: [{ role: "user", content: "Hello", timestamp: 1 }],
			}),
		).result();
		assert.equal(result.provider, "chatgpt");
		assert.equal(result.stopReason, "stop");
		assert.equal(streamRequests.length, 1);
		assert.equal(streamRequests[0]!.url, "https://api.openai.com/v1/responses");
		assert.equal(streamRequests[0]!.authorization, "Bearer fixture-chatgpt-access");
		assert.equal(streamRequests[0]!.body.model, "gpt-future-catalog-sol");
		assert.equal(streamRequests[0]!.body.reasoning?.effort, "medium");
		assert.equal(streamRequests[0]!.body.store, false);
	} finally {
		delete process.env.OPENAI_API_KEY;
	}

	// Second POST /api/models with unchanged data returns outcome: "unchanged".
	const secondPost = await POST();
	assert.equal(secondPost.status, 200);
	assert.equal((await secondPost.json()).outcome, "unchanged");

	// Account /v1/models subsequently adds gpt-future-catalog-not-offered (already cached in model-catalog.json).
	accountModels = [...accountModels, { slug: "gpt-future-catalog-not-offered", display_name: "Future Not Offered (ChatGPT)", visibility: "list" }];
	const thirdPost = await POST();
	assert.equal(thirdPost.status, 200);
	const thirdBody = await thirdPost.json();
	assert.equal(thirdBody.outcome, "updated");
	assert.equal(
		thirdBody.catalog.models.some((m: { provider: string; id: string }) => m.provider === "chatgpt" && m.id === "gpt-future-catalog-not-offered"),
		true,
	);

	// Offline restart persistence in a fresh child process.
	const child = spawnSync(
		process.execPath,
		[
			"--import",
			"tsx",
			"--input-type=module",
			"-e",
			`
			let piDevCalls = 0;
			globalThis.fetch = async (input) => {
				const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				if (url.startsWith("https://pi.dev")) {
					piDevCalls++;
					throw new Error("offline startup must not fetch pi.dev");
				}
				if (url === "https://api.openai.com/v1/models") {
					return Response.json({ models: ${JSON.stringify(accountModels)} });
				}
				throw new Error("unexpected fetch: " + url);
			};
			const { GET } = await import("./app/api/models/route.ts");
			const { webSubscriptionOwner } = await import("./src/server/web-subscriptions.ts");
			try {
				const res = await GET();
				const body = await res.json();
				console.log(JSON.stringify({ status: res.status, piDevCalls, ids: body.models.filter((m) => m.provider === "chatgpt").map((m) => m.id) }));
			} finally {
				webSubscriptionOwner().close();
			}
			`,
		],
		{ env: childEnv(directory, authFile), encoding: "utf-8", timeout: 15_000 },
	);
	assert.equal(child.status, 0, child.stderr);
	const restarted = JSON.parse(child.stdout);
	assert.equal(restarted.status, 200);
	assert.equal(restarted.piDevCalls, 0);
	assert.equal(restarted.ids.includes("gpt-future-catalog-sol"), true);
	assert.equal(restarted.ids.includes("gpt-future-catalog-astra"), true);
});

test("Case 2: fresh process POST before GET and deduplication when OPENAI_API_KEY is also set", async () => {
	const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chatgpt-fresh-post-"));
	const freshAuth = path.join(freshDir, "auth.json");
	fs.writeFileSync(freshAuth, "{}\n", { mode: 0o600 });
	writeChatGPTCredentials(path.join(freshDir, "chatgpt-credentials.json"));

	try {
		const child = spawnSync(
			process.execPath,
			[
				"--import",
				"tsx",
				"--input-type=module",
				"-e",
				`
				const piDevRow = ${JSON.stringify(openaiRow("gpt-future-catalog-sol"))};
				globalThis.fetch = async (input) => {
					const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
					if (url === "https://pi.dev/api/models/providers/openai?types=chat") {
						return Response.json({ models: [piDevRow] });
					}
					if (url === "https://api.openai.com/v1/models") {
						return Response.json({ models: [{ slug: "gpt-future-catalog-sol", display_name: "Future Sol (Fresh)", visibility: "list" }] });
					}
					throw new Error("unexpected fetch: " + url);
				};
				const { POST } = await import("./app/api/models/route.ts");
				const { webSubscriptionOwner } = await import("./src/server/web-subscriptions.ts");
				try {
					const res = await POST();
					const body = await res.json();
					console.log(JSON.stringify({ status: res.status, outcome: body.outcome, ids: body.catalog.models.filter((m) => m.provider === "chatgpt").map((m) => m.id) }));
				} finally {
					webSubscriptionOwner().close();
				}
				`,
			],
			{ env: childEnv(freshDir, freshAuth), encoding: "utf-8", timeout: 15_000 },
		);
		assert.equal(child.status, 0, child.stderr);
		const freshResult = JSON.parse(child.stdout);
		assert.equal(freshResult.status, 200);
		assert.equal(freshResult.outcome, "updated");
		assert.deepEqual(freshResult.ids, ["gpt-future-catalog-sol"]);
	} finally {
		fs.rmSync(freshDir, { recursive: true, force: true });
	}

	// Deduplication: both OPENAI_API_KEY and ChatGPT connected -> openai shard fetched only once.
	const beforeFetches = piDevFetches;
	process.env.OPENAI_API_KEY = "sk-fixture-dedup-key";
	try {
		const res = await POST();
		assert.equal(res.status, 200);
		assert.equal(piDevFetches - beforeFetches, 1);
	} finally {
		delete process.env.OPENAI_API_KEY;
	}

	// Concurrent POST /api/models shares both the pi.dev fetch and ChatGPT catalog sync.
	const concurrentPiDevBefore = piDevFetches;
	const concurrentAccountBefore = accountModelsFetches;
	const [firstConcurrent, secondConcurrent] = await Promise.all([POST(), POST()]);
	assert.equal(firstConcurrent.status, 200);
	assert.equal(secondConcurrent.status, 200);
	const [firstBody, secondBody] = await Promise.all([firstConcurrent.json(), secondConcurrent.json()]);
	assert.equal(piDevFetches - concurrentPiDevBefore, 1);
	assert.equal(accountModelsFetches - concurrentAccountBefore, 1);
	for (const body of [firstBody, secondBody]) {
		assert.equal(body.catalog.models.some((m: { provider: string; id: string }) => m.provider === "chatgpt" && m.id === "gpt-future-catalog-sol"), true);
	}

	// Desktop IPC syncChatGPTStatus loads status once when connected and caches it.
	const desktopChild = spawnSync(
		process.execPath,
		[
			"--import",
			"tsx",
			"--input-type=module",
			"-e",
			`
			process.env.LH_DESKTOP_SERVER = "1";
			process.env.LH_DESKTOP_API_SECRET = "${"d".repeat(64)}";
			Object.defineProperty(process, "connected", { configurable: true, value: true });
			let statusCalls = 0;
			Object.defineProperty(process, "send", {
				configurable: true,
				value: (message, cb) => {
					if (message?.channel === "lh:chatgpt" && message.op === "status") {
						statusCalls++;
						queueMicrotask(() => {
							process.emit("message", {
								channel: "lh:chatgpt",
								id: message.id,
								op: "status",
								ok: true,
								value: {
									epoch: 1,
									authorityRevision: 1,
									revision: 1,
									status: {
										available: true,
										pending: false,
										allowBackgroundUse: true,
										activeId: "desktop-acc",
										accounts: [{ id: "desktop-acc", email: "desktop@example.invalid", registration: "oaiapp_d", connected: true, planEnabled: true }],
										error: null,
									},
								},
							});
						});
					}
					cb?.();
					return true;
				},
			});
			const { syncChatGPTStatus } = await import("./src/agent/chatgpt-bridge.ts");
			const first = await syncChatGPTStatus();
			const second = await syncChatGPTStatus();
			console.log(JSON.stringify({ first, second, statusCalls }));
			`,
		],
		{ env: childEnv(directory, authFile), encoding: "utf-8", timeout: 15_000 },
	);
	assert.equal(desktopChild.status, 0, desktopChild.stderr);
	assert.deepEqual(JSON.parse(desktopChild.stdout), { first: true, second: true, statusCalls: 1 });
});

test("Case 3: error atomicity preserves cached catalog, and disconnect yields no-providers with zero pi.dev calls", async () => {
	const savedSnapshot = fs.readFileSync(snapshotFile, "utf-8");

	for (const responder of [
		() => new Response(null, { status: 503 }),
		() => Response.json({ models: [openaiRow("gpt-future-catalog-bad", { samplingParams: { temperature: 0.7 } })] }),
	]) {
		piDevResponder = responder;
		const res = await POST();
		assert.equal(res.status, 502);
		assert.equal(fs.readFileSync(snapshotFile, "utf-8"), savedSnapshot);
		const getRes = await GET();
		assert.equal(getRes.status, 200);
		const body = await getRes.json();
		assert.equal(body.models.some((m: { provider: string; id: string }) => m.provider === "chatgpt" && m.id === "gpt-future-catalog-sol"), true);
	}

	piDevResponder = () => Response.json(defaultPiDevPayload());
	await webSubscriptionOwner().control("chatgpt", { op: "disconnect", id: "fixture-account" }, "http://localhost:3000");

	const beforeFetches = piDevFetches;
	const disconnectedPost = await POST();
	assert.equal(disconnectedPost.status, 200);
	assert.equal((await disconnectedPost.json()).outcome, "no-providers");
	assert.equal(piDevFetches, beforeFetches);
});
