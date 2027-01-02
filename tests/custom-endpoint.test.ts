/**
 * Tests for the custom OpenAI-compatible endpoint (custom-endpoint wave).
 * Covers the pure core (normalizeBaseUrl, customProviderUsable, the sanitizer,
 * resolution), the deep server module (provider build + live sync + model
 * discovery incl. image-modality, reasoning detection and the per-model user
 * pins), the pins' strict write-side parser, and the catalog federation row.
 * No network: the discovery probe runs against a stubbed fetch.
 */

import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
	CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW,
	CUSTOM_MODEL_DEFAULT_MAX_TOKENS,
	CUSTOM_MODEL_PIN_FLOOR,
	customProviderUsable,
	normalizeBaseUrl,
	parseModelIds,
	sanitizeCustomModelOverrides,
	sanitizeUserSettings,
} from "../src/core/settings.ts";
import { resolveSettings } from "../src/core/settings-resolution.ts";
import { parseCustomModelOverridesBody } from "../src/server/settings-body.ts";
import { CUSTOM_PROVIDER } from "../src/core/auth-keys.ts";
import {
	buildOpenAiCompatibleProvider,
	discoverModels,
	mergeManualModels,
	offUsesServerDefault,
} from "../src/server/custom-provider.ts";
import { piModels } from "../src/agent/models.ts";
import { getSupportedThinkingLevels, normalizeContext } from "@earendil-works/pi-ai";

// ─── normalizeBaseUrl ────────────────────────────────────────────────────────
describe("normalizeBaseUrl", () => {
	it("drops trailing slashes and keeps the path", () => {
		assert.equal(normalizeBaseUrl("https://host:8000/v1/"), "https://host:8000/v1");
		assert.equal(normalizeBaseUrl("  https://host/v1  "), "https://host/v1");
		assert.equal(normalizeBaseUrl("http://localhost:11434"), "http://localhost:11434");
	});
	it("rejects non-http(s) schemes and junk with empty string", () => {
		assert.equal(normalizeBaseUrl("file:///etc/passwd"), "");
		assert.equal(normalizeBaseUrl("not a url"), "");
		assert.equal(normalizeBaseUrl(""), "");
	});
});

// ─── customProviderUsable ────────────────────────────────────────────────────
describe("customProviderUsable", () => {
	it("is true exactly when a base URL is set (the key is optional)", () => {
		assert.equal(customProviderUsable({ id: "custom", baseUrl: "https://h/v1" }), true);
		assert.equal(customProviderUsable({ id: "custom", baseUrl: "" }), false);
		assert.equal(customProviderUsable({ id: "custom" }), false);
		assert.equal(customProviderUsable(undefined), false);
	});
});

// ─── sanitizer ───────────────────────────────────────────────────────────────
describe("sanitizeUserSettings — customProvider", () => {
	it("keeps the 20-endpoint cap when migrating a legacy endpoint", () => {
		const customProviders = Array.from({ length: 20 }, (_, i) => ({
			id: `custom-${i.toString(16).padStart(8, "0")}`,
			baseUrl: "https://host/v1",
		}));
		assert.equal(sanitizeUserSettings({ customProviders })?.customProviders?.length, 20);
		const migrated = sanitizeUserSettings({ customProviders, customProvider: { baseUrl: "http://legacy/v1" } });
		assert.equal(migrated?.customProviders?.length, 20);
		assert.equal(migrated?.customProviders?.[0]?.id, "custom");
		assert.equal(migrated?.customProviders?.[0]?.baseUrl, "http://legacy/v1");
	});
	it("normalizes the base URL and cleans the model list (trim, dedupe, image flag)", () => {
		const out = sanitizeUserSettings({
			customProvider: {
				baseUrl: "https://host:8000/v1/",
				models: [
					{ id: " llama-3 " }, // trims id; image absent
					{ id: "gpt", image: true },
					{ id: "gpt", image: false }, // dup id wins (last) → image dropped
					{ id: "" }, // dropped: no usable id
					"not-an-object", // dropped
				],
			},
		});
		const cp = out?.customProviders?.[0];
		assert.equal(cp?.baseUrl, "https://host:8000/v1");
		assert.deepEqual(cp?.models, [{ id: "llama-3" }, { id: "gpt" }]);
	});
	it("keeps image:true and drops a non-array models list / invalid base URL", () => {
		const out = sanitizeUserSettings({ customProvider: { baseUrl: "ftp://x", models: "nope" } });
		assert.equal(out?.customProviders?.[0]?.baseUrl, undefined);
		assert.equal(out?.customProviders?.[0]?.models, undefined);
	});
	it("keeps reasoning:true and drops a non-true reasoning flag", () => {
		const out = sanitizeUserSettings({
			customProvider: {
				baseUrl: "https://h/v1",
				models: [{ id: "thinker", reasoning: true }, { id: "plain", reasoning: "yes" }],
			},
		});
		assert.deepEqual(out?.customProviders?.[0]?.models, [{ id: "thinker", reasoning: true }, { id: "plain" }]);
	});
	it("drops unknown-only stored effort arrays without losing explicit Off-only reports", () => {
		const out = sanitizeUserSettings({ customProvider: { models: [
			{ id: "unknown", reasoning: true, thinkingLevels: ["auto", 42] },
			{ id: "empty", reasoning: true, thinkingLevels: [], canTurnOff: true },
			{ id: "off", reasoning: true, thinkingLevels: ["OFF"], canTurnOff: true },
			{ id: "mixed", reasoning: true, thinkingLevels: ["auto", "high"] },
		] } });
		assert.deepEqual(out?.customProviders?.[0]?.models, [
			{ id: "unknown", reasoning: true },
			{ id: "empty", reasoning: true, thinkingLevels: [], canTurnOff: true },
			{ id: "off", reasoning: true, thinkingLevels: [], canTurnOff: true },
			{ id: "mixed", reasoning: true, thinkingLevels: ["high"] },
		]);
	});
});

