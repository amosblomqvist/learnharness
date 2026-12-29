import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";

import { CLAUDE_CODE_API, CLAUDE_CODE_PROVIDER } from "./constants.ts";
import { CLAUDE_CODE_MODEL_ALIASES } from "../../core/contracts/claude-code.ts";
import { claudeModels, isClaudeModelName, type ClaudeModelInfo } from "./model-info.ts";

const SHARED_MODEL_FIELDS = {
	api: CLAUDE_CODE_API,
	provider: CLAUDE_CODE_PROVIDER,
	baseUrl: "",
	input: ["text", "image"],
	// Pi-required placeholders, not prices: the CLI's own auth/routing
	// determines charges. Server pricing and the client catalog report unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: true,
	// The CLI has no thinking-off switch; effort low is the floor.
	thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
	contextWindow: 1_000_000,
	maxTokens: 128_000,
} satisfies Omit<Model<Api>, "id" | "name">;

export const CLAUDE_CODE_MODELS: readonly Model<Api>[] = CLAUDE_CODE_MODEL_ALIASES.map(alias => ({ ...SHARED_MODEL_FIELDS, ...alias }));

/** Keep only the levels the CLI listed for this model, if it listed any. */
function withReportedLevels(model: Model<Api>, info: ClaudeModelInfo | undefined): Model<Api> {
	const levels = info?.levels;
	if (!levels) return model;
	const thinkingLevelMap = Object.fromEntries(Object.entries(SHARED_MODEL_FIELDS.thinkingLevelMap)
		.map(([level, effort]) => [level, levels.some((reported) => reported === level) ? effort : null]));
	return { ...model, thinkingLevelMap };
}

/** The fixed aliases, then the other models the installed CLI last reported. */
function listedModels(): Model<Api>[] {
	const reported = claudeModels();
	return [
		...CLAUDE_CODE_MODELS.map((model) => withReportedLevels(model, reported.find((info) => info.id === model.id))),
		...reported.filter((info) => !CLAUDE_CODE_MODELS.some((model) => model.id === info.id))
			.map((info) => withReportedLevels({ ...SHARED_MODEL_FIELDS, id: info.id, name: `Claude ${info.label}` }, info)),
	];
}

/** Run a saved model the CLI hasn't listed, for example right after a restart.
 * The CLI decides whether it is still available. New picks must be listed. */
export function savedClaudeCodeModel(id: string): Model<Api> | undefined {
	return isClaudeModelName(id) ? { ...SHARED_MODEL_FIELDS, id, name: id } : undefined;
}

export function createClaudeCodeProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	const provider = createProvider({
		id: CLAUDE_CODE_PROVIDER,
		name: "Claude Code",
		auth: { apiKey: { name: "Claude Code CLI", resolve: async () => ({ auth: {}, source: "claude CLI" }) } },
		models: CLAUDE_CODE_MODELS,
		api: { stream: streamSimple, streamSimple },
	});
	return { ...provider, getModels: listedModels, getAllModels: listedModels };
}
