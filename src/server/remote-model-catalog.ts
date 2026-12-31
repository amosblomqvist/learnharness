import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { requiresToolCallId, usesGoogleThinkingLevel } from "@earendil-works/pi-ai/api/google-shared";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { hasApi, type Api, type Model } from "@earendil-works/pi-ai";
import { z } from "zod";
import { PATHS } from "../../config.ts";
import { setModelCatalogOverlay } from "../agent/models.ts";
import { AUTH_PROVIDER_KEYS } from "../core/auth-keys.ts";
import type { ModelCatalogRefreshOutcome } from "../core/contracts/models.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { providerKeyPresent } from "./keys.ts";
import { readBoundedJson } from "./custom-provider-body.ts";
import { OPENROUTER, OPENROUTER_MODELS_URL, bundleHash, newOpenRouterModel, openRouterChanges, parseOpenRouterList, withCurrentTerms, type OpenRouterChanges } from "./openrouter-catalog.ts";

const FILE = path.join(/* turbopackIgnore: true */ PATHS.data, "model-catalog.json");
const MAX_SHARD_BYTES = 2 * 1024 * 1024;
const MAX_OPENROUTER_BYTES = 8 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_SHARD_ROWS = 2000;
const REQUEST_TIMEOUT_MS = 10_000;

// Only the picker’s builtin API-key chat providers. Existing dynamic/connected
// routes (e.g. Radius, OAuth, Claude Code and user endpoints) are not pi.dev shards.
const keyProviders = new Set(AUTH_PROVIDER_KEYS.map(({ id }) => id));
const builtins = new Map(builtinProviders().flatMap((provider) => {
	const models = provider.getModels();
	return keyProviders.has(provider.id) && !provider.refreshModels && models.length > 0
		? [[provider.id, models] as const] : [];
}));

const id = z.string().min(1).max(256).regex(/^[\w.~:@-]+(?:\/[\w.~:@-]+)*$/)
	.refine((value) => !value.split("/").some((part) => part === "." || part === ".."));
const rate = z.number().min(0).max(1_000_000);
const rates = z.object({ input: rate, output: rate, cacheRead: rate, cacheWrite: rate });
const tokens = z.number().int().positive().max(100_000_000);
const thinking = z.string().max(32).regex(/^[\w-]*$/).nullable().optional();
const byteLimit = z.number().int().positive().max(1024 ** 3).optional();
const imageDimension = z.number().int().positive().max(8192).optional();
const imageCount = z.number().int().positive().max(10_000).optional();
const cacheSeconds = z.number().positive().max(30 * 24 * 3600).optional();
const rowSchema = z.object({
	type: z.literal("chat").optional(),
	id,
	name: z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]*$/),
	api: z.string(),
	baseUrl: z.string(),
	reasoning: z.boolean(),
	thinkingLevelMap: z.object({ off: thinking, minimal: thinking, low: thinking, medium: thinking, high: thinking, xhigh: thinking, max: thinking }).optional(),
	input: z.array(z.enum(["text", "image"])).min(1).max(2).refine((values) => values.includes("text") && new Set(values).size === values.length),
	inputLimits: z.strictObject({
		maxRequestBytes: byteLimit,
		images: z.strictObject({
			maxPerMessage: imageCount, maxPerRequest: imageCount,
			resize: z.strictObject({ maxWidth: imageDimension, maxHeight: imageDimension, maxBytes: byteLimit, jpegQuality: z.number().int().min(1).max(100).optional() }).optional(),
		}).optional(),
	}).optional(),
	promptCache: z.strictObject({ short: cacheSeconds, long: cacheSeconds }).optional(),
	cost: rates.extend({ tiers: z.array(rates.extend({ inputTokensAbove: tokens })).max(8).optional() }),
	contextWindow: tokens,
	maxTokens: tokens,
});

const termsSchema = rowSchema.pick({ id: true, cost: true, contextWindow: true, maxTokens: true });
const changesSchema = z.object({
	bundle: z.string().max(64), terms: z.array(termsSchema).max(MAX_SHARD_ROWS), retired: z.array(id).max(MAX_SHARD_ROWS * 2),
});

