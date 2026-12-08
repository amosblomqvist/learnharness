import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import * as cortexkit from "@cortexkit/antigravity-auth-core";

const require = createRequire(import.meta.url);
const { createProvider, PROVIDER_ID, startCallbackServer } = require("../src/agent/antigravity-provider.cjs") as { createProvider: (sdk: Record<string, unknown>, core: Record<string, unknown>) => any; PROVIDER_ID: string; startCallbackServer: (state: string, complete: (code: string, state: string) => unknown, signal: AbortSignal, port?: number) => Promise<{ wait(): Promise<unknown>; port: number; close(): void }> };
async function collect(source: AsyncIterable<any>) { const events = []; for await (const event of source) events.push(event); return events; }
const entry = (displayName: string, extra: object = {}) => ({ displayName, supportsThinking: true, supportsImages: true, maxTokens: 1048576, maxOutputTokens: 262144, ...extra });
const LEVELS = ["low", "medium", "high", "xhigh"];
/** The shape Google returned on 2026-12-04: far more entries than agy offers. */
const RESPONSE = {
	models: {
		...Object.fromEntries(LEVELS.map((level) => [`gemini-4-hydrogen-${level}`, entry(`Gemini 4 Hydrogen (${level})`)])),
		"gemini-4-carbon-disabled": entry("Gemini 4 Carbon", { disabled: true }),
		"gemini-2.5-flash": entry("Gemini 3.5 Flash Lite"),
		"gemini-3.8-flash-tiered": entry("", {}),
		"solo-model": entry("Solo Model (Thinking)", { supportsImages: false, maxTokens: 1000, maxOutputTokens: 100 }),
	},
	agentModelSorts: [{ displayName: "Recommended", groups: [{ modelIds: ["gemini-4-hydrogen-high", "gemini-4-hydrogen-xhigh", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-low", "gemini-4-carbon-disabled", "solo-model"] }] }],
	groupedModels: { "gemini-4-hydrogen": { displayName: "Gemini 4 Hydrogen", supportedThinkingLevels: LEVELS.map((thinkingSuffix) => ({ thinkingSuffix })) } },
};
const HYDROGEN = "antigravity-gemini-4-hydrogen";
const SOLO = "antigravity-solo-model";
const CATALOG = [
	{ id: HYDROGEN, name: "Gemini 4 Hydrogen", input: ["text", "image"], contextWindow: 1048576, maxTokens: 262144, routes: Object.fromEntries(LEVELS.map((level) => [level, `gemini-4-hydrogen-${level}`])) },
	{ id: SOLO, name: "Solo Model", input: ["text"], contextWindow: 1000, maxTokens: 100, modelId: "solo-model" },
];

function fixture() {
	const requests: Array<{ url: string; init: RequestInit }> = [];
	const oauthResult = { type: "success", access: "access-fixture", refresh: "refresh-fixture|project-fixture", expires: 10_000, email: "learner@example.test" };
	const core: Record<string, any> = {
		ANTIGRAVITY_ENDPOINT: "https://daily-cloudcode-pa.googleapis.com",
		ANTIGRAVITY_LOAD_ENDPOINTS: ["https://daily-cloudcode-pa.googleapis.com"],
		authorizeAntigravity: async () => ({ url: "https://accounts.google.com/o/oauth2/v2/auth?state=STATE" }),
		exchangeAntigravity: async () => oauthResult,
		fetchAvailableModels: async () => RESPONSE,
		parseRefreshParts: (refresh: string) => ({ refreshToken: refresh.split("|")[0], projectId: refresh.split("|")[1] }),
		formatRefreshParts: ({ refreshToken, projectId }: { refreshToken: string; projectId?: string }) => `${refreshToken}|${projectId ?? ""}`,
		refreshAntigravityToken: async () => ({ access: "rotated-access", refresh: "rotated-refresh", expires: 20_000 }),
		toGeminiSchema: (schema: unknown) => schema,
		AgyRequestSessionStore: class { beginRequest() { return { session: { conversationId: "conversation-fixture", trajectoryId: "trajectory-fixture" }, timestamp: 1 }; } completeExecution() {} },
		buildAgyAgentRequestMetadata: () => ({ labels: { app: "learnharness" }, sessionId: "session-fixture", requestId: "request-fixture" }),
		orderAgyRequestPayloadInPlace: () => {},
		ensureProjectContext: async () => ({ effectiveProjectId: "project-fixture" }),
		buildAntigravityHarnessUserAgent: () => "fixture-agent",
	};
	const sdk: Record<string, any> = {
		getCurrentSystemPrompt: () => "Tutor system prompt",
		getCurrentTools: () => [],
		createAssistantMessageEventStream,
		calculateCost: () => {},
	};
	const provider = createProvider(sdk, core);
	const models: any[] = provider.filterModels(provider.getModels(), { antigravityCatalog: CATALOG });
	return { provider, core, requests, models };
}

const login = (provider: any) => provider.auth.oauth.login({ signal: new AbortController().signal, notify: () => {}, prompt: async () => "http://localhost:51121/oauth-callback?code=code-fixture&state=STATE" });

test("Antigravity offers only the account's agent models, one entry per model with its thinking levels", async () => {
	const { provider } = fixture();
	assert.deepEqual(provider.getModels(), [], "no bundled model list");
	const credential = await login(provider);
	assert.deepEqual(credential.antigravityCatalog, CATALOG);
	const models = provider.filterModels(provider.getModels(), credential);
	assert.deepEqual(models.map((model: { id: string; name: string }) => [model.id, model.name]), [[HYDROGEN, "Gemini 4 Hydrogen"], [SOLO, "Solo Model"]]);
	assert.deepEqual(getSupportedThinkingLevels(models[0]), LEVELS);
	assert.deepEqual(getSupportedThinkingLevels(models[1]), ["off"]);
	assert.deepEqual([models[0].contextWindow, models[0].maxTokens, models[0].input], [1048576, 262144, ["text", "image"]]);
	assert.deepEqual(models[1].input, ["text"]);
});

test("Antigravity keeps the last known catalog when discovery fails and offers nothing without one", async () => {
	const { provider, core } = fixture();
	for (const failure of [async () => { throw new Error("offline"); }, async () => ({ models: RESPONSE.models })]) {
		core.fetchAvailableModels = failure;
		const fresh = await login(provider);
		assert.equal(fresh.antigravityCatalog, undefined);
		assert.deepEqual(provider.filterModels([], fresh), []);
		const rotated = await provider.auth.oauth.refresh({ ...fresh, antigravityCatalog: CATALOG }, new AbortController().signal);
		assert.deepEqual(rotated.antigravityCatalog, CATALOG);
	}
	assert.deepEqual(provider.filterModels([], { availableModelIds: ["gemini-2.5-flash"] }), [], "legacy raw ID lists are ignored");
});

test("Antigravity OAuth rejects a callback with a foreign state", async () => {
	const { provider, core } = fixture();
	let exchangeCalls = 0;
	core.exchangeAntigravity = async () => { exchangeCalls++; return { type: "success" }; };
	await assert.rejects(provider.auth.oauth.login({ signal: new AbortController().signal, notify: () => {}, prompt: async () => "http://localhost:51121/oauth-callback?code=bad&state=OTHER" }), /state/i);
	assert.equal(exchangeCalls, 0);
});

test("Antigravity local callback validates OAuth state and completes the browser response", async () => {
	const callback = await startCallbackServer("state-fixture", async (code, state) => ({ code, state }), new AbortController().signal, 0);
	try {
		const wrongState = await fetch(`http://127.0.0.1:${callback.port}/oauth-callback?code=bad&state=wrong`);
		assert.equal(wrongState.status, 400);
		const response = await fetch(`http://127.0.0.1:${callback.port}/oauth-callback?code=good&state=state-fixture`);
		assert.equal(response.status, 200);
		assert.match(await response.text(), /Sign-in complete/);
		assert.deepEqual(await callback.wait(), { code: "good", state: "state-fixture" });
	} finally { callback.close(); }
});

test("Antigravity sends the exact catalog ID for the selected thinking level and sends user images", async () => {
	const { provider, models } = fixture();
	const image = { type: "image", mimeType: "image/png", data: "aGVsbG8=" };
	for (const [model, reasoning, expected] of [[models[0], "xhigh", "gemini-4-hydrogen-xhigh"], [models[0], "low", "gemini-4-hydrogen-low"], [models[0], undefined, "gemini-4-hydrogen-medium"], [models[1], undefined, "solo-model"]]) {
		let payload: any;
		const response = new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"Seen."}]},"finishReason":"STOP"}]}}\n\n', { status: 200 });
		await collect(provider.streamSimple(model, {
			messages: [{ role: "user", content: [{ type: "text", text: "Describe this." }, image], timestamp: 1 }],
		}, {
			apiKey: "private-access-token", reasoning,
			fetch: async (_url: string, init: RequestInit) => { payload = JSON.parse(String(init.body)); return response; },
		}));
		assert.equal(payload.model, expected);
		assert.deepEqual(payload.request.contents[0].parts, [{ text: "Describe this." }, { inlineData: { mimeType: "image/png", data: "aGVsbG8=" } }]);
	}
});

