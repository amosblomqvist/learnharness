/**
 * An explicit value in the record wins; an absent key resolves to the factory
 * default, except models: there are no factory models, so an empty chain resolves
 * to null/undefined and whatever needs it refuses (503 models_not_configured).
 * Browser-safe: import config types only (config.ts pulls node:path).
 */

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ModelRole } from "../../config.ts";
import type { ChatSettings } from "./contracts/chat.ts";
import type { SearchEngineId } from "./search.ts";
import {
	BACKGROUND_MODEL_ROLES,
	DISCLOSURE_KINDS,
	FACTORY_SETTINGS,
	ROLE_SLOT,
	type AppearanceSettings,
	type BackgroundModelRole,
	type DisclosureKind,
	type FactorySettings,
	type DictationSettings,
	type CompactionSettings,
	type CustomModel,
	type CustomModelOverride,
	type GraphSettings,
	type ModelSlot,
	type ModelSlotName,
	type RoleModelOverride,
	type UserSettings,
} from "./settings.ts";

/** An unset thinking level is legal: the engine build picks it from DEFAULT_THINKING_ORDER.
 *  A slot without a model is inert (kept on disk, resolved as null). */
export interface EffectiveSlot {
	cacheRetention?: ModelSlot["cacheRetention"];
	provider: string;
	id: string;
	thinkingLevel?: ThinkingLevel;
}

/** Undefined means the role's whole chain came up empty. */
export interface EffectiveModelSpec {
	provider: string;
	id: string;
	thinkingLevel?: ThinkingLevel;
}

export type EffectiveAppearance = FactorySettings["appearance"];

export function resolveExpandByDefault(stored: AppearanceSettings["expandByDefault"]): Record<DisclosureKind, boolean> {
	const factory = FACTORY_SETTINGS.appearance.expandByDefault;
	return Object.fromEntries(DISCLOSURE_KINDS.map((kind) => [kind, stored?.[kind] ?? factory[kind]])) as Record<DisclosureKind, boolean>;
}

export interface EffectiveSettings {
	dictation: Required<DictationSettings>;
	agent: {
		workerRequestConcurrency: number;
		models: Record<BackgroundModelRole, EffectiveModelSpec | undefined>;
		/** As stored; absent key → enabled. */
		tools: Record<string, boolean>;
		/** As stored; absent key → override off. */
		prompts: Record<string, boolean>;
		/** As stored; engine resolution needs the keys, so it happens in server/search.ts. */
		search: { engine?: SearchEngineId };
		/** As stored; absent → on. Consumers use graphToolsEnabled. */
		graphTools: { enabled?: boolean };
	};
	/** Null when the tier holds no model. */
	models: Record<ModelSlotName, EffectiveSlot | null>;
	appearance: EffectiveAppearance;
	graph: Required<GraphSettings>;
	compaction: Required<CompactionSettings>;
	customProvider: { baseUrl: string; models: CustomModel[]; overrides: Record<string, CustomModelOverride>; manualModels: string[] };
}

/** The chat's own model override over the strong slot, field by field (a bare chat
 *  thinking level uses the strong slot's model). Null means no model anywhere. */
export function resolveConversationSpec(
	chat: ChatSettings | undefined,
	strong: EffectiveSlot | null,
): EffectiveModelSpec | null {
	const model = chat?.model ?? (strong ? { provider: strong.provider, id: strong.id } : undefined);
	if (!model) return null;
	return {
		provider: model.provider,
		id: model.id,
		thinkingLevel: chat?.thinkingLevel ?? strong?.thinkingLevel,
	};
}

/** The chat's conversation chain under the optional agent.models.sideQuestion override, field by field. */
export function resolveSideQuestionSpec(chat: ChatSettings | undefined, record: UserSettings | null): EffectiveModelSpec | null {
	const conversation = resolveConversationSpec(chat, resolveSlot(record?.models?.strong));
	const override = record?.agent?.models?.sideQuestion;
	const model = override?.model ?? (conversation ? { provider: conversation.provider, id: conversation.id } : undefined);
	if (!model) return null;
	return { provider: model.provider, id: model.id, thinkingLevel: override?.thinkingLevel ?? conversation?.thinkingLevel };
}

/** Role override (background roles only) → slot → nothing. Undefined means the chain
 *  came up empty; the per-need refusal gates fire on exactly that. */
export function resolveRoleSpec(role: ModelRole, record: UserSettings | null): EffectiveModelSpec | undefined {
	const bg = BACKGROUND_MODEL_ROLES as readonly string[];
	const override = bg.includes(role) ? record?.agent?.models?.[role as BackgroundModelRole] : undefined;
	return resolveModelSpec(role, override, record?.models);
}

