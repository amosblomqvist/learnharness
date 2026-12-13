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
import { isThemeStyle, THEME_STYLE_IDS } from "../core/theme-styles.ts";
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
	PluginSourceRepo,
	PluginSourcesSettings,
	StudyTimeSettings,
	SyncSettings,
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
	MAX_PLUGIN_SOURCES,
	MODEL_SLOTS,
	normalizeAndValidatePluginSourceUrl,
	normalizePluginSourceId,
	TRANSCRIPT_WIDTH_MAX_REM,
	TRANSCRIPT_WIDTH_MIN_REM,
} from "../core/settings.ts";
export { normalizeAndValidatePluginSourceUrl };
import { WRITABLE_TOOL_KEYS } from "../core/pending.ts";
import { isSearchEngineId, SEARCH_ENGINES } from "../core/search.ts";
import { isDictationLanguage, isDictationEngineId, isGroqDictationModel } from "../core/dictation.ts";
import { normalizeBaseUrl, sanitizeDictationSettings } from "../core/settings.ts";
import { parseFileAccessSettings } from "../core/file-access.ts";

/** Parsed-or-rejected — `ok: false` carries the 400's error message. */
export type SettingsBodyResult<T> =
	| { ok: true; settings: T }
	| { ok: false; error: string };

export function parseSettingsBody(body: unknown): SettingsBodyResult<ChatSettings> {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return { ok: false, error: "Invalid JSON body" };
	}
	const raw = body as {
		model?: { provider?: unknown; id?: unknown };
		thinkingLevel?: unknown;
	};
	const settings: ChatSettings = {};
	if (raw.model !== undefined) {
		if (
			typeof raw.model !== "object" ||
			raw.model === null ||
			typeof raw.model.provider !== "string" ||
			typeof raw.model.id !== "string"
		) {
			return { ok: false, error: "model must be {provider, id}" };
		}
		settings.model = { provider: raw.model.provider, id: raw.model.id };
	}
	if (raw.thinkingLevel !== undefined) {
		if (typeof raw.thinkingLevel !== "string") {
			return { ok: false, error: "thinkingLevel must be a string" };
		}
		settings.thinkingLevel = raw.thinkingLevel as ThinkingLevel;
	}
	// Wave 7 killed the graph-context injection (owner: zero configuration
	// beyond chat models — the prober reads its map through tools now); its
	// budget dial is gone with it. A stale client sending the old key has
	// it silently dropped here (forward-compatible, like any unknown key).
	return { ok: true, settings };
}

// ─── Section parsers (settings-storage wave, 2026-09-19) ────────────────────
// One parser per settings.json section; the route maps the URL section to
// its parser via SETTINGS_SECTIONS below. Same discipline as
// parseSettingsBody: strict on every known field (a bad type/shape is a
// 400, never a silent clamp/drop), unknown keys dropped.

function asRecord(body: unknown): Record<string, unknown> | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	return body as Record<string, unknown>;
}

/** general: { autoUpdate?: boolean; activities?: boolean; sidebarPlugins?: string[]; notes?: boolean } */
export function parseGeneralSettingsBody(body: unknown): SettingsBodyResult<GeneralSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	const settings: GeneralSettings = {};
	if (raw.autoUpdate !== undefined) {
		if (typeof raw.autoUpdate !== "boolean") {
			return { ok: false, error: "autoUpdate must be a boolean" };
		}
		settings.autoUpdate = raw.autoUpdate;
	}
	if (raw.activities !== undefined) {
		if (typeof raw.activities !== "boolean") {
			return { ok: false, error: "activities must be a boolean" };
		}
		settings.activities = raw.activities;
	}
	if (raw.sidebarPlugins !== undefined) {
		if (!Array.isArray(raw.sidebarPlugins) || raw.sidebarPlugins.some((id) => typeof id !== "string" || id.length === 0)) {
			return { ok: false, error: "sidebarPlugins must be an array of plugin ids" };
		}
		settings.sidebarPlugins = [...new Set(raw.sidebarPlugins as string[])];
	}
	if (raw.notes !== undefined) {
		if (typeof raw.notes !== "boolean") {
			return { ok: false, error: "notes must be a boolean" };
		}
		settings.notes = raw.notes;
	}
	return { ok: true, settings };
}

