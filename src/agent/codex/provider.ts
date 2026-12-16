import { createProvider, type Api, type Model, type SimpleStreamOptions, type StreamFunction, type ThinkingLevel } from "@earendil-works/pi-ai";
import { localCliOptions } from "../local-cli-options.ts";

export const CODEX_PROVIDER = "codex-cli";
const KEY = Symbol.for("lh.codex.models");
const shared = globalThis as typeof globalThis & { [KEY]?: Model<Api>[] };
export interface CodexModelOffer { model: string; displayName: string; supportedReasoningEfforts: { reasoningEffort: string }[]; inputModalities?: string[]; hidden?: boolean }
export function codexModel(offer: CodexModelOffer): Model<Api> {
	const supported = new Set(offer.supportedReasoningEfforts.map(x => x.reasoningEffort));
	const levels: ThinkingLevel[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
	return { id: offer.model, name: offer.displayName, api: "codex-app-server", provider: CODEX_PROVIDER, baseUrl: "", input: offer.inputModalities?.includes("image") ? ["text", "image"] : ["text"], reasoning: supported.size > 0,
		thinkingLevelMap: { off: supported.has("none") ? "none" : null, ...Object.fromEntries(levels.map(level => [level, supported.has(level) ? level : null])) },
		contextWindow: 200_000, maxTokens: 32_000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}
export function setCodexModels(models: Model<Api>[]): void { shared[KEY] = models; }
export function codexModels(): Model<Api>[] {
	const models = shared[KEY] ?? [];
	const ids = localCliOptions(CODEX_PROVIDER).modelIds ?? [];
	return [...models, ...ids.filter(id => !models.some(m => m.id === id)).map(id => codexModel({ model: id, displayName: id, supportedReasoningEfforts: [] }))];
}
export function createCodexProvider(stream: StreamFunction<Api, SimpleStreamOptions>) {
	return { ...createProvider({ id: CODEX_PROVIDER, name: "Codex CLI", models: [], auth: { apiKey: { name: "Codex CLI", resolve: async () => ({ auth: {}, source: "codex CLI" }) } }, api: { stream, streamSimple: stream } }), getModels: codexModels, getAllModels: codexModels };
}
