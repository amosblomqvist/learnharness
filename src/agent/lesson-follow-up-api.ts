import { createHash } from "node:crypto";
import type { Api, Model, StreamOptions } from "@earendil-works/pi-ai";

type WireFormat = "responses" | "completions" | "messages" | "generate";
type AuthHeader = "authorization" | "x-api-key" | "x-goog-api-key" | "api-key";
type Target = { url: string; modelId: string };
type LocalKey = { key: string; revision?: string };

interface Route {
	provider: string;
	api: Api;
	baseUrl?: string;
	key: string;
	header?: AuthHeader;
	prefix?: string;
	envScope?: readonly string[];
	confirmEnv?: string;
	wireScope?: readonly string[];
	format: WireFormat;
	path?: string;
	target?: (model: Model<Api>) => Target | undefined;
}

const OPENAI_SCOPE = {
	envScope: ["OPENAI_ORG_ID", "OPENAI_PROJECT_ID"],
	wireScope: ["openai-organization", "openai-project"],
};
const ANTHROPIC_SCOPE = {
	wireScope: ["anthropic-organization-id", "anthropic-workspace-id", "anthropic-version"],
};
const GOOGLE_SCOPE = { wireScope: ["x-goog-user-project", "x-goog-request-params"] };
const chatCompletions = (provider: string, baseUrl: string, key: string, prefix?: string): Route =>
	({ provider, baseUrl, key, prefix, api: "openai-completions", format: "completions", path: "/chat/completions" });