/** claudeCode: explicit app-wide opt-in. Empty section resets to off. */
export function parseClaudeCodeSettingsBody(body: unknown): SettingsBodyResult<{ enabled?: boolean }> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	if (raw.enabled === undefined) return { ok: true, settings: {} };
	if (typeof raw.enabled !== "boolean") return { ok: false, error: "enabled must be a boolean" };
	return { ok: true, settings: { enabled: raw.enabled } };
}

/** agent.models: only the six known background roles; each override's
 *  fields mirror ChatSettings (model pair + independent thinkingLevel). */
function parseRoleOverride(value: unknown, role: string): { ok: true; override: RoleModelOverride } | { ok: false; error: string } {
	const raw = asRecord(value);
	if (!raw) return { ok: false, error: `${role} must be an object` };
	const override: RoleModelOverride = {};
	if (raw.model !== undefined) {
		if (
			typeof raw.model !== "object" ||
			raw.model === null ||
			typeof (raw.model as Record<string, unknown>).provider !== "string" ||
			typeof (raw.model as Record<string, unknown>).id !== "string"
		) {
			return { ok: false, error: `${role}.model must be {provider, id}` };
		}
		override.model = {
			provider: (raw.model as { provider: string }).provider,
			id: (raw.model as { id: string }).id,
		};
	}
	if (raw.thinkingLevel !== undefined) {
		if (typeof raw.thinkingLevel !== "string") {
			return { ok: false, error: `${role}.thinkingLevel must be a string` };
		}
		override.thinkingLevel = raw.thinkingLevel as ThinkingLevel;
	}
	return { ok: true, override };
}

/** A boolean map (tools / prompts switches): every value must be boolean. */
function parseBooleanMap(value: unknown, field: string): { map?: Record<string, boolean>; error?: string } {
	if (value === undefined) return {};
	const raw = asRecord(value);
	if (!raw) return { error: `${field} must be an object` };
	const out: Record<string, boolean> = {};
	for (const [key, entry] of Object.entries(raw)) {
		if (typeof entry !== "boolean") return { error: `${field}.${key} must be a boolean` };
		out[key] = entry;
	}
	return { map: out };
}

/** agent: { workerRequestConcurrency?, models?, tools?, prompts? } — model/thinking validity against
 *  the catalog is checked by the route (validateChatSettings discipline);
 *  prompt switch-on membership is checked by the route (needs the store). */
export function parseAgentSettingsBody(body: unknown): SettingsBodyResult<AgentSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	const settings: AgentSettings = {};
	if (raw.workerRequestConcurrency !== undefined) {
		if (typeof raw.workerRequestConcurrency !== "number" || !Number.isSafeInteger(raw.workerRequestConcurrency) || raw.workerRequestConcurrency <= 0) {
			return { ok: false, error: "workerRequestConcurrency must be a positive, safely representable whole number" };
		}
		settings.workerRequestConcurrency = raw.workerRequestConcurrency;
	}
	if (raw.models !== undefined) {
		const models = asRecord(raw.models);
		if (!models) return { ok: false, error: "models must be an object" };
		const known = BACKGROUND_MODEL_ROLES as readonly string[];
		const parsed: NonNullable<AgentSettings["models"]> = {};
		for (const [role, value] of Object.entries(models)) {
			if (!known.includes(role)) {
				return { ok: false, error: `unknown role "${role}" (supported: ${known.join(", ")})` };
			}
			const override = parseRoleOverride(value, role);
			if (!override.ok) return { ok: false, error: override.error };
			if (Object.keys(override.override).length) parsed[role as BackgroundModelRole] = override.override;
		}
		if (Object.keys(parsed).length) settings.models = parsed;
	}
	const tools = parseBooleanMap(raw.tools, "tools");
	if (tools.error) return { ok: false, error: tools.error };
	if (tools.map) {
		// Unknown tool keys are rejected at WRITE time (user decision
		// 2026-09-19): the delta is inert while unread, but once the bridge
		// honors it a persisted bogus key would drift. The writable set is
		// the job tools + the quizzing-mechanics switch (explain, owner
		// 2026-09-27). The read-side sanitizer stays lenient for
		// forward-compat.
		const supported = WRITABLE_TOOL_KEYS as readonly string[];
		for (const key of Object.keys(tools.map)) {
			if (!supported.includes(key)) {
				return { ok: false, error: `unknown tool "${key}" (supported: ${supported.join(", ")})` };
			}
		}
		settings.tools = tools.map;
	}
	const prompts = parseBooleanMap(raw.prompts, "prompts");
	if (prompts.error) return { ok: false, error: prompts.error };
	if (prompts.map) settings.prompts = prompts.map;
	if (raw.search !== undefined) {
		const search = asRecord(raw.search);
		if (!search) return { ok: false, error: "search must be an object" };
		if (search.engine !== undefined) {
			if (!isSearchEngineId(search.engine)) {
				return { ok: false, error: `search.engine must be ${SEARCH_ENGINES.map((engine) => `"${engine.id}"`).join(", ")}` };
			}
			settings.search = { engine: search.engine };
		}
	}
	// Prober graph tools (wave 7, owner ruling 2026-09-23): an agent-section
	// subsection, not a tool-toggles key — the mechanism is agent capability
	// (tool registration), the subject is the graph. Strict write side:
	// object shape only; `enabled` boolean when present. Absent = ON.
	if (raw.graphTools !== undefined) {
		const graphTools = asRecord(raw.graphTools);
		if (!graphTools) return { ok: false, error: "graphTools must be an object" };
		if (graphTools.enabled !== undefined && typeof graphTools.enabled !== "boolean") {
			return { ok: false, error: "graphTools.enabled must be a boolean" };
		}
		settings.graphTools = graphTools.enabled === undefined ? {} : { enabled: graphTools.enabled };
	}
	if (raw.fileAccess !== undefined) {
		const parsed = parseFileAccessSettings(raw.fileAccess);
		if (!parsed.ok) return parsed;
		if (parsed.settings.folders.some((folder) => folder !== "~" && !folder.startsWith("~/") && !path.isAbsolute(folder))) {
			return { ok: false, error: "fileAccess.folders must be absolute on the server filesystem (or start with ~/)" };
		}
		settings.fileAccess = parsed.settings;
	}
	return { ok: true, settings };
}

