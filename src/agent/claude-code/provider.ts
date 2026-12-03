import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";

import { CLAUDE_CODE_ROUTED_PROVIDER } from "../../core/contracts/claude-code.ts";
import { CLAUDE_CODE_API, CLAUDE_CODE_PROVIDER } from "./constants.ts";

/** One Anthropic catalog model as Claude Code serves it: the same id and name,
 *  passed to the CLI as `--model <id>`. */
export function claudeCodeModelFrom(source: Model<Api>): Model<Api> {
	return {
		id: source.id,
		name: source.name,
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
		contextWindow: source.contextWindow,
		maxTokens: source.maxTokens,
	};
}

/** The same exact models as the Anthropic API route, so every Anthropic
 *  model has a Claude Code twin under its own id. */
export const CLAUDE_CODE_MODELS: readonly Model<Api>[] = getBuiltinModels(CLAUDE_CODE_ROUTED_PROVIDER).map(claudeCodeModelFrom);

export function createClaudeCodeProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	return createProvider({
		id: CLAUDE_CODE_PROVIDER,
		name: "Claude Code",
		auth: { apiKey: { name: "Claude Code CLI", resolve: async () => ({ auth: {}, source: "claude CLI" }) } },
		models: CLAUDE_CODE_MODELS,
		api: { stream: streamSimple, streamSimple },
	});
}
