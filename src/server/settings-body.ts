/**
 * The shared settings-PUT body parsers — one seam per settings surface.
 * Extracted verbatim from the per-chat route (default-settings wave,
 * 2026-09-18): identical parse, identical errors. The section parsers
 * (settings-storage wave, 2026-09-19) follow the same house rules.
 *
 * Replace-whole semantics: the client sends the complete desired SECTION;
 * absent fields are absent overrides ({} clears everything). No merges, so
 * a stale client can never resurrect a cleared override. Unknown body keys
 * are dropped (same tolerance as parseSettingsBody) — unknown DISK keys are
 * a different concern and are preserved by the sanitizer (core/settings.ts).
 */

import path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { isHexColor, type ChatSettings } from "../core";
import { COLOR_OVERRIDE_KEYS, isThemeId, type AppearanceColorOverrides, type ColorOverrideKey } from "../core/themes.ts";
import type {
	AgentSettings,
	AppearanceSettings,
	BackgroundModelRole,
	CompactionSettings,
	CustomModelOverride,
	DisclosureKind,
	GeneralSettings,
	DictationSettings,
	GraphSettings,
	ModelsSettings,
	ModelSlot,
	RoleModelOverride,
} from "../core/settings.ts";
import {
	BACKGROUND_MODEL_ROLES,
	CACHE_RETENTIONS,
	COMPACTION_THRESHOLD_FLOOR,
	CUSTOM_MODEL_PIN_FLOOR,
	DISCLOSURE_KINDS,
	EXTRACTION_CHUNK_TOKENS_FLOOR,
	isTranscriptMaxWidth,
	MODEL_SLOTS,
	TRANSCRIPT_WIDTH_MAX_REM,
	TRANSCRIPT_WIDTH_MIN_REM,
} from "../core/settings.ts";
import { WRITABLE_TOOL_KEYS } from "../core/pending.ts";
import { isSearchEngineId, SEARCH_ENGINES } from "../core/search.ts";
import { isDictationLanguage } from "../core/dictation.ts";
import { parseFileAccessSettings } from "../core/file-access.ts";

/** Parsed-or-rejected — `ok: false` carries the 400's error message. */
export type SettingsBodyResult<T> = { ok: true; settings: T } | { ok: false; error: string };

/** Section parsers throw Reject on the first bad field; parse() turns it into the 400 result.
 *  Replace-whole, strict on every known field, unknown keys dropped. */
class Reject extends Error {}
function must(ok: unknown, message: string): asserts ok {
	if (!ok) throw new Reject(message);
}
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const recOf = (v: unknown, message: string): Rec => {
	must(isRec(v), message);
	return v as Rec;
};
const isInt = (v: unknown, min: number, max = Infinity): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
function parse<T>(body: unknown, fill: (raw: Rec) => T): SettingsBodyResult<T> {
	if (!isRec(body)) return { ok: false, error: "Invalid JSON body" };
	try {
		return { ok: true, settings: fill(body) };
	} catch (error) {
		if (error instanceof Reject) return { ok: false, error: error.message };
		throw error;
	}
}
/** Copy each present field of `keys` to `out`, requiring a boolean. */
function copyBooleans(raw: Rec, out: object, keys: readonly string[], suffix = "a boolean"): void {
	for (const key of keys)
		if (raw[key] !== undefined) {
			must(typeof raw[key] === "boolean", `${key} must be ${suffix}`);
			(out as Rec)[key] = raw[key];
		}
}
const oneOf = (list: readonly string[], key: string, kind: string): void =>
	must(list.includes(key), `unknown ${kind} "${key}" (supported: ${list.join(", ")})`);
/** A {provider, id} model pair, or undefined when absent. */
function modelPair(value: unknown, message: string): { provider: string; id: string } | undefined {
	if (value === undefined) return undefined;
	const m = value as { provider?: unknown; id?: unknown } | null;
	must(typeof m === "object" && m !== null && typeof m.provider === "string" && typeof m.id === "string", message);
	return { provider: m!.provider as string, id: m!.id as string };
}
/** A finite number floored, at or above `floor`. */
function flooredAtLeast(value: unknown, name: string, floor: number, why: string): number {
	must(typeof value === "number" && Number.isFinite(value), `${name} must be a number`);
	const floored = Math.floor(value as number);
	must(floored >= floor, `${name} must be at least ${floor} (${why})`);
	return floored;
}

