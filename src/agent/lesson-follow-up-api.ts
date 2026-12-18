import { createHash } from "node:crypto";
import type { Api, Model, StreamOptions } from "@earendil-works/pi-ai";

// Only verified first-party, API-key Responses routes. The logical ChatGPT,
// Grok/Copilot subscriptions, custom endpoints and other transports have
// different authorities; a model in Pi's catalog is not proof of API access.
const DIRECT = {
	openai: { baseUrl: "https://api.openai.com/v1", key: "OPENAI_API_KEY", prefix: "sk-" },
	xai: { baseUrl: "https://api.x.ai/v1", key: "XAI_API_KEY", prefix: "xai-" },
} as const;
export type LessonFollowUpApiProvider = keyof typeof DIRECT;

export function directLessonFollowUpProvider(model: Model<Api>): LessonFollowUpApiProvider | undefined {
	const provider = model.provider;
	if ((provider === "openai" || provider === "xai") && model.api === "openai-responses" &&
		model.baseUrl === DIRECT[provider].baseUrl) return provider;
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function questionOnly(payload: unknown, modelId: string, name: string): boolean {
	if (!isObject(payload) || payload.model !== modelId || payload.store !== false || payload.stream !== true ||
		payload.previous_response_id != null || payload.conversation != null ||
		(payload.background !== undefined && payload.background !== false) ||
		(payload.tool_choice !== undefined && payload.tool_choice !== "auto") || !Array.isArray(payload.input)) return false;
	const declarations: unknown[] = [];
	if (payload.tools !== undefined) {
		if (!Array.isArray(payload.tools)) return false;
		declarations.push(...payload.tools);
	}
	for (const item of payload.input) {
		if (!isObject(item)) return false;
		if (item.type === "tool_search_output") return false;
		if (item.type !== "additional_tools") continue;
		if (!Array.isArray(item.tools)) return false;
		declarations.push(...item.tools);
	}
	return declarations.length === 1 && isObject(declarations[0]) &&
		declarations[0].type === "function" && declarations[0].name === name;
}

export interface ApiLessonFollowUp {
	allowed(): boolean;
	observe(options: StreamOptions | undefined): StreamOptions;
	optional(options: StreamOptions, name: string, allowed: () => boolean): { options: StreamOptions; dispatched: () => boolean };
}

/** Capture the actual ordinary request, not the picker label or Pi's ambient
 * credential. OAuth and endpoint overrides can win on the normal route, but
 * cannot authorize the optional call. Never log the binding or a key. */
export function bindApiLessonFollowUp(provider: LessonFollowUpApiProvider, modelId: string): ApiLessonFollowUp {
	const route = DIRECT[provider];
	let started = false;
	let original: { credential: string; authority: string } | undefined;
	const liveKey = () => {
		const value = process.env[route.key];
		return value?.startsWith(route.prefix) && value.length > route.prefix.length && !/\s/.test(value) ? value : undefined;
	};
	const credential = (key: string) => digest(JSON.stringify([key, ...(provider === "openai"
		? [process.env.OPENAI_ORG_ID, process.env.OPENAI_PROJECT_ID] : [])]));
	const scope = (input: string | URL | Request, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		const method = init?.method ?? (input instanceof Request ? input.method : "GET");
		if (url !== route.baseUrl + "/responses" || method !== "POST") return undefined;
		const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
		const key = liveKey();
		if (!key || headers.get("authorization") !== "Bearer " + key ||
			["host", "api-key", "x-api-key", "proxy-authorization"].some(header => headers.has(header))) return undefined;
		const binding = credential(key);
		return { credential: binding, authority: digest(JSON.stringify([binding, headers.get("openai-organization"), headers.get("openai-project")])) };
	};
	const allowed = () => {
		const key = liveKey();
		return !!key && (!started || original?.credential === credential(key));
	};
	return {
		allowed,
		observe(options) {
			started = true;
			const fetch = options?.fetch ?? globalThis.fetch;
			return {
				...options,
				fetch: async (input, init) => {
					let binding: typeof original;
					try { binding = scope(input, init); } catch { /* primary dispatch is unchanged */ }
					const response = await fetch(input, init);
					original = response.ok && !response.redirected && (!response.url || response.url === route.baseUrl + "/responses") ? binding : undefined;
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
				maxRetries: 0,
				fetch: async (input, init) => {
					// Validate what the pinned SDK is actually about to send, after all
					// payload transforms. Refuse rather than guess at another adapter.
					let body = init?.body;
					if (body === undefined && input instanceof Request) body = await input.clone().text();
					if (typeof body !== "string" || !questionOnly(JSON.parse(body), modelId, name) ||
						dispatched || options.signal?.aborted || !current() || !original ||
						scope(input, init)?.authority !== original.authority) throw denied();
					dispatched = true;
					return fetch(input, { ...init, redirect: "error" });
				},
			};
			return { options: guarded, dispatched: () => dispatched };
		},
	};
}
