// Absent keys resolve to FACTORY_SETTINGS, except models: there are no factory pins, so unset resolves empty.
// Browser-safe: no node imports.

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { CacheRetention } from "@earendil-works/pi-ai";
import { AUTH_PROVIDER_KEYS } from "./auth-keys.ts";
import { CLAUDE_CODE_PROVIDER } from "./contracts/claude-code.ts";
import type { ModelRole } from "../../config.ts";
import { isSearchEngineId, type SearchEngineId } from "./search.ts";
import { isDictationLanguage, type DictationLanguage } from "./dictation.ts";
import { parseFileAccessSettings, type FileAccessSettings } from "./file-access.ts";
import type { KeyAction } from "./keyboard.ts";

// Bump only for breaking shape changes; added fields never bump.
export const CURRENT_SETTINGS_VERSION = 1;

// Prober/teacher stay out: the chat's model picker controls them.
export const BACKGROUND_MODEL_ROLES = [
	"researcher",
	"demoBuilder",
	"visualMaker",
	"extractor",
	"auditor",
	// Runs in the foreground; listed only for its agent.models override.
	"sideQuestion",
] as const;

export type BackgroundModelRole = (typeof BACKGROUND_MODEL_ROLES)[number];

// Each field is independent; an absent field falls back to the role's slot.
export interface RoleModelOverride {
	model?: { provider: string; id: string };
	thinkingLevel?: ThinkingLevel;
}

export const MODEL_SLOTS = ["strong", "cheap", "vision"] as const;
export type ModelSlotName = (typeof MODEL_SLOTS)[number];

// For unset levels only: the first entry the model supports. Explicit levels
// never consult this; they clamp via pi's clampThinkingLevel on model switches.
export const DEFAULT_THINKING_ORDER = [
	"medium",
	"low",
	"high",
	"minimal",
	"xhigh",
	"max",
] as const satisfies readonly ThinkingLevel[];

export function defaultOrderLevel(supported: readonly ThinkingLevel[]): ThinkingLevel {
	for (const level of DEFAULT_THINKING_ORDER) {
		if (supported.includes(level)) return level;
	}
	return supported[0] ?? "off";
}

// Every per-need gate refuses with this shape; HTTP callers get 503 + this JSON.
export const MODELS_NOT_CONFIGURED_CODE = "models_not_configured" as const;
export interface ModelsNotConfigured {
	/** Safe to render as-is. */
	error: string;
	code: typeof MODELS_NOT_CONFIGURED_CODE;
	/** Slot tiers the refused action needs and found unset. */
	missing: ModelSlotName[];
}
export function modelsNotConfigured(missing: ModelSlotName[]): ModelsNotConfigured {
	return {
		error: "No model configured — set up your models first",
		code: MODELS_NOT_CONFIGURED_CODE,
		missing,
	};
}

// The UI shows refused work as info, not an error, by matching this prefix.
export function isModelsRefusal(error: string | undefined): boolean {
	return !!error && error.startsWith(modelsNotConfigured([]).error);
}
export class ModelsNotConfiguredError extends Error {
	readonly envelope: ModelsNotConfigured;
	constructor(missing: ModelSlotName[]) {
		super(modelsNotConfigured(missing).error);
		this.name = "ModelsNotConfiguredError";
		this.envelope = modelsNotConfigured(missing);
	}
}

