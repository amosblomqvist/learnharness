/**
 * Reading the agent's session config: the approval mode, the model list and
 * each model's thinking levels. Both lists come ONLY from the agent's
 * `configOptions` selects; LearnHarness never invents ids or levels and reads
 * no older shapes.
 */
import type { Api, Model, ThinkingLevel } from "@earendil-works/pi-ai";

import { safeModelText, sanitizeLevels, sanitizeModelEntry } from "../../core/contracts/antigravity.ts";
import { isRecord } from "./acp-client.ts";
import { ANTIGRAVITY_API, ANTIGRAVITY_PROVIDER } from "./constants.ts";
import { antigravityToolsOn } from "../../core/fork-config.ts";

export { safeModelText, sanitizeLevels };

export interface AgentModel {
	id: string;
	name: string;
	/** The thinking levels the agent offers for this model, exactly as it names them. Unknown: undefined. */
	levels?: string[];
	/** The level the agent selects for this model when none is set. */
	defaultLevel?: string;
}

export interface ConfigSelect {
	configId: string;
	currentValue: string | undefined;
	values: AgentModel[];
}

function selectValues(options: unknown): AgentModel[] {
	if (!Array.isArray(options)) return [];
	return options.flatMap((option): AgentModel[] => {
		if (!isRecord(option)) return [];
		// Grouped selects hold their values one level down.
		if (Array.isArray(option.options)) return selectValues(option.options);
		// Dropped whenever its id, or a name it does give, is unsafe.
		const entry = sanitizeModelEntry(option.value, option.name);
		return entry ? [entry] : [];
	});
}

/** Whether a config option is the `key` select: by its id or its category. */
function isOption(entry: unknown, key: "mode" | "model" | "thought_level"): entry is Record<string, unknown> {
	return isRecord(entry) && (entry.id === key || entry.category === key);
}

/** The select whose id or category is `key` ("mode", "model" or "thought_level"). */
export function findConfigOption(configOptions: unknown, key: "mode" | "model" | "thought_level"): ConfigSelect | null {
	if (!Array.isArray(configOptions)) return null;
	const option = configOptions.find((entry) => isOption(entry, key));
	if (!isRecord(option) || typeof option.id !== "string") return null;
	return { configId: option.id, currentValue: typeof option.currentValue === "string" ? option.currentValue : undefined, values: selectValues(option.options) };
}

/** `options` with every mode select showing `modeId` as its current value. */
export function withModeOverride(options: unknown[], modeId: string): unknown[] {
	return options.map((option) => (isOption(option, "mode") ? { ...option, currentValue: modeId } : option));
}

/** The models these config options offer through their model option, or null when they have none.
 *  Older shapes (`models.availableModels`) are not read. */
export function modelsFromOptions(configOptions: unknown): AgentModel[] | null {
	const values = findConfigOption(configOptions, "model")?.values;
	if (!values) return null;
	const seen = new Set<string>();
	return values.filter((model) => !seen.has(model.id) && seen.add(model.id));
}

/** The models a session/new result (or a config_option_update) offers: modelsFromOptions of its configOptions. */
export function modelsFrom(result: unknown): AgentModel[] | null {
	if (!isRecord(result)) return null;
	return modelsFromOptions(result.configOptions);
}

/**
 * Whether pictures can go to the agent as image blocks: the tools switch is on, the model takes images,
 * and the agent's handshake (when it is known) accepts image prompts.
 */
export function canUsePromptImages(model: Model<Api>, handshake: { promptImages: boolean } | undefined): boolean {
	return antigravityToolsOn() && model.input.includes("image") && (handshake === undefined || handshake.promptImages);
}

/** The thinking levels offered by these options (for the model they currently select), and the selected one. */
export function levelsFrom(configOptions: unknown): { levels: string[]; defaultLevel?: string } {
	const option = findConfigOption(configOptions, "thought_level");
	if (!option) return { levels: [] };
	const levels = sanitizeLevels(option.values.map((value) => value.id));
	const current = option.currentValue;
	return { levels, ...(current && levels.includes(current) ? { defaultLevel: current } : {}) };
}

/** LearnHarness's levels, each sent to the agent under the same name when it offers that name. No "off". */
const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly (ThinkingLevel | "off")[];

export function thinkingLevelMap(levels: readonly string[]): Record<(typeof PI_LEVELS)[number], string | null> {
	return Object.fromEntries(PI_LEVELS.map((level) => [level, level !== "off" && levels.includes(level) ? level : null])) as Record<(typeof PI_LEVELS)[number], string | null>;
}

const SHARED_MODEL_FIELDS = {
	api: ANTIGRAVITY_API,
	provider: ANTIGRAVITY_PROVIDER,
	baseUrl: "",
	input: ["text"],
	// Pi-required placeholders, not prices or limits: the catalog DTO nulls
	// them and pricing reports Antigravity as unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: false,
	contextWindow: 1_000_000,
	maxTokens: 64_000,
} satisfies Omit<Model<Api>, "id" | "name">;

/** A model with at least one level LearnHarness can name reasons, floored at its lowest level (like Claude Code). */
export function toPiModel(model: AgentModel, providerId: string = ANTIGRAVITY_PROVIDER): Model<Api> {
	// Images reach the model with the tools switch on (learner images as prompt blocks, tool images as MCP results).
	const base = { ...SHARED_MODEL_FIELDS, provider: providerId, input: (antigravityToolsOn() ? ["text", "image"] : ["text"]) as Model<Api>["input"], id: model.id, name: model.name };
	const map = thinkingLevelMap(model.levels ?? []);
	if (!Object.values(map).some((value) => value !== null)) return base;
	return { ...base, reasoning: true, thinkingLevelMap: map };
}
