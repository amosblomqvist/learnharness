import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Api, Model } from "@earendil-works/pi-ai";
import { openRouterCost } from "@earendil-works/pi-ai/providers/openrouter-api";
import { z } from "zod";

export const OPENROUTER = "openrouter";
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

const API = "openai-completions";
const BASE_URL = "https://openrouter.ai/api/v1";
const CHAT_ENDPOINT = "/api/v1/chat/completions";
const DEFAULT_MAX_TOKENS = 4096;
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

const price = z.string().optional();
const prices = { prompt: price, completion: price, input_cache_read: price, input_cache_write: price };
const limit = z.number().nullish();
const strings = z.array(z.string()).nullish();
const rowSchema = z.object({
	id: z.string().min(1),
	name: z.string().nullish(),
	context_length: limit,
	top_provider: z.object({ context_length: limit, max_completion_tokens: limit }).nullish(),
	architecture: z.object({ input_modalities: strings, output_modalities: strings }).nullish(),
	pricing: z.object({
		...prices,
		overrides: z.array(z.object({
			...prices, min_prompt_tokens: z.number().optional(),
			utc_start: z.any().optional(), utc_end: z.any().optional(), utc_days: z.any().optional(),
		})).optional(),
	}),
	supported_parameters: strings,
	reasoning: z.object({ mandatory: z.boolean().nullish(), supported_efforts: strings }).nullish(),
	endpoints: strings,
});
type Row = z.infer<typeof rowSchema>;

export interface OpenRouterList {
	/** Includes rows that failed to parse, so they don't count as withdrawn. */
	ids: ReadonlySet<string>;
	rows: ReadonlyMap<string, Row>;
}

export function parseOpenRouterList(body: unknown): OpenRouterList {
	const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
	if (!Array.isArray(data)) throw new Error("Invalid OpenRouter model list");
	const ids = new Set<string>();
	const rows = new Map<string, Row>();
	for (const value of data) {
		const id = typeof value === "object" && value !== null ? value.id : undefined;
		if (typeof id === "string") ids.add(id);
		const row = rowSchema.safeParse(value);
		if (row.success) rows.set(row.data.id, row.data);
	}
	// Otherwise every model would look withdrawn.
	if (!rows.size) throw new Error("Invalid OpenRouter model list");
	return { ids, rows };
}

export function withCurrentTerms(model: Model<Api>, row: Row): Model<Api> {
	return {
		...model,
		cost: openRouterCost(row.pricing),
		contextWindow: row.top_provider?.context_length || row.context_length || model.contextWindow,
		maxTokens: row.top_provider?.max_completion_tokens || model.maxTokens,
	};
}

export function newOpenRouterModel(row: Row, bundled: readonly Model<Api>[]): Model<Api> | undefined {
	const parameters = row.supported_parameters ?? [];
	const contextWindow = row.top_provider?.context_length || row.context_length;
	if (!row.endpoints?.includes(CHAT_ENDPOINT) || !parameters.includes("tools")
		|| !row.architecture?.output_modalities?.includes("text") || !contextWindow) return undefined;
	const efforts = row.reasoning?.supported_efforts;
	const thinkingLevelMap = efforts?.length
		? { off: efforts.includes("none") ? "none" : null, ...Object.fromEntries(EFFORTS.map((level) => [level, efforts.includes(level) ? level : null])) }
		: row.reasoning?.mandatory ? { off: null } : undefined;
	const images = row.architecture.input_modalities?.includes("image") ?? false;
	const inputLimits = images ? bundled.find((model) => model.inputLimits)?.inputLimits : undefined;
	return {
		type: "chat", id: row.id, name: row.name?.trim() || row.id,
		provider: OPENROUTER, api: API, baseUrl: BASE_URL,
		reasoning: parameters.includes("reasoning"),
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		input: images ? ["text", "image"] : ["text"],
		...(inputLimits ? { inputLimits } : {}),
		cost: openRouterCost(row.pricing),
		contextWindow,
		maxTokens: row.top_provider?.max_completion_tokens || DEFAULT_MAX_TOKENS,
		compat: bundledVariant(row.id, bundled)?.compat
			?? { thinkingFormat: "openrouter", supportsStrictMode: true, sendSessionAffinityHeaders: true },
	};
}

/** Matches `vendor/model:free` and `vendor/model-1214` to `vendor/model`. */
function bundledVariant(id: string, bundled: readonly Model<Api>[]): Model<Api> | undefined {
	const base = id.replace(/:[\w-]+$/, "");
	const names = [base, base.replace(/-\d{4,8}$/, "")];
	return bundled.find((model) => model.api === API && names.includes(model.id));
}

export interface OpenRouterChanges {
	bundle: string;
	terms: Pick<Model<Api>, "id" | "cost" | "contextWindow" | "maxTokens">[];
	retired: string[];
}

export const bundleHash = (bundled: readonly Model<Api>[]): string =>
	createHash("sha256").update(JSON.stringify(bundled)).digest("hex").slice(0, 16);

export function openRouterChanges(list: OpenRouterList, bundled: readonly Model<Api>[], imported: readonly Model<Api>[]): OpenRouterChanges {
	return {
		bundle: bundleHash(bundled),
		terms: bundled.flatMap((model) => {
			const row = list.rows.get(model.id);
			if (!row) return [];
			const { id, cost, contextWindow, maxTokens } = withCurrentTerms(model, row);
			return isDeepStrictEqual([cost, contextWindow, maxTokens], [model.cost, model.contextWindow, model.maxTokens])
				? [] : [{ id, cost, contextWindow, maxTokens }];
		}),
		// The `auto` alias has no "/" and is never listed.
		retired: [...bundled, ...imported].map(({ id }) => id).filter((id) => id.includes("/") && !list.ids.has(id)),
	};
}
