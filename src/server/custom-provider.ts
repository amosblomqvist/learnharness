/**
 * The custom OpenAI-compatible endpoint: turns the user's non-secret config
 * (base URL + discovered models) into a pi-ai provider registered in
 * `piModels()`, so its models fill the same slots as any built-in. Keyless
 * local servers work via a placeholder key resolved at request time.
 */

import { createProvider, type Api, type Model, type Provider, type ThinkingLevel, type ThinkingLevelMap } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { configureProviderSource, piModels } from "../agent/models.ts";
import { readSettings } from "../store/settings.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { CUSTOM_PROVIDER_ID } from "../core/settings.ts";
import { customBindingMatches } from "../core/custom-provider-auth.ts";
import { customAuthState, customKeyAuthorized } from "./custom-provider-auth.ts";
import {
	CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW,
	CUSTOM_MODEL_DEFAULT_MAX_TOKENS,
	customProviderName,
	customProviderUsable,
	isCustomProviderId,
	normalizeBaseUrl,
	parseThinkingLevels,
	type CustomModel,
	type CustomModelOverride,
	type CustomProviderSettings,
} from "../core/settings.ts";


/** Placeholder bearer for keyless endpoints (the OpenAI client needs *a* key). */
const KEYLESS_PLACEHOLDER = "not-needed";

/** Narrow an unknown to a plain object (not null, not an array). */
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Install the custom source: every stored endpoint, each with its own
 * authorization. Publication captures a consistent snapshot; an
 * already-started operation cannot acquire a later endpoint's key. No file
 * configuration source exists. An endpoint that stops being usable (deleted,
 * key revoked, URL cleared) is removed from the collection in the same pass,
 * so no stale route survives to answer a request. */
export function installCustomProviderSource(readAuth = customAuthState): void {
	let fingerprint: string | undefined;
	configureProviderSource({
		isCustom: isCustomProviderId,
		sync(models) {
			const stored = readSettings()?.customProviders ?? [];
			const ready: { cp: CustomProviderSettings & { baseUrl: string }; key: string | undefined }[] = [];
			const snapshot: unknown[] = [];
			for (const cp of stored) {
				// Validate the durable nonce/URL/mode before resolving ANY
				// credential. Keyless reads only the nonsecret marker, never a
				// file/env key.
				const auth = readAuth(cp.id, cp.authMode === "apiKey", cp);
				snapshot.push([cp, auth]);
				const usable = customProviderUsable(cp) && auth.readable && customBindingMatches(cp, auth.binding) && (cp.authMode === "keyless" || customKeyAuthorized(cp, auth));
				if (usable) ready.push({ cp, key: auth.key });
			}
			const next = JSON.stringify(snapshot); // Private in-memory fingerprint, never a public revision.
			if (next === fingerprint) return;
			fingerprint = next;
			const live = new Set(ready.map((r) => r.cp.id));
			for (const provider of models.getProviders()) {
				if (isCustomProviderId(provider.id) && !live.has(provider.id)) models.deleteProvider(provider.id);
			}
			for (const { cp, key } of ready) {
				models.setProvider(buildOpenAiCompatibleProvider({
					id: cp.id,
					name: customProviderName(cp),
					baseUrl: cp.baseUrl,
					models: cp.models ?? [],
					overrides: cp.overrides,
					apiKey: key,
				}));
			}
		},
	});
}

/** Is any custom endpoint registered in the collection — or, with an id,
 *  exactly that one? */
export function customProviderAvailable(id?: string): boolean {
	if (id !== undefined) return piModels().getProvider(id) !== undefined;
	return piModels().getProviders().some((p) => isCustomProviderId(p.id));
}

/** Pi's level map for what an endpoint accepts. Each listed level is sent under
 *  its own name, and null hides a level. Pi offers xhigh and max only when a
 *  map names them. Without a list, Pi's standard levels stay. */
function levelMap(levels: CustomModel["thinkingLevels"], canTurnOff: boolean | undefined): ThinkingLevelMap {
	const map: ThinkingLevelMap = levels ? { minimal: null, low: null, medium: null, high: null, xhigh: null, max: null } : {};
	for (const level of levels ?? []) map[level] = level;
	if (canTurnOff) map.off = "none";
	// Keep Off when it is the only choice, because the picker needs one.
	else if (canTurnOff === false && levels?.length !== 0) map.off = null;
	return map;
}

/** Map a discovered model to a pi-ai entry: image→input, reasoning→thinking
 *  levels, context/maxTokens→limits. Resolution ladder (owner, 2026-10-27):
 *  the user's pin wins, then the endpoint's own metadata, then the compiled
 *  default — a local server that says nothing (or says 8k) can be corrected.
 *  baseUrl is stamped per-model. */
