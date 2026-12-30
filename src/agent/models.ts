import {
	clampThinkingLevel,
	createModels,
	getSupportedThinkingLevels,
	type Api,
	type CacheRetention,
	type Model,
	type Models,
	type MutableModels,
	type Provider,
	type SimpleStreamOptions,
	type StreamFunction,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { lazyApi, lazyStream } from "@earendil-works/pi-ai/api/lazy";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type ModelRole } from "../../config.ts";
import { DEFAULT_THINKING_ORDER } from "../core/settings.ts";
import packageMetadata from "../../package.json" with { type: "json" };
import { capturePreparedBackgroundPayload } from "./background-capture.ts";
import { modelRequestFetch } from "./model-fetch.ts";
import { chatGPTModel } from "./chatgpt-bridge.ts";
import { chatGPTStream } from "./chatgpt-stream.ts";
import type { ChatGPTDispatchLifecycle } from "./chatgpt-request-cycle.ts";
import { CLAUDE_CODE_API } from "./claude-code/constants.ts";
import { createClaudeCodeProvider } from "./claude-code/provider.ts";
import { streamClaudeCode, type ClaudeStreamOptions } from "./claude-code/stream.ts";
import { antigravityModel } from "./antigravity/catalog.ts";
import { ANTIGRAVITY_PROVIDER } from "./antigravity/constants.ts";
import { rejectAntigravityStream } from "./antigravity/provider.ts";
import { nativeSubscriptionId, nativeSubscriptionModel } from "./subscription-bridge.ts";
import { nativeSubscriptionStream } from "./subscription-stream.ts";

/** App identity is immutable and shared by Models and every native Agent.
 * Agent's default Pi attribution otherwise overrides the Models identity. */
export const APP_IDENTITY = Object.freeze({
	userAgent: Object.freeze({ custom: `learnharness/${packageMetadata.version}` }),
	attribution: Object.freeze({ name: packageMetadata.name, url: packageMetadata.homepage }),
});

/**
 * The one engine factory every agent's model comes from (the pi-ai swap,
 * docs/archive/pi-engine-swap.md). BYOK ALL THE WAY DOWN (owner, 2026-09-22):
 * there are no factory pins — every engine resolves from a RESOLVED SPEC
 * (the settings chain's output) and the one builder here wires it to
 * pi-ai's federated catalogs.
 *
 * An "engine" is the model + the stream function the agent loop runs on —
 * the two things a test fake replaces. Production engines resolve the model
 * from pi-ai's static catalogs and stream through the same Models
 * collection.
 */

export interface PiEngine {
	model: Model<Api>;
	streamFn: StreamFunction;
	/** Internal run authority, checked after Pi/worker admission waits. */
	assertDispatch?: () => void;
	/** Native ACP uses the same captured source lifetime as the Pi transport. */
	acpAuthoritySignal?: AbortSignal;
	/** The initially resolved (config-or-settings, CLAMPED) thinking level.
	 *  Custom streams re-resolve the original preference per operation. */
	level?: ThinkingLevel;
}

/** Saved bindings need the guardable Codex SSE path; native Graph retains
 * the SDK's transport choice while using the supported dispatch fences. */
export type DispatchTransportPolicy = "saved-binding" | "native";

export type { ThinkingLevel };

// Route handlers can have separate module instances in Next.js. All of
// their collections see the same validated overlay without changing auth.
const CATALOG_KEY = Symbol.for("lh.model-catalog-overlay");
const catalogGlobal = globalThis as typeof globalThis & { [CATALOG_KEY]?: ReadonlyMap<string, readonly Model<Api>[]> };

export function setModelCatalogOverlay(models: ReadonlyMap<string, readonly Model<Api>[]>): void {
	catalogGlobal[CATALOG_KEY] = models;
}

type CatalogRow = { api: string; compat?: object; thinkingLevelMap?: Model<Api>["thinkingLevelMap"] };
const correctedRows = new WeakMap<readonly CatalogRow[], readonly CatalogRow[]>();