// Pi 1.7.0 wire flags, per transport. Unknown behavior fails closed; the
// descriptors below are bounded values, never arbitrary request arguments.
const flag = z.boolean().optional();
const sessionAffinity = z.enum(["openai", "openai-nosession", "openrouter"]).optional();
const cacheKeyMode = z.enum(["auto", "enabled", "disabled"]).optional();
const commonOpenAI = {
	supportsDeveloperRole: flag, supportsMidConvoSystemMessages: flag, supportsStrictMode: flag,
	supportsOpenAIGrammarTools: flag, supportsLongCacheRetention: flag,
	sessionAffinityFormat: sessionAffinity, promptCacheKeyMode: cacheKeyMode,
};
const completionsCompat = z.strictObject({
	...commonOpenAI,
	supportsStore: flag, supportsReasoningEffort: flag, supportsUsageInStreaming: flag, supportsFinishReason: flag,
	requiresToolResultName: flag, requiresAssistantAfterToolResult: flag, requiresNonNullAssistantContent: flag,
	requiresToolsWithToolHistory: flag, requiresThinkingAsText: flag, requiresReasoningContentOnAssistantMessages: flag,
	maxTokensField: z.enum(["max_tokens", "max_completion_tokens"]).optional(),
	thinkingFormat: z.enum(["openai", "openrouter", "deepseek", "together", "baseten", "zai", "qwen", "chat-template", "qwen-chat-template", "string-thinking", "ant-ling"]).optional(),
	zaiToolStream: flag, supportsThinkingTokenBudget: flag, supportsMidConvoToolAdditions: flag, sendSessionAffinityHeaders: flag,
	thinkingTokenBudgetField: z.enum(["thinking_token_budget", "thinking_budget", "thinking_budget_tokens"]).optional(),
	cacheControlFormat: z.literal("anthropic").optional(),
	vllmPriority: z.number().int().min(-1000).max(1000).optional(),
});
const responsesCompat = z.strictObject({
	...commonOpenAI,
	supportsAdditionalTools: flag, supportsToolSearch: flag, supportsExplicitPromptCacheMode: flag,
	supportsMidConvoEffort: flag, supportsMaxOutputTokens: flag,
	// Present in bundled data for xAI, even though today's Responses adapter ignores it.
	supportsReasoningEffort: flag,
});
const anthropicCompat = z.strictObject({
	forceAdaptiveThinking: flag, supportsTemperature: flag, supportsEagerToolInputStreaming: flag, supportsCacheControlOnTools: flag,
	supportsLongCacheRetention: flag, sendSessionAffinityHeaders: flag, sessionAffinityFormat: z.literal("openrouter").optional(),
	allowEmptySignature: flag, supportsStrictTools: flag, supportsMidConvoEffort: flag,
	supportsMidConvoSystemMessages: flag, supportsMidConvoToolChanges: flag, supportsMessageThreads: flag,
});
const mistralCompat = z.strictObject({ supportsMidConvoSystemMessages: flag, supportsStrictMode: flag });
const googleCompat = z.strictObject({ supportsStrictMode: flag });
const googleFeedCompat = googleCompat.extend({ requiresToolCallId: flag, thinkingConfig: z.enum(["budget", "level"]).optional() });
const bedrockCompat = z.strictObject({ supportsStrictMode: flag, supportsReasoningReplay: flag });
const noCompat = z.strictObject({});

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function catalogRows(body: unknown): unknown[] {
	// Pi 1.5.x accepts an array, a {models:[]} envelope, or an id map.
	const rows = Array.isArray(body) ? body : record(body) ? ("models" in body ? body.models : Object.values(body)) : null;
	if (!Array.isArray(rows) || rows.length > MAX_SHARD_ROWS || !rows.every((row) => record(row) && typeof row.id === "string")) {
		throw new Error("Invalid pi.dev catalog");
	}
	return rows;
}

type CatalogSource = "feed" | "snapshot";