// A pinned model is not enough: without its provider's key the action fails
// mid-stream with a generic error, so gates refuse up front (503 + this JSON).
export const PROVIDER_KEY_MISSING_CODE = "provider_key_missing" as const;
export interface ProviderKeyMissing {
	/** Safe to render as-is. */
	error: string;
	code: typeof PROVIDER_KEY_MISSING_CODE;
	provider: string;
	/** Slot tiers the refused action resolves to that provider. */
	slots: ModelSlotName[];
}
// The matcher keys on this tail because the label prefix varies by provider.
const PROVIDER_KEY_MISSING_TAIL = "key is set — add one in Settings → Keys";
const CLAUDE_CODE_UNAVAILABLE = "Claude Code is unavailable. Enable and set it up in Settings → Providers.";
export function providerKeyMissing(provider: string, slots: ModelSlotName[]): ProviderKeyMissing {
	const label = AUTH_PROVIDER_KEYS.find((p) => p.id === provider)?.label ?? provider;
	return {
		error: provider === CLAUDE_CODE_PROVIDER ? CLAUDE_CODE_UNAVAILABLE : `No ${label} ${PROVIDER_KEY_MISSING_TAIL}`,
		code: PROVIDER_KEY_MISSING_CODE,
		provider,
		slots,
	};
}
export function isProviderKeyRefusal(error: string | undefined): boolean {
	return !!error && (error.endsWith(PROVIDER_KEY_MISSING_TAIL) || error === CLAUDE_CODE_UNAVAILABLE);
}
export class ProviderKeyMissingError extends Error {
	readonly envelope: ProviderKeyMissing;
	constructor(provider: string, slots: ModelSlotName[]) {
		const envelope = providerKeyMissing(provider, slots);
		super(envelope.error);
		this.name = "ProviderKeyMissingError";
		this.envelope = envelope;
	}
}

export const CACHE_RETENTIONS = ["none", "short", "long"] as const satisfies readonly CacheRetention[];

// Configured only when model is present; a level-only slot resolves as unset.
export interface ModelSlot {
	/** Absent leaves Pi/environment behavior unchanged. */
	cacheRetention?: CacheRetention;
	model?: { provider: string; id: string };
	thinkingLevel?: ThinkingLevel;
}

export interface ModelsSettings {
	strong?: ModelSlot;
	cheap?: ModelSlot;
	vision?: ModelSlot;
}

// Budget fallbacks only; custom endpoint pricing is unknown.
export const CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW = 8192;
export const CUSTOM_MODEL_DEFAULT_MAX_TOKENS = 4096;

// Custom budgets accept every positive integer, including small output caps.
export const CUSTOM_MODEL_PIN_FLOOR = 1;

// Fields the endpoint's /models metadata omits fall back to defaults.
export interface CustomModel {
	id: string;
	/** Absent = text-only. */
	image?: boolean;
	/** Absent = the only thinking level is "off". */
	reasoning?: boolean;
	/** Tokens. */
	context?: number;
	maxTokens?: number;
}

// User pins beat what the endpoint publishes (local servers often report wrong numbers).
// `reasoning`: true declares support, false removes it, absent uses discovery.
export interface CustomModelOverride {
	context?: number;
	maxTokens?: number;
	reasoning?: boolean;
}

// Non-secret config only; the API key lives in the auth store.
export interface CustomProviderSettings {
	/** Server-owned random nonce; never a credential hash. */
	credentialBindingId?: string;
	/** Explicit intent; never inferred from a saved key. */
	authMode?: "keyless" | "apiKey";
	/** Normalized by normalizeBaseUrl; absent = not configured. */
	baseUrl?: string;
	/** Advertised ids merged with manual ones; a failed probe keeps the last snapshot. */
	models?: CustomModel[];
	/** Never rewritten by discovery; pruned on connect to the ids it offers. */
	overrides?: Record<string, CustomModelOverride>;
	/** Kept apart from the snapshot so a reconnect can re-merge them. */
	manualModels?: string[];
}

export function parseModelIds(raw: unknown): string[] {
	const items = typeof raw === "string" ? raw.split(/[\s,]+/) : Array.isArray(raw) ? raw : [];
	const ids = items.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean);
	return [...new Set(ids)];
}

// Returns "" (not configured) for anything invalid.
export function normalizeBaseUrl(raw: string): string {
	const value = raw.trim();
	if (!value) return "";
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return "";
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return "";
	if (url.username || url.password || url.search || url.hash || value.includes("?") || value.includes("#")) return "";
	return url.toString().replace(/\/+$/, "");
}

// Key presence is deliberately excluded: keyless local servers are allowed.
export function customProviderUsable(
	cp: CustomProviderSettings | undefined,
): cp is CustomProviderSettings & { baseUrl: string } {
	return Boolean(cp?.baseUrl);
}

// First-run gate: there are no default models, so chats wait until every slot has one.
export function slotsConfigured(models: ModelsSettings | undefined): boolean {
	return Boolean(models?.strong?.model && models?.cheap?.model && models?.vision?.model);
}