/** A hex-or-null color field (appearance colors): null = default. */
function parseHexOrNull(value: unknown, field: string): { color?: string | null; error?: string } {
	if (value === null) return { color: null };
	if (typeof value !== "string" || !isHexColor(value)) {
		return { error: `${field} must be a #hex color or null` };
	}
	return { color: value };
}

/** appearance: { theme?, background?, colors?, fontFamily?,
 *  proseFontSize?, codeLigatures?, sessionNameSerif?, compactSessionList?, mdRendering?,
 *  expandByDefault? } —
 *  `theme` is shape-checked here (slug); whether it EXISTS is the route's check.
 *  `style` must be a registered style id. */
export function parseAppearanceSettingsBody(body: unknown): SettingsBodyResult<AppearanceSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	const settings: AppearanceSettings = {};
	if (raw.theme !== undefined) {
		if (!isThemeId(raw.theme)) return { ok: false, error: "theme must be a theme id (lowercase slug)" };
		settings.theme = raw.theme;
	}
	if (raw.style !== undefined) {
		if (!isThemeStyle(raw.style)) return { ok: false, error: `style must be one of: ${THEME_STYLE_IDS.join(", ")}` };
		settings.style = raw.style;
	}
	if (raw.background !== undefined) {
		const parsed = parseHexOrNull(raw.background, "background");
		if (parsed.error) return { ok: false, error: parsed.error };
		settings.background = parsed.color ?? null;
	}
	if (raw.colors !== undefined) {
		const colors = asRecord(raw.colors);
		if (!colors) return { ok: false, error: "colors must be an object" };
		const out: AppearanceColorOverrides = {};
		for (const [key, value] of Object.entries(colors)) {
			if (!(COLOR_OVERRIDE_KEYS as readonly string[]).includes(key)) {
				return { ok: false, error: `unknown color "${key}" (supported: ${COLOR_OVERRIDE_KEYS.join(", ")})` };
			}
			const parsed = parseHexOrNull(value, `colors.${key}`);
			if (parsed.error) return { ok: false, error: parsed.error };
			out[key as ColorOverrideKey] = parsed.color ?? null;
		}
		settings.colors = out;
	}
	if (raw.fontFamily !== undefined) {
		if (raw.fontFamily !== null && (typeof raw.fontFamily !== "string" || !raw.fontFamily.trim())) {
			return { ok: false, error: "fontFamily must be a non-empty string or null" };
		}
		settings.fontFamily = raw.fontFamily as string | null;
	}
	if (raw.proseFontSize !== undefined) {
		if (
			typeof raw.proseFontSize !== "number" ||
			!Number.isInteger(raw.proseFontSize) ||
			raw.proseFontSize < 12 ||
			raw.proseFontSize > 24
		) {
			return { ok: false, error: "proseFontSize must be an integer between 12 and 24" };
		}
		settings.proseFontSize = raw.proseFontSize;
	}
	if (raw.codeLigatures !== undefined) {
		if (typeof raw.codeLigatures !== "boolean") {
			return { ok: false, error: "codeLigatures must be a boolean" };
		}
		settings.codeLigatures = raw.codeLigatures;
	}
	if (raw.sessionNameSerif !== undefined) {
		if (typeof raw.sessionNameSerif !== "boolean") {
			return { ok: false, error: "sessionNameSerif must be a boolean" };
		}
		settings.sessionNameSerif = raw.sessionNameSerif;
	}
	if (raw.transcriptMaxWidth !== undefined) {
		if (!isTranscriptMaxWidth(raw.transcriptMaxWidth)) {
			return {
				ok: false,
				error: `transcriptMaxWidth must be an even integer between ${TRANSCRIPT_WIDTH_MIN_REM} and ${TRANSCRIPT_WIDTH_MAX_REM} (rem); omit it for Full`,
			};
		}
		settings.transcriptMaxWidth = raw.transcriptMaxWidth;
	}
	if (raw.adaptiveQuestions !== undefined) {
		if (typeof raw.adaptiveQuestions !== "boolean") {
			return { ok: false, error: "adaptiveQuestions must be a boolean" };
		}
		settings.adaptiveQuestions = raw.adaptiveQuestions;
	}
	if (raw.compactSessionList !== undefined) {
		if (typeof raw.compactSessionList !== "boolean") {
			return { ok: false, error: "compactSessionList must be a boolean" };
		}
		settings.compactSessionList = raw.compactSessionList;
	}
	if (raw.mdRendering !== undefined) {
		const md = asRecord(raw.mdRendering);
		if (!md) return { ok: false, error: "mdRendering must be an object" };
		const rendering: NonNullable<AppearanceSettings["mdRendering"]> = {};
		if (md.headingWeight !== undefined) {
			if (
				typeof md.headingWeight !== "number" ||
				!Number.isInteger(md.headingWeight) ||
				md.headingWeight < 100 ||
				md.headingWeight > 900
			) {
				return { ok: false, error: "mdRendering.headingWeight must be an integer between 100 and 900" };
			}
			rendering.headingWeight = md.headingWeight;
		}
		if (md.boldColor !== undefined) {
			const parsed = parseHexOrNull(md.boldColor, "mdRendering.boldColor");
			if (parsed.error) return { ok: false, error: parsed.error };
			rendering.boldColor = parsed.color ?? null;
		}
		if (md.italicColor !== undefined) {
			const parsed = parseHexOrNull(md.italicColor, "mdRendering.italicColor");
			if (parsed.error) return { ok: false, error: parsed.error };
			rendering.italicColor = parsed.color ?? null;
		}
		if (Object.keys(rendering).length) settings.mdRendering = rendering;
	}
	if (raw.expandByDefault !== undefined) {
		const stored = asRecord(raw.expandByDefault);
		if (!stored) return { ok: false, error: "expandByDefault must be an object" };
		const expandByDefault: NonNullable<AppearanceSettings["expandByDefault"]> = {};
		for (const [kind, open] of Object.entries(stored)) {
			if (!(DISCLOSURE_KINDS as readonly string[]).includes(kind)) {
				return { ok: false, error: `unknown expandByDefault kind "${kind}" (supported: ${DISCLOSURE_KINDS.join(", ")})` };
			}
			if (typeof open !== "boolean") return { ok: false, error: `expandByDefault.${kind} must be a boolean` };
			expandByDefault[kind as DisclosureKind] = open;
		}
		settings.expandByDefault = expandByDefault;
	}
	return { ok: true, settings };
}