// null means the row is well-formed but needs behavior the shipped Pi cannot provide.
function checkedCompat(model: Model<Api>, baselines: readonly Model<Api>[], raw: unknown, source: CatalogSource): Model<Api>["compat"] | null {
	if (raw === undefined) return undefined;
	const { api } = model;
	if (!record(raw)) throw new Error("Invalid pi.dev model compatibility");
	// Ignore feed-controlled routing/fallback choices. If a thinking format
	// needs a template, accept only an exact profile shipped for this route
	// and pass the bundled copy, never arbitrary feed arguments.
	const { openRouterRouting: _or, vercelGatewayRouting: _vg, allowedFallbackModels: _af, chatTemplateArgs, chatTemplateKwargs, ...claims } = raw;
	switch (api) {
		case "openai-completions": {
			const flags = completionsCompat.parse(claims);
			if (flags.thinkingFormat === "baseten" || flags.thinkingFormat === "chat-template" || chatTemplateArgs !== undefined || chatTemplateKwargs !== undefined) {
				const trusted = baselines.filter((model) => hasApi(model, "openai-completions")).find((model) =>
					model.compat?.thinkingFormat === flags.thinkingFormat
					&& isDeepStrictEqual(model.compat?.chatTemplateArgs, chatTemplateArgs)
					&& isDeepStrictEqual(model.compat?.chatTemplateKwargs, chatTemplateKwargs));
				if (!trusted) throw new Error("Unsupported pi.dev model template");
				return { ...flags, chatTemplateArgs: trusted.compat?.chatTemplateArgs, chatTemplateKwargs: trusted.compat?.chatTemplateKwargs };
			}
			return flags;
		}
		default:
			if (chatTemplateArgs !== undefined || chatTemplateKwargs !== undefined) throw new Error("Unexpected pi.dev model template");
			if (api === "openai-responses" || api === "azure-openai-responses" || api === "openai-codex-responses") return responsesCompat.parse(claims);
			if (api === "anthropic-messages") return anthropicCompat.parse(claims);
			if (api === "mistral-conversations") return mistralCompat.parse(claims);
			if (hasApi(model, "google-generative-ai") || hasApi(model, "google-vertex")) {
				if (source === "snapshot") return googleCompat.parse(claims);
				const { thinkingConfig, requiresToolCallId: toolCallId, ...compat } = googleFeedCompat.parse(claims);
				// Pi 1.10.0 infers these from the ID. Check the claims at ingress,
				// but never write them: a v1 snapshot reader would reject them.
				if (thinkingConfig !== undefined && (thinkingConfig === "level") !== usesGoogleThinkingLevel(model)) return null;
				if (toolCallId !== undefined && toolCallId !== requiresToolCallId(model.id)) return null;
				return compat;
			}
			if (api === "bedrock-converse-stream") return bedrockCompat.parse(claims);
			noCompat.parse(claims);
			return undefined;
	}
}

function checkedModels(provider: string, rows: readonly unknown[], source: CatalogSource): Model<Api>[] {
	const baseline = builtins.get(provider);
	if (!baseline) return [];
	const known = new Set(baseline.map((model) => model.id));
	const seen = new Set<string>();
	const models: Model<Api>[] = [];
	for (const row of rows) {
		if (!record(row) || typeof row.id !== "string") throw new Error("Invalid pi.dev model");
		// Deliberate skips: non-chat kinds, bundled IDs, and routes or Google
		// behaviors the shipped provider cannot use. An eligible but invalid row fails the refresh.
		if (row.type === "image" || row.type === "classifier" || known.has(row.id)) continue;
		if (typeof row.api !== "string" || !row.api || typeof row.baseUrl !== "string" || !row.baseUrl) throw new Error("Invalid pi.dev model route");
		const routes = baseline.filter((model) => model.api === row.api && model.baseUrl === row.baseUrl);
		const route = routes[0];
		if (!route) continue;
		const { id, api: _api, baseUrl: _baseUrl, ...metadata } = rowSchema.parse(row);
		if ((row.provider !== undefined && row.provider !== provider) || seen.has(id) || (route.api === "google-generative-ai" && id.includes(":"))) {
			throw new Error("Invalid pi.dev model identity");
		}
		seen.add(id);
		// Model.samplingParams and its per-level variant allow arbitrary
		// request keys in Pi. Do not silently import models that require them.
		for (const raw of [row.samplingParams, row.samplingParamsByThinkingLevel]) {
			if (raw !== undefined && (!record(raw) || Object.keys(raw).length)) throw new Error("Unsupported pi.dev sampling parameters");
		}
		const model: Model<Api> = {
			...metadata, id, provider, api: route.api, baseUrl: route.baseUrl,
			...(route.headers ? { headers: route.headers } : {}),
		};
		const compat = checkedCompat(model, routes, row.compat, source);
		if (compat !== null) models.push(compat ? { ...model, compat } : model);
	}
	return models;
}