export const ROLE_SLOT: Readonly<Record<ModelRole, ModelSlotName>> = {
	prober: "strong",
	teacher: "strong",
	researcher: "cheap",
	demoBuilder: "cheap",
	extractor: "cheap",
	auditor: "cheap",
	visualMaker: "vision",
	pdfReader: "vision",
	sideQuestion: "strong",
};

// Downloads the user can replace with their own copy (Settings → Tools).
export const TOOL_ITEMS = ["latex", "videoPython", "ffmpeg", "voiceModel", "dictationPython", "dictationModel", "clonePython", "cloneModel"] as const;
export type ToolItem = (typeof TOOL_ITEMS)[number];
// `ok`/`problem`: the own copy's last check; `feature`: what its Download requests.
export type ToolView = {
	item: ToolItem;
	label: string;
	feature: "practice" | "videos" | "dictation" | "voice";
	state: "downloaded" | "yours" | "not-set-up";
	path?: string;
	ok?: boolean;
	problem?: string;
	failure: string | null;
};
// Absolute paths (LaTeX: a TeX bin folder; Pythons and ffmpeg: the program; models: their folder).
// Absent = downloaded.
export type ToolsSettings = Partial<Record<ToolItem, string>>;

export const isToolItem = (value: unknown): value is ToolItem => typeof value === "string" && (TOOL_ITEMS as readonly string[]).includes(value);
export const isAbsoluteToolPath = (value: unknown): value is string => typeof value === "string" && value.startsWith("/") && !value.includes("\0");

function sanitizeTools(raw: Record<string, unknown>): ToolsSettings {
	const out: ToolsSettings = {};
	for (const item of TOOL_ITEMS) if (isAbsoluteToolPath(raw[item])) out[item] = raw[item];
	return out;
}

export interface DictationSettings {
	language?: DictationLanguage;
}

export interface AgentSettings {
	/** Background-worker request cap; conversations bypass it. Positive safe integers, never clamped. */
	workerRequestConcurrency?: number;
	models?: Partial<Record<BackgroundModelRole, RoleModelOverride>>;
	/** Absent key = enabled. No per-chat override. */
	tools?: Record<string, boolean>;
	/** A key alone activates its engine; this only pins a preference, and the
	 *  pinned engine still needs its key (no silent fallback). */
	search?: { engine?: SearchEngineId };
	/** Absent = enabled; effective only when graph.enabled is also on. */
	graphTools?: { enabled?: boolean };
	/** Absent key = off. Separate from file presence so a user can keep an
	 *  override file but run the source default. */
	prompts?: Record<string, boolean>;
	/** Off when absent; on with no folders refuses all learner-source reads.
	 *  Sensitive-location and credential denials always win. */
	fileAccess?: FileAccessSettings;
}

export interface MdRenderingSettings {
	/** 100–900; CSS picks the nearest weight the font has. */
	headingWeight?: number;
}

// `expandByDefault` is each collapsible kind's factory starting state.
export const DISCLOSURES = {
	userThinking: { expandByDefault: true, action: "toggle-user-thinking", label: "Your thinking" },
	why: { expandByDefault: false, action: "toggle-why", label: "Why explanations" },
	agentThinking: { expandByDefault: false, action: "toggle-agent-thinking", label: "Agent thinking" },
} as const satisfies Record<string, { expandByDefault: boolean; action: KeyAction; label: string }>;

export type DisclosureKind = keyof typeof DISCLOSURES;
export const DISCLOSURE_KINDS = Object.keys(DISCLOSURES) as DisclosureKind[];

export interface AppearanceSettings {
	/** null = Source Sans 3. */
	fontFamily?: string | null;
	/** px, 12–24. Headings scale from it. */
	proseFontSize?: number;
	/** Code only; prose is unaffected. */
	codeLigatures?: boolean;
	/** Session names in CMU Serif. */
	sessionNameSerif?: boolean;
	/** Single-line monospace rows in the session sidebar. */
	compactSessionList?: boolean;
	/** rem, even steps within the TRANSCRIPT_WIDTH bounds; absent = Full (no cap).
	 *  Also caps the adapted question card. */
	transcriptMaxWidth?: number;
	/** Expanded native questions widen the bottom region (question and answers side by side). */
	adaptiveQuestions?: boolean;
	mdRendering?: MdRenderingSettings;
	expandByDefault?: Partial<Record<DisclosureKind, boolean>>;
}