// ─── per-model pins: the read side + THE prune law ───────────────────────────
describe("sanitizeUserSettings / sanitizeCustomModelOverrides — pins", () => {
	it("keeps all positive integer pins and reasoning:false", () => {
		const out = sanitizeUserSettings({
			customProvider: {
				baseUrl: "https://h/v1",
				overrides: {
					llama: { context: 131072, maxTokens: 8192, reasoning: true },
					qwen: { context: 10 }, // Small positive budgets are preserved.
					quiet: { reasoning: false }, // a real pin, not an absent one
					junk: { context: "big", maxTokens: -1, reasoning: "yes" }, // every field junk
					" ": { context: 4096 }, // no usable id
					nope: "not-an-object",
				},
			},
		});
		assert.deepEqual(out?.customProviders?.[0]?.overrides, {
			llama: { context: 131072, maxTokens: 8192, reasoning: true },
			qwen: { context: 10 },
			quiet: { reasoning: false },
		});
	});
	it("prunes pins for models the endpoint no longer advertises — the single prune law", () => {
		const pins = { a: { context: 32768 }, b: { context: 32768 } };
		assert.deepEqual(Object.keys(sanitizeCustomModelOverrides(pins, ["a"])), ["a"]);
		assert.deepEqual(
			Object.keys(sanitizeCustomModelOverrides(pins)),
			["a", "b"],
			"no liveIds → no prune (that is the routes' call, not the record sanitizer's)",
		);
		assert.deepEqual(sanitizeCustomModelOverrides("nope"), {}, "a non-object map resolves empty");
	});
	it("drops an invalid overrides section from the record entirely", () => {
		const out = sanitizeUserSettings({ customProvider: { baseUrl: "https://h/v1", overrides: "nope" } });
		assert.equal(out?.customProviders?.[0]?.overrides, undefined);
	});
});

// ─── pins: the strict write side (PATCH) ──────────────────────────────────
describe("parseCustomModelOverridesBody — the strict write side", () => {
	it("accepts whole counts at or above the floor and the tri-state reasoning pin", () => {
		const r = parseCustomModelOverridesBody({
			overrides: {
				a: { context: CUSTOM_MODEL_PIN_FLOOR, reasoning: false },
				b: { maxTokens: 8192 },
				c: {}, // an empty pin is legal — the sanitizer drops it on write
			},
		});
		assert.ok(r.ok);
		assert.deepEqual(r.settings, {
			a: { context: CUSTOM_MODEL_PIN_FLOOR, reasoning: false },
			b: { maxTokens: 8192 },
			c: {},
		});
	});
	it("rejects a count under the floor, naming the floor", () => {
		const r = parseCustomModelOverridesBody({ overrides: { a: { context: CUSTOM_MODEL_PIN_FLOOR - 1 } } });
		assert.equal(r.ok, false);
		if (!r.ok) assert.ok(r.error.includes(String(CUSTOM_MODEL_PIN_FLOOR)), r.error);
	});
	it("rejects a fractional count, a non-boolean reasoning, and a missing overrides map", () => {
		assert.equal(parseCustomModelOverridesBody({ overrides: { a: { context: 4096.5 } } }).ok, false);
		assert.equal(parseCustomModelOverridesBody({ overrides: { a: { reasoning: "on" } } }).ok, false);
		assert.equal(parseCustomModelOverridesBody({ overrides: { a: "nope" } }).ok, false);
		assert.equal(parseCustomModelOverridesBody({}).ok, false);
		assert.equal(parseCustomModelOverridesBody(null).ok, false);
	});
});

