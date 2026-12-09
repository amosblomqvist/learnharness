import { createProvider, type Api, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";
import { antigravityModels } from "./catalog.ts";
import { ANTIGRAVITY_PROVIDER } from "./constants.ts";

export function createAntigravityProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	const provider = createProvider({
		id: ANTIGRAVITY_PROVIDER,
		name: "Antigravity (ACP)",
		auth: { apiKey: { name: "Antigravity CLI (ACP)", resolve: async () => ({ auth: {}, source: "agy acp" }) } },
		models: [],
		api: { stream: streamSimple, streamSimple },
	});
	return { ...provider, getModels: antigravityModels, getAllModels: antigravityModels };
}
