/**
 * The model catalog's server surface (model-control wave, 2026-09-12;
 * federated since the model-slots wave, 2026-09-20): pi-ai's catalog for
 * every KEYED provider, projected to client-safe DTOs for the picker (GET
 * /api/models), plus the validation gate for settings writes (PUT
 * /api/settings/* — the per-chat settings PUT is retired from the UI;
 * legacy records' per-chat overrides still resolve server-side).
 *
 * pi-ai owns ALL the data: the catalog (id/name/cost/context/modality/
 * thinkingLevelMap) and the per-model thinking truth
 * (getSupportedThinkingLevels / clampThinkingLevel). This module only
 * projects and validates — no second registry to drift out of sync.
 *
 * Federation: `getModels()` is called per keyed provider (federated, the
 * model-slots wave), so a provider appears in the picker exactly when its
 * key is present — piModels() in src/agent/models.ts owns the provider
 * set; nothing here changes.
 */

import { clampThinkingLevel, getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { piModels } from "../agent/models.ts";
import { customProviderAvailable, offUsesServerDefault } from "./custom-provider.ts";
import { chatGPTConnected, chatGPTModel, chatGPTModels, chatGPTRuntimeConnected, chatGPTStatus, refreshChatGPTModels } from "../agent/chatgpt-bridge.ts";
import { NATIVE_SUBSCRIPTIONS } from "../core/contracts/subscriptions.ts";
import { nativeSubscriptionId, nativeSubscriptionConnected, nativeSubscriptionModel, nativeSubscriptionModels, refreshSubscriptionModels } from "../agent/subscription-bridge.ts";
import { authStore } from "../store/auth.ts";

export async function refreshConnectionCatalog(provider?: string, { notifyCatalogReaders = true } = {}): Promise<void> {
	await Promise.all([
		// The subscription bridge still trusts only the bundled OpenAI catalog.
		(!provider || provider === "chatgpt") && chatGPTRuntimeConnected()
			? refreshChatGPTModels(getBuiltinModels("openai").filter((m): m is Model<"openai-responses"> => m.api === "openai-responses"), notifyCatalogReaders)
			: Promise.resolve(),
		!provider || nativeSubscriptionId(provider) ? refreshSubscriptionModels() : Promise.resolve(),
		// AGY discovery can cold-start slowly. Only an explicit native admission
		// or its dedicated status route waits for it, never the shared picker.
		provider === ANTIGRAVITY_PROVIDER ? refreshAntigravityCatalog() : Promise.resolve(),
	]);
}
function connectionModel(provider: string, id: string): Model<Api> | undefined {
	if (provider === CLAUDE_CODE_PROVIDER && !claudeCodeAvailable()) return undefined;
	if (provider === ANTIGRAVITY_PROVIDER) return antigravityAvailable() ? antigravityModel(id) : undefined;
	return provider === "chatgpt" ? chatGPTModel(id) : nativeSubscriptionId(provider) ? nativeSubscriptionModel(provider, id) : piModels().getModel(provider, id);
}
function connectionProviderIds(): string[] { return [...piModels().getProviders().map((p) => p.id), ANTIGRAVITY_PROVIDER, "chatgpt", ...NATIVE_SUBSCRIPTIONS.map((p) => p.logicalId)]; }
import { effectiveSettings } from "./stores.ts";
import { envKeysIgnored } from "./keys.ts";
import type { ChatSettings } from "../core/contracts/chat.ts";
import type {
	CatalogDefaults,
	CatalogProvider,
	ModelCatalogEntry,
	ModelCatalogResponse,
	RolePins,
	SlotPins,
} from "../core/contracts/models.ts";
import type { ModelCatalogHttpResponse } from "../core/contracts/model-catalog-http.ts";
import type { EffectiveModelSpec, EffectiveSlot } from "../core/settings-resolution.ts";
import { AUTH_PROVIDER_KEYS, CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";
import { CLAUDE_CODE_PROVIDER } from "../agent/claude-code/constants.ts";
import { antigravityAvailable, antigravityCatalogError, antigravityDiscoveryNeeded, refreshAntigravityCatalog } from "./antigravity-config.ts";
import { antigravityModel, antigravityModels } from "../agent/antigravity/catalog.ts";
import { ANTIGRAVITY_PROVIDER } from "../agent/antigravity/constants.ts";
import {
	BACKGROUND_MODEL_ROLES,
	MODEL_SLOTS,
	customProviderUsable,
	type BackgroundModelRole,
	type ModelSlotName,
	type ModelsSettings,
} from "../core/settings.ts";

/** First-paint picker display only. Do not fetch a connection catalog or use
 * this snapshot as permission to send; the client still reads the record. */
export function firstComposerModel(models: ModelsSettings | undefined, session?: ChatSettings) {
	const model = session?.model ?? models?.strong?.model;
	const preferredLevel = session?.thinkingLevel ?? models?.strong?.thinkingLevel;
	const entry = model && connectionModel(model.provider, model.id);
	const thinkingLevel = preferredLevel && entry?.provider === CUSTOM_PROVIDER.id ? clampThinkingLevel(entry, preferredLevel) : preferredLevel;
	return { model, thinkingLevel, levels: entry ? getSupportedThinkingLevels(entry) : undefined, ...(entry && offUsesServerDefault(entry) ? { offUsesServerDefault: true } : {}) };
}

/** The picker's client-safe model entry (contract: core/contracts/models.ts). */
export type ModelDto = ModelCatalogEntry;

/**
 * The conversation agents' resolved default (pure form — the strong slot
 * in, CatalogDefaults out; `catalogDefaults()` below is the fs wrapper).
 * PER-SESSION MODELS (owner, 2026-09-28): every session owns its model +
 * thinking level from birth, stamped verbatim from the strong slot — the
 * STRONG SLOT IS THE NEW-SESSION DEFAULT, and the resolve-time fallback
 * for legacy settings-less records. BYOK (owner, 2026-09-22): there is no
 * factory floor — when the strong slot names no model, the default is
 * NULL and the turn gate refuses with the 503 models_not_configured
 * envelope. An unset thinkingLevel resolves from DEFAULT_THINKING_ORDER at
 * engine build (reported as absent here).
 */
export function catalogDefaultsFor(
	strong: EffectiveSlot | null,
): CatalogDefaults | null {
	const model = strong ? { provider: strong.provider, id: strong.id } : undefined;
	if (!model) return null;
	const level = strong?.thinkingLevel;
	return {
		model,
		...(level !== undefined ? { thinkingLevel: level } : {}),
	};
}

/** The conversation agents' resolved default — what a settings-less chat
 *  runs: the strong slot, i.e. the birth-default for new sessions. */
export function catalogDefaults(): CatalogDefaults | null {
	return catalogDefaultsFor(effectiveSettings().models.strong);
}

/** Project the resolved per-role specs to the client DTO (pure — the
 *  settings UI's "Default: <actual pinned model>" caption reads this).
 *  BYOK (owner, 2026-09-22): an empty chain projects to NULL — the caption
 *  honestly shows "not configured", never a phantom default. */
export function rolePinsFor(
	models: Record<BackgroundModelRole, EffectiveModelSpec | undefined>,
): RolePins {
	const pins = {} as RolePins;
	for (const role of BACKGROUND_MODEL_ROLES) {
		const spec = models[role];
		pins[role] = spec
			? {
					model: { provider: spec.provider, id: spec.id },
					...(spec.thinkingLevel !== undefined ? { thinkingLevel: spec.thinkingLevel } : {}),
				}
			: null;
	}
	return pins;
}

/** The background roles' RESOLVED pins: the user's agent-models
 *  override → tier slot → nothing — the same resolution the agent wiring
 *  uses (src/server/stores.ts effectiveSettings), so the caption can
 *  never drift from what actually runs. */
export function catalogRolePins(): RolePins {
	return rolePinsFor(effectiveSettings().agent.models);
}

function catalogSlotsFor(slots: { strong: EffectiveSlot | null; cheap: EffectiveSlot | null; vision: EffectiveSlot | null }): SlotPins {
	const pins = {} as SlotPins;
	for (const name of ["strong", "cheap", "vision"] as const) {
		const slot: EffectiveSlot | null = slots[name];
		pins[name] = slot
			? {
					model: { provider: slot.provider, id: slot.id },
					...(slot.thinkingLevel !== undefined ? { thinkingLevel: slot.thinkingLevel } : {}),
					...(slot.cacheRetention !== undefined ? { cacheRetention: slot.cacheRetention } : {}),
				}
			: null;
	}
	return pins;
}

/** The three slot tiers' RESOLVED pins — effectiveSettings().models
 *  verbatim: the same resolution the engine wiring uses, so the Models
 *  settings page's captions cannot drift from what actually runs. NULL
 *  per tier that holds no model. */
export function catalogSlots(): SlotPins {
	return catalogSlotsFor(effectiveSettings().models);
}

/** The providers surface (model slots wave, 2026-09-20): one row per
 *  plain-key model provider (core/auth-keys.ts's pi-ai-derived table),
 *  with keyPresent read env-wins through the keys seam, fresh per call —
 *  saving a key immediately federates the provider into the picker. */
export function catalogProviders(settings = effectiveSettings()): CatalogProvider[] {
	piModels();
	const ignoreEnv = envKeysIgnored();
	const fileVars = authStore.authVars();
	const hasVar = (name: string): boolean => (ignoreEnv ? fileVars[name] : (process.env[name] ?? fileVars[name])) !== undefined;
	return AUTH_PROVIDER_KEYS.map((p) => ({
		id: p.id,
		envVar: p.envVar,
		keyPresent: hasVar(p.envVar) || (p.legacyEnvVar !== undefined && hasVar(p.legacyEnvVar)),
	})).concat([
		{ id: "chatgpt", envVar: "", keyPresent: chatGPTConnected() },
		{ id: CLAUDE_CODE_PROVIDER, envVar: "", keyPresent: claudeCodeAvailable() },
		{ id: ANTIGRAVITY_PROVIDER, envVar: "", keyPresent: antigravityAvailable() },
		...NATIVE_SUBSCRIPTIONS.map((p) => ({ id: p.logicalId, envVar: "", keyPresent: nativeSubscriptionConnected(p.providerId) })),
		// The custom endpoint: a row only when usable (base URL set). keyPresent
		// reflects usability, not key presence (keyless local servers are allowed).
		...(customProviderUsable(settings.customProvider)
			? [{ id: CUSTOM_PROVIDER.id, envVar: CUSTOM_PROVIDER.envVar, keyPresent: customProviderAvailable() }]
			: []),
	]).sort((a, b) => a.id.localeCompare(b.id));
}

/** The providers whose key is present — the picker federates exactly
 *  these (a keyless provider's models are unreachable by design; the
 *  Keys page is the discovery surface, same discipline as search). */
function keyedProviderIds(providers: readonly CatalogProvider[] = catalogProviders()): Set<string> {
	return new Set(providers.filter((p) => p.keyPresent).map((p) => p.id));
}

const modelDtoCache = new WeakMap<Model<Api>, ModelDto>();

/** Internal readonly DTO cache (used by modelCatalog/HTTP serialization). */
function toModelDtoReadonly(model: Model<Api>): ModelDto {
	let cached = modelDtoCache.get(model);
	if (!cached) {
		cached = {
			id: model.id,
			name: model.name,
			provider: model.provider,
			reasoning: model.reasoning,
			input: [...model.input],
			supportedLevels: getSupportedThinkingLevels(model),
			...(offUsesServerDefault(model) ? { offUsesServerDefault: true } : {}),
			cost: model.provider === CLAUDE_CODE_PROVIDER || model.provider === ANTIGRAVITY_PROVIDER || model.provider === CUSTOM_PROVIDER.id ? null : {
				input: model.cost.input,
				output: model.cost.output,
				cacheRead: model.cost.cacheRead,
				cacheWrite: model.cost.cacheWrite,
			},
			contextWindow: model.provider === CLAUDE_CODE_PROVIDER || model.provider === ANTIGRAVITY_PROVIDER ? null : model.contextWindow,
			maxTokens: model.provider === CLAUDE_CODE_PROVIDER || model.provider === ANTIGRAVITY_PROVIDER ? null : model.maxTokens,
		};
		modelDtoCache.set(model, cached);
	}
	return cached;
}

/** Project one catalog model to the client DTO. */
export function toModelDto(model: Model<Api>): ModelDto {
	const cached = toModelDtoReadonly(model);
	return {
		...cached,
		input: [...cached.input],
		supportedLevels: [...cached.supportedLevels],
		cost: cached.cost ? { ...cached.cost } : null,
	};
}

interface CachedSortedModels {
	key: string;
	overlay: unknown;
	customProvider: unknown;
	antigravityModels: readonly Model<Api>[];
	chatGptModels: readonly Model<"openai-responses">[];
	nativeSubModels: readonly Model<Api>[];
	models: ModelDto[];
}
const MODELS_CACHE_KEY = Symbol.for("lh.cache.modelCatalogList");
const OVERLAY_KEY = Symbol.for("lh.model-catalog-overlay");

function getCachedCatalogModels(
	keyed: ReadonlySet<string>,
	collection: ReturnType<typeof piModels>,
): ModelDto[] {
	const g = globalThis as Record<symbol, unknown>;
	const overlay = g[OVERLAY_KEY];
	const customProvider = collection.getProvider(CUSTOM_PROVIDER.id);
	const agy = keyed.has(ANTIGRAVITY_PROVIDER) ? antigravityModels() : [];
	const gpt = chatGPTModels();
	const nativeSubs = nativeSubscriptionModels();
	const key = [...keyed].sort().join(",");
	const prev = g[MODELS_CACHE_KEY] as CachedSortedModels | undefined;
	if (
		prev &&
		prev.key === key &&
		prev.overlay === overlay &&
		prev.customProvider === customProvider &&
		prev.antigravityModels.length === agy.length &&
		prev.antigravityModels.every((m, i) => m === agy[i]) &&
		prev.chatGptModels === gpt &&
		prev.nativeSubModels.length === nativeSubs.length &&
		prev.nativeSubModels.every((m, i) => m === nativeSubs[i])
	) {
		return prev.models;
	}
	const models = collection
		.getProviders()
		.filter((p) => keyed.has(p.id))
		.flatMap((p) => collection.getModels(p.id))
		.concat(agy)
		.map(toModelDtoReadonly)
		.sort((a, b) => (a.provider === b.provider ? a.id.localeCompare(b.id) : a.provider.localeCompare(b.provider)))
		.concat([...gpt, ...nativeSubs].map(toModelDtoReadonly));
	g[MODELS_CACHE_KEY] = {
		key,
		overlay,
		customProvider,
		antigravityModels: agy,
		chatGptModels: gpt,
		nativeSubModels: nativeSubs,
		models,
	} satisfies CachedSortedModels;
	return models;
}

/** The live-limits index (context-meter amendment, owner 2026-09-23):
 *  provider:id → contextWindow from pi's catalog, over the SAME keyed
 *  providers the picker federates. Native CLI aliases are excluded:
 *  only a session-specific CLI report can provide their denominator.
 *  For other models the stats-bar join holds /api/models' copy,
 *  and the activity feed (observability.ts) resolves job limits
 *  server-side through this. No hardcoded fallback exists anywhere:
 *  a model missing here reads limit-null (usage-only, honest render). */
export function catalogContextLimits(): Map<string, number> {
	const keyed = keyedProviderIds();
	const collection = piModels();
	const index = new Map<string, number>();
	for (const provider of collection.getProviders()) {
		if (!keyed.has(provider.id) || provider.id === CLAUDE_CODE_PROVIDER || provider.id === ANTIGRAVITY_PROVIDER) continue;
		for (const model of collection.getModels(provider.id)) {
			index.set(`${provider.id}:${model.id}`, model.contextWindow);
		}
	}
	for (const model of [...chatGPTModels(), ...nativeSubscriptionModels()]) index.set(`${model.provider}:${model.id}`, model.contextWindow);
	return index;
}

/** The full picker payload: every model of every configured provider
 *  (sorted by provider then id — stable, diff-friendly) + the config
 *  defaults a settings-less chat runs + the background roles' resolved
 *  pins (the settings UI's per-role default captions). */
export function modelCatalog(): ModelCatalogResponse {
	const settings = effectiveSettings();
	const providers = catalogProviders(settings);
	const keyed = keyedProviderIds(providers);
	const collection = piModels();
	const models = getCachedCatalogModels(keyed, collection);
	return {
		models,
		defaults: catalogDefaultsFor(settings.models.strong),
		rolePins: rolePinsFor(settings.agent.models),
		slots: catalogSlotsFor(settings.models),
		providers,
	};
}

/** App-only projection. Plugin inference keeps the last-known catalog's public shape. */
export function modelCatalogHttp(): ModelCatalogHttpResponse {
	const catalog = modelCatalog();
	const catalogError = chatGPTStatus().catalogError;
	return {
		...catalog,
		...(antigravityDiscoveryNeeded() ? { antigravityDiscoveryNeeded: true } : {}),
		providers: catalog.providers.map((provider) => {
			const error = provider.id === "chatgpt" ? catalogError : provider.id === ANTIGRAVITY_PROVIDER ? antigravityCatalogError() : undefined;
			return error ? { ...provider, catalogError: error } : provider;
		}),
	};
}

/** One validated outcome for a settings write. */
export type SettingsValidation =
	| { ok: true }
	| { ok: false; error: string; supported?: ThinkingLevel[] };

/** Validate a picker write against the catalog (the settings route's gate).
 *  `settings` is replace-whole: absent fields mean "config default".
 *  - model: provider must be configured, id must exist in its catalog.
 *  - thinkingLevel: must be in the resolved model's supported list —
 *    the model the picker writes against (settings.model, else config's
 *    prober/teacher pin; one controller, so the two specs share it). */
export function validateChatSettings(settings: ChatSettings): SettingsValidation {
	const providers = connectionProviderIds();
	if (settings.model) {
		const { provider, id } = settings.model;
		if (!providers.includes(provider)) {
			return { ok: false, error: `Unknown provider "${provider}" — configured: ${providers.join(", ")}` };
		}
		if (!connectionModel(provider, id)) {
			return { ok: false, error: `No model "${id}" in the ${provider} catalog` };
		}
	}
	// BYOK interlude (owner, 2026-09-22): thinking levels NEVER reject a
	// write — a model swap with a pinned level JUST WORKS. The WRITE clamps
	// the pin to the new model's nearest supported level (clampChatLevel
	// below, applied by the routes) and stores the clamped result; a bare
	// level with no model anywhere rides unchecked and clamps against
	// whatever the chain later holds at engine build.
	return { ok: true };
}

/** Validate introduced/replaced model selections, not unchanged saved pins.
 * A disconnected subscription loses its available catalog, but its stored
 * selections must not prevent repairing another slot or editing thinking.
 * Only the SAME slot's provider+id can pass through; runtime admission stays
 * separate. Callers without a stored section retain strict catalog checking. */
export function validateModelsSettings(settings: ModelsSettings, stored?: ModelsSettings): SettingsValidation {
	for (const name of MODEL_SLOTS) {
		const slot = settings[name];
		if (!slot) continue;
		const previous = stored?.[name]?.model;
		if (slot.model && previous && slot.model.provider === previous.provider && slot.model.id === previous.id) continue;
		const verdict = validateSlotSpec(name, slot);
		if (!verdict.ok) return verdict;
	}
	return { ok: true };
}

function validateSlotSpec(name: ModelSlotName, slot: { model?: { provider: string; id: string }; thinkingLevel?: ThinkingLevel }): SettingsValidation {
	const providers = connectionProviderIds();
	if (slot.model) {
		const { provider, id } = slot.model;
		if (!providers.includes(provider)) {
			return { ok: false, error: `Unknown provider "${provider}" — configured: ${providers.join(", ")}` };
		}
		if (!connectionModel(provider, id)) {
			return { ok: false, error: `No model "${id}" in the ${provider} catalog` };
		}
	}
	// BYOK interlude (owner, 2026-09-22): the supported-level verdict is
	// DEAD — a slot write with a pinned level never rejects; the WRITE
	// clamps the level to the model's nearest supported (clampModelsLevels
	// below, applied by the route) and stores the clamped result.
	return { ok: true };
}

// ─── clamp-on-write (owner ruling, interlude 2026-09-22) ─────────────────────
// A model swap with a pinned thinking level must JUST WORK: the pin
// translates to the new model's nearest supported level — pi's
// clampThinkingLevel, the SAME translation piEngineForSpec applies at
// runtime — and the clamped value is what lands in the record. The
// server is the truth: the record shows the clamped level after write.

/** Clamp one level against one model. Preserve the preference when metadata
 *  is unavailable for an unchanged saved pin; runtime clamps after reconnect. */
function clampLevelFor(provider: string, id: string, level: ThinkingLevel): ThinkingLevel {
	const model = connectionModel(provider, id);
	return model ? clampThinkingLevel(model, level) : level;
}

/** Translate a slot's effort against its own model. Custom ladders can change
 *  after a reconnect, so an unchanged model + level stays a preference even
 *  when a replace-whole settings write edits cache retention or another tier. */
export function clampModelsLevels(settings: ModelsSettings, stored?: ModelsSettings): ModelsSettings {
	const out: ModelsSettings = {};
	for (const name of MODEL_SLOTS) {
		const slot = settings[name];
		if (!slot?.model) continue;
		const { provider, id } = slot.model;
		const previous = stored?.[name];
		const unchangedCustom = provider === CUSTOM_PROVIDER.id && previous?.model?.provider === provider
			&& previous.model.id === id && previous.thinkingLevel === slot.thinkingLevel;
		out[name] = slot.thinkingLevel === undefined || unchangedCustom
			? slot
			: { ...slot, thinkingLevel: clampLevelFor(provider, id, slot.thinkingLevel) };
	}
	return out;
}

/** The chat-section write's level translation: a pinned thinkingLevel
 *  clamps against the body's own model, else the record's resolved strong
 *  slot (the conversation chain's fallback — what a settings-less chat
 *  would run). No model anywhere → rides unchecked (runtime clamps at
 *  engine build; the turn gate refuses the model-less chat anyway). */
export function clampChatLevel(settings: ChatSettings, strong: EffectiveSlot | null): ChatSettings {
	if (settings.thinkingLevel === undefined) return settings;
	const provider = settings.model?.provider ?? strong?.provider;
	const id = settings.model?.id ?? strong?.id;
	if (!provider || !id) return settings;
	return { ...settings, thinkingLevel: clampLevelFor(provider, id, settings.thinkingLevel) };
}