// ─── resolution ──────────────────────────────────────────────────────────
describe("resolveSettings — customProvider", () => {
	it("resolves an absent section to concrete defaults", () => {
		assert.deepEqual(resolveSettings(null).customProviders, []);
	});
	it("carries stored pins through to the concrete view", () => {
		const resolved = resolveSettings({
			version: 1,
			customProviders: [{ id: "custom", baseUrl: "http://h/v1", models: [{ id: "a" }], overrides: { a: { context: 32768 } } }],
		});
		assert.deepEqual(resolved.customProviders[0]!.overrides, { a: { context: 32768 } });
	});
	it("carries stored manual model ids through to the concrete view", () => {
		const resolved = resolveSettings({
			version: 1,
			customProviders: [{ id: "custom", baseUrl: "http://h/v1", models: [{ id: "a" }], manualModels: ["a"] }],
		});
		assert.deepEqual(resolved.customProviders[0]!.manualModels, ["a"]);
	});
});

describe("manual model ids", () => {
	it("parseModelIds splits a typed list on commas and whitespace, trims and dedupes", () => {
		assert.deepEqual(parseModelIds(" doubao-seed-2.1-pro, kimi-k3.1-pro\nqwen/qwen3-max ,, kimi-k3.1-pro "), [
			"doubao-seed-2.1-pro",
			"kimi-k3.1-pro",
			"qwen/qwen3-max",
		]);
	});
	it("parseModelIds accepts a string array and ignores non-strings and junk", () => {
		assert.deepEqual(parseModelIds(["a", " b ", "", 3, null, "a"]), ["a", "b"]);
		assert.deepEqual(parseModelIds(undefined), []);
		assert.deepEqual(parseModelIds({ id: "a" }), []);
	});
	it("the sanitizer keeps a clean manual list and drops an empty one", () => {
		const kept = sanitizeUserSettings({ version: 1, customProvider: { baseUrl: "http://h/v1", manualModels: [" a ", "a", "b"] } });
		assert.deepEqual(kept?.customProviders?.[0]?.manualModels, ["a", "b"]);
		const dropped = sanitizeUserSettings({ version: 1, customProvider: { baseUrl: "http://h/v1", manualModels: [] } });
		assert.equal(dropped?.customProviders?.[0]?.manualModels, undefined);
	});
	it("mergeManualModels adds typed ids with defaults and never replaces discovered metadata", () => {
		const merged = mergeManualModels([{ id: "b", image: true, context: 65536 }], ["c", "b", "a"]);
		assert.deepEqual(merged, [{ id: "a" }, { id: "b", image: true, context: 65536 }, { id: "c" }]);
	});
	it("mergeManualModels alone builds the list when discovery found nothing", () => {
		assert.deepEqual(mergeManualModels([], ["x"]), [{ id: "x" }]);
	});
});