type Catalog = Map<string, readonly Model<Api>[]>;
interface Snapshot { models: Catalog; openRouter?: OpenRouterChanges }
interface State { snapshot: Snapshot; refreshing?: Promise<ModelCatalogRefreshOutcome> }
const STATE_KEY = Symbol.for("lh.remote-model-catalog");
const catalogGlobal = globalThis as typeof globalThis & { [STATE_KEY]?: State };

function restoreChanges(saved: unknown): OpenRouterChanges | undefined {
	const changes = changesSchema.safeParse(saved).data;
	const bundled = builtins.get(OPENROUTER) ?? [];
	if (!changes || changes.bundle === bundleHash(bundled)) return changes;
	// An app update changed the bundled models, so the saved prices may be older.
	const known = new Set(bundled.map((model) => model.id));
	return { bundle: bundleHash(bundled), terms: [], retired: changes.retired.filter((id) => !known.has(id)) };
}

function restoreSnapshot(): Snapshot {
	try {
		if (fs.statSync(FILE).size > MAX_SNAPSHOT_BYTES) return { models: new Map() };
		const saved: unknown = JSON.parse(fs.readFileSync(FILE, "utf-8"));
		if (record(saved) && saved.version === 1 && record(saved.providers)) {
			const models: Catalog = new Map([...builtins.keys()].flatMap((provider) => {
				const rows = saved.providers as Record<string, unknown>;
				const models = Array.isArray(rows[provider]) ? checkedModels(provider, catalogRows(rows[provider]), "snapshot") : [];
				return models.length ? [[provider, models] as const] : [];
			}));
			const openRouter = restoreChanges(saved.openRouter);
			return { models, ...(openRouter ? { openRouter } : {}) };
		}
	} catch { /* Missing/unreadable snapshot: the bundled catalog is still usable. */ }
	return { models: new Map() };
}

function publish({ models, openRouter }: Snapshot): void {
	const overlay: Catalog = new Map(models);
	if (openRouter?.terms.length) {
		const terms = new Map(openRouter.terms.map((row) => [row.id, row]));
		overlay.set(OPENROUTER, [
			...(builtins.get(OPENROUTER) ?? []).flatMap((model) => terms.has(model.id) ? [{ ...model, ...terms.get(model.id) }] : []),
			...(models.get(OPENROUTER) ?? []),
		]);
	}
	setModelCatalogOverlay(overlay);
}

/** Hidden from the menus, but saved selections still resolve. */
export function isRetiredModel(provider: string, id: string): boolean {
	return provider === OPENROUTER && (catalogGlobal[STATE_KEY]?.snapshot.openRouter?.retired.includes(id) ?? false);
}

/** Local file only. Next's server startup restores without checking pi.dev. */
export function initializeModelCatalog(): void {
	if (catalogGlobal[STATE_KEY]) return;
	const snapshot = restoreSnapshot();
	catalogGlobal[STATE_KEY] = { snapshot };
	publish(snapshot);
}

function request(url: URL, signal: AbortSignal): Promise<Response> {
	return fetch(url, {
		cache: "no-store", credentials: "omit", redirect: "error", signal,
		headers: { accept: "application/json" },
	});
}