/** Adaptive-thinking Claude models have no effort below `low`: pi sends
 * `minimal` as `low` too. Pi hides the level only when a row says
 * `minimal: null`, and some bundled and pi.dev rows omit it. Budget-based
 * Claude models have a real minimal budget and keep the level. Lookups are a
 * hot path, so each source list is corrected once. */
function withoutDuplicateMinimal<T extends CatalogRow>(rows: readonly T[]): readonly T[] {
	const known = correctedRows.get(rows);
	if (known) return known as readonly T[];
	const corrected = rows.map((row) =>
		row.api === "anthropic-messages" && (row.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking === true
			&& row.thinkingLevelMap?.minimal === undefined
			? { ...row, thinkingLevelMap: { ...row.thinkingLevelMap, minimal: null } } : row);
	correctedRows.set(rows, corrected);
	return corrected;
}

function withCatalogOverlay(provider: Provider): Provider {
	return {
		...provider,
		getModels: () => {
			const base = withoutDuplicateMinimal(provider.getModels());
			const extra = catalogGlobal[CATALOG_KEY]?.get(provider.id);
			return extra?.length ? [...base, ...withoutDuplicateMinimal(extra)] : base;
		},
		getAllModels: () => {
			const base = withoutDuplicateMinimal(provider.getAllModels?.() ?? provider.getModels());
			const extra = catalogGlobal[CATALOG_KEY]?.get(provider.id);
			return extra?.length ? [...base, ...withoutDuplicateMinimal(extra)] : base;
		},
	};
}

let collection: ReturnType<typeof createModels> | undefined;
interface ProviderSource {
	sync(models: MutableModels): void;
	isCustom(id: string): boolean;
}
let providerSource: ProviderSource | undefined;

/** Configuration IO is injected by the server; the agent never imports stores. */
export function configureProviderSource(source: ProviderSource): void {
	// Server module re-evaluation can replace the source while this collection
	// survives. Retire only the previous source's routes, not built-ins.
	if (collection && providerSource) {
		for (const provider of collection.getProviders()) {
			if (providerSource.isCustom(provider.id)) collection.deleteProvider(provider.id);
		}
	}
	providerSource = source;
}

/** The process-wide pi-ai Models collection — EVERY builtin provider's
 *  catalog (model slots wave, 2026-09-20): engines and the picker resolve
 *  against all of pi-ai's per-provider catalogs, so a settings slot can pin
 *  any native model id. Auth is resolved per request by pi-ai itself from
 *  the environment (the keys seam reflects file-saved keys into env), and
 *  a provider with no key simply fails its stream with "not configured" —
 *  honest, late, and unreachable through the picker, which gates on
 *  keyPresent. */
export function piModels() {
	if (!collection) {
		collection = createModels({ identity: APP_IDENTITY });
		for (const provider of builtinProviders()) {
			// Keep the native Bedrock implementation reachable by standalone tracing.
			// Pi's default Node-only loader hides this import from bundlers. Only
			// replace its lazy forwarding; preserve the native factory's auth/catalog.
			collection.setProvider(withCatalogOverlay(provider.id === "amazon-bedrock"
				? { ...provider, ...lazyApi(() => import("@earendil-works/pi-ai/api/bedrock-converse-stream")) }
				: provider.id === "anthropic" ? withAnthropicWorkspaceHeader(provider) : provider));
		}
		collection.setProvider(createClaudeCodeProvider(streamClaudeCode));
	}
	providerSource?.sync(collection);
	return collection;
}

/** OpenRouter API key (BYOK); tests never read this — they inject engines. */
export function openRouterApiKey(): string | undefined {
	return process.env.OPENROUTER_API_KEY || undefined;
}

/** A fully-resolved model pin — the shape every engine now comes from:
 *  the settings-resolution chain's output (role override → slot, or the
 *  chat's conversation chain). thinkingLevel is OPTIONAL: unset means
 *  the baked default resolves here (owner 2026-09-22) — the first entry
 *  of DEFAULT_THINKING_ORDER the model supports. */
export interface ResolvedModelSpec {
	provider: string;
	id: string;
	thinkingLevel?: ThinkingLevel;
}

/** The first entry of the baked default order the model supports (owner,
 *  2026-09-22). A non-reasoning model reports exactly ["off"], so the
 *  order walk lands there naturally. */
export function defaultThinkingLevel(model: Model<Api>): ThinkingLevel {
	const supported = getSupportedThinkingLevels(model);
	for (const level of DEFAULT_THINKING_ORDER) {
		if (supported.includes(level)) return level;
	}
	return supported[0] ?? "off";
}

const GEMINI_SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Gemini 3+ requires a signature on the first function call of each model
 * step. Pi strips foreign signatures in `google-shared.js`; use Google's
 * documented migration sentinel, leaving parallel siblings and native
 * signatures untouched (including signatures on text or thinking parts).
 * https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures
 */
export function ensureGeminiFunctionCallSignatures(payload: unknown): unknown {
	if (!isPlainRecord(payload) || !Array.isArray(payload.contents)) return payload;
	let contentsChanged = false;
	const nextContents = payload.contents.map((entry) => {
		if (!isPlainRecord(entry) || entry.role !== "model" || !Array.isArray(entry.parts)) return entry;
		const firstCall = entry.parts.findIndex((part) => isPlainRecord(part) && part.functionCall != null);
		if (firstCall === -1) return entry;
		const part = entry.parts[firstCall];
		if (typeof part.thoughtSignature === "string" && part.thoughtSignature.length > 0) return entry;
		const nextParts = entry.parts.slice();
		nextParts[firstCall] = { ...part, thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE };
		contentsChanged = true;
		return { ...entry, parts: nextParts };
	});
	return contentsChanged ? { ...payload, contents: nextContents } : payload;
}

const ANTHROPIC_ORIGIN = "https://api.anthropic.com";
const ANTHROPIC_WORKSPACE_HEADER = "anthropic-workspace-id";

/** Only native Anthropic Messages requests authenticated by API key may use
 * the configured workspace. Pi has resolved auth by the time it calls this
 * provider. Its key slot is also used for OAuth tokens, so check the final
 * wire auth header names, not the credential value or ambient key variables. */
function withAnthropicWorkspaceHeader(provider: Provider): Provider {
	return {
		...provider,
		streamSimple(model, context, options) {
			// With no resolved key, keep the original transport (including the
			// fetch identity Pi uses to cache workload federation clients).
			if (model.api !== "anthropic-messages" || model.baseUrl !== ANTHROPIC_ORIGIN || !options?.apiKey) {
				return provider.streamSimple(model, context, options);
			}
			const workspaceId = process.env.ANTHROPIC_WORKSPACE_ID?.trim();
			// A caller can explicitly suppress a header with null, which the SDK
			// removes before fetch. Respect that as well as a supplied value.
			if (!workspaceId || Object.keys(options.headers ?? {}).some((name) => name.toLowerCase() === ANTHROPIC_WORKSPACE_HEADER)) {
				return provider.streamSimple(model, context, options);
			}
			const fetch = options.fetch ?? globalThis.fetch;
			return provider.streamSimple(model, context, {
				...options,
				fetch(input, init) {
					const request = input instanceof Request ? input : undefined;
					const url = input instanceof URL ? input : URL.parse(typeof input === "string" ? input : input.url);
					const headers = init?.headers ?? request?.headers;
					// The Anthropic SDK passes a Headers instance to fetch after
					// merging and applying auth. Fail closed on any other shape.
					if (url?.origin !== ANTHROPIC_ORIGIN || url.pathname !== "/v1/messages"
						|| (init?.method ?? request?.method) !== "POST" || !(headers instanceof Headers)
						|| !headers.has("x-api-key") || headers.has("authorization") || headers.has(ANTHROPIC_WORKSPACE_HEADER)) {
						return fetch(input, init);
					}
					const updated = new Headers(headers);
					updated.set(ANTHROPIC_WORKSPACE_HEADER, workspaceId);
					// Fetch follows redirects below this guard, so it must not
					// carry the auto-added header to a different route. Still use
					// the caller's fetch for the per-attempt admission check.
					return fetch(input, { ...init, headers: updated, redirect: "error" });
				},
			});
		},
	};
}

function withGoogleSignatureGuard(
	model: Model<Api>,
	requestOptions: SimpleStreamOptions,
): SimpleStreamOptions {
	if (model.api !== "google-generative-ai" && model.api !== "google-vertex") {
		return requestOptions;
	}
	// Gemini 2.5 and earlier do not require signatures. Moving aliases may
	// resolve to Gemini 3 or later; do not apply this repair to Gemma or other
	// models that merely share a Google transport.
	const id = model.id.toLowerCase();
	const major = id.match(/^gemini-(\d+)/)?.[1];
	if (!(major && Number(major) >= 3) && !/^gemini-(?:flash|flash-lite|pro)-latest$/.test(id)) {
		return requestOptions;
	}
	const callerOnPayload = requestOptions.onPayload;
	return {
		...requestOptions,
		onPayload: async (payload, targetModel) => {
			const replaced = await callerOnPayload?.(payload, targetModel);
			const prepared = replaced !== undefined ? replaced : payload;
			const repaired = ensureGeminiFunctionCallSignatures(prepared);
			// Background capture's caller hook sees the payload before repair.
			// Replace that diagnostic snapshot with the final prepared body.
			if (repaired !== prepared) capturePreparedBackgroundPayload(repaired, targetModel);
			return repaired;
		},
	};
}

/** The production engine for a RESOLVED spec (model slots wave,
 *  2026-09-20): provider-aware catalog lookup + thinking clamp. The API
 *  key is resolved by pi-ai itself from the environment per request (the
 *  keys seam reflects file-saved keys into env), so the engine never
 *  hardcodes OpenRouter's. */
export function piEngineForSpec(spec: ResolvedModelSpec, background: boolean | (() => boolean) = true, lifecycle?: ChatGPTDispatchLifecycle, cacheRetention?: () => CacheRetention | undefined, assertDispatch?: () => void, sessionSignal?: AbortSignal, transportPolicy: DispatchTransportPolicy = "saved-binding"): PiEngine {
	// Subscription adapters can await again after Pi requests a stream. Use
	// their transport's existing admission hook too, not just the worker gate.
	const admission = assertDispatch ? {
		captured: (scope) => lifecycle?.captured(scope),
		beforeDispatch: (scope) => { assertDispatch(); lifecycle?.beforeDispatch(scope); },
		noDispatch: (kind) => lifecycle?.noDispatch(kind),
	} satisfies ChatGPTDispatchLifecycle : lifecycle;
	const models: Models = piModels();
	const nativeId = nativeSubscriptionId(spec.provider);
	const registeredModel = spec.provider === ANTIGRAVITY_PROVIDER ? antigravityModel(spec.id)
		: spec.provider === "chatgpt" ? chatGPTModel(spec.id) : nativeId ? nativeSubscriptionModel(spec.provider, spec.id) : models.getModel(spec.provider, spec.id);
	const custom = providerSource?.isCustom(spec.provider) ?? false;
	// Custom endpoint owners authorize image attempts independently of sparse
	// discovery metadata. Never promote the registered/catalog capabilities.
	const permitImages = (value: Model<Api>): Model<Api> => ({ ...value, input: ["text", "image"] });
	const model = custom && registeredModel ? permitImages(registeredModel) : registeredModel;
	if (!model) {
		throw new Error(`${spec.provider} catalog has no model ${spec.id}`);
	}
	// UNSET level → the baked default order (first entry the model
	// supports); SET level → pi's native nearest-clamp (model swaps keep
	// the user's intent and adapt honestly).
	const thinkingPreference = spec.thinkingLevel;
	const level = thinkingPreference
		? clampThinkingLevel(model, thinkingPreference)
		: defaultThinkingLevel(model);
	// ACP is an independent managed agent, not a Pi API transport. Keep model
	// metadata for the app's configuration and refuse accidental raw calls.
	if (model.provider === ANTIGRAVITY_PROVIDER) return { model, level, streamFn: rejectAntigravityStream, assertDispatch, acpAuthoritySignal: sessionSignal };
	// A lesson's agent loop can stay alive through many tool calls. Remember
	// only that this is a custom route, never its configuration for that run.
	return {
		model,
		level,
		assertDispatch,
		// The agent loop forwards state.thinkingLevel as `reasoning` (undefined
		// = off on pi-ai's scale). Built-ins keep the factory clamp; custom
		// requests re-resolve thinking against their current metadata below.
		streamFn: (requestModel, context, options) => {
			// Read the slot preference for every operation, not just engine creation.
			// Unset adds NOTHING: native defaults/env and explicit caller options survive.
			const retention = cacheRetention?.();
			// App-owned subscriptions select and guard their own transports.
			const fetch = spec.provider === "chatgpt" || nativeId ? options?.fetch : modelRequestFetch(requestModel.api, options);
			const requestOptions: ClaudeStreamOptions = {
				...options,
				...(fetch ? { fetch } : {}),
				...(retention !== undefined ? { cacheRetention: retention } : {}),
				reasoning: level === "off" ? undefined : level,
			};
			if (assertDispatch && spec.provider !== "chatgpt" && !nativeId) {
				if (requestModel.api === CLAUDE_CODE_API) requestOptions.assertDispatch = assertDispatch;
				else if (requestModel.api === "bedrock-converse-stream") {
					// Bedrock uses Smithy, not fetch. Its HTTP handlers check the
					// linked signal after AWS signing and before each send/retry.
					if (sessionSignal) requestOptions.signal = options?.signal ? AbortSignal.any([options.signal, sessionSignal]) : sessionSignal;
					requestOptions.onPayload = async (payload, model) => {
						const output = await options?.onPayload?.(payload, model);
						assertDispatch();
						return output;
					};
				} else {
					// Raw Pi Codex has a WebSocket send after async acquisition
					// that can't be guarded. Saved bindings use existing SSE instead;
					// native extraction keeps the unmodified transport selection.
					if (requestModel.api === "openai-codex-responses" && transportPolicy === "saved-binding") requestOptions.transport = "sse";
					// Models resolves auth and the SDK builds requests asynchronously.
					// The HTTP adapters call this again for each actual retry attempt.
					requestOptions.fetch = (input, init) => {
						assertDispatch();
						return (fetch ?? globalThis.fetch)(input, init);
					};
				}
			}
			if (custom) {
				// Revalidate before EVERY upstream model operation, including later
				// tool-loop steps. Resolve thinking from the ORIGINAL preference (or
				// existing default order), not a previous metadata snapshot's clamp.
				// Pi retains the setup of an operation already in flight.
				const current = piModels();
				const currentModel = current.getModel(spec.provider, spec.id);
				if (!currentModel) return lazyStream(requestModel, async () => { throw new Error("The selected custom model is unavailable."); });
				const currentLevel = thinkingPreference
					? clampThinkingLevel(currentModel, thinkingPreference)
					: defaultThinkingLevel(currentModel);
				const customModel = permitImages(currentModel);
				return current.streamSimple(
					customModel,
					context,
					{ ...requestOptions, reasoning: currentLevel === "off" ? undefined : currentLevel },
				);
			}
			const purpose = typeof background === "function" ? background : () => background;
			const stream = spec.provider === "chatgpt" ? chatGPTStream(purpose, admission) : nativeId ? nativeSubscriptionStream(models.getProvider(nativeId)!, purpose, admission) : models.streamSimple.bind(models);
			// Direct Anthropic auth is resolved per request. Keep full replay: Pi's
			// message-thread fingerprint does not include that rotating credential.
			const wireModel = requestModel.provider === "anthropic" && requestModel.api === "anthropic-messages"
				? { ...requestModel, compat: { ...requestModel.compat, supportsMessageThreads: false } }
				: requestModel;
			return stream(wireModel, context, withGoogleSignatureGuard(wireModel, requestOptions));
		},
	};
}

/** The LEGACY role entry point — BYOK made it an honest THROWER (owner,
 *  2026-09-22): no factory pins exist to fall back to, and this module
 *  cannot read settings (architecture law — the agent layer never
 *  imports the server layer). Production resolves the chain in
 *  chat-handler and ALWAYS injects engines; reaching this means a
 *  wiring bug, so it fails loudly instead of guessing a model. */
export function piEngineFor(role: ModelRole): PiEngine {
	throw new Error(
		`no configured model for role "${role}" — set your model slots (settings → models)`,
	);
}