function toPiModel(
	model: CustomModel,
	baseUrl: string,
	overrides: Record<string, CustomModelOverride>,
	providerId: string,
): Model<Api> {
	const pin = overrides[model.id];
	const levels = pin?.thinkingLevels?.filter((level) => level !== "off") ?? model.thinkingLevels;
	// A levels pin without "off" still keeps Off hidden for a model that always thinks.
	const canTurnOff = pin?.thinkingLevels ? pin.thinkingLevels.includes("off") || (model.canTurnOff === false ? false : undefined) : model.canTurnOff;
	return {
		id: model.id,
		name: model.id,
		api: "openai-completions",
		provider: providerId,
		baseUrl,
		// Pin wins; else detected from the endpoint's metadata (see
		// detectReasoning). true makes pi-ai send reasoning_effort on the wire;
		// an empty thinkingLevelMap → the default off/minimal/low/medium/high set.
		reasoning: pin?.reasoning ?? Boolean(pin?.thinkingLevels ?? model.reasoning),
		thinkingLevelMap: levelMap(levels, canTurnOff),
		input: model.image ? ["text", "image"] : ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: pin?.context ?? model.context ?? CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW,
		maxTokens: pin?.maxTokens ?? model.maxTokens ?? CUSTOM_MODEL_DEFAULT_MAX_TOKENS,
		type: "chat",
	};
}

/** Pi does not expose its resolved Chat Completions compatibility flags.
 *  Mirror only the custom-URL cases that affect the Off label, not the payload.
 *  Keep in step with pi-ai's detectCompat; Pi still owns all request formatting. */
function piUsesNativeOff(url: string): boolean {
	return url.toLowerCase().includes("deepseek.com") ||
		/openrouter\.ai|api\.z\.ai|open\.bigmodel\.cn|api\.together\.(ai|xyz)|api\.ant-ling\.com/.test(url);
}

function piOmitsGenericEffort(url: string): boolean {
	return /api\.x\.ai|api\.moonshot\.|gateway\.ai\.cloudflare\.com|integrate\.api\.nvidia\.com/.test(url);
}

/** Does Off leave thinking to the custom server instead of sending a control? */
export function offUsesServerDefault(model: Model<Api>): boolean {
	if (model.provider !== CUSTOM_PROVIDER.id) return false;
	if (!model.reasoning) return true;
	const off = model.thinkingLevelMap?.off;
	if (off === null || piUsesNativeOff(model.baseUrl)) return false;
	return off === undefined || piOmitsGenericEffort(model.baseUrl);
}

/** Build an OpenAI-compatible provider from parts. baseUrl must be normalized. */
export function buildOpenAiCompatibleProvider(input: {
	/** The endpoint's id — its models carry it as their provider.
	 *  Defaults to the legacy `custom` id for pre-multi-provider callers. */
	id?: string;
	/** The learner's name for it (the picker's group label). */
	name?: string;
	baseUrl: string;
	models: readonly CustomModel[];
	/** User pins by model id (see CustomModelOverride) — absent = none. */
	overrides?: Record<string, CustomModelOverride>;
	/** Already resolved for this publication; absent means explicit keyless. */
	apiKey?: string;
}): Provider<Api> {
	const overrides = input.overrides ?? {};
	const id = input.id ?? CUSTOM_PROVIDER_ID;
	const name = input.name ?? CUSTOM_PROVIDER.label;
	return createProvider<Api>({
		id,
		name,
		baseUrl: input.baseUrl,
		auth: { apiKey: {
			name: `${name} API key`,
			resolve: async () => ({ auth: { apiKey: input.apiKey ?? KEYLESS_PLACEHOLDER }, source: input.apiKey ? `${name} key` : "keyless" }),
		} },
		models: input.models.map((m) => toPiModel(m, input.baseUrl, overrides, id)),
		api: openAICompletionsApi(),
	});
}

/** Re-sync the provider into piModels() (idempotent): usable → rebuild;
 *  not usable → remove. Never throws. */
export function syncCustomProvider(): void {
	piModels();
}

/** Outcome of a model-discovery probe. `status` is the endpoint's HTTP status
 *  when it answered at all, so callers can tell a rejected key from a missing
 *  model list. */
export type DiscoverResult =
	| { ok: true; models: CustomModel[] }
	| { ok: false; error: string; status?: number; fatal?: boolean };

/** Probe GET {baseUrl}/models for model ids. Scheme validated (http/https
 *  only); keyless endpoints answer without a bearer. Non-2xx or unparseable
 *  body → honest error, never a silent empty list. */