// rem. The minimum is the default composer width.
export const TRANSCRIPT_WIDTH_MIN_REM = 46;
export const TRANSCRIPT_WIDTH_MAX_REM = 120;
const TRANSCRIPT_WIDTH_STEP_REM = 2;

export function isTranscriptMaxWidth(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= TRANSCRIPT_WIDTH_MIN_REM &&
		value <= TRANSCRIPT_WIDTH_MAX_REM &&
		(value - TRANSCRIPT_WIDTH_MIN_REM) % TRANSCRIPT_WIDTH_STEP_REM === 0
	);
}

export interface GraphSettings {
	/** Off = no extraction and no auditor; stored data is kept. */
	enabled?: boolean;
	/** Display only: off shows the chains view instead of the canvas. */
	rendering?: boolean;
}

// Effective trigger: min(thresholdTokens, model context window − 16k reserve).
export interface CompactionSettings {
	thresholdTokens?: number;
	/** Count saved output usage for replayable same-model Responses reasoning. */
	includeReasoning?: boolean;
}

export interface VideosSettings {
	/** Full videos write each scene's animation code at once. Absent = off. */
	parallelScenes?: boolean;
}

export interface UserSettings {
	version: number;
	dictation?: DictationSettings;
	/** Written only after each copy's check passes. */
	tools?: ToolsSettings;
	/** Explicit opt-in; absent or invalid = off. */
	claudeCode?: { enabled?: boolean };
	agent?: AgentSettings;
	models?: ModelsSettings;
	customProvider?: CustomProviderSettings;
	appearance?: AppearanceSettings;
	graph?: GraphSettings;
	compaction?: CompactionSettings;
	videos?: VideosSettings;
	[key: string]: unknown;
}

// No factory models: slots stay empty until the user picks. Tools default on
// and prompt overrides off, hence their absence here.
export interface FactorySettings {
	version: number;
	agent: Required<Pick<AgentSettings, "workerRequestConcurrency">>;
	dictation: Required<DictationSettings>;
	appearance: {
		fontFamily: string | null;
		proseFontSize: number;
		codeLigatures: boolean;
		sessionNameSerif: boolean;
		compactSessionList: boolean;
		/** null = Full (no transcript cap). */
		transcriptMaxWidth: number | null;
		adaptiveQuestions: boolean;
		mdRendering: {
			headingWeight: number;
		};
		expandByDefault: Record<DisclosureKind, boolean>;
	};
	graph: Required<GraphSettings>;
	compaction: Required<CompactionSettings>;
}

export const FACTORY_SETTINGS: FactorySettings = {
	version: CURRENT_SETTINGS_VERSION,
	agent: { workerRequestConcurrency: 8 },
	dictation: { language: "en" },
	appearance: {
		fontFamily: null, // Source Sans 3
		proseFontSize: 18,
		codeLigatures: false,
		sessionNameSerif: true,
		compactSessionList: false,
		transcriptMaxWidth: null, // Full
		adaptiveQuestions: true,
		mdRendering: { headingWeight: 900 },
		expandByDefault: Object.fromEntries(
			DISCLOSURE_KINDS.map((kind) => [kind, DISCLOSURES[kind].expandByDefault]),
		) as Record<DisclosureKind, boolean>,
	},
	graph: { enabled: true, rendering: true },
	compaction: { thresholdTokens: 150_000, includeReasoning: false },
};

const PROSE_FONT_MIN = 12;
const PROSE_FONT_MAX = 24;

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

const boolOrDrop = (value: unknown): boolean | undefined =>
	typeof value === "boolean" ? value : undefined;

const THINKING_LEVELS: readonly ThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

function sanitizeRoleOverride(raw: unknown): RoleModelOverride | undefined {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	const out: RoleModelOverride = {};
	if (
		typeof r.model === "object" &&
		r.model !== null &&
		!Array.isArray(r.model) &&
		typeof (r.model as Record<string, unknown>).provider === "string" &&
		typeof (r.model as Record<string, unknown>).id === "string"
	) {
		out.model = {
			provider: (r.model as { provider: string }).provider,
			id: (r.model as { id: string }).id,
		};
	}
	if (typeof r.thinkingLevel === "string" && THINKING_LEVELS.includes(r.thinkingLevel as ThinkingLevel)) {
		out.thinkingLevel = r.thinkingLevel as ThinkingLevel;
	}
	return Object.keys(out).length ? out : undefined;
}