// ─── provider build + live sync ──────────────────────────────────────────────
describe("buildOpenAiCompatibleProvider / syncCustomProvider", () => {
	after(() => piModels().deleteProvider(CUSTOM_PROVIDER.id));

	it("maps ids to defaults and marks image-capable models image-input", () => {
		const provider = buildOpenAiCompatibleProvider({
			id: "custom",
			name: "Custom endpoint",
			baseUrl: "http://h/v1",
			models: [{ id: "m1" }, { id: "m2", image: true }],
		});
		assert.equal(provider.id, CUSTOM_PROVIDER.id);
		const [m1, m2] = provider.getModels();
		assert.equal(m1!.name, "m1");
		assert.equal(m1!.api, "openai-completions");
		assert.equal(m1!.provider, CUSTOM_PROVIDER.id);
		assert.equal(m1!.baseUrl, "http://h/v1");
		assert.equal(m1!.contextWindow, CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW);
		assert.equal(m1!.maxTokens, CUSTOM_MODEL_DEFAULT_MAX_TOKENS);
		assert.deepEqual(m1!.input, ["text"]); // text-only by default
		assert.deepEqual(m2!.input, ["text", "image"]); // image-capable → Vision-eligible
		assert.equal(m1!.contextWindow, CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW); // no endpoint value → default
		assert.equal(m1!.maxTokens, CUSTOM_MODEL_DEFAULT_MAX_TOKENS);
	});

	it("carries endpoint token limits when present", () => {
		const provider = buildOpenAiCompatibleProvider({
			id: "custom",
			name: "Custom endpoint",
			baseUrl: "http://h/v1",
			models: [{ id: "big", context: 196608, maxTokens: 393216 }],
		});
		const [big] = provider.getModels();
		assert.equal(big!.contextWindow, 196608); // 192k from the endpoint
		assert.equal(big!.maxTokens, 393216);
	});

	it("a user pin beats the endpoint, which beats the compiled default", () => {
		const provider = buildOpenAiCompatibleProvider({
			id: "custom",
			name: "Custom endpoint",
			baseUrl: "http://h/v1",
			models: [{ id: "pinned", context: 32768, maxTokens: 4096 }, { id: "detected", context: 65536 }, { id: "bare" }],
			overrides: { pinned: { context: 131072, maxTokens: 16384 } },
		});
		const [pinned, detected, bare] = provider.getModels();
		assert.equal(pinned!.contextWindow, 131072, "the pin wins over the endpoint's own number");
		assert.equal(pinned!.maxTokens, 16384);
		assert.equal(detected!.contextWindow, 65536, "no pin → the endpoint's value");
		assert.equal(detected!.maxTokens, CUSTOM_MODEL_DEFAULT_MAX_TOKENS, "endpoint silent → the compiled default");
		assert.equal(bare!.contextWindow, CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW);
	});

	it("the thinking pin is tri-state: false beats a detected-true endpoint, true beats silence", () => {
		const provider = buildOpenAiCompatibleProvider({
			id: "custom",
			name: "Custom endpoint",
			baseUrl: "http://h/v1",
			models: [{ id: "liar", reasoning: true }, { id: "silent" }],
			overrides: { liar: { reasoning: false }, silent: { reasoning: true } },
		});
		const [liar, silent] = provider.getModels();
		assert.equal(liar!.reasoning, false, "a server that advertises reasoning but rejects it can be pinned off");
		assert.deepEqual(getSupportedThinkingLevels(liar!), ["off"]);
		assert.equal(silent!.reasoning, true, "LM Studio publishes nothing; the user says otherwise");
		assert.deepEqual(getSupportedThinkingLevels(silent!), ["off", "minimal", "low", "medium", "high"]);
	});

	it("a levels pin replaces the endpoint's list, and leaves Off to the endpoint unless it names it", () => {
		const provider = buildOpenAiCompatibleProvider({
			baseUrl: "http://h/v1",
			models: [
				{ id: "silent" },
				{ id: "reported", reasoning: true, thinkingLevels: ["low"], canTurnOff: true },
				{ id: "always-thinks", reasoning: true, thinkingLevels: ["low"], canTurnOff: false },
			],
			overrides: { silent: { thinkingLevels: ["off", "high", "max"] }, reported: { thinkingLevels: ["high"] }, "always-thinks": { thinkingLevels: ["high"] } },
		});
		const seen = provider.getModels().map((m) => [m.id, getSupportedThinkingLevels(m), m.thinkingLevelMap?.off]);
		assert.deepEqual(seen, [
			["silent", ["off", "high", "max"], "none"],
			["reported", ["off", "high"], undefined],
			["always-thinks", ["high"], null],
		]);
	});

	it("gives a reasoning-capable model the standard thinking levels (others stay \"off\")", () => {
		const provider = buildOpenAiCompatibleProvider({
			id: "custom",
			name: "Custom endpoint",
			baseUrl: "http://h/v1",
			models: [{ id: "thinker", reasoning: true }, { id: "plain" }],
		});
		const [thinker, plain] = provider.getModels();
		assert.equal(thinker!.reasoning, true);
		// No thinkingLevelMap → pi-ai's default set, same as any reasoning model.
		assert.deepEqual(getSupportedThinkingLevels(thinker!), ["off", "minimal", "low", "medium", "high"]);
		assert.equal(plain!.reasoning, false);
		assert.deepEqual(getSupportedThinkingLevels(plain!), ["off"]);
	});

	it("registers the native provider in the shared collection", () => {
		piModels().setProvider(buildOpenAiCompatibleProvider({ id: "custom", name: "Custom endpoint", baseUrl: "http://h/v1", models: [{ id: "live" }] }));
		assert.ok(piModels().getProvider(CUSTOM_PROVIDER.id), "provider registered");
		assert.ok(piModels().getModel(CUSTOM_PROVIDER.id, "live"), "model resolvable");
		piModels().deleteProvider(CUSTOM_PROVIDER.id);
		assert.equal(piModels().getProvider(CUSTOM_PROVIDER.id), undefined, "provider removed");
	});

	// Related to #227: Groq Qwen rejected `developer` (Pi #10741). Pi made
	// `system` the default for non-OpenAI Chat Completions (Pi #12134);
	// LearnHarness picked up that change with Pi 1.7.0 (#1027).
	it("sends a reasoning model's instructions as system, not developer", async () => {
		const models = piModels();
		const systemPrompt = "Extract notes.";
		const context = normalizeContext({ systemPrompt, messages: [{ role: "user", content: "Κεφάλαιο 3", timestamp: 1 }] });
		const assertSystemInstruction = async (model: NonNullable<ReturnType<typeof models.getModel>>) => {
			const label = `${model.provider}/${model.id}`;
			let payload: unknown;
			let fetchAttempted = false;
			const reply = await models.streamSimple(model, context, {
				reasoning: "high",
				apiKey: "test",
				maxRetries: 0,
				fetch: async () => {
					fetchAttempted = true;
					throw new Error("CLOSED: unexpected inference fetch");
				},
				onPayload: (value) => {
					payload = value;
					throw new Error("CLOSED: payload captured");
				},
			}).result();
			assert.equal(fetchAttempted, false, `${label}: payload capture must stop before transport`);
			assert.match(reply.errorMessage ?? "", /CLOSED: payload captured/, label);
			const instruction = (payload as { messages?: { role: string; content: unknown }[] } | undefined)?.messages?.[0];
			assert.equal(instruction?.role, "system", label);
			assert.equal(instruction?.content, systemPrompt, label);
		};
		models.setProvider(buildOpenAiCompatibleProvider({ baseUrl: "http://localhost:8080/v1", models: [{ id: "qwen3", reasoning: true }] }));
		try {
			const custom = models.getModel(CUSTOM_PROVIDER.id, "qwen3")!;
			assert.equal(custom.reasoning, true);
			await assertSystemInstruction(custom);
		} finally {
			models.deleteProvider(CUSTOM_PROVIDER.id);
		}
		const groq = models.getModel("groq", "qwen/qwen3.8-27b");
		assert.ok(groq?.reasoning, "the Groq Qwen model from Pi #10741 is a reasoning model");
		await assertSystemInstruction(groq);
	});
});