test("Antigravity drops provider signatures when replaying another Antigravity model's transcript", async () => {
	const { provider, models } = fixture();
	let payload: any;
	const response = new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"Continued."}]},"finishReason":"STOP"}]}}\n\n', { status: 200 });
	const currentModel = models[0];
	await collect(provider.streamSimple(currentModel, { messages: [
		{ role: "assistant", provider: PROVIDER_ID, model: SOLO, content: [
			{ type: "thinking", thinking: "Prior reasoning", thinkingSignature: "opaque-signature" },
			{ type: "text", text: "Prior answer", textSignature: "opaque-text-signature" },
		], timestamp: 1 },
		{ role: "user", content: "Continue", timestamp: 2 },
	] }, {
		apiKey: "private-access-token",
		fetch: async (_url: string, init: RequestInit) => { payload = JSON.parse(String(init.body)); return response; },
	}));
	assert.deepEqual(payload.request.contents[0], { role: "model", parts: [{ text: "Prior reasoning" }, { text: "Prior answer" }] });
});

test("Antigravity streaming maps system/tools, emits text and usage, and does not retry", async () => {
	const { provider, models } = fixture();
	let payload: any;
	let fetches = 0;
	const response = new Response('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"Tutored."}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":2}}}\n\n', { status: 200, headers: { "content-type": "text/event-stream" } });
	const events = await collect(provider.streamSimple(models[0], {
		systemPrompt: "Tutor system prompt", tools: [{ name: "quiz", description: "Ask learner", parameters: { type: "object", properties: {} } }],
		messages: [{ role: "user", content: "Teach me" , timestamp: 1 }],
	}, {
		apiKey: "private-access-token",
		reasoning: "high",
		fetch: async (url: string, init: RequestInit) => { fetches++; assert.equal(url, "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse"); requestsPush(url, init); return response; },
		onPayload: (value: unknown) => { payload = value; return undefined; },
	}));
	function requestsPush(url: string, init: RequestInit) { assert.match(url, /cloudcode-pa/); assert.equal(init.method, "POST"); }
	assert.equal(fetches, 1);
	assert.equal(payload.model, "gemini-4-hydrogen-high");
	assert.equal(payload.project, "project-fixture");
	assert.equal(payload.request.systemInstruction.parts[0].text, "Tutor system prompt");
	assert.equal(payload.request.tools[0].functionDeclarations[0].name, "quiz");
	const result = events.find((event) => event.type === "done")?.message;
	assert.ok(result);
	assert.ok(events.some((event) => event.type === "text_delta" && event.delta === "Tutored."));
	assert.equal(result.content[0].text, "Tutored.");
	assert.equal(result.usage.input, 8);
	assert.equal(result.usage.output, 2);
});