function sanitizeModels(raw: Record<string, unknown>): ModelsSettings {
	const out: ModelsSettings = {};
	for (const slot of MODEL_SLOTS) {
		const cleaned: ModelSlot = sanitizeRoleOverride(raw[slot]) ?? {};
		const value = raw[slot];
		if (value && typeof value === "object" && !Array.isArray(value)) {
			const retention = (value as Record<string, unknown>).cacheRetention;
			if (CACHE_RETENTIONS.includes(retention as CacheRetention)) cleaned.cacheRetention = retention as CacheRetention;
		}
		if (Object.keys(cleaned).length) out[slot] = cleaned;
	}
	return out;
}

function positiveInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function sanitizeCustomModelOverride(raw: unknown): CustomModelOverride | undefined {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const rec = raw as Record<string, unknown>;
	const out: CustomModelOverride = {};
	const context = positiveInt(rec.context);
	if (context) out.context = Math.max(CUSTOM_MODEL_PIN_FLOOR, context);
	const maxTokens = positiveInt(rec.maxTokens);
	if (maxTokens) out.maxTokens = Math.max(CUSTOM_MODEL_PIN_FLOOR, maxTokens);
	if (typeof rec.reasoning === "boolean") out.reasoning = rec.reasoning;
	return Object.keys(out).length ? out : undefined;
}

// With `liveIds`, pins for models the endpoint no longer offers drop.
// POST passes the discovered ids, PATCH the stored list.
export function sanitizeCustomModelOverrides(
	raw: unknown,
	liveIds?: Iterable<string>,
): Record<string, CustomModelOverride> {
	const out: Record<string, CustomModelOverride> = {};
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return out;
	const live = liveIds ? new Set(liveIds) : undefined;
	for (const [key, value] of Object.entries(raw)) {
		const id = key.trim();
		if (!id || (live && !live.has(id))) continue;
		const pin = sanitizeCustomModelOverride(value);
		if (pin) Object.defineProperty(out, id, { value: pin, enumerable: true, configurable: true, writable: true });
	}
	return out;
}

function sanitizeCustomProvider(raw: Record<string, unknown>): CustomProviderSettings {
	const out: CustomProviderSettings = {};
	if (typeof raw.credentialBindingId === "string" && /^[a-f0-9]{32}$/.test(raw.credentialBindingId)) out.credentialBindingId = raw.credentialBindingId;
	if (raw.authMode === "keyless" || raw.authMode === "apiKey") out.authMode = raw.authMode;
	if (typeof raw.baseUrl === "string") {
		const base = normalizeBaseUrl(raw.baseUrl);
		if (base) out.baseUrl = base;
	}
	if (Array.isArray(raw.models)) {
		const byId = new Map<string, CustomModel>();
		for (const m of raw.models) {
			if (typeof m !== "object" || m === null) continue;
			const rec = m as Record<string, unknown>;
			if (typeof rec.id !== "string") continue;
			const id = rec.id.trim();
			if (!id) continue;
			const model: CustomModel = { id };
			if (rec.image === true) model.image = true;
			if (rec.reasoning === true) model.reasoning = true;
			const context = positiveInt(rec.context);
			if (context) model.context = context;
			const maxTokens = positiveInt(rec.maxTokens);
			if (maxTokens) model.maxTokens = maxTokens;
			byId.set(id, model);
		}
		out.models = [...byId.values()];
	}
	const overrides = sanitizeCustomModelOverrides(raw.overrides);
	if (Object.keys(overrides).length) out.overrides = overrides;
	const manualModels = parseModelIds(raw.manualModels);
	if (manualModels.length) out.manualModels = manualModels;
	return out;
}

function sanitizeBooleanMap(raw: unknown): Record<string, boolean> | undefined {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, boolean> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "boolean") out[key] = value;
	}
	return Object.keys(out).length ? out : undefined;
}

