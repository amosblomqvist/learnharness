import {
	createProvider,
	type Api,
	type Model,
	type Provider,
	type SimpleStreamOptions,
	type StreamFunction,
} from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { CODEX_CLI_PROVIDER } from "./constants.ts";

const ZERO_COST = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function getCodexCliModels(): Model<"openai-codex-responses">[] {
	return getBuiltinModels("openai-codex")
		.filter((model): model is Model<"openai-codex-responses"> => model.api === "openai-codex-responses")
		.map((model) => ({
			...model,
			provider: CODEX_CLI_PROVIDER,
			cost: { ...ZERO_COST },
		}));
}

export function createCodexCliProvider(
	streamFn: StreamFunction<Api, SimpleStreamOptions>,
): Provider {
	const models = getCodexCliModels();
	return createProvider({
		id: CODEX_CLI_PROVIDER,
		name: "Codex CLI OAuth (~/.codex)",
		baseUrl: "https://chatgpt.com/backend-api",
		auth: {
			apiKey: {
				name: "Local Codex OAuth (~/.codex/auth.json)",
				resolve: async () => ({ auth: {}, source: "Local Codex OAuth" }),
			},
		},
		models,
		api: {
			stream: streamFn,
			streamSimple: streamFn,
		},
	});
}
