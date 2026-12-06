import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction, type ThinkingLevel } from "@earendil-works/pi-ai";

import { ANTIGRAVITY_API, ANTIGRAVITY_PROVIDER } from "./constants.ts";

/** What every Antigravity model shares; also the shape of a model agy reports for the account. */
export const ANTIGRAVITY_MODEL_FIELDS = {
	api: ANTIGRAVITY_API,
	provider: ANTIGRAVITY_PROVIDER,
	baseUrl: "",
	input: ["text", "image"],
	// Pi-required placeholders, not prices: the CLI's own auth/routing
	// determines charges. Server pricing and the client catalog report unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: true,
	contextWindow: 1_048_576,
	maxTokens: 65_536,
} satisfies Omit<Model<Api>, "id" | "name" | "thinkingLevelMap">;

const FOUR_TIER_THINKING = {
	off: null,
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: null,
} as const;

const THREE_TIER_THINKING = {
	off: null,
	minimal: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: null,
	max: null,
} as const;

const FIXED_THINKING = {
	off: null,
	minimal: null,
	low: null,
	medium: "medium",
	high: null,
	xhigh: null,
	max: null,
} as const;

export const ANTIGRAVITY_MODELS: readonly Model<Api>[] = [
	{ ...ANTIGRAVITY_MODEL_FIELDS, id: "gemini-4-neon", name: "Gemini 4 Neon", thinkingLevelMap: FOUR_TIER_THINKING },
	{ ...ANTIGRAVITY_MODEL_FIELDS, id: "gemini-4-carbon", name: "Gemini 4 Carbon", thinkingLevelMap: THREE_TIER_THINKING },
	{ ...ANTIGRAVITY_MODEL_FIELDS, id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", thinkingLevelMap: FOUR_TIER_THINKING },
	{ ...ANTIGRAVITY_MODEL_FIELDS, id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", thinkingLevelMap: FIXED_THINKING },
	{ ...ANTIGRAVITY_MODEL_FIELDS, id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", thinkingLevelMap: FIXED_THINKING },
	{ ...ANTIGRAVITY_MODEL_FIELDS, id: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)", thinkingLevelMap: FIXED_THINKING },
	{ ...ANTIGRAVITY_MODEL_FIELDS, id: "claude-opus-5-5", name: "Claude Opus 5.5", thinkingLevelMap: THREE_TIER_THINKING, contextWindow: 1_000_000 },
	{ ...ANTIGRAVITY_MODEL_FIELDS, id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", thinkingLevelMap: THREE_TIER_THINKING, contextWindow: 1_000_000 },
];

const TIERED_MODEL_IDS = new Set([
	"gemini-4-neon",
	"gemini-4-carbon",
	"gemini-4-hydrogen",
	"claude-opus-5-5",
	"claude-sonnet-5-5",
]);

const XHIGH_MODEL_IDS = new Set(["gemini-4-neon", "gemini-4-hydrogen"]);

/** Map a LearnHarness (model.id, thinkingLevel) pair to an `agy acp` modelId. */
export function toAcpModelId(modelId: string, level: ThinkingLevel | undefined): string {
	if (!TIERED_MODEL_IDS.has(modelId)) return modelId;
	const suffix = level === "low" || level === "minimal"
		? "low"
		: level === "high"
			? "high"
			: level === "xhigh" || level === "max"
				? (XHIGH_MODEL_IDS.has(modelId) ? "xhigh" : "high")
				: "medium";
	return `${modelId}-${suffix}`;
}

/** `models` is read on every lookup (pi's hot path), so it must not do I/O each time. */
export function createAntigravityProvider(
	streamSimple: StreamFunction<Api, SimpleStreamOptions>,
	models: () => readonly Model<Api>[] = () => ANTIGRAVITY_MODELS,
): Provider {
	const provider = createProvider({
		id: ANTIGRAVITY_PROVIDER,
		name: "Antigravity (ACP)",
		auth: { apiKey: { name: "Antigravity CLI (ACP)", resolve: async () => ({ auth: {}, source: "agy acp" }) } },
		models: ANTIGRAVITY_MODELS,
		api: { stream: streamSimple, streamSimple },
	});
	return { ...provider, getModels: models, getAllModels: models };
}