export function parseSettingsBody(body: unknown): SettingsBodyResult<ChatSettings> {
	return parse(body, (raw) => {
		const settings: ChatSettings = {};
		const model = modelPair(raw.model, "model must be {provider, id}");
		if (model) settings.model = model;
		if (raw.thinkingLevel !== undefined) {
			must(typeof raw.thinkingLevel === "string", "thinkingLevel must be a string");
			settings.thinkingLevel = raw.thinkingLevel as ThinkingLevel;
		}
		return settings;
	});
}

/** general: { autoUpdate?: boolean } */
export const parseGeneralSettingsBody = (body: unknown): SettingsBodyResult<GeneralSettings> =>
	parse(body, (raw) => {
		const settings: GeneralSettings = {};
		copyBooleans(raw, settings, ["autoUpdate"]);
		return settings;
	});

/** claudeCode: explicit app-wide opt-in. Empty section resets to off. */
export const parseClaudeCodeSettingsBody = (body: unknown): SettingsBodyResult<{ enabled?: boolean }> =>
	parse(body, (raw) => {
		const settings: { enabled?: boolean } = {};
		copyBooleans(raw, settings, ["enabled"]);
		return settings;
	});

/** agent.models: only the known background roles; each override's fields mirror ChatSettings. */
function parseRoleOverride(value: unknown, role: string): RoleModelOverride {
	const raw = recOf(value, `${role} must be an object`);
	const override: RoleModelOverride = {};
	const model = modelPair(raw.model, `${role}.model must be {provider, id}`);
	if (model) override.model = model;
	if (raw.thinkingLevel !== undefined) {
		must(typeof raw.thinkingLevel === "string", `${role}.thinkingLevel must be a string`);
		override.thinkingLevel = raw.thinkingLevel as ThinkingLevel;
	}
	return override;
}

/** A boolean map (tools / prompts / expandByDefault switches): every value must be boolean. */
function parseBooleanMap(value: unknown, field: string, check?: (key: string) => void): Record<string, boolean> {
	const out: Record<string, boolean> = {};
	for (const [key, entry] of Object.entries(recOf(value, `${field} must be an object`))) {
		check?.(key);
		must(typeof entry === "boolean", `${field}.${key} must be a boolean`);
		out[key] = entry;
	}
	return out;
}

/** agent: { workerRequestConcurrency?, models?, tools?, prompts?, search?, graphTools?, fileAccess? } — model/thinking
 *  validity against the catalog and prompt switch-on membership are the route's checks. */
export function parseAgentSettingsBody(body: unknown): SettingsBodyResult<AgentSettings> {
	return parse(body, (raw) => {
		const settings: AgentSettings = {};
		if (raw.workerRequestConcurrency !== undefined) {
			must(
				isInt(raw.workerRequestConcurrency, 1) && Number.isSafeInteger(raw.workerRequestConcurrency),
				"workerRequestConcurrency must be a positive, safely representable whole number",
			);
			settings.workerRequestConcurrency = raw.workerRequestConcurrency as number;
		}
		if (raw.models !== undefined) {
			const parsed: NonNullable<AgentSettings["models"]> = {};
			for (const [role, value] of Object.entries(recOf(raw.models, "models must be an object"))) {
				oneOf(BACKGROUND_MODEL_ROLES, role, "role");
				const override = parseRoleOverride(value, role);
				if (Object.keys(override).length) parsed[role as BackgroundModelRole] = override;
			}
			if (Object.keys(parsed).length) settings.models = parsed;
		}
		// Unknown tool keys are rejected at WRITE time: once the bridge honors a persisted bogus key it would drift.
		if (raw.tools !== undefined) settings.tools = parseBooleanMap(raw.tools, "tools", (key) => oneOf(WRITABLE_TOOL_KEYS, key, "tool"));
		if (raw.prompts !== undefined) settings.prompts = parseBooleanMap(raw.prompts, "prompts");
		if (raw.search !== undefined) {
			const search = recOf(raw.search, "search must be an object");
			if (search.engine !== undefined) {
				must(isSearchEngineId(search.engine), `search.engine must be ${SEARCH_ENGINES.map((engine) => `"${engine.id}"`).join(", ")}`);
				settings.search = { engine: search.engine as never };
			}
		}
		// Prober graph tools: object shape only; `enabled` boolean when present. Absent = ON.
		if (raw.graphTools !== undefined) {
			const graphTools = recOf(raw.graphTools, "graphTools must be an object");
			must(graphTools.enabled === undefined || typeof graphTools.enabled === "boolean", "graphTools.enabled must be a boolean");
			settings.graphTools = graphTools.enabled === undefined ? {} : { enabled: graphTools.enabled as boolean };
		}
		if (raw.fileAccess !== undefined) {
			const parsed = parseFileAccessSettings(raw.fileAccess);
			if (!parsed.ok) throw new Reject(parsed.error);
			must(
				!parsed.settings.folders.some((folder) => folder !== "~" && !folder.startsWith("~/") && !path.isAbsolute(folder)),
				"fileAccess.folders must be absolute on the server filesystem (or start with ~/)",
			);
			settings.fileAccess = parsed.settings;
		}
		return settings;
	});
}