async function fetchOpenRouter(imported: readonly Model<Api>[], signal: AbortSignal): Promise<{ models: Model<Api>[]; changes: OpenRouterChanges }> {
	const response = await request(new URL(OPENROUTER_MODELS_URL), signal);
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error("OpenRouter model list request failed");
	}
	const list = parseOpenRouterList(await readBoundedJson(response, MAX_OPENROUTER_BYTES));
	const bundled = builtins.get(OPENROUTER) ?? [];
	const known = new Map(imported.map((model) => [model.id, model]));
	const models = [...list.rows.values()].flatMap((row) => {
		const previous = known.get(row.id);
		const model = previous ? withCurrentTerms(previous, row) : newOpenRouterModel(row, bundled);
		// One bad row shouldn't fail the whole refresh.
		try { return model ? checkedModels(OPENROUTER, [model]) : []; }
		catch { return []; }
	});
	const changes = openRouterChanges(list, bundled, imported);
	return { models, changes: { ...changes, terms: changes.terms.filter((terms) => termsSchema.safeParse(terms).success) } };
}

async function fetchShard(provider: string, signal: AbortSignal): Promise<Model<Api>[]> {
	const response = await request(new URL(`https://pi.dev/api/models/providers/${encodeURIComponent(provider)}?types=chat`), signal);
	if (!response.ok) {
		await response.body?.cancel();
		// These are the SDK's unsupported-shard statuses, not a deletion.
		if (response.status === 404 || response.status === 501) return [];
		throw new Error("pi.dev catalog request failed");
	}
	return checkedModels(provider, catalogRows(await readBoundedJson(response, MAX_SHARD_BYTES)), "feed");
}

async function refresh(state: State): Promise<ModelCatalogRefreshOutcome> {
	const configured = AUTH_PROVIDER_KEYS.filter(({ id }) => builtins.has(id) && providerKeyPresent(id));
	if (!configured.length) return "no-providers";
	const controller = new AbortController();
	const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
	try {
		let openRouter = state.snapshot.openRouter;
		const shards = await Promise.all(configured.map(async ({ id }) => {
			if (id !== OPENROUTER) return [id, await fetchShard(id, signal)] as const;
			const { models, changes } = await fetchOpenRouter(state.snapshot.models.get(OPENROUTER) ?? [], signal);
			openRouter = changes;
			return [id, models] as const;
		}));
		signal.throwIfAborted();
		const snapshot: Catalog = new Map(state.snapshot.models);
		for (const [provider, models] of shards) {
			if (!models.length) continue;
			// Keep previously imported IDs if a later feed omits them: saved
			// slot, chat and background pins can still refer to them.
			const merged = new Map(snapshot.get(provider)?.map((model) => [model.id, model]));
			for (const model of models) {
				const previous = merged.get(model.id);
				if (!previous || (previous.api === model.api && previous.baseUrl === model.baseUrl)) merged.set(model.id, model);
			}
			if (merged.size > MAX_SHARD_ROWS) throw new Error("Model catalog exceeds the row limit");
			snapshot.set(provider, [...merged.values()]);
		}
		const encode = ({ models, openRouter }: Snapshot) => JSON.stringify({ version: 1, providers: Object.fromEntries(models), openRouter });
		const next: Snapshot = { models: snapshot, ...(openRouter ? { openRouter } : {}) };
		const text = encode(next);
		if (text === encode(state.snapshot)) return "unchanged";
		if (Buffer.byteLength(text) > MAX_SNAPSHOT_BYTES) throw new Error("Model catalog exceeds the snapshot limit");
		fs.mkdirSync(PATHS.data, { recursive: true });
		writeFileAtomicSync(FILE, text);
		state.snapshot = next;
		publish(next);
		return "updated";
	} finally { controller.abort(); }
}

/** Called exclusively by the manual POST. Concurrent clicks share one fetch. */
export function refreshModelCatalog(): Promise<ModelCatalogRefreshOutcome> {
	initializeModelCatalog();
	const state = catalogGlobal[STATE_KEY]!;
	return state.refreshing ??= refresh(state).finally(() => { state.refreshing = undefined; });
}