/** graph: the collapsed section { enabled? } (wave 7, owner ruling
 *  2026-09-23): the master switch ONLY — the embedding/clustering/labeling
 *  rungs and the BYOK embeddingModel died with the provider embedder
 *  (clustering is the free birth-session partition, labels are session
 *  names). Old-shape keys in a body are ignored, not rejected. */
export function parseGraphSettingsBody(body: unknown): SettingsBodyResult<GraphSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	// Wave 7 collapse (owner ruling 2026-09-23) + the extraction-UX
	// redesign (2026-09-24): the section is the master switch and the
	// chunk budget. PUT is replace-whole — a body like {enabled: true} IS
	// the whole section (extractionChunkTokens absent = factory default at
	// resolution); the dead rungs' keys in old records are unread (the
	// sanitizer drops them; see sanitizeGraph).
	const settings: GraphSettings = {};
	if (raw.enabled !== undefined) {
		if (typeof raw.enabled !== "boolean") return { ok: false, error: "enabled must be a boolean" };
		settings.enabled = raw.enabled;
	}
	if (raw.rendering !== undefined) {
		if (typeof raw.rendering !== "boolean") return { ok: false, error: "rendering must be a boolean" };
		settings.rendering = raw.rendering;
	}
	if (raw.extractionChunkTokens !== undefined) {
		if (typeof raw.extractionChunkTokens !== "number" || !Number.isFinite(raw.extractionChunkTokens)) {
			return { ok: false, error: "extractionChunkTokens must be a number" };
		}
		const floored = Math.floor(raw.extractionChunkTokens);
		if (floored < EXTRACTION_CHUNK_TOKENS_FLOOR) {
			// the floor's rationale lives on GraphSettings.extractionChunkTokens:
			// every run pays the graph-carrying prompt overhead — penny-batches
			// cost more per extracted token than the content is worth.
			return {
				ok: false,
				error: `extractionChunkTokens must be at least ${EXTRACTION_CHUNK_TOKENS_FLOOR} (smaller batches waste the per-run graph overhead)`,
			};
		}
		settings.extractionChunkTokens = floored;
	}
	if (raw.topics !== undefined) {
		if (typeof raw.topics !== "object" || raw.topics === null) {
			return { ok: false, error: "topics must be an object" };
		}
		const t = raw.topics as Record<string, unknown>;
		const topics: import("../core/settings.ts").TopicSettings = {};
		if (t.granularity !== undefined) {
			if (t.granularity !== "fine" && t.granularity !== "balanced" && t.granularity !== "broad") {
				return { ok: false, error: "topics.granularity must be 'fine', 'balanced', or 'broad'" };
			}
			topics.granularity = t.granularity;
		}
		if (t.unification !== undefined) {
			if (t.unification !== "strict" && t.unification !== "folder" && t.unification !== "global") {
				return { ok: false, error: "topics.unification must be 'strict', 'folder', or 'global'" };
			}
			topics.unification = t.unification;
		}
		if (t.customPrompt !== undefined) {
			if (typeof t.customPrompt !== "string") {
				return { ok: false, error: "topics.customPrompt must be a string" };
			}
			topics.customPrompt = t.customPrompt.slice(0, 2000);
		}
		settings.topics = topics;
	}
	return { ok: true, settings };
}