/** A hex-or-null color field (appearance colors): null = default. */
function hexOrNull(value: unknown, field: string): string | null {
	if (value === null) return null;
	must(typeof value === "string" && isHexColor(value), `${field} must be a #hex color or null`);
	return value as string;
}

/** appearance: theme (shape-checked; existence is the route's check), colors, fonts, switches, mdRendering, expandByDefault. */
export function parseAppearanceSettingsBody(body: unknown): SettingsBodyResult<AppearanceSettings> {
	return parse(body, (raw) => {
		const settings: AppearanceSettings = {};
		if (raw.theme !== undefined) {
			must(isThemeId(raw.theme), "theme must be a theme id (lowercase slug)");
			settings.theme = raw.theme as string;
		}
		if (raw.background !== undefined) settings.background = hexOrNull(raw.background, "background");
		if (raw.colors !== undefined) {
			const out: AppearanceColorOverrides = {};
			for (const [key, value] of Object.entries(recOf(raw.colors, "colors must be an object"))) {
				oneOf(COLOR_OVERRIDE_KEYS, key, "color");
				out[key as ColorOverrideKey] = hexOrNull(value, `colors.${key}`);
			}
			settings.colors = out;
		}
		if (raw.fontFamily !== undefined) {
			must(
				raw.fontFamily === null || (typeof raw.fontFamily === "string" && raw.fontFamily.trim()),
				"fontFamily must be a non-empty string or null",
			);
			settings.fontFamily = raw.fontFamily as string | null;
		}
		if (raw.proseFontSize !== undefined) {
			must(isInt(raw.proseFontSize, 12, 24), "proseFontSize must be an integer between 12 and 24");
			settings.proseFontSize = raw.proseFontSize as number;
		}
		copyBooleans(raw, settings, ["codeLigatures", "sessionNameSerif", "compactSessionList"]);
		if (raw.transcriptMaxWidth !== undefined) {
			must(
				isTranscriptMaxWidth(raw.transcriptMaxWidth),
				`transcriptMaxWidth must be an even integer between ${TRANSCRIPT_WIDTH_MIN_REM} and ${TRANSCRIPT_WIDTH_MAX_REM} (rem) or null for Full`,
			);
			settings.transcriptMaxWidth = raw.transcriptMaxWidth;
		}
		copyBooleans(raw, settings, ["adaptiveQuestions"]);
		if (raw.mdRendering !== undefined) {
			const md = recOf(raw.mdRendering, "mdRendering must be an object");
			const rendering: NonNullable<AppearanceSettings["mdRendering"]> = {};
			if (md.headingWeight !== undefined) {
				must(isInt(md.headingWeight, 100, 900), "mdRendering.headingWeight must be an integer between 100 and 900");
				rendering.headingWeight = md.headingWeight as number;
			}
			for (const key of ["boldColor", "italicColor"] as const)
				if (md[key] !== undefined) rendering[key] = hexOrNull(md[key], `mdRendering.${key}`);
			if (Object.keys(rendering).length) settings.mdRendering = rendering;
		}
		if (raw.expandByDefault !== undefined) {
			settings.expandByDefault = parseBooleanMap(raw.expandByDefault, "expandByDefault", (kind) =>
				oneOf(DISCLOSURE_KINDS, kind, "expandByDefault kind"),
			) as NonNullable<AppearanceSettings["expandByDefault"]>;
		}
		return settings;
	});
}

/** graph: the master switch, the rendering switch and the extraction chunk budget (absent = factory default at resolution).
 *  Old-shape keys are ignored, not rejected. */
export function parseGraphSettingsBody(body: unknown): SettingsBodyResult<GraphSettings> {
	return parse(body, (raw) => {
		const settings: GraphSettings = {};
		copyBooleans(raw, settings, ["enabled", "rendering"]);
		// Every run pays the graph-carrying prompt overhead — penny-batches cost more than the content is worth.
		if (raw.extractionChunkTokens !== undefined)
			settings.extractionChunkTokens = flooredAtLeast(
				raw.extractionChunkTokens,
				"extractionChunkTokens",
				EXTRACTION_CHUNK_TOKENS_FLOOR,
				"smaller batches waste the per-run graph overhead",
			);
		return settings;
	});
}