function sanitizeAgent(raw: Record<string, unknown>): AgentSettings {
	const out: AgentSettings = {};
	// Invalid disk values drop: absence resolves to 8, never a silent clamp.
	if (typeof raw.workerRequestConcurrency === "number" && Number.isSafeInteger(raw.workerRequestConcurrency) && raw.workerRequestConcurrency > 0) {
		out.workerRequestConcurrency = raw.workerRequestConcurrency;
	}
	if (raw.models !== null && typeof raw.models === "object" && !Array.isArray(raw.models)) {
		const models: Partial<Record<BackgroundModelRole, RoleModelOverride>> = {};
		for (const [role, override] of Object.entries(raw.models as Record<string, unknown>)) {
			if ((BACKGROUND_MODEL_ROLES as readonly string[]).includes(role)) {
				const cleaned = sanitizeRoleOverride(override);
				if (cleaned) models[role as BackgroundModelRole] = cleaned;
			}
		}
		if (Object.keys(models).length) out.models = models;
	}
	const tools = sanitizeBooleanMap(raw.tools);
	if (tools) out.tools = tools;
	const prompts = sanitizeBooleanMap(raw.prompts);
	if (prompts) out.prompts = prompts;
	// Lenient on read (an unknown engine drops) so a stale record can't brick settings;
	// the write parser is strict.
	if (raw.search !== null && typeof raw.search === "object" && !Array.isArray(raw.search)) {
		const engine = (raw.search as Record<string, unknown>).engine;
		if (isSearchEngineId(engine)) out.search = { engine };
	}
	if (raw.graphTools !== null && typeof raw.graphTools === "object" && !Array.isArray(raw.graphTools)) {
		const enabled = (raw.graphTools as Record<string, unknown>).enabled;
		if (enabled === undefined) out.graphTools = {};
		else if (typeof enabled === "boolean") out.graphTools = { enabled };
	}
	// A malformed access policy must never fall back to the unrestricted default.
	if (raw.fileAccess !== undefined) {
		const parsed = parseFileAccessSettings(raw.fileAccess);
		out.fileAccess = parsed.ok ? parsed.settings : { restricted: true, folders: [] };
	}
	return out;
}

function sanitizeMdRendering(raw: unknown): MdRenderingSettings {
	const out: MdRenderingSettings = {};
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return out;
	const r = raw as Record<string, unknown>;
	if (typeof r.headingWeight === "number" && Number.isFinite(r.headingWeight)) {
		out.headingWeight = clamp(Math.round(r.headingWeight), 100, 900);
	}
	return out;
}

function sanitizeAppearance(raw: Record<string, unknown>): AppearanceSettings {
	const out: AppearanceSettings = {};
	if (raw.fontFamily !== undefined) {
		out.fontFamily = typeof raw.fontFamily === "string" && raw.fontFamily.trim() ? raw.fontFamily : null;
	}
	if (typeof raw.proseFontSize === "number" && Number.isFinite(raw.proseFontSize)) {
		out.proseFontSize = clamp(Math.round(raw.proseFontSize), PROSE_FONT_MIN, PROSE_FONT_MAX);
	}
	const codeLigatures = boolOrDrop(raw.codeLigatures);
	if (codeLigatures !== undefined) out.codeLigatures = codeLigatures;
	const sessionNameSerif = boolOrDrop(raw.sessionNameSerif);
	if (sessionNameSerif !== undefined) out.sessionNameSerif = sessionNameSerif;
	const compactSessionList = boolOrDrop(raw.compactSessionList);
	if (compactSessionList !== undefined) out.compactSessionList = compactSessionList;
	// Invalid widths drop on read (= Full); the PUT parser rejects them.
	if (isTranscriptMaxWidth(raw.transcriptMaxWidth)) out.transcriptMaxWidth = raw.transcriptMaxWidth;
	const adaptiveQuestions = boolOrDrop(raw.adaptiveQuestions);
	if (adaptiveQuestions !== undefined) out.adaptiveQuestions = adaptiveQuestions;
	if (raw.mdRendering !== undefined) out.mdRendering = sanitizeMdRendering(raw.mdRendering);
	if (raw.expandByDefault !== null && typeof raw.expandByDefault === "object" && !Array.isArray(raw.expandByDefault)) {
		const stored = raw.expandByDefault as Record<string, unknown>;
		const expandByDefault: NonNullable<AppearanceSettings["expandByDefault"]> = {};
		for (const kind of DISCLOSURE_KINDS) {
			const open = boolOrDrop(stored[kind]);
			if (open !== undefined) expandByDefault[kind] = open;
		}
		out.expandByDefault = expandByDefault;
	}
	return out;
}