// Each row identifies a credential product AND a serializer on its official
// API origin. A catalog entry or an API-shaped endpoint is not authorization.
// Do not match CLI, user-login, coding-plan or unverified gateway connections.
const ROUTES = {
	openai: { ...OPENAI_SCOPE, provider: "openai", api: "openai-responses", format: "responses", baseUrl: "https://api.openai.com/v1", path: "/responses", key: "OPENAI_API_KEY", prefix: "sk-" },
	xai: { provider: "xai", api: "openai-responses", format: "responses", baseUrl: "https://api.x.ai/v1", path: "/responses", key: "XAI_API_KEY", prefix: "xai-" },
	openaiChat: { ...chatCompletions("openai", "https://api.openai.com/v1", "OPENAI_API_KEY", "sk-"), ...OPENAI_SCOPE },
	xaiChat: chatCompletions("xai", "https://api.x.ai/v1", "XAI_API_KEY", "xai-"),
	anthropic: { ...ANTHROPIC_SCOPE, provider: "anthropic", api: "anthropic-messages", format: "messages", baseUrl: "https://api.anthropic.com", path: "/v1/messages?beta=true", key: "ANTHROPIC_API_KEY", prefix: "sk-ant-api", header: "x-api-key" },
	google: { ...GOOGLE_SCOPE, provider: "google", api: "google-generative-ai", format: "generate", baseUrl: "https://generativelanguage.googleapis.com/v1beta", key: "GEMINI_API_KEY", prefix: "AIza", header: "x-goog-api-key", confirmEnv: "LH_GEMINI_PAID_API",
		target: model => googleTarget("https://generativelanguage.googleapis.com/v1beta/models/", model.id) },
	azure: { provider: "azure", api: "azure-openai-responses", format: "responses", key: "AZURE_OPENAI_API_KEY", header: "api-key", target: azureTarget },
	azureChat: { provider: "azure", api: "openai-completions", format: "completions", key: "AZURE_OPENAI_API_KEY", target: azureTarget },
	workersAi: { provider: "cloudflare-workers-ai", api: "openai-completions", format: "completions", key: "CLOUDFLARE_API_KEY", target: workersTarget },
	openrouter: chatCompletions("openrouter", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY", "sk-or-"),
	openrouterMessages: { ...ANTHROPIC_SCOPE, provider: "openrouter", api: "anthropic-messages", format: "messages", baseUrl: "https://openrouter.ai/api", path: "/v1/messages?beta=true", key: "OPENROUTER_API_KEY", prefix: "sk-or-", header: "x-api-key" },
	zenCompletions: chatCompletions("opencode", "https://opencode.ai/inference/openai/v1", "OPENCODE_API_KEY"),
	zenResponses: { provider: "opencode", api: "openai-responses", format: "responses", baseUrl: "https://opencode.ai/inference/openai/v1", path: "/responses", key: "OPENCODE_API_KEY" },
	zenMessages: { ...ANTHROPIC_SCOPE, provider: "opencode", api: "anthropic-messages", format: "messages", baseUrl: "https://opencode.ai/inference/anthropic", path: "/v1/messages?beta=true", key: "OPENCODE_API_KEY", header: "x-api-key" },
	zenGoogle: { ...GOOGLE_SCOPE, provider: "opencode", api: "google-generative-ai", format: "generate", baseUrl: "https://opencode.ai/inference/google/v1beta", key: "OPENCODE_API_KEY", header: "x-goog-api-key",
		target: model => googleTarget("https://opencode.ai/inference/google/v1beta/models/", model.id) },
	antLing: chatCompletions("ant-ling", "https://api.ant-ling.com/v1", "ANT_LING_API_KEY"),
	vertexKey: { ...GOOGLE_SCOPE, provider: "google-vertex", api: "google-vertex", format: "generate", key: "GOOGLE_CLOUD_API_KEY", prefix: "AIza", header: "x-goog-api-key",
		target: model => googleTarget("https://aiplatform.googleapis.com/v1/publishers/google/models/", model.id) },
	mistral: { provider: "mistral", api: "mistral-conversations", format: "completions", baseUrl: "https://api.mistral.ai", path: "/v1/chat/completions", key: "MISTRAL_API_KEY" },
	deepseek: chatCompletions("deepseek", "https://api.deepseek.com", "DEEPSEEK_API_KEY"),
	baseten: chatCompletions("baseten", "https://inference.baseten.co/v1", "BASETEN_API_KEY"),
	cerebras: chatCompletions("cerebras", "https://api.cerebras.ai/v1", "CEREBRAS_API_KEY"),
	fireworks: chatCompletions("fireworks", "https://api.fireworks.ai/inference/v1", "FIREWORKS_API_KEY"),
	fireworksMessages: { ...ANTHROPIC_SCOPE, provider: "fireworks", api: "anthropic-messages", format: "messages", baseUrl: "https://api.fireworks.ai/inference", path: "/v1/messages?beta=true", key: "FIREWORKS_API_KEY", header: "x-api-key" },
	groq: chatCompletions("groq", "https://api.groq.com/openai/v1", "GROQ_API_KEY"),
	moonshot: chatCompletions("moonshotai", "https://api.moonshot.ai/v1", "MOONSHOT_API_KEY"),
	moonshotCn: chatCompletions("moonshotai-cn", "https://api.moonshot.cn/v1", "MOONSHOT_API_KEY"),
	together: chatCompletions("together", "https://api.together.ai/v1", "TOGETHER_API_KEY"),
	xiaomi: chatCompletions("xiaomi", "https://api.xiaomimimo.com/v1", "XIAOMI_API_KEY"),
	// Standard pay-as-you-go routes for explicitly configured custom BYOK.
	// Bundled coding/Token Plan model rows don't match any of these endpoints.
	zaiMetered: chatCompletions("custom-api", "https://api.z.ai/api/paas/v4", "ZAI_API_KEY"),
	dashscopeInternational: chatCompletions("custom-api", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", "DASHSCOPE_API_KEY"),
	dashscopeChina: chatCompletions("custom-api", "https://dashscope.aliyuncs.com/compatible-mode/v1", "DASHSCOPE_API_KEY"),
	dashscopeUs: chatCompletions("custom-api", "https://dashscope-us.aliyuncs.com/compatible-mode/v1", "DASHSCOPE_API_KEY"),
	mistralCompatible: chatCompletions("custom-api", "https://api.mistral.ai/openai/v1", "MISTRAL_API_KEY"),
} satisfies Record<string, Route>;

const routeEntries = Object.entries(ROUTES) as [keyof typeof ROUTES, Route][];
export type LessonFollowUpApiProvider = keyof typeof ROUTES;
export interface CustomLessonFollowUpApi {
	route: LessonFollowUpApiProvider;
	read: (baseUrl: string, modelId: string) => LocalKey | undefined;
}
export type LessonFollowUpApiConnection = LessonFollowUpApiProvider | CustomLessonFollowUpApi;

export function directLessonFollowUpProvider(model: Model<Api>): LessonFollowUpApiProvider | undefined {
	if ((model.provider === "openrouter" && /^(?:openrouter\/|~)/.test(model.id)) ||
		(model.provider === "opencode" && /(?:^~|[-:]free$)/.test(model.id))) return;
	return routeEntries.find(([, route]) => route.provider === model.provider && route.api === model.api &&
		(route.baseUrl === undefined ? !!route.target?.(model) : model.baseUrl === route.baseUrl))?.[0];
}

/** User-configured, separately authorized keys on independently identified
 * API destinations only. A compatible wire format alone cannot distinguish
 * a pay-as-you-go API from a proxy into a subscription or CLI session. */
export function customLessonFollowUpProvider(model: Model<Api>, read: CustomLessonFollowUpApi["read"]): CustomLessonFollowUpApi | undefined {
	const route = model.api === "openai-completions" ? routeEntries.find(([, candidate]) =>
		candidate.format === "completions" && candidate.api === "openai-completions" &&
		candidate.provider !== "openrouter" && candidate.baseUrl === model.baseUrl)?.[0] : undefined;
	return route ? { route, read } : undefined;
}

function googleTarget(prefix: string, id: string): Target | undefined {
	if (!/^[\w.-]+$/.test(id)) return;
	return { modelId: id, url: prefix + id + ":streamGenerateContent?alt=sse" };
}

/** Accept only an explicitly configured first-party Azure tenant. Match both
 * its API version and deployment (neither is the model catalog id). */
function azureTarget(model: Model<Api>): Target | undefined {
	const resource = process.env.AZURE_OPENAI_RESOURCE_NAME;
	const base = process.env.AZURE_OPENAI_BASE_URL?.trim().replace(/\/+$/, "") ||
		(resource ? "https://" + resource + ".openai.azure.com" : model.baseUrl);
	const revision = process.env.AZURE_OPENAI_API_VERSION || "v1";
	if (!base || !/^(?:v1|\d{4}-\d{2}-\d{2}(?:-preview)?)$/.test(revision)) return;
	const hostname = base.match(/^https:\/\/([a-z0-9][a-z0-9-]*\.(?:openai\.azure\.com|cognitiveservices\.azure\.com|ai\.azure\.com))(?:\/openai(?:\/v1(?:\/responses)?)?)?$/i)?.[1];
	if (!hostname) return;
	let deployment = model.id;
	for (const entry of process.env.AZURE_OPENAI_DEPLOYMENT_NAME_MAP?.split(",") ?? []) {
		const [id, name] = entry.trim().split("=", 2);
		if (id?.trim() === model.id && name?.trim()) deployment = name.trim();
	}
	if (!/^[\w.-]+$/.test(deployment)) return;
	const path = model.api === "openai-completions" ? "/openai/v1/chat/completions" : "/openai/v1/responses?api-version=" + revision;
	return { modelId: deployment, url: "https://" + hostname.toLowerCase() + path };
}

function workersTarget(model: Model<Api>): Target | undefined {
	const account = process.env.CLOUDFLARE_ACCOUNT_ID;
	if (!account || !/^[a-f0-9]{32}$/i.test(account)) return;
	return { modelId: model.id, url: "https://api.cloudflare.com/client/v4/accounts/" + account + "/ai/v1/chat/completions" };
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const absent = (payload: Record<string, unknown>, fields: readonly string[]) => fields.every(field => payload[field] == null);
const one = (list: unknown, accept: (tool: Record<string, unknown>) => boolean) =>
	Array.isArray(list) && list.length === 1 && isObject(list[0]) && accept(list[0]);

function questionOnly(format: WireFormat, value: unknown, modelId: string, name: string): boolean {
	if (!isObject(value) || (format !== "generate" && (value.model !== modelId || value.stream !== true)) ||
		!absent(value, ["previous_response_id", "conversation", "conversation_id", "thread", "thread_id",
			"container", "mcp_servers", "threadId", "conversationId", "plugins", "connectors", "web_search_options", "functions", "function_call",
			"fallback_model", "fallbacks", "models", "cachedContent", "cached_content", "additional_tools", "gateway"]) ||
		(value.background !== undefined && value.background !== false)) return false;
	const namedFunction = (tool: Record<string, unknown>) => tool.type === "function" && tool.name === name;
	const automatic = value.tool_choice === undefined || value.tool_choice === "auto";
	if (format === "completions") {
		return automatic && Array.isArray(value.messages) && (value.store == null || value.store === false) &&
			value.messages.every(message => isObject(message) && absent(message, ["tools", "additional_tools", "functions"])) &&
			(value.n === undefined || value.n === 1) &&
			one(value.tools, tool => tool.type === "function" && isObject(tool.function) && tool.function.name === name);
	}
	if (format === "messages") {
		if (!Array.isArray(value.messages) || (value.tool_choice !== undefined &&
			(!isObject(value.tool_choice) || value.tool_choice.type !== "auto"))) return false;
		// Anthropic also has inline deferred declarations. Historical tool
		// uses/results still belong in the transcript, declarations do not.
		for (const message of value.messages) {
			if (!isObject(message)) return false;
			if (Array.isArray(message.content) && message.content.some(part => isObject(part) &&
				(part.type === "tool_addition" || part.type === "tool_removal"))) return false;
		}
		return one(value.tools, tool => tool.name === name && isObject(tool.input_schema) &&
			(tool.type === undefined || tool.type === "custom") && tool.defer_loading !== true);
	}
	if (format === "generate") {
		const config = isObject(value.toolConfig) && isObject(value.toolConfig.functionCallingConfig)
			? value.toolConfig.functionCallingConfig : undefined;
		const candidates = isObject(value.generationConfig) ? value.generationConfig.candidateCount : undefined;
		return Array.isArray(value.contents) && (config?.mode === "AUTO" || config?.mode === "VALIDATED") &&
			(candidates === undefined || candidates === 1) &&
			(config.allowedFunctionNames === undefined || (Array.isArray(config.allowedFunctionNames) &&
				config.allowedFunctionNames.length === 1 && config.allowedFunctionNames[0] === name)) &&
			one(value.tools, tool => Object.keys(tool).length === 1 &&
				one(tool.functionDeclarations, fn => fn.name === name));
	}
	if (!automatic || value.store !== false || value.prompt != null || !Array.isArray(value.input)) return false;
	const declarations: unknown[] = [];
	if (value.tools !== undefined) {
		if (!Array.isArray(value.tools)) return false;
		declarations.push(...value.tools);
	}
	for (const item of value.input) {
		if (!isObject(item) || ["tool_search_output", "item_reference", "mcp_list_tools"].includes(String(item.type))) return false;
		if (item.type !== "additional_tools") continue;
		if (!Array.isArray(item.tools)) return false;
		declarations.push(...item.tools);
	}
	return one(declarations, namedFunction);
}

export interface ApiLessonFollowUp {
	allowed(): boolean;
	normalStop(reason: "stop" | "toolUse"): boolean;
	observe(options: StreamOptions | undefined): StreamOptions;
	optional(options: StreamOptions, name: string, allowed: () => boolean): { options: StreamOptions; dispatched: () => boolean };
}

const credentialHeaders: AuthHeader[] = ["authorization", "x-api-key", "api-key", "x-goog-api-key"];

/** Bind to the actual ordinary dispatch and local authority, then attest the
 * final serialized POST. No redirected/vendor-login/changed-key request can
 * authorize the extra call. Never log the binding or a key. */
export function bindApiLessonFollowUp(connection: LessonFollowUpApiConnection, model: Model<Api>): ApiLessonFollowUp {
	const route: Route = ROUTES[typeof connection === "string" ? connection : connection.route];
	const header = route.header ?? "authorization";
	let started = false, invalid = false;
	type Binding = { local: string; wire: string; endpoint: string; modelId: string };
	let original: (Binding & { routing: string }) | undefined, firstWire: string | undefined;
	let rawStop: unknown;
	const routing = (payload: Record<string, unknown>) => digest(JSON.stringify([
		payload.service_tier, payload.provider, payload.route, payload.transforms,
	]));
	function live() {
		// An API key does not show whether Gemini's project has Cloud Billing.
		// An operator must affirm the existing connection meets Paid Services
		// requirements; don't contact a billing endpoint or switch credentials.
		if (route.confirmEnv && process.env[route.confirmEnv] !== "1") return;
		const key = typeof connection === "string"
			? { key: process.env[route.key] }
			: connection.read(model.baseUrl, model.id);
		const target = route.target ? route.target(model) : { url: (route.baseUrl ?? model.baseUrl) + route.path, modelId: model.id };
		if (!key?.key || key.key.length < (route.prefix ? route.prefix.length + 1 : 12) || /\s/.test(key.key) ||
			(route.prefix && !key.key.startsWith(route.prefix)) || !target ||
			(route.prefix === "sk-" && /^(?:sk-ant-|sk-or-|sk-proj-chatgpt)/.test(key.key))) return undefined;
		const revision = "revision" in key ? key.revision : undefined;
		const local = digest(JSON.stringify([key.key, revision, target, route.envScope?.map(v => process.env[v])]));
		return { key: key.key, target, local };
	}
	function scope(input: string | URL | Request, init?: RequestInit): Binding | undefined {
		const url = input instanceof Request ? input.url : String(input);
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");
		const current = live();
		if (!current || url !== current.target.url || method !== "POST") return;
		const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
		if (headers.get(header) !== (header === "authorization" ? "Bearer " : "") + current.key ||
			[...credentialHeaders.filter(h => h !== header), "host", "cookie", "proxy-authorization", "cf-aig-authorization", "cf-aig-gateway-id"].some(h => headers.has(h))) return;
		return { local: current.local, endpoint: url, modelId: current.target.modelId, wire: digest(JSON.stringify([current.local, route.wireScope?.map(h => headers.get(h))])) };
	}
	const bodyOf = (input: string | URL | Request, init?: RequestInit): Promise<unknown> => {
		const raw = init?.body;
		try {
			if (typeof raw === "string") return Promise.resolve(JSON.parse(raw));
			if (raw === undefined && input instanceof Request) return input.clone().json().catch(() => undefined);
		} catch { /* malformed input cannot authorize a probe */ }
		return Promise.resolve(undefined);
	};
	const allowed = () => {
		const snapshot = live();
		return !!snapshot && !invalid && (!started || original?.local === snapshot.local);
	};
	return {
		allowed,
		normalStop: reason => route.format !== "messages" || rawStop === (reason === "stop" ? "end_turn" : "tool_use"),
		observe(options) {
			started = true;
			rawStop = undefined;
			const fetch = options?.fetch ?? globalThis.fetch;
			return {
				...options,
				...(route.format === "messages" ? {
					onProviderStreamEvent: async (event, model) => {
						if (isObject(event) && event.type === "message_delta" && isObject(event.delta)) rawStop = event.delta.stop_reason;
						await options?.onProviderStreamEvent?.(event, model);
					},
				} : {}),
				fetch: async (input, init) => {
					let binding: Binding | undefined;
					try { binding = scope(input, init); } catch { /* primary dispatch is unchanged */ }
					if (!binding || (firstWire !== undefined && firstWire !== binding.wire)) invalid = true;
					firstWire ??= binding?.wire;
					const body = binding ? bodyOf(input, init) : undefined;
					const response = await fetch(input, init);
					if (response.redirected || (response.url && binding?.endpoint !== response.url)) invalid = true;
					if (response.ok && binding && !invalid) {
						const payload = await body;
						if (!isObject(payload) || (route.format !== "generate" && payload.model !== binding.modelId) ||
							(payload.models != null && route.provider === "openrouter")) invalid = true;
						else {
							const scope = routing(payload);
							if (original && original.routing !== scope) invalid = true;
							original ??= { ...binding, routing: scope };
						}
					}
					return response;
				},
			};
		},
		optional(options, name, current) {
			const fetch = options.fetch ?? globalThis.fetch;
			let dispatched = false;
			const denied = () => new Error("Optional teaching request is no longer authorized");
			const guarded: StreamOptions = {
				...options,
				sessionId: undefined,
				disableContinuation: true,
				...(route.format === "generate" ? { toolChoice: "auto" as const } : {}),
				maxRetries: 0,
				fetch: async (input, init) => {
					const body = await bodyOf(input, init);
					const authority = live();
					if (!authority || !isObject(body) || !questionOnly(route.format, body, authority.target.modelId, name) ||
						dispatched || options.signal?.aborted || !current() || !original ||
						routing(body) !== original.routing || scope(input, init)?.wire !== original.wire) throw denied();
					dispatched = true;
					return fetch(input, { ...init, redirect: "error" });
				},
			};
			return { options: guarded, dispatched: () => dispatched };
		},
	};
}