/** Null when the tier holds no model; a thinking-level-only slot is inert. */
export function resolveSlot(slot: ModelSlot | undefined): EffectiveSlot | null {
	if (!slot?.model) return null;
	return {
		provider: slot.model.provider, id: slot.model.id, thinkingLevel: slot.thinkingLevel,
		...(slot.cacheRetention !== undefined ? { cacheRetention: slot.cacheRetention } : {}),
	};
}

/** Override → slot, each field independent (an override may borrow only the slot's model
 *  or only its thinking level). Undefined when no model resolved. */
export function resolveModelSpec(
	role: ModelRole,
	override: RoleModelOverride | undefined,
	slots?: Partial<Record<ModelSlotName, ModelSlot>>,
): EffectiveModelSpec | undefined {
	const slotName = ROLE_SLOT[role] as ModelSlotName | undefined;
	const slot = slotName ? slots?.[slotName] : undefined;
	const model = override?.model ?? slot?.model;
	if (!model) return undefined;
	return {
		provider: model.provider,
		id: model.id,
		thinkingLevel: override?.thinkingLevel ?? slot?.thinkingLevel,
	};
}

/** `record` is null on first boot. Model fields resolve to null/undefined when unset. */
export function resolveSettings(record: UserSettings | null): EffectiveSettings {
	const agent = record?.agent ?? {};
	const modelsSection = record?.models ?? {};
	const appearance = record?.appearance ?? {};
	const md = appearance.mdRendering ?? {};
	const graph = record?.graph ?? {};
	const factoryAppearance = FACTORY_SETTINGS.appearance;
	const factoryMd = factoryAppearance.mdRendering;
	const models = {} as Record<BackgroundModelRole, EffectiveModelSpec | undefined>;
	for (const role of BACKGROUND_MODEL_ROLES) {
		models[role] = resolveModelSpec(role, agent.models?.[role], modelsSection);
	}
	return {
		dictation: {
			language: record?.dictation?.language ?? FACTORY_SETTINGS.dictation.language,
		},
		agent: {
			workerRequestConcurrency: agent.workerRequestConcurrency ?? FACTORY_SETTINGS.agent.workerRequestConcurrency,
			models,
			tools: agent.tools ?? {},
			prompts: agent.prompts ?? {},
			search: agent.search ?? {},
			graphTools: agent.graphTools ?? {},
		},
		models: {
			strong: resolveSlot(modelsSection.strong),
			cheap: resolveSlot(modelsSection.cheap),
			vision: resolveSlot(modelsSection.vision),
		},
		appearance: {
			fontFamily: appearance.fontFamily ?? factoryAppearance.fontFamily,
			proseFontSize: appearance.proseFontSize ?? factoryAppearance.proseFontSize,
			codeLigatures: appearance.codeLigatures ?? factoryAppearance.codeLigatures,
			sessionNameSerif: appearance.sessionNameSerif ?? factoryAppearance.sessionNameSerif,
			compactSessionList: appearance.compactSessionList ?? factoryAppearance.compactSessionList,
			transcriptMaxWidth: appearance.transcriptMaxWidth ?? factoryAppearance.transcriptMaxWidth,
			adaptiveQuestions: appearance.adaptiveQuestions ?? factoryAppearance.adaptiveQuestions,
			mdRendering: {
				headingWeight: md.headingWeight ?? factoryMd.headingWeight,
			},
			expandByDefault: resolveExpandByDefault(appearance.expandByDefault),
		},
		graph: {
			enabled: graph.enabled ?? FACTORY_SETTINGS.graph.enabled,
			// Display-only: picks the home's main view (canvas vs chains), never gates data.
			rendering: graph.rendering ?? FACTORY_SETTINGS.graph.rendering,
		},
		compaction: {
			thresholdTokens: record?.compaction?.thresholdTokens ?? FACTORY_SETTINGS.compaction.thresholdTokens,
			includeReasoning: record?.compaction?.includeReasoning ?? FACTORY_SETTINGS.compaction.includeReasoning,
		},
		customProvider: {
			baseUrl: record?.customProvider?.baseUrl ?? "",
			models: record?.customProvider?.models ?? [],
			overrides: record?.customProvider?.overrides ?? {},
			manualModels: record?.customProvider?.manualModels ?? [],
		},
	};
}

export function extractionEnabled(graph: { enabled: boolean }): boolean {
	return graph.enabled;
}

/** The toggle gates tool registration, but the tools mean nothing unless the graph runs. */
export function graphToolsEnabled(effective: {
	graph: { enabled: boolean };
	agent: { graphTools: { enabled?: boolean } };
}): boolean {
	return effective.graph.enabled && (effective.agent.graphTools.enabled ?? true);
}