export async function discoverModels(baseUrl: string, apiKey?: string): Promise<DiscoverResult> {
	const base = normalizeBaseUrl(baseUrl);
	if (!base) return { ok: false, error: "Base URL must be a valid http(s) URL" };
	const key = apiKey?.trim();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 15_000);
	try {
		const res = await fetch(`${base}/models`, {
			headers: key ? { authorization: `Bearer ${key}` } : {},
			signal: controller.signal,
			redirect: "manual",
		});
		if (res.status >= 300 && res.status < 400) {
			await res.body?.cancel();
			return { ok: false, error: "Discovery redirects are not allowed", fatal: true };
		}
		if (!res.ok) { await res.body?.cancel(); return { ok: false, error: `Endpoint returned HTTP ${res.status}`, status: res.status }; }
		const body = await readBoundedJson(res, 8 * 1024 * 1024);
		const list = extractModels(body);
		if (list === null) return { ok: false, error: "Endpoint response was not a model list" };
		return { ok: true, models: list };
	} catch (err) {
		return { ok: false, error: err instanceof CustomBodyLimitError ? err.message : controller.signal.aborted ? "Endpoint timed out" : "Discovery request failed", fatal: err instanceof CustomBodyLimitError };
	} finally {
		clearTimeout(timer);
	}
}

/** The connect's model list: what the endpoint advertises, plus every typed id
 *  it does not advertise (at default limits, so the pins can correct them).
 *  Discovered metadata always wins over a typed id of the same name. */
export function mergeManualModels(discovered: readonly CustomModel[], manualIds: readonly string[]): CustomModel[] {
	const byId = new Map(discovered.map((m) => [m.id, m]));
	for (const id of manualIds) if (!byId.has(id)) byId.set(id, { id });
	return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Model rows from a list response ({data:[…]} | {models:[…]} | bare array),
 *  or null if unrecognized. */
function modelRows(body: unknown): unknown[] | null {
	if (Array.isArray(body)) return body;
	if (isRecord(body)) {
		if (Array.isArray(body.data)) return body.data;
		if (Array.isArray(body.models)) return body.models;
	}
	return null;
}

/** Does a /models row advertise image input? Scans the common modality/
 *  capability fields; absent or unrecognized → false (text-only). */
function detectImage(row: Record<string, unknown>): boolean {
	const architecture = isRecord(row.architecture) ? row.architecture : undefined;
	const candidates = [
		architecture?.input_modalities,
		row.input_modalities,
		row.modalities,
		row.supported_modalities,
		row.capabilities,
	];
	for (const c of candidates) {
		if (Array.isArray(c) && c.some((v) => typeof v === "string" && /image|vision/i.test(v))) return true;
	}
	return false;
}

/** Where servers list a model's effort levels in a /models row. To support a
 *  new format, add its path. `reasoning_options` differs in shape and is read
 *  in detectEfforts. */
const EFFORT_PATHS = [
	["reasoning", "supported_efforts"], // OpenRouter, Requesty, Hugging Face, NanoGPT, llama-swap
	["reasoning", "efforts"], // Splash
	["effort", "supported_levels"], // DeepSeek
	["thinking_levels"], // 9Router
	["reasoning_parameters", "efforts"], // Synthetic
	["capabilities", "reasoning", "effort"], // OpenCode Zen
	["model_spec", "capabilities", "reasoningEffortOptions"], // Venice
] as const;

function readEfforts(value: unknown): { levels: ThinkingLevel[]; none: boolean } | undefined {
	if (!Array.isArray(value)) return undefined;
	const levels = parseThinkingLevels(value).filter((level) => level !== "off");
	const none = value.some((name) => typeof name === "string" && name.trim().toLowerCase() === "none");
	// An explicit none-only list is meaningful; a list of unknown names isn't.
	return levels.length || none ? { levels, none } : undefined;
}

/** The first usable effort list in a /models row. */
function detectEfforts(row: Record<string, unknown>): ReturnType<typeof readEfforts> {
	for (const path of EFFORT_PATHS) {
		const value = path.reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), row);
		const efforts = readEfforts(value);
		if (efforts) return efforts;
	}
	// Vercel, and Kilo under `opencode`: [{ type: "toggle" }, { type: "effort", values: [...] }].
	const options = row.reasoning_options ?? (isRecord(row.opencode) ? row.opencode.reasoning_options : undefined);
	for (const option of Array.isArray(options) ? options : []) {
		if (isRecord(option) && option.type === "effort") {
			const efforts = readEfforts(option.values);
			if (efforts) return efforts;
		}
	}
	return undefined;
}

