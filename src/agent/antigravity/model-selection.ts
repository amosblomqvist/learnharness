import { clampThinkingLevel } from "@earendil-works/pi-ai";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AcpRequestOptions } from "./acp-client.ts";

export interface AcpOffer { id: string; name: string }
export interface AcpSelect {
	configId?: string;
	currentValue?: string;
	values: AcpOffer[];
}

export interface AcpSelectionClient {
	request<T = unknown>(method: string, params?: Record<string, unknown>, options?: AcpRequestOptions): Promise<T>;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function nonempty(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

/** ACP select options can contain groups. IDs remain exactly as advertised. */
function selectValues(value: unknown): AcpOffer[] {
	const seen = new Set<string>();
	const values: AcpOffer[] = [];
	function visit(entries: unknown, depth: number) {
		if (!Array.isArray(entries) || depth > 8) return;
		for (const raw of entries) {
			const entry = record(raw);
			if (!entry) continue;
			const id = nonempty(entry.value);
			if (id && !seen.has(id)) {
				seen.add(id);
				values.push({ id, name: nonempty(entry.name) ?? id });
			} else if (!id) visit(entry.options, depth + 1);
		}
	}
	visit(value, 0);
	return values;
}

function configSelect(session: unknown, predicate: (option: Record<string, unknown>) => boolean): AcpSelect | undefined {
	const options = record(session)?.configOptions;
	if (!Array.isArray(options)) return;
	for (const raw of options) {
		const option = record(raw);
		if (!option || option.type !== "select" || !predicate(option)) continue;
		const configId = nonempty(option.id);
		if (configId) return { configId, currentValue: nonempty(option.currentValue), values: selectValues(option.options) };
	}
}

export function acpModelOption(session: unknown): AcpSelect | undefined {
	const config = configSelect(session, (option) => option.id === "model")
		?? configSelect(session, (option) => option.category === "model");
	if (config) return config;
	// Compatibility with ACP's older model selector. Never infer model IDs.
	const models = record(record(session)?.models);
	if (!models || !Array.isArray(models.availableModels)) return;
	return {
		currentValue: nonempty(models.currentModelId),
		values: selectValues(models.availableModels.map((raw) => ({ value: record(raw)?.modelId, name: record(raw)?.name }))),
	};
}

export function acpEffortOption(session: unknown): AcpSelect | undefined {
	return configSelect(session, (option) => ["effort", "reasoning_effort", "thought_level", "thinking"].includes(String(option.id))
		|| ["thought_level", "thinking"].includes(String(option.category)));
}

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Only use tiers we can identify in an actual offered value. Unknown tiers
 * remain the CLI's choice; do not fabricate a value or suffix. */
export function effortLevelMap(option: AcpSelect | undefined): Record<ThinkingLevel, string | null> {
	const map = Object.fromEntries(THINKING_LEVELS.map((level) => [level, null])) as Record<ThinkingLevel, string | null>;
	for (const value of option?.values ?? []) {
		const level = THINKING_LEVELS.find((level) => level === value.id.toLowerCase());
		if (level && (map[level] === null || value.id === option?.currentValue)) map[level] = value.id;
	}
	return map;
}

export function acpSessionId(session: unknown): string {
	const id = nonempty(record(session)?.sessionId);
	if (!id) throw new Error("Antigravity did not create an ACP session.");
	return id;
}

export class AntigravityModelNotAdvertisedError extends Error {
	readonly modelId: string;
	constructor(modelId: string) {
		super("The selected model is not advertised by Antigravity. Refresh the model catalog.");
		this.name = "AntigravityModelNotAdvertisedError";
		this.modelId = modelId;
	}
}

/** Shared by discovery and runtime. Verify the model change before trusting
 * its effort choices (those in session/new describe the initial model only). */
export async function setAdvertisedModel(client: AcpSelectionClient, session: unknown, modelId: string, options?: AcpRequestOptions): Promise<unknown> {
	const selector = acpModelOption(session);
	if (!selector?.values.some((model) => model.id === modelId)) throw new AntigravityModelNotAdvertisedError(modelId);
	if (selector.currentValue === modelId) return session;
	const sessionId = acpSessionId(session);
	if (!selector.configId) {
		await client.request("session/set_model", { sessionId, modelId }, options);
		// Legacy method returns no updated effort options. The previous model's
		// options are not applicable to this one.
		return undefined;
	}
	const result = await client.request("session/set_config_option", { sessionId, configId: selector.configId, value: modelId }, options);
	if (acpModelOption(result)?.currentValue !== modelId) throw new Error("Antigravity did not confirm the selected model.");
	return { ...record(result), sessionId };
}

// A secondary setting may return only the changed option. If it also
// reports an active model, it must still be the one selected for this turn.
function assertUnchangedModel(result: unknown, modelId: string): void {
	// A legacy confirmation may include the current ID without repeating its offers.
	const active = acpModelOption(result)?.currentValue ?? nonempty(record(record(result)?.models)?.currentModelId);
	if (active !== undefined && active !== modelId) throw new Error("Antigravity did not confirm the selected model.");
}

async function ensurePermissionMode(client: AcpSelectionClient, session: unknown, sessionId: string, modelId: string, options?: AcpRequestOptions): Promise<unknown> {
	const mode = configSelect(session, (option) => option.id === "mode" || option.category === "mode");
	if (!mode?.configId || mode.currentValue === "default") return session;
	if (!mode.values.some((value) => value.id === "default")) throw new Error("Antigravity did not offer its default permission mode.");
	const result = await client.request("session/set_config_option", { sessionId, configId: mode.configId, value: "default" }, options);
	if (configSelect(result, (option) => option.id === mode.configId)?.currentValue !== "default") throw new Error("Antigravity did not confirm its default permission mode.");
	assertUnchangedModel(result, modelId);
	return result;
}

export async function selectAntigravityModel(client: AcpSelectionClient, session: unknown, modelId: string, thinkingLevel?: ThinkingLevel, options?: AcpRequestOptions): Promise<void> {
	const sessionId = acpSessionId(session);
	const selected = await setAdvertisedModel(client, session, modelId, options);
	const permitted = await ensurePermissionMode(client, selected ?? session, sessionId, modelId, options);
	// Legacy model switching does not report the new model's effort choices.
	const effort = selected === undefined ? undefined : acpEffortOption(permitted);
	if (!effort?.configId) return;
	const thinkingLevelMap = effortLevelMap(effort);
	// No recognized levels means no meaningful override. Pi forwards off as
	// undefined for simple streams; if off is not offered, keep the CLI default.
	if (!Object.values(thinkingLevelMap).some((value) => value !== null)) return;
	const requested = thinkingLevel ?? "off";
	if (requested === "off" && !thinkingLevelMap.off) return;
	const level = clampThinkingLevel({ reasoning: true, thinkingLevelMap } as Parameters<typeof clampThinkingLevel>[0], requested);
	const value = thinkingLevelMap[level];
	if (!value || value === effort.currentValue) return;
	const result = await client.request("session/set_config_option", { sessionId, configId: effort.configId, value }, options);
	if (acpEffortOption(result)?.currentValue !== value) throw new Error("Antigravity did not confirm the selected thinking level.");
	assertUnchangedModel(result, modelId);
}