// ─── discovery (stubbed fetch) ───────────────────────────────────────────────
describe("discoverModels", () => {
	const realFetch = globalThis.fetch;
	after(() => {
		globalThis.fetch = realFetch;
	});

	function stubFetch(handler: (url: string) => { status: number; body: unknown }) {
		globalThis.fetch = (async (input: unknown) => {
			const res = handler(String(input));
			return new Response(JSON.stringify(res.body), { status: res.status });
		}) as unknown as typeof fetch;
	}

	it("reads OpenAI {data:[{id}]} and Ollama {models:[{id}]} shapes", async () => {
		stubFetch(() => ({ status: 200, body: { data: [{ id: "b" }, { id: "a" }] } }));
		const openai = await discoverModels("http://h/v1");
		assert.ok(openai.ok);
		assert.deepEqual(openai.models, [{ id: "a" }, { id: "b" }]);
		stubFetch(() => ({ status: 200, body: { models: [{ id: "x" }] } }));
		const r = await discoverModels("http://h/v1");
		assert.ok(r.ok && r.models.length === 1 && r.models[0]!.id === "x");
	});
	it("detects image capability from common modality fields", async () => {
		stubFetch(() => ({
			status: 200,
			body: {
				data: [
					{ id: "vision-model", architecture: { input_modalities: ["text", "image"] } },
					{ id: "cap-model", capabilities: ["completion", "vision"] },
					{ id: "text-model", architecture: { input_modalities: ["text"] } },
				],
			},
		}));
		const r = await discoverModels("http://h/v1");
		assert.ok(r.ok);
		const byId = Object.fromEntries(r.models.map((m) => [m.id, Boolean(m.image)]));
		assert.equal(byId["vision-model"], true);
		assert.equal(byId["cap-model"], true);
		assert.equal(byId["text-model"], false);
	});
	it("detects token limits from common metadata fields", async () => {
		stubFetch(() => ({
			status: 200,
			body: {
				data: [
					{ id: "big", max_input_tokens: 196608, max_output_tokens: 393216 },
					{ id: "ctx", context_length: 32768 },
					{ id: "omlx", object: "model", owned_by: "omlx", max_model_len: 1048576 },
					{ id: "plain" },
				],
			},
		}));
		const r = await discoverModels("http://h/v1");
		assert.ok(r.ok);
		const byId = Object.fromEntries(r.models.map((m) => [m.id, m]));
		assert.equal(byId["big"]!.context, 196608);
		assert.equal(byId["big"]!.maxTokens, 393216);
		assert.equal(byId["ctx"]!.context, 32768);
		assert.equal(byId["ctx"]!.maxTokens, undefined);
		assert.deepEqual(byId["omlx"], { id: "omlx", context: 1048576 }, "vLLM/oMLX publish max_model_len as context, not output");
		assert.equal(byId["plain"]!.context, undefined);
	});
	it("uses max_model_len only after valid existing context metadata", async () => {
		const data = [
			{ id: "input", max_input_tokens: 16384, max_model_len: 1048576 },
			{ id: "flat", max_position_embeddings: 32768, max_model_len: 1048576 },
			{ id: "runtime", meta: { n_ctx: 65536 }, max_model_len: 1048576 },
			{ id: "nested", limit: { context: 131072, output: 8192 }, max_model_len: 1048576 },
			{ id: "fallback", max_input_tokens: 0, context_window: "32768", meta: { n_ctx: -1 }, limit: { context: 1.5 }, max_model_len: 1048576, max_output_tokens: 2048 },
			...[-1, 0, 1.5, "1048576", null, true].map((value, i) => ({ id: `invalid-${i}`, max_model_len: value })),
		];
		stubFetch(() => ({ status: 200, body: { data } }));
		const result = await discoverModels("http://h/v1");
		assert.ok(result.ok);
		assert.deepEqual(result.models, [
			{ id: "fallback", context: 1048576, maxTokens: 2048 },
			{ id: "flat", context: 32768 },
			{ id: "input", context: 16384 },
			...Array.from({ length: 6 }, (_, i) => ({ id: `invalid-${i}` })),
			{ id: "nested", context: 131072, maxTokens: 8192 },
			{ id: "runtime", context: 65536 },
		]);
	});
	it("reads nested token limits as independent fallbacks", async () => {
		const limit = { context: 1050000, input: 922000, output: 128000 };
		const data = [
			{ id: "nested", limit },
			{ id: "flat", context_length: 32768, max_output_tokens: 4096, limit },
			{ id: "mixed", meta: { n_ctx: 65536 }, limit },
			{ id: "invalid", limit: { input: 922000, context: -1, output: "128000" } },
		];
		stubFetch(() => ({ status: 200, body: { data } }));
		const result = await discoverModels("http://h/v1");
		assert.ok(result.ok);
		assert.deepEqual(result.models, [
			{ id: "flat", context: 32768, maxTokens: 4096 },
			{ id: "invalid" },
			{ id: "mixed", context: 65536, maxTokens: 128000 },
			{ id: "nested", context: 1050000, maxTokens: 128000 },
		]);
	});
	it("discovered nested limits restore serialized output room while pins still win", async () => {
		stubFetch(() => ({ status: 200, body: { data: [{ id: "gpt-6.1-sol", reasoning: true, limit: { context: 1050000, output: 128000 } }] } }));
		const result = await discoverModels("http://h/v1");
		assert.ok(result.ok);
		const models = piModels();
		const context = normalizeContext({ systemPrompt: "Offline", messages: [{ role: "user", content: "x".repeat(21861), timestamp: 1 }] });
		let fetched = false;
		globalThis.fetch = async () => { fetched = true; throw new Error("CLOSED: unexpected inference fetch"); };
		try {
			for (const [rows, overrides, expected] of [
				[[{ id: "gpt-6.1-sol", reasoning: true }], undefined, 1],
				[result.models, undefined, 128000],
				[result.models, { "gpt-6.1-sol": { context: 32768, maxTokens: 4096 } }, 4096],
			] as const) {
				models.setProvider(buildOpenAiCompatibleProvider({ id: "custom", name: "Custom endpoint", baseUrl: "http://h/v1", models: rows, overrides }));
				let payload: unknown;
				const reply = await models.streamSimple(models.getModel("custom", "gpt-6.1-sol")!, context, {
					reasoning: "high", onPayload: (value) => { payload = value; throw new Error("CLOSED: payload captured"); },
				}).result();
				assert.match(reply.errorMessage ?? "", /CLOSED: payload captured/);
				assert.equal((payload as { max_completion_tokens: number }).max_completion_tokens, expected);
			}
			assert.equal(fetched, false, "serialization stops before any provider request");
		} finally { models.deleteProvider("custom"); }
	});
	it("max_model_len restores output room without raising the output cap or overriding pins", async () => {
		const id = "omlx";
		stubFetch(() => ({ status: 200, body: { data: [{ id, max_model_len: 1048576 }] } }));
		const result = await discoverModels("http://h/v1");
		assert.ok(result.ok);
		const models = piModels();
		const context = normalizeContext({ systemPrompt: "Offline", messages: [{ role: "user", content: "x".repeat(21861), timestamp: 1 }] });
		let fetched = false;
		globalThis.fetch = async () => { fetched = true; throw new Error("CLOSED: unexpected inference fetch"); };
		try {
			for (const [label, rows, pin, expected] of [
				["no metadata", [{ id }], {}, 1],
				["detected context", result.models, {}, CUSTOM_MODEL_DEFAULT_MAX_TOKENS],
				["pinned context", result.models, { context: 8192 }, 1],
				["pinned output", result.models, { maxTokens: 1024 }, 1024],
			] as const) {
				models.setProvider(buildOpenAiCompatibleProvider({ baseUrl: "http://h/v1", models: rows, overrides: { [id]: pin } }));
				let payload: unknown;
				const reply = await models.streamSimple(models.getModel("custom", id)!, context, {
					onPayload: (value) => { payload = value; throw new Error("CLOSED: payload captured"); },
				}).result();
				assert.match(reply.errorMessage ?? "", /CLOSED: payload captured/);
				assert.equal((payload as { max_completion_tokens: number }).max_completion_tokens, expected, label);
			}
			assert.equal(fetched, false, "serialization stops before any provider request");
		} finally { models.deleteProvider("custom"); }
	});
	it("validates nested fields independently and skips invalid higher-priority metadata", async () => {
		const cases: { row: Record<string, unknown>; limits: { context?: number; maxTokens?: number } }[] = [
			{ row: { context_length: 0, meta: { n_ctx: -1 }, max_output_tokens: "4096", limit: { context: 65536, output: 8192 } }, limits: { context: 65536, maxTokens: 8192 } },
			{ row: { max_output_tokens: 4096, limit: { context: 65536, output: 8192 } }, limits: { context: 65536, maxTokens: 4096 } },
			{ row: { limit: { context: 1, output: 1 } }, limits: { context: 1, maxTokens: 1 } },
			{ row: { limit: { input: 922000, output: 8192 } }, limits: { maxTokens: 8192 } },
			...[-1, 0, 1.5, "65536", true, null, [], {}].map((value) => ({ row: { limit: { context: value, output: 8192 } }, limits: { maxTokens: 8192 } })),
			...[-1, 0, 1.5, "8192", true, null, [], {}].map((value) => ({ row: { limit: { context: 65536, output: value } }, limits: { context: 65536 } })),
			...[null, [], [{ context: 65536, output: 8192 }], "limits", 65536].map((limit) => ({ row: { limit }, limits: {} })),
		];
		for (const { row, limits } of cases) {
			stubFetch(() => ({ status: 200, body: { data: [{ id: "fixture", ...row }] } }));
			const result = await discoverModels("http://h/v1");
			assert.ok(result.ok);
			assert.deepEqual(result.models, [{ id: "fixture", ...limits }], JSON.stringify(row));
		}
	});
	it("detects llama.cpp's runtime context from meta.n_ctx, not n_ctx_train", async () => {
		stubFetch(() => ({
			status: 200,
			body: {
				data: [
					{ id: "llamacpp", owned_by: "llamacpp", meta: { n_ctx: 65536, n_ctx_train: 262144, n_vocab: 151936 } },
					{ id: "train-only", owned_by: "llamacpp", meta: { n_ctx_train: 262144 } },
					{ id: "top-level-wins", context_length: 32768, meta: { n_ctx: 65536 } },
				],
			},
		}));
		const r = await discoverModels("http://h/v1");
		assert.ok(r.ok);
		const byId = Object.fromEntries(r.models.map((m) => [m.id, m]));
		assert.equal(byId["llamacpp"]!.context, 65536);
		assert.equal(byId["train-only"]!.context, undefined, "the training maximum is not what the server accepts");
		assert.equal(byId["top-level-wins"]!.context, 32768);
	});
	it("detects reasoning from endpoint metadata only — never from the model name", async () => {
		stubFetch(() => ({
			status: 200,
			body: {
				data: [
					{ id: "vllm-reasoner", supported_parameters: ["temperature", "reasoning", "reasoning_effort"] },
					{ id: "bool-reasoner", reasoning: true },
					{ id: "thinking-flag", thinking: true },
					{ id: "cap-reasoner", capabilities: ["completion", "reasoning"] },
					{ id: "deepseek-r1-distill" }, // a reasoning-sounding NAME, no metadata → stays off
				],
			},
		}));
		const r = await discoverModels("http://h/v1");
		assert.ok(r.ok);
		const byId = Object.fromEntries(r.models.map((m) => [m.id, Boolean(m.reasoning)]));
		assert.equal(byId["vllm-reasoner"], true);
		assert.equal(byId["bool-reasoner"], true);
		assert.equal(byId["thinking-flag"], true);
		assert.equal(byId["cap-reasoner"], true);
		assert.equal(byId["deepseek-r1-distill"], false, "name guessing would risk sending reasoning_effort to a server that rejects it");
	});

	it("offers the effort levels each server lists, in whichever format it uses", async () => {
		const cases: [id: string, row: Record<string, unknown>, levels: string[]][] = [
			["openrouter", { reasoning: { supported_efforts: ["max", "high", "low", "none"] } }, ["off", "low", "high", "max"]],
			["splash", { reasoning: { thinks: true, efforts: ["low", "high", "xhigh"], default: "high", off: true } }, ["off", "low", "high", "xhigh"]],
			["deepseek", { effort: { supported_levels: ["low", "high", "max"], default_level: "high" } }, ["off", "low", "high", "max"]],
			["9router", { capabilities: { reasoning: true }, thinking_levels: ["auto", "none", "minimal", "high"] }, ["off", "minimal", "high"]],
			["vercel", { reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["low", "medium"] }] }, ["off", "low", "medium"]],
			["always-thinks", { reasoning: { supported_efforts: ["high", "low"], mandatory: true } }, ["low", "high"]],
			["no-list", { capabilities: { reasoning: true } }, ["off", "minimal", "low", "medium", "high"]],
			// A reasoning object can say "does not think", and a list can hold only "none".
			["does-not-think", { reasoning: { thinks: false } }, ["off"]],
			["none-only", { reasoning: { supported_efforts: [" NONE "] } }, ["off"]],
			["unknown-reasoning", { reasoning: true, thinking_levels: ["auto", 42] }, ["off", "minimal", "low", "medium", "high"]],
			["unknown-only", { effort: { supported_levels: ["auto", 42] } }, ["off"]],
			["later-usable-list", { reasoning: { supported_efforts: ["auto"] }, thinking_levels: ["high"] }, ["off", "high"]],
		];
		stubFetch(() => ({ status: 200, body: { data: cases.map(([id, row]) => ({ id, ...row })) } }));
		const r = await discoverModels("http://h/v1");
		assert.ok(r.ok);
		const { models } = sanitizeUserSettings({ customProvider: { models: r.models } })!.customProviders![0]!;
		const built = new Map(buildOpenAiCompatibleProvider({ baseUrl: "http://h/v1", models: models! }).getModels().map((m) => [m.id, m]));
		for (const [id, , levels] of cases) assert.deepEqual(getSupportedThinkingLevels(built.get(id)!), levels, id);
		assert.deepEqual(models?.find(model => model.id === "unknown-only"), { id: "unknown-only" });
	});

	it("Off sends none only where the endpoint accepts it", async () => {
		stubFetch(() => ({ status: 200, body: { data: [
			{ id: "accepts", reasoning: { supported_efforts: ["none", "low"] } },
			{ id: "none-only", reasoning: { supported_efforts: ["none"] } },
			{ id: "silent", reasoning: { supported_efforts: ["low"] } },
		] } }));
		const r = await discoverModels("http://h/v1");
		assert.ok(r.ok);
		const provider = buildOpenAiCompatibleProvider({ baseUrl: "http://h/v1", models: r.models });
		const context = normalizeContext({ systemPrompt: "Offline", messages: [{ role: "user", content: "hi", timestamp: 1 }] });
		const sent: Record<string, unknown> = {};
		for (const model of provider.getModels()) {
			await provider.streamSimple(model, context, { apiKey: "x", onPayload: (value) => {
				sent[model.id] = (value as { reasoning_effort?: string }).reasoning_effort;
				throw new Error("captured before any request");
			} }).result();
		}
		assert.deepEqual(sent, { accepts: "none", "none-only": "none", silent: undefined });
	});

	it("reports whether Off sends a control without overriding Pi's native formats or suppression", async () => {
		const context = normalizeContext({ systemPrompt: "Offline", messages: [{ role: "user", content: "hi", timestamp: 1 }] });
		for (const [baseUrl, offPin, reasoning, offDefault, effort, thinking, nativeReasoning] of [
			["https://gateway.invalid/v1", true, "off", false, "none", undefined, undefined],
			["https://gateway.invalid/v1", false, "off", true, undefined, undefined, undefined],
			["https://gateway.invalid/v1", false, "max", true, "max", undefined, undefined],
			["https://api.ant-ling.com/v1", false, "off", false, undefined, { type: "disabled" }, undefined],
			["https://api.deepseek.com/v1", true, "off", false, undefined, { type: "disabled" }, undefined],
			["https://openrouter.ai/api/v1", false, "off", false, undefined, undefined, { effort: "none" }],
			["https://api.x.ai/v1", true, "off", true, undefined, undefined, undefined],
			["https://api.x.ai/v1", true, "max", true, undefined, undefined, undefined],
		] as const) {
			const provider = buildOpenAiCompatibleProvider({ baseUrl, models: [{ id: "fixture" }], overrides: {
				fixture: { thinkingLevels: offPin ? ["off", "max"] : ["max"] },
			} });
			const model = provider.getModels()[0]!;
			let captured: unknown;
			let attemptedFetch = false;
			await provider.streamSimple(model, context, {
				apiKey: "fixture", reasoning: reasoning === "off" ? undefined : reasoning,
				fetch: async () => { attemptedFetch = true; throw new Error("offline fixture"); },
				onPayload: (value) => { captured = value; throw new Error("captured before any request"); },
			}).result();
			assert.equal(attemptedFetch, false, baseUrl);
			assert.ok(captured, baseUrl);
			const payload = captured as Record<string, unknown>;
			assert.deepEqual([offUsesServerDefault(model), payload.reasoning_effort, payload.thinking, payload.reasoning],
				[offDefault, effort, thinking, nativeReasoning], `${baseUrl} with ${reasoning}`);
		}
	});

	it("guards the scheme before any fetch", async () => {
		let called = false;
		globalThis.fetch = (async () => {
			called = true;
			return new Response("{}", { status: 200 });
		}) as unknown as typeof fetch;
		const r = await discoverModels("file:///etc/passwd");
		assert.equal(r.ok, false);
		assert.equal(called, false, "no fetch for a non-http scheme");
	});
	it("reports a non-2xx and an unparseable shape as honest errors", async () => {
		stubFetch(() => ({ status: 500, body: {} }));
		assert.equal((await discoverModels("http://h/v1")).ok, false);
		stubFetch(() => ({ status: 200, body: { unexpected: true } }));
		assert.equal((await discoverModels("http://h/v1")).ok, false);
	});
});