/** Whether discovery reports an explicit Off capability. Pi chooses how to
 *  express Off on the wire, and some servers reject "none". */
function detectCanTurnOff(row: Record<string, unknown>, efforts: ReturnType<typeof readEfforts>): boolean | undefined {
	if (efforts?.none) return true;
	const reasoning = isRecord(row.reasoning) ? row.reasoning : {};
	if (typeof reasoning.mandatory === "boolean") return !reasoning.mandatory; // OpenRouter
	if (typeof reasoning.off === "boolean") return reasoning.off; // Splash
	// DeepSeek documents that it accepts "none" but leaves it out of this list.
	if (isRecord(row.effort) && readEfforts(row.effort.supported_levels)) return true;
	return undefined;
}

/** Does a /models row advertise reasoning? Metadata only — no name guessing,
 *  because a false positive sends reasoning_effort an endpoint will reject.
 *  Trusted signals: an explicit boolean (reasoning / supports_reasoning /
 *  thinking) on the row or its capabilities object, Splash's reasoning.thinks,
 *  or a reasoning token in the capability/parameter lists servers publish
 *  (vLLM + OpenRouter's supported_parameters, capabilities, tags). A reasoning
 *  object alone proves nothing: it can say the model does not think.
 *  Absent or unrecognized → false (thinking stays "off"). */
function detectReasoning(row: Record<string, unknown>): boolean {
	const capabilities = isRecord(row.capabilities) ? row.capabilities : {};
	for (const key of ["reasoning", "supports_reasoning", "thinking"] as const) {
		if (row[key] === true || capabilities[key] === true) return true;
	}
	if (isRecord(row.reasoning) && row.reasoning.thinks === true) return true;
	const architecture = isRecord(row.architecture) ? row.architecture : undefined;
	const candidates = [row.supported_parameters, row.capabilities, row.tags, architecture?.output_modalities];
	return candidates.some(
		(list) =>
			Array.isArray(list) &&
			list.some((v) => typeof v === "string" && (/reasoning/i.test(v) || v.toLowerCase() === "thinking")),
	);
}

/** First positive integer among `keys` on a row (endpoints name limits
 *  inconsistently). */
function firstPositive(row: Record<string, unknown>, keys: readonly string[]): number | undefined {
	for (const key of keys) {
		const value = row[key];
		if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
	}
	return undefined;
}

// Field names seen in the wild for each limit (first valid value wins).
const CONTEXT_KEYS = ["max_input_tokens", "context_length", "context_window", "max_context", "n_ctx", "max_seq_len", "max_position_embeddings"] as const;
const MAX_TOKEN_KEYS = ["max_output_tokens"] as const;
// llama.cpp's llama-server nests the runtime context (per slot) under `meta`.
// Its sibling `n_ctx_train` is the model's training maximum, not what the
// server accepts, so it is deliberately not read.
const META_CONTEXT_KEYS = ["n_ctx"] as const;

/** Pull models from a list response (objects with `id` or bare strings), each
 *  with detected image, reasoning, effort levels + token limits. Null if the shape is unrecognized. */
function extractModels(body: unknown): CustomModel[] | null {
	const rows = modelRows(body);
	if (rows === null) return null;
	if (rows.length > 10_000) throw new CustomBodyLimitError("Model list exceeds 10000 entries");
	const byId = new Map<string, CustomModel>();
	for (const row of rows) {
		if (typeof row === "string") {
			if (row.trim()) byId.set(row, { id: row });
			continue;
		}
		if (isRecord(row) && typeof row.id === "string" && row.id.trim()) {
			const model: CustomModel = { id: row.id };
			if (detectImage(row)) model.image = true;
			const efforts = detectEfforts(row);
			if (efforts || detectReasoning(row)) model.reasoning = true;
			if (efforts) model.thinkingLevels = efforts.levels;
			const canTurnOff = detectCanTurnOff(row, efforts);
			if (model.reasoning && canTurnOff !== undefined) model.canTurnOff = canTurnOff;
			const limit = isRecord(row.limit) ? row.limit : {};
			const context =
				firstPositive(row, CONTEXT_KEYS) ??
				(isRecord(row.meta) ? firstPositive(row.meta, META_CONTEXT_KEYS) : undefined) ??
				firstPositive(limit, ["context"]) ??
				firstPositive(row, ["max_model_len"]); // vLLM/oMLX, only when other context metadata is absent or invalid.
			if (context) model.context = context;
			const maxTokens = firstPositive(row, MAX_TOKEN_KEYS) ?? firstPositive(limit, ["output"]);
			if (maxTokens) model.maxTokens = maxTokens;
			byId.set(row.id, model);
		}
	}
	return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}