/** models: { strong?, cheap?, vision? } — the slot tiers (model slots
 *  wave, 2026-09-20). Each slot is the same shape as a role override; a
 *  present-but-empty slot object is rejected (absent slot = unset; say
 *  what you mean). Catalog validity is checked by the route
 *  (validateChatSettings discipline). */
export function parseModelsSettingsBody(body: unknown): SettingsBodyResult<ModelsSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	const settings: ModelsSettings = {};
	for (const key of Object.keys(raw)) {
		const known = MODEL_SLOTS as readonly string[];
		if (!known.includes(key)) {
			return { ok: false, error: `unknown slot "${key}" (supported: ${known.join(", ")})` };
		}
		const parsed = parseRoleOverride(raw[key], key);
		if (!parsed.ok) return { ok: false, error: parsed.error };
		// BYOK (owner, 2026-09-22): a slot IS a model choice — no factory
		// floor exists, so a thinkingLevel alone can never run; every slot
		// write must carry the model (the level is an optional rider). An
		// absent slot key clears the tier (replace-whole section).
		if (!parsed.override.model) {
			return { ok: false, error: `slot "${key}" must set a model (thinkingLevel alone cannot run — absent slot = unset)` };
		}
		const slot: ModelSlot = parsed.override;
		const retention = (raw[key] as Record<string, unknown>).cacheRetention;
		if (retention !== undefined) {
			if (!CACHE_RETENTIONS.some((value) => value === retention)) {
				return { ok: false, error: `${key}.cacheRetention must be none, short, or long` };
			}
			slot.cacheRetention = retention as ModelSlot["cacheRetention"];
		}
		settings[key as (typeof MODEL_SLOTS)[number]] = slot;
	}
	return { ok: true, settings };
}

