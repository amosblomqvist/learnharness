// Real LearnHarness route and SDK serializers. No HTTP leaves this test process.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

assert.equal(process.env.NODE_ENV, "test");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-1369-wire-"));
const originalEnv = process.env;
process.env = {
	NODE_ENV: "test",
	HOME: scratch,
	USERPROFILE: scratch,
	LH_DATA_DIR: path.join(scratch, "data"),
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	OPENAI_API_KEY: "sk-offline-decoy-not-the-wire-key",
	DEEPSEEK_API_KEY: "sk-offline-deepseek-wire",
	OPENROUTER_API_KEY: "sk-or-offline-openrouter-wire",
	GROQ_API_KEY: "gsk_offline_groq_fixture_key",
};
// Mistral deliberately uses the actual app-saved key path, not ambient env.
fs.writeFileSync(process.env.LH_AUTH_FILE!, JSON.stringify({ MISTRAL_API_KEY: "offline-mistral-wire-file-key" }));

const fetchOriginal = globalThis.fetch;
const closed: typeof fetch = async () => { throw new Error("Offline fixture: unbound fetch."); };
let dispatch = closed;
globalThis.fetch = (input, init) => dispatch(input, init);
after(() => {
	globalThis.fetch = fetchOriginal;
	process.env = originalEnv;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { piModels } = await import("../src/agent/models.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { readCustomAuth } = await import("../src/store/auth.ts");
const { keyStatuses, saveKey, deleteKey } = await import("../src/server/keys.ts");
const { persistCustomAuth } = await import("../src/server/custom-provider-auth.ts");
const { authorizeFixture } = await import("./helpers/custom-provider-auth.ts");
const { newUserMessage, needsContinuation, pendingQuestionOf, userFacingTextOf } = await import("../src/core/native-messages.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");

const previous = {
	type: "check", nodeId: "parity", question: "Which number is even?",
	options: [{ label: "4", value: "four" }, { label: "5", value: "five" }],
	correctAnswer: "four", explanation: "Four is twice two.",
};
const feedback = "Doubling an integer produces an even number.";
const card = { ...previous, type: "predict", question: "What happens when you double seven?",
	options: [{ label: "14", value: "fourteen" }, { label: "15", value: "fifteen" }],
	correctAnswer: "fourteen", explanation: "Seven plus seven is fourteen." };
const hidden = /NO_QUESTION|Your feedback is already visible/;
const historyMarker = "Prior tool output remains paired.";
function seed(provider: string, model: string) {
	const { id } = chatStore.createChat("Offline completions provider fixture");
	chatStore.saveSettings(id, { model: { provider, id: model } });
	chatStore.saveTree(id, { nodes: [{ id: "parity", title: "Parity" }], edges: [], version: 1 });
	chatStore.saveMessages(id, [
		newUserMessage("Teach me parity."),
		{ ...fauxAssistantMessage(fauxToolCall("probe_done", {}, { id: "probe0001" }), { stopReason: "toolUse" }), id: "prior-probe" },
		{ id: "prior-probe-result", role: "toolResult", toolCallId: "probe0001", toolName: "probe_done",
			content: [{ type: "text", text: historyMarker }], details: { ok: true }, isError: false, timestamp: 1 },
		{ ...fauxAssistantMessage(fauxToolCall("quiz", previous, { id: "previous" }), { stopReason: "toolUse" }), id: "prior-quiz" },
	]);
	return id;
}

async function submit(id: string) {
	const answer = { kind: "quiz", questionText: previous.question, answers: [], dontKnow: true, answeredAt: "2026-01-01T00:00:00Z" };
	const response = await handleChatRequest(new Request("http://fixture.invalid/api/chat", {
		method: "POST", body: JSON.stringify({ chatId: id, input: { type: "answer", toolCallId: "previous", answer } }),
	}));
	const live = runningTurn(id);
	const wire = live ? await new Response(live.subscribe()).text() : "";
	const saved = chatStore.getChat(id)!;
	return { status: response.status, wire, saved, pending: pendingQuestionOf(saved.messages),
		prose: saved.messages.flatMap(m => m.role === "assistant" ? userFacingTextOf(m.content) : []) };
}

type Fixture = "pose" | "decline" | "rate limit" | "foreign tool" | "rotate key" | "remove key" |
	"change endpoint" | "invalidate binding" | "rebind same URL" | "change mode" | "model changed";
function completion(round: number, model: string, fixture: Fixture) {
	if (round > 1 && fixture === "rate limit") return Response.json({ error: { message: "offline test rate limit" } },
		{ status: 429, headers: { "retry-after": "0" } });
	const tool = round > 1 && fixture !== "decline";
	const id = "Fixture" + round;
	const data = [
		{ id, object: "chat.completion.chunk", created: 1, model,
			choices: [{ index: 0, delta: { role: "assistant", ...(tool
				? { tool_calls: [{ index: 0, id: "Next00001", type: "function",
					function: { name: fixture === "foreign tool" ? "plan_init" : "quiz", arguments: JSON.stringify(card) } }] }
				: { content: round === 1 ? feedback : "NO_QUESTION" }) }, finish_reason: null }] },
		{ id, object: "chat.completion.chunk", created: 1, model,
			choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }],
			usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } },
	];
	return new Response(data.map(value => "data: " + JSON.stringify(value) + "\n\n").join("") + "data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } });
}

type WireMessage = { role?: string; content?: unknown; tools?: unknown; tool_call_id?: string; tool_calls?: { id?: string }[] };
type WireBody = { model: string; stream: boolean; store?: boolean; messages: WireMessage[]; tools?: unknown; tool_choice?: unknown; n?: number };
type Trace = { url: string; method: string; auth: string | null; organization: string | null; affinity: string | null; redirect: string; body: WireBody };
function capture(t: TestContext, url: string, response: (round: number) => Response) {
	const trace: Trace[] = [];
	t.after(() => { dispatch = closed; });
	dispatch = async (input, init) => {
		const r = new Request(input, init);
		const body = await r.json() as WireBody;
		trace.push({ url: r.url, method: r.method, auth: r.headers.get("authorization"),
			organization: r.headers.get("openai-organization"), affinity: r.headers.get("x-affinity"), redirect: r.redirect, body });
		if (r.url !== url || r.method !== "POST") throw new Error("Offline fixture: endpoint or method changed.");
		return response(trace.length);
	};
	return trace;
}

function declarations(items: unknown): string[] {
	return Array.isArray(items) ? items.flatMap(tool => tool?.type === "function" && typeof tool.function?.name === "string" ? [tool.function.name] : ["<unexpected tool>"]) : [];
}
function functions(body: WireBody) {
	return [...declarations(body.tools), ...body.messages.flatMap(m => declarations(m.tools))];
}
function assertWire(trace: Trace[], url: string, model: string, key: string, extra: boolean) {
	assert.equal(trace.length, extra ? 2 : 1, "at most one optional HTTP dispatch");
	for (const r of trace) {
		assert.equal(r.url, url);
		assert.equal(r.method, "POST");
		assert.equal(r.auth, "Bearer " + key, "same authority, not the ambient OpenAI decoy");
		assert.equal(r.body.model, model);
		assert.equal(r.body.stream, true);
	}
	const main = trace[0]!;
	assert.ok(functions(main.body).includes("plan_init"), "ordinary tool availability must not regress");
	assert.doesNotMatch(JSON.stringify(main.body), hidden);
	if (!extra) return;
	const optional = trace[1]!;
	assert.equal(optional.redirect, "error");
	assert.equal(optional.affinity, null, "optional Mistral request cannot reuse vendor session affinity");
	assert.equal(optional.body.n === undefined || optional.body.n === 1, true);
	assert.equal(optional.body.store === undefined || optional.body.store === false, true);
	assert.equal(optional.body.tool_choice === undefined || optional.body.tool_choice === "auto", true, "model may decline");
	assert.match(JSON.stringify(optional.body), hidden);
	assert.deepEqual(functions(optional.body), ["quiz"]);
	const resultMessages = (body: WireBody) => body.messages.filter(m => m.role === "tool");
	assert.deepEqual(resultMessages(optional.body), resultMessages(main.body), "private tool narrowing does not alter previous tool results");
	assert.ok(resultMessages(optional.body).some(m => JSON.stringify(m).includes(historyMarker)));
	const posedIds = new Set(optional.body.messages.flatMap(m => (m.tool_calls ?? []).map(call => call.id)));
	assert.ok(resultMessages(optional.body).every(r => posedIds.has(r.tool_call_id)), "tool calls/results remain paired after serializer-specific normalization");
}

function assertSaved(result: Awaited<ReturnType<typeof submit>>, posed: boolean) {
	assert.equal(result.status, 200);
	assert.deepEqual(result.prose, [feedback]);
	assert.equal(!!result.pending, posed);
	if (posed) assert.notEqual(result.pending!.toolCallId, "previous");
	assert.equal(needsContinuation(result.saved.messages), false);
	assert.equal(result.saved.messages.filter(m => m.role === "toolResult" && m.toolCallId === "previous").length, 1);
	assert.doesNotMatch(result.wire + JSON.stringify(result.saved.messages), hidden);
}

const direct = [
	{ provider: "deepseek", model: "deepseek-v4-pro", env: "DEEPSEEK_API_KEY", api: "openai-completions", url: "https://api.deepseek.com/chat/completions" },
	{ provider: "openrouter", model: "z-ai/glm-5.3-flash", env: "OPENROUTER_API_KEY", api: "openai-completions", url: "https://openrouter.ai/api/v1/chat/completions" },
	{ provider: "groq", model: "openai/gpt-oss-20b", env: "GROQ_API_KEY", api: "openai-completions", url: "https://api.groq.com/openai/v1/chat/completions" },
	{ provider: "mistral", model: "mistral-small-latest", env: "MISTRAL_API_KEY", api: "mistral-conversations", url: "https://api.mistral.ai/v1/chat/completions" },
] as const;
for (const spec of direct) {
	for (const mode of ["pose", "decline", "rate limit", "foreign tool", "rotate key", "remove key", "model changed"] as const) {
		test(spec.provider + " real completion payload: " + mode, { timeout: 8000 }, async t => {
			assert.equal(piModels().getModel(spec.provider, spec.model)?.api, spec.api, "uses the registered model, not an injected engine");
			const initial = process.env[spec.env]!;
			assert.equal(keyStatuses().find(k => k.id === spec.env)?.source, spec.provider === "mistral" ? "file" : "env");
			t.after(() => {
				if (spec.provider === "mistral") saveKey(spec.env, initial);
				else process.env[spec.env] = initial;
			});
			const id = seed(spec.provider, spec.model);
			const trace = capture(t, spec.url, round => {
				if (round === 1) {
					if (mode === "rotate key") {
						if (spec.provider === "mistral") saveKey(spec.env, initial + "-changed");
						else process.env[spec.env] = initial + "-changed";
					}
					if (mode === "remove key") {
						if (spec.provider === "mistral") deleteKey(spec.env);
						else delete process.env[spec.env];
					}
					if (mode === "model changed") chatStore.saveSettings(id, { model: { provider: "openai", id: "gpt-4o-mini" } });
				}
				return completion(round, spec.model, mode);
			});
			const result = await submit(id);
			assertWire(trace, spec.url, spec.model, initial, ["pose", "decline", "rate limit", "foreign tool"].includes(mode));
			assertSaved(result, mode === "pose");
		});
	}
	test(spec.provider + " missing API key does not borrow another provider", async t => {
		const initial = process.env[spec.env]!;
		if (spec.provider === "mistral") deleteKey(spec.env);
		else delete process.env[spec.env];
		t.after(() => {
			if (spec.provider === "mistral") saveKey(spec.env, initial);
			else process.env[spec.env] = initial;
		});
		const trace = capture(t, spec.url, () => { throw new Error("must not dispatch"); });
		const result = await submit(seed(spec.provider, spec.model));
		assert.equal(result.status, 503);
		assert.equal(trace.length, 0);
		assert.equal(result.pending?.toolCallId, "previous");
	});
}

const customKey = "sk-fixture-authorized-custom-only-key";
const customBase = "https://api.openai.com/v1";
const customModel = "gpt-4o-mini";
function configure(baseUrl = customBase, mode: "apiKey" | "keyless" = "apiKey") {
	writeSettings({ version: 1, customProvider: authorizeFixture({ baseUrl, authMode: mode, models: [{ id: customModel }] },
		mode === "apiKey" ? customKey : undefined) });
}
for (const mode of ["pose", "decline", "rate limit", "foreign tool", "rotate key", "remove key", "change endpoint", "invalidate binding", "rebind same URL", "change mode"] as const) {
	test("custom file-bound BYOK on the real configured API: " + mode, { timeout: 8000 }, async t => {
		configure();
		const binding = readCustomAuth().binding;
		assert.ok(binding?.fileKeyBaseUrl === customBase && piModels().getModel("custom", customModel)?.api === "openai-completions");
		const id = seed("custom", customModel);
		const trace = capture(t, customBase + "/chat/completions", round => {
			if (round === 1) {
				if (mode === "rotate key") persistCustomAuth(binding, customKey + "-changed");
				if (mode === "remove key") persistCustomAuth(binding, undefined);
				if (mode === "change endpoint") configure("https://api.deepseek.com");
				if (mode === "rebind same URL") configure();
				if (mode === "invalidate binding") persistCustomAuth({ ...binding, id: "f".repeat(32) }, customKey);
				if (mode === "change mode") configure(customBase, "keyless");
			}
			return completion(round, customModel, mode);
		});
		const result = await submit(id);
		assertWire(trace, customBase + "/chat/completions", customModel, customKey, ["pose", "decline", "rate limit", "foreign tool"].includes(mode));
		assertSaved(result, mode === "pose");
	});
}
test("custom keyless placeholder is not BYOK eligibility; normal feedback remains", { timeout: 8000 }, async t => {
	configure(customBase, "keyless");
	const trace = capture(t, customBase + "/chat/completions", round => completion(round, customModel, "pose"));
	const result = await submit(seed("custom", customModel));
	assertWire(trace, customBase + "/chat/completions", customModel, "not-needed", false);
	assertSaved(result, false);
});
test("custom key present but unbound endpoint cannot send even one request", async t => {
	configure();
	const current = readSettings()!;
	writeSettings({ ...current, customProvider: { ...current.customProvider!, baseUrl: "https://changed.fixture.invalid/v1" } });
	const trace = capture(t, customBase + "/chat/completions", () => { throw new Error("must not dispatch"); });
	const result = await submit(seed("custom", customModel));
	assert.equal(result.status, 503);
	assert.equal(trace.length, 0);
	assert.equal(result.pending?.toolCallId, "previous");
});

test("custom key on an unverified compatible proxy permits only the explicitly requested normal feedback", { timeout: 8000 }, async t => {
	const unknown = "https://api.openai.com.unverified.fixture.invalid/v1";
	configure(unknown);
	const trace = capture(t, unknown + "/chat/completions", round => completion(round, customModel, "pose"));
	const result = await submit(seed("custom", customModel));
	assertWire(trace, unknown + "/chat/completions", customModel, customKey, false);
	assertSaved(result, false);
});
test("OpenAI through a distinct custom API key will not submit a second request after organization authority changes", { timeout: 8000 }, async t => {
	configure();
	delete process.env.OPENAI_PROJECT_ID;
	process.env.OPENAI_ORG_ID = "fixture-original-organization";
	t.after(() => { delete process.env.OPENAI_ORG_ID; });
	const trace = capture(t, customBase + "/chat/completions", round => {
		process.env.OPENAI_ORG_ID = "fixture-replacement-organization";
		return completion(round, customModel, "pose");
	});
	const result = await submit(seed("custom", customModel));
	assert.equal(trace[0]?.organization, "fixture-original-organization");
	assertWire(trace, customBase + "/chat/completions", customModel, customKey, false);
	assertSaved(result, false);
});
test("custom redirected primary response never authorizes a follow-up", { timeout: 8000 }, async t => {
	configure();
	const trace = capture(t, customBase + "/chat/completions", round => {
		const response = completion(round, customModel, "pose");
		Object.defineProperties(response, {
			redirected: { value: true },
			url: { value: "https://redirected.fixture.invalid/v1/chat/completions" },
		});
		return response;
	});
	const result = await submit(seed("custom", customModel));
	assertWire(trace, customBase + "/chat/completions", customModel, customKey, false);
	assertSaved(result, false);
});

// HF routes upstream dynamically; NVIDIA is not yet attested as a distinct billing product.
// These negatives describe current admission, not permanent model incompatibility.
const breadth = [
	{ provider: "opencode", model: "amazon-ergo-1.0", env: "OPENCODE_API_KEY", baseUrl: "https://opencode.ai/inference/openai/v1", prefix: "oc_sk_" },
	{ provider: "opencode-go", model: "beam-contributor", env: "OPENCODE_API_KEY", baseUrl: "https://opencode.ai/inference/go/openai/v1", prefix: "oc_sk_", foregroundOnly: true },

	{ provider: "ant-ling", model: "Ling-3.0-flash", env: "ANT_LING_API_KEY", baseUrl: "https://api.ant-ling.com/v1" },
	{ provider: "baseten", model: "deepseek-ai/DeepSeek-V4-Pro-0813", env: "BASETEN_API_KEY", baseUrl: "https://inference.baseten.co/v1" },
	{ provider: "cerebras", model: "gpt-oss-120b", env: "CEREBRAS_API_KEY", baseUrl: "https://api.cerebras.ai/v1" },
	{ provider: "fireworks", model: "accounts/fireworks/models/glm-5p3", env: "FIREWORKS_API_KEY", baseUrl: "https://api.fireworks.ai/inference/v1" },
	{ provider: "huggingface", model: "deepseek-ai/DeepSeek-V3", env: "HF_TOKEN", baseUrl: "https://router.huggingface.co/v1", prefix: "hf_", foregroundOnly: true },
	{ provider: "moonshotai", model: "kimi-k2.6", env: "MOONSHOT_API_KEY", baseUrl: "https://api.moonshot.ai/v1" },
	{ provider: "moonshotai-cn", model: "kimi-k2.6", env: "MOONSHOT_API_KEY", baseUrl: "https://api.moonshot.cn/v1" },
	{ provider: "nvidia", model: "minimaxai/minimax-m3.1-flash", env: "NVIDIA_API_KEY", baseUrl: "https://integrate.api.nvidia.com/v1", prefix: "nvapi-", foregroundOnly: true },
	{ provider: "together", model: "deepseek-ai/DeepSeek-V4.1-Flash", env: "TOGETHER_API_KEY", baseUrl: "https://api.together.ai/v1" },
	{ provider: "xiaomi", model: "mimo-v2.6-flash", env: "XIAOMI_API_KEY", baseUrl: "https://api.xiaomimimo.com/v1" },
	{ provider: "xiaomi-token-plan-sgp", model: "mimo-v2.6-flash", env: "XIAOMI_TOKEN_PLAN_SGP_API_KEY", baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1", foregroundOnly: true },
	{ provider: "qwen-token-plan-individual", model: "deepseek-v4-flash-0731", env: "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY", baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1", foregroundOnly: true },
	{ provider: "kimi-coding", model: "k3", env: "KIMI_API_KEY", baseUrl: "https://api.kimi.com/coding/v1", foregroundOnly: true },
	{ provider: "zai", model: "glm-4.7", env: "ZAI_API_KEY", baseUrl: "https://api.z.ai/api/coding/paas/v4", foregroundOnly: true },
	{ provider: "openrouter", model: "~openai/gpt-mini-latest", env: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api/v1", prefix: "sk-or-", foregroundOnly: true },
];
for (const spec of breadth) {
	test("breadth: " + spec.provider + "/" + spec.model, { timeout: 8000 }, async t => {
		const initial = process.env[spec.env];
		const key = (spec.prefix ?? "fixture-") + "explicit-configured-completions-api-key";
		const saved = saveKey(spec.env, key);
		assert.ok(saved.ok);
		t.after(() => {
			deleteKey(spec.env);
			if (initial === undefined) delete process.env[spec.env];
			else process.env[spec.env] = initial;
		});
		if (initial !== undefined) process.env[spec.env] = key;
		assert.equal(piModels().getModel(spec.provider, spec.model)?.api, "openai-completions");
		const url = spec.baseUrl + "/chat/completions";
		const trace = capture(t, url, round => completion(round, spec.model, "pose"));
		const result = await submit(seed(spec.provider, spec.model));
		assertWire(trace, url, spec.model, key, !spec.foregroundOnly);
		assertSaved(result, !spec.foregroundOnly);
	});
}

function fixtureEnv(t: TestContext, env: Record<string, string>) {
	const entries = Object.entries(env).map(([field, value]) => {
		const previous = process.env[field];
		process.env[field] = value;
		return [field, previous] as const;
	});
	t.after(() => {
		for (const [field, previous] of entries) {
			if (previous === undefined) delete process.env[field];
			else process.env[field] = previous;
		}
	});
}

const azure = {
	provider: "azure", model: "deepseek-v4-pro", deployment: "fixture-azure-v4-deployment",
	key: "fixture-explicit-azure-api-key", resource: "lh-wire-azure-fixture",
} as const;
for (const mode of ["pose", "decline", "rate limit", "rotate key", "rotate resource", "rotate deployment", "different endpoint"] as const) {
	test("Azure Chat Completions validates the actual Bearer-and-deployment request: " + mode, { timeout: 8000 }, async t => {
		fixtureEnv(t, {
			AZURE_OPENAI_API_KEY: azure.key,
			AZURE_OPENAI_RESOURCE_NAME: azure.resource,
			AZURE_OPENAI_API_VERSION: "v1",
			AZURE_OPENAI_BASE_URL: mode === "different endpoint" ? "https://azure-shape.fixture.invalid/openai/v1" : "",
			AZURE_OPENAI_DEPLOYMENT_NAME_MAP: azure.model + "=" + azure.deployment,
		});
		assert.equal(piModels().getModel(azure.provider, azure.model)?.api, "openai-completions");
		const url = (mode === "different endpoint" ? "https://azure-shape.fixture.invalid" : "https://" + azure.resource + ".openai.azure.com") + "/openai/v1/chat/completions";
		const trace = capture(t, url, round => {
			if (round === 1) {
				if (mode === "rotate key") process.env.AZURE_OPENAI_API_KEY = azure.key + "-changed";
				if (mode === "rotate resource") process.env.AZURE_OPENAI_RESOURCE_NAME = azure.resource + "-changed";
				if (mode === "rotate deployment") process.env.AZURE_OPENAI_DEPLOYMENT_NAME_MAP = azure.model + "=another-deployment";
			}
			return completion(round, azure.deployment, mode === "decline" || mode === "rate limit" ? mode : "pose");
		});
		const result = await submit(seed(azure.provider, azure.model));
		assertWire(trace, url, azure.deployment, azure.key, mode === "pose" || mode === "decline" || mode === "rate limit");
		assertSaved(result, mode === "pose");
	});
}

const cf = {
	provider: "cloudflare-workers-ai", model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
	key: "fixture-explicit-cloudflare-workers-api-key", account: "de".repeat(16),
} as const;
for (const mode of ["pose", "decline", "rate limit", "rotate key", "rotate account", "unattested account"] as const) {
	test("Cloudflare Workers AI checks the exact account-only Bearer request: " + mode, { timeout: 8000 }, async t => {
		const account = mode === "unattested account" ? "not-an-attested-account" : cf.account;
		fixtureEnv(t, { CLOUDFLARE_API_KEY: cf.key, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_GATEWAY_ID: "decoy-gateway" });
		assert.equal(piModels().getModel(cf.provider, cf.model)?.api, "openai-completions");
		const url = "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/v1/chat/completions";
		const trace = capture(t, url, round => {
			if (round === 1) {
				if (mode === "rotate key") process.env.CLOUDFLARE_API_KEY = cf.key + "-changed";
				if (mode === "rotate account") process.env.CLOUDFLARE_ACCOUNT_ID = "ab".repeat(16);
			}
			return completion(round, cf.model, mode === "decline" || mode === "rate limit" ? mode : "pose");
		});
		const result = await submit(seed(cf.provider, cf.model));
		assertWire(trace, url, cf.model, cf.key, mode === "pose" || mode === "decline" || mode === "rate limit");
		assertSaved(result, mode === "pose");
	});
}

for (const spec of [
	{ label: "ordinary Z.AI", base: "https://api.z.ai/api/paas/v4", eligible: true },
	{ label: "ordinary Qwen International", base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", eligible: true },
	{ label: "ordinary Qwen China", base: "https://dashscope.aliyuncs.com/compatible-mode/v1", eligible: true },
	{ label: "ordinary Qwen US", base: "https://dashscope-us.aliyuncs.com/compatible-mode/v1", eligible: true },
	{ label: "ordinary Mistral compatible", base: "https://api.mistral.ai/openai/v1", eligible: true },
	{ label: "Z.AI Coding plan", base: "https://api.z.ai/api/coding/paas/v4", eligible: false },
	{ label: "Qwen Token Plan", base: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1", eligible: false },
]) {
	test("custom BYOK distinguishes " + spec.label + " by the vendor route", async t => {
		configure(spec.base);
		const endpoint = spec.base + "/chat/completions";
		const trace = capture(t, endpoint, round => completion(round, customModel, "pose"));
		const result = await submit(seed("custom", customModel));
		assertWire(trace, endpoint, customModel, customKey, spec.eligible);
		assertSaved(result, spec.eligible);
	});
}

const { bindApiLessonFollowUp } = await import("../src/agent/lesson-follow-up-api.ts");
for (const mode of ["same", "other model initially", "new gateway routing", "new service tier"] as const) {
	test("optional wire preserves actual primary model, routing and service tier: " + mode, async () => {
		const model = piModels().getModel("openrouter", "z-ai/glm-5.3-flash")!;
		const url = "https://openrouter.ai/api/v1/chat/completions";
		const route = bindApiLessonFollowUp("openrouter", model);
		let sent = 0;
		const primary = route.observe({fetch: async () => { sent++; return new Response(); }});
		const headers = { authorization: "Bearer " + process.env.OPENROUTER_API_KEY };
		const normal = {
			model: mode === "other model initially" ? "other/model" : model.id,
			provider: { order: ["fixture"], allow_fallbacks: false },
			service_tier: "default",
		};
		await primary.fetch!(url, { method: "POST", headers, body: JSON.stringify(normal) });
		assert.equal(route.allowed(), mode !== "other model initially");
		const candidate = {
			...normal, model: model.id, stream: true, messages: [],
			tools: [{ type: "function", function: { name: "quiz" } }],
			...(mode === "new gateway routing" ? { provider: { order: ["new"], allow_fallbacks: true }, route: "fallback" } : {}),
			...(mode === "new service tier" ? { service_tier: "priority" } : {}),
		};
		const check = route.optional({fetch: async () => { sent++; return new Response(); }}, "quiz", route.allowed);
		const attempted = check.options.fetch!(url, { method: "POST", headers, body: JSON.stringify(candidate) });
		if (mode === "same") await attempted;
		else await assert.rejects(attempted, /no longer authorized/);
		assert.equal(sent, mode === "same" ? 2 : 1);
		assert.equal(check.dispatched(), mode === "same");
	});
}