function sanitizeGraph(raw: Record<string, unknown>): GraphSettings {
	const out: GraphSettings = {};
	const enabled = boolOrDrop(raw.enabled);
	if (enabled !== undefined) out.enabled = enabled;
	const rendering = boolOrDrop(raw.rendering);
	if (rendering !== undefined) out.rendering = rendering;
	return out;
}

// Below the kept 20k tail plus a summary, a chat would re-compact every turn.
export const COMPACTION_THRESHOLD_FLOOR = 32_000;

function sanitizeCompaction(raw: Record<string, unknown>): CompactionSettings {
	const out: CompactionSettings = {};
	const includeReasoning = boolOrDrop(raw.includeReasoning);
	if (includeReasoning !== undefined) out.includeReasoning = includeReasoning;
	const rawTokens = raw.thresholdTokens;
	if (typeof rawTokens === "number" && Number.isFinite(rawTokens) && rawTokens > 0) {
		out.thresholdTokens = Math.max(COMPACTION_THRESHOLD_FLOOR, Math.floor(rawTokens));
	}
	return out;
}

// Never throws: invalid known fields drop or clamp. Unknown keys are kept so an
// older app never destroys a newer record.
export function sanitizeUserSettings(raw: unknown): UserSettings | null {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	const out: UserSettings = {
		version: typeof r.version === "number" && Number.isInteger(r.version) && r.version >= 1 ? r.version : CURRENT_SETTINGS_VERSION,
	};
	if (r.dictation !== undefined) {
		const raw = r.dictation;
		out.dictation = raw !== null && typeof raw === "object" && !Array.isArray(raw) &&
			isDictationLanguage((raw as Record<string, unknown>).language)
			? { language: (raw as DictationSettings).language }
			: {};
	}
	if (r.tools !== undefined) {
		out.tools = r.tools !== null && typeof r.tools === "object" && !Array.isArray(r.tools) ? sanitizeTools(r.tools as Record<string, unknown>) : {};
	}
	if (r.claudeCode !== undefined) {
		const raw = r.claudeCode;
		out.claudeCode = raw !== null && typeof raw === "object" && !Array.isArray(raw)
			&& typeof (raw as Record<string, unknown>).enabled === "boolean"
			? { enabled: (raw as { enabled: boolean }).enabled } : {};
	}
	if (r.agent !== null && typeof r.agent === "object" && !Array.isArray(r.agent)) {
		out.agent = sanitizeAgent(r.agent as Record<string, unknown>);
	}
	if (r.appearance !== null && typeof r.appearance === "object" && !Array.isArray(r.appearance)) {
		out.appearance = sanitizeAppearance(r.appearance as Record<string, unknown>);
	}
	if (r.models !== null && typeof r.models === "object" && !Array.isArray(r.models)) {
		const models = sanitizeModels(r.models as Record<string, unknown>);
		if (Object.keys(models).length) out.models = models;
	}
	if (r.customProvider !== null && typeof r.customProvider === "object" && !Array.isArray(r.customProvider)) {
		out.customProvider = sanitizeCustomProvider(r.customProvider as Record<string, unknown>);
	}
	if (r.graph !== null && typeof r.graph === "object" && !Array.isArray(r.graph)) {
		out.graph = sanitizeGraph(r.graph as Record<string, unknown>);
	}
	if (r.compaction !== undefined && r.compaction !== null && typeof r.compaction === "object") {
		out.compaction = sanitizeCompaction(r.compaction as Record<string, unknown>);
	}
	if (r.videos !== null && typeof r.videos === "object" && !Array.isArray(r.videos)) {
		const parallelScenes = boolOrDrop((r.videos as Record<string, unknown>).parallelScenes);
		out.videos = parallelScenes === undefined ? {} : { parallelScenes };
	}
	// The retired `chat` section is stripped so a stale copy on disk can't resurface.
	for (const [key, value] of Object.entries(r)) {
		if (key === "chat") continue;
		if (!(key in out)) out[key] = value;
	}
	return out;
}