/** compaction: opt-in reasoning accounting (boolean, default off) and the
 *  projected-token budget over which a session summarizes its own history
 *  into the compaction marker. Strict write side: a present
 *  thresholdTokens must be a number at or above the floor (the floor is
 *  anti-churn: each compaction keeps a ~20k-token recent tail, so a
 *  smaller threshold would re-summarize the tail it just wrote). Absent =
 *  factory default 150k at resolution. Replace-whole, like every
 *  section. */
export function parseCompactionSettingsBody(body: unknown): SettingsBodyResult<CompactionSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	const settings: CompactionSettings = {};
	if (raw.includeReasoning !== undefined) {
		if (typeof raw.includeReasoning !== "boolean") {
			return { ok: false, error: "includeReasoning must be true or false" };
		}
		settings.includeReasoning = raw.includeReasoning;
	}
	if (raw.thresholdTokens !== undefined) {
		if (typeof raw.thresholdTokens !== "number" || !Number.isFinite(raw.thresholdTokens)) {
			return { ok: false, error: "thresholdTokens must be a number" };
		}
		const floored = Math.floor(raw.thresholdTokens);
		if (floored < COMPACTION_THRESHOLD_FLOOR) {
			return {
				ok: false,
				error: `thresholdTokens must be at least ${COMPACTION_THRESHOLD_FLOOR} (compaction keeps a ~20k-token recent tail — smaller budgets would churn it)`,
			};
		}
		settings.thresholdTokens = floored;
	}
	return { ok: true, settings };
}

export function parseStudyTimeSettingsBody(body: unknown): SettingsBodyResult<StudyTimeSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	const settings: StudyTimeSettings = {};
	if (raw.idleMinutes !== undefined) {
		if (typeof raw.idleMinutes !== "number" || !Number.isInteger(raw.idleMinutes) || raw.idleMinutes < 1 || raw.idleMinutes > 60) return { ok: false, error: "idleMinutes must be a whole number from 1 to 60" };
		settings.idleMinutes = raw.idleMinutes;
	}
	if (raw.weekStart !== undefined) {
		if (raw.weekStart !== "monday" && raw.weekStart !== "sunday") return { ok: false, error: 'weekStart must be "monday" or "sunday"' };
		settings.weekStart = raw.weekStart;
	}
	return { ok: true, settings };
}

/** Dictation preferences replace the whole section, like other settings. */
export function parseDictationSettingsBody(body: unknown): SettingsBodyResult<DictationSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	if (raw.language !== undefined && !isDictationLanguage(raw.language)) return { ok: false, error: "Unsupported dictation language" };
	if (raw.engine !== undefined && !isDictationEngineId(raw.engine)) return { ok: false, error: "Unsupported dictation engine" };
	if (raw.groqModel !== undefined && !isGroqDictationModel(raw.groqModel)) return { ok: false, error: "Unsupported Groq dictation model" };
	if (raw.customBaseUrl !== undefined && (typeof raw.customBaseUrl !== "string" || raw.customBaseUrl.length > 2048 || (raw.customBaseUrl.trim() && !normalizeBaseUrl(raw.customBaseUrl)))) return { ok: false, error: "Invalid transcription server base URL" };
	if (raw.customModel !== undefined && (typeof raw.customModel !== "string" || raw.customModel.length > 256)) return { ok: false, error: "Invalid transcription model name" };
	return { ok: true, settings: sanitizeDictationSettings(raw) };
}

/** The custom endpoint's per-model pins (PATCH /api/custom-provider): the
 *  whole desired map, replace-whole like every section. Strict write side — a
 *  token count must be a whole number at or above the floor (the read side
 *  clamps, this rejects — the compaction discipline). `reasoning` is the
 *  tri-state capability pin, not a backend execution toggle. */