test("Antigravity streaming reports 429 as an error without retry or fallback", async () => {
	const { provider, models } = fixture();
	let fetches = 0;
	const events = await collect(provider.streamSimple(models[0], { messages: [{ role: "user", content: "Teach me", timestamp: 1 }] }, {
		apiKey: "private-access-token", fetch: async () => { fetches++; return new Response("", { status: 429 }); },
	}));
	assert.equal(fetches, 1);
	const result = events.find((event) => event.type === "error")?.error;
	assert.ok(result);
	assert.equal(result.stopReason, "error");
	assert.match(result.errorMessage ?? "", /429/);
	assert.equal(result.content.length, 0);
});

test("Antigravity preserves tool call IDs and thought signatures when replaying a tool result", async () => {
	const { provider, models } = fixture();
	let payload: any;
	const body = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"quiz","args":{"question":"Why?"},"id":"call-fixture"},"thoughtSignature":"signature-fixture"}]},"finishReason":"STOP"}]}}\n\n';
	const events = await collect(provider.streamSimple(models[0], {
		messages: [
			{ role: "user", content: "Teach me", timestamp: 1 },
			{ role: "assistant", provider: PROVIDER_ID, model: HYDROGEN, content: [{ type: "toolCall", id: "prior-call", name: "quiz", arguments: { question: "Why?" }, thoughtSignature: "prior-signature" }], timestamp: 2 },
			{ role: "toolResult", toolCallId: "prior-call", toolName: "quiz", content: [
				{ type: "text", text: "Learner answer" },
				{ type: "image", mimeType: "image/png", data: "aGVsbG8=" },
			], timestamp: 3 },
		],
	}, { apiKey: "private-access-token", fetch: async () => new Response(body, { status: 200 }), onPayload: (value: unknown) => { payload = value; } }));
	const call = events.find((event) => event.type === "toolcall_end")?.toolCall;
	assert.equal(call?.id, "call-fixture");
	assert.equal(call?.thoughtSignature, "signature-fixture");
	const modelTurn = payload.request.contents.find((item: any) => item.role === "model" && item.parts.some((part: any) => part.functionCall));
	assert.equal(modelTurn.parts[0].functionCall.id, "prior-call");
	assert.equal(modelTurn.parts[0].thoughtSignature, "prior-signature");
	const replay = payload.request.contents.find((item: any) => item.parts.some((part: any) => part.functionResponse));
	assert.equal(replay.role, "model");
	assert.equal(replay.parts[0].functionResponse.id, "prior-call");
	assert.equal(replay.parts[0].functionResponse.response.output, "Learner answer");
	assert.deepEqual(replay.parts[0].functionResponse.parts, [{ inlineData: { mimeType: "image/png", data: "aGVsbG8=" } }]);
});