/** models: { strong?, cheap?, vision? } — each slot is a role override that MUST set a model (a thinkingLevel alone
 *  cannot run; an absent slot = unset). Catalog validity is the route's check. */
export function parseModelsSettingsBody(body: unknown): SettingsBodyResult<ModelsSettings> {
	return parse(body, (raw) => {
		const settings: ModelsSettings = {};
		for (const key of Object.keys(raw)) {
			oneOf(MODEL_SLOTS, key, "slot");
			const slot: ModelSlot = parseRoleOverride(raw[key], key);
			must(slot.model, `slot "${key}" must set a model (thinkingLevel alone cannot run — absent slot = unset)`);
			const retention = (raw[key] as Rec).cacheRetention;
			if (retention !== undefined) {
				must(
					CACHE_RETENTIONS.some((value) => value === retention),
					`${key}.cacheRetention must be none, short, or long`,
				);
				slot.cacheRetention = retention as ModelSlot["cacheRetention"];
			}
			settings[key as (typeof MODEL_SLOTS)[number]] = slot;
		}
		return settings;
	});
}

/** compaction: reasoning accounting (boolean, default off) and the projected-token budget at which a session summarizes
 *  its history. The floor is anti-churn: each compaction keeps a ~20k-token recent tail. Absent = factory default. */
export function parseCompactionSettingsBody(body: unknown): SettingsBodyResult<CompactionSettings> {
	return parse(body, (raw) => {
		const settings: CompactionSettings = {};
		copyBooleans(raw, settings, ["includeReasoning"], "true or false");
		if (raw.thresholdTokens !== undefined)
			settings.thresholdTokens = flooredAtLeast(
				raw.thresholdTokens,
				"thresholdTokens",
				COMPACTION_THRESHOLD_FLOOR,
				"compaction keeps a ~20k-token recent tail — smaller budgets would churn it",
			);
		return settings;
	});
}

/** dictation: { language?: one of Nova-3's supported language codes } */
export function parseDictationSettingsBody(body: unknown): SettingsBodyResult<DictationSettings> {
	return parse(body, (raw) => {
		if (raw.language === undefined) return {};
		must(isDictationLanguage(raw.language), "Unsupported dictation language");
		return { language: raw.language };
	});
}

/** The custom endpoint's per-model pins (PATCH /api/custom-provider): the whole desired map. A token count must be a
 *  whole number at or above the floor; `reasoning` is the tri-state capability pin, not an execution toggle. */
export function parseCustomModelOverridesBody(body: unknown): SettingsBodyResult<Record<string, CustomModelOverride>> {
	return parse(body, (raw) => {
		const map = recOf(raw.overrides, "overrides must be a { modelId: { context?, maxTokens?, reasoning? } } map");
		const out: Record<string, CustomModelOverride> = {};
		for (const [key, value] of Object.entries(map)) {
			const id = key.trim();
			must(id, "override keys must be non-empty model ids");
			const entry = recOf(value, `override for ${id} must be an object`);
			const pin: CustomModelOverride = {};
			for (const field of ["context", "maxTokens"] as const) {
				if (entry[field] === undefined) continue;
				must(
					isInt(entry[field], CUSTOM_MODEL_PIN_FLOOR),
					`${field} for ${id} must be a whole number of tokens at least ${CUSTOM_MODEL_PIN_FLOOR}`,
				);
				pin[field] = entry[field] as number;
			}
			if (entry.reasoning !== undefined) {
				must(typeof entry.reasoning === "boolean", `reasoning for ${id} must be true or false`);
				pin.reasoning = entry.reasoning;
			}
			Object.defineProperty(out, id, { value: pin, enumerable: true, configurable: true, writable: true });
		}
		return out;
	});
}

/** The section→parser map for PUT /api/settings/[section]. The custom endpoint
 *  is NOT a section — it connects via POST /api/custom-provider. */
export const SETTINGS_SECTIONS = {
	general: parseGeneralSettingsBody,
	chat: parseSettingsBody,
	agent: parseAgentSettingsBody,
	appearance: parseAppearanceSettingsBody,
	graph: parseGraphSettingsBody,
	compaction: parseCompactionSettingsBody,
	models: parseModelsSettingsBody,
	dictation: parseDictationSettingsBody,
	claudeCode: parseClaudeCodeSettingsBody,
} as const;

export type SettingsSectionName = keyof typeof SETTINGS_SECTIONS;