export function parseCustomModelOverridesBody(
	body: unknown,
): SettingsBodyResult<Record<string, CustomModelOverride>> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	const map = asRecord(raw.overrides);
	if (!map) return { ok: false, error: "overrides must be a { modelId: { context?, maxTokens?, reasoning? } } map" };
	const out: Record<string, CustomModelOverride> = {};
	for (const [key, value] of Object.entries(map)) {
		const id = key.trim();
		if (!id) return { ok: false, error: "override keys must be non-empty model ids" };
		const entry = asRecord(value);
		if (!entry) return { ok: false, error: `override for ${id} must be an object` };
		const pin: CustomModelOverride = {};
		for (const field of ["context", "maxTokens"] as const) {
			const v = entry[field];
			if (v === undefined) continue;
			if (typeof v !== "number" || !Number.isInteger(v) || v < CUSTOM_MODEL_PIN_FLOOR) {
				return {
					ok: false,
					error: `${field} for ${id} must be a whole number of tokens at least ${CUSTOM_MODEL_PIN_FLOOR}`,
				};
			}
			pin[field] = v;
		}
		if (entry.reasoning !== undefined) {
			if (typeof entry.reasoning !== "boolean") return { ok: false, error: `reasoning for ${id} must be true or false` };
			pin.reasoning = entry.reasoning;
		}
		Object.defineProperty(out, id, { value: pin, enumerable: true, configurable: true, writable: true });
	}
	return { ok: true, settings: out };
}

/** sync: { enabled?: boolean; provider?: "google-drive"; autoSync?: boolean } */
export function parseSyncSettingsBody(body: unknown): SettingsBodyResult<SyncSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	const settings: SyncSettings = {};
	if (raw.enabled !== undefined) {
		if (typeof raw.enabled !== "boolean") return { ok: false, error: "enabled must be a boolean" };
		settings.enabled = raw.enabled;
	}
	if (raw.provider !== undefined) {
		if (raw.provider !== "google-drive") return { ok: false, error: 'provider must be "google-drive"' };
		settings.provider = raw.provider;
	}
	if (raw.autoSync !== undefined) {
		if (typeof raw.autoSync !== "boolean") return { ok: false, error: "autoSync must be a boolean" };
		settings.autoSync = raw.autoSync;
	}
	return { ok: true, settings };
}

export function parsePluginSourcesSettingsBody(body: unknown): SettingsBodyResult<PluginSourcesSettings> {
	const raw = asRecord(body);
	if (!raw) return { ok: false, error: "Invalid JSON body" };
	if (raw.repositories === undefined) return { ok: true, settings: {} };
	if (!Array.isArray(raw.repositories)) {
		return { ok: false, error: "repositories must be an array" };
	}
	if (raw.repositories.length > MAX_PLUGIN_SOURCES) {
		return { ok: false, error: `repositories must have at most ${MAX_PLUGIN_SOURCES} entries` };
	}
	const seenUrls = new Set<string>();
	const repositories: PluginSourceRepo[] = [];
	for (let i = 0; i < raw.repositories.length; i++) {
		const entry = asRecord(raw.repositories[i]);
		if (!entry) return { ok: false, error: `repositories[${i}] must be an object` };
		if (typeof entry.url !== "string") {
			return { ok: false, error: `repositories[${i}].url must be a string` };
		}
		const validated = normalizeAndValidatePluginSourceUrl(entry.url);
		if (!validated.ok) {
			return { ok: false, error: `repositories[${i}].url: ${validated.error}` };
		}
		if (seenUrls.has(validated.url)) {
			return { ok: false, error: `duplicate repository url: ${validated.url}` };
		}
		seenUrls.add(validated.url);
		if (entry.label !== undefined && typeof entry.label !== "string") {
			return { ok: false, error: `repositories[${i}].label must be a string` };
		}
		if (entry.enabled !== undefined && typeof entry.enabled !== "boolean") {
			return { ok: false, error: `repositories[${i}].enabled must be a boolean` };
		}
		if (entry.id !== undefined && typeof entry.id !== "string") {
			return { ok: false, error: `repositories[${i}].id must be a string` };
		}
		const id = normalizePluginSourceId(typeof entry.id === "string" ? entry.id : undefined, validated.url);
		const repo: PluginSourceRepo = {
			id,
			url: validated.url,
			enabled: typeof entry.enabled === "boolean" ? entry.enabled : true,
		};
		if (typeof entry.label === "string" && entry.label.trim()) {
			repo.label = entry.label.trim();
		}
		repositories.push(repo);
	}
	return { ok: true, settings: { repositories } };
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
	studyTime: parseStudyTimeSettingsBody,
	sync: parseSyncSettingsBody,
	pluginSources: parsePluginSourcesSettingsBody,
} as const;

export type SettingsSectionName = keyof typeof SETTINGS_SECTIONS;
