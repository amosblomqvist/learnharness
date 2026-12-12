import type { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { writeFileAtomicSync } from "../../fs/atomic-write.ts";
import {
	AcpRpcError,
	spawnAcpClient,
	terminateAcpProcess,
	type AcpConfigOption,
	type AcpConfigOptionChoice,
	type AcpConfigOptionGroup,
	type CreateAcpClientOptions,
} from "./acp-client.ts";
import type { AntigravityRuntimeSource } from "../../core/contracts/antigravity.ts";
import {
	ANTIGRAVITY_DISABLED_TOOLS,
	ANTIGRAVITY_MANAGED_VERSION,
	ANTIGRAVITY_MODEL_PROBE_TIMEOUT_MS,
} from "./constants.ts";
import type { AntigravityRuntimeKind, ResolvedAntigravityRuntime } from "./installation.ts";
import { acquireAntigravityProcessLease } from "./process-gate.ts";
import {
	antigravityModelsCachePath,
	buildAntigravityEnvironment,
	ensureAntigravityProfile,
} from "./profile.ts";

const UNSUPPORTED_MODEL_ID_PATTERN = /^gemini-pro-orchestrator(?:$|-)/i;

/** Orchestrator models run multi-phase planning/delegation flows and are hidden from LearnHarness. */
export function isUnsupportedAntigravityModelId(modelId: string): boolean {
	return UNSUPPORTED_MODEL_ID_PATTERN.test(modelId.trim());
}

export const ALL_THINKING_LEVELS: readonly ThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];

export type ThinkingLevelMap = Record<ThinkingLevel, string | null>;

export type AntigravityContextWindowSource = "explicit" | "usage_update";

export interface DiscoveredAntigravityModel {
	id: string;
	name: string;
	reasoning: boolean;
	supportedThinkingLevels: ThinkingLevel[];
	thinkingLevelMap: ThinkingLevelMap;
	input: ("text" | "image")[];
	contextWindow: number | null;
	contextWindowSource?: AntigravityContextWindowSource;
	/** Verified native generation limit (max_context_tokens) for this runtime. */
	nativeContextWindow?: number;
	maxTokens: number | null;
}

export interface AntigravityModelsCacheRuntime {
	source: AntigravityRuntimeSource;
	kind: AntigravityRuntimeKind;
	version: string | null;
	executablePath: string;
}

export function sameAntigravityRuntime(
	a: AntigravityModelsCacheRuntime | null | undefined,
	b: AntigravityModelsCacheRuntime | null | undefined,
	platform: NodeJS.Platform = process.platform,
): boolean {
	if (!a || !b) return false;
	const normalizeExec = (value: string): string => {
		const normalized = platform === "win32" ? path.win32.normalize(value) : path.normalize(value);
		return platform === "win32" ? normalized.toLowerCase() : normalized;
	};
	return (
		a.source === b.source &&
		a.kind === b.kind &&
		a.version === b.version &&
		normalizeExec(a.executablePath) === normalizeExec(b.executablePath)
	);
}

export interface AntigravityModelsCache {
	version: 1;
	updatedAt: string;
	runtime?: AntigravityModelsCacheRuntime;
	models: DiscoveredAntigravityModel[];
}

export function isVerifiedManagedUsageUpdateRuntime(
	runtime: Pick<AntigravityModelsCacheRuntime, "source" | "kind" | "version"> | null | undefined,
): boolean {
	return Boolean(
		runtime &&
			runtime.kind === "acp-server" &&
			runtime.source === "managed" &&
			runtime.version === ANTIGRAVITY_MANAGED_VERSION,
	);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function normalizeThinkingLevelKey(raw: string): ThinkingLevel | null {
	const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
	switch (cleaned) {
		case "off":
		case "none":
		case "disabled":
		case "no_thinking":
			return "off";
		case "minimal":
		case "min":
			return "minimal";
		case "low":
			return "low";
		case "medium":
		case "med":
			return "medium";
		case "high":
			return "high";
		case "xhigh":
		case "extra_high":
		case "very_high":
			return "xhigh";
		case "max":
			return "max";
		default:
			return null;
	}
}

export function buildThinkingConfigFromRawValues(rawValues: readonly string[]): {
	reasoning: boolean;
	supportedThinkingLevels: ThinkingLevel[];
	thinkingLevelMap: ThinkingLevelMap;
} {
	const thinkingLevelMap: ThinkingLevelMap = {
		off: null,
		minimal: null,
		low: null,
		medium: null,
		high: null,
		xhigh: null,
		max: null,
	};

	for (const raw of rawValues) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		const normalized = normalizeThinkingLevelKey(trimmed);
		if (normalized && thinkingLevelMap[normalized] === null) {
			thinkingLevelMap[normalized] = trimmed;
		}
	}

	const hasActiveLevel = (["minimal", "low", "medium", "high", "xhigh", "max"] as const).some(
		(lvl) => thinkingLevelMap[lvl] !== null,
	);

	if (!hasActiveLevel) {
		return {
			reasoning: false,
			supportedThinkingLevels: ["off"],
			thinkingLevelMap: {
				off: null,
				minimal: null,
				low: null,
				medium: null,
				high: null,
				xhigh: null,
				max: null,
			},
		};
	}

	const supportedThinkingLevels = ALL_THINKING_LEVELS.filter((lvl) => thinkingLevelMap[lvl] !== null);
	return {
		reasoning: true,
		supportedThinkingLevels,
		thinkingLevelMap,
	};
}

function flattenChoices(option: AcpConfigOption): AcpConfigOptionChoice[] {
	const out: AcpConfigOptionChoice[] = [];
	const seen = new Set<string>();

	const pushChoice = (item: unknown) => {
		if (typeof item === "string") {
			const val = item.trim();
			if (val && !seen.has(val)) {
				seen.add(val);
				out.push({ value: val, name: val });
			}
			return;
		}
		if (!isPlainObject(item)) return;
		if (Array.isArray(item.options)) {
			for (const nested of item.options) pushChoice(nested);
			return;
		}
		const value = typeof item.value === "string" ? item.value.trim() : "";
		if (!value || seen.has(value)) return;
		seen.add(value);
		out.push(item as AcpConfigOptionChoice);
	};

	if (Array.isArray(option.options)) {
		for (const item of option.options as Array<AcpConfigOptionChoice | AcpConfigOptionGroup>) {
			pushChoice(item);
		}
	}
	if (out.length === 0 && Array.isArray(option.availableValues)) {
		for (const item of option.availableValues) {
			pushChoice(item);
		}
	}
	return out;
}

function configOptionId(option: AcpConfigOption): string {
	if (typeof option.id === "string" && option.id.trim()) return option.id.trim();
	if (typeof option.configId === "string" && option.configId.trim()) return option.configId.trim();
	return "";
}

function modelConfigValue(option: AcpConfigOption): string | null {
	for (const value of [option.currentValue, option.value]) {
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return null;
}

export class AntigravityModelMismatchError extends Error {
	constructor(requested: string, active: string) {
		super(`Antigravity selected "${active}" instead of the requested model "${requested}". Refresh the model list and try again.`);
		this.name = "AntigravityModelMismatchError";
	}
}

/** An omitted active model is legal on older runtimes. Only an explicit,
 * identified model option can confirm or contradict the requested ID. */
export function assertAntigravityModelAcknowledged(
	requested: string,
	configId: string,
	...reports: Array<readonly AcpConfigOption[] | undefined>
): void {
	for (const report of reports) {
		if (!Array.isArray(report)) continue;
		for (const option of report) {
			if (!isPlainObject(option)) continue;
			const id = configOptionId(option);
			if (option.category !== "model" && id !== "model" && id !== configId) continue;
			const active = modelConfigValue(option);
			if (active !== null && active !== requested) throw new AntigravityModelMismatchError(requested, active);
		}
	}
}

export function findModelConfigOption(
	configOptions: readonly AcpConfigOption[],
): { configId: string; choices: AcpConfigOptionChoice[]; currentValue: string | null } | null {
	for (const option of configOptions) {
		const id = configOptionId(option);
		if (option.category === "model" || id === "model") {
			const choices = flattenChoices(option);
			if (choices.length > 0) {
				return { configId: id || "model", choices, currentValue: modelConfigValue(option) };
			}
		}
	}
	return null;
}

export function findThoughtLevelConfigOption(
	configOptions: readonly AcpConfigOption[],
): { configId: string; values: string[] } | null {
	for (const option of configOptions) {
		const id = configOptionId(option);
		if (
			option.category === "thought_level" ||
			id === "thought_level" ||
			id === "thinking_level" ||
			id === "reasoning_effort"
		) {
			const choices = flattenChoices(option);
			return {
				configId: id || "thought_level",
				values: choices.map((c) => c.value),
			};
		}
	}
	return null;
}

function extractContextWindow(choice: AcpConfigOptionChoice): number | null {
	const meta = isPlainObject(choice._meta) ? choice._meta : undefined;
	for (const candidate of [
		choice.contextWindow,
		choice.context_window,
		choice.maxInputTokens,
		choice.max_input_tokens,
		meta?.contextWindow,
		meta?.context_window,
	]) {
		if (isPositiveInteger(candidate)) return candidate;
	}
	return null;
}

function extractMaxTokens(choice: AcpConfigOptionChoice): number | null {
	const meta = isPlainObject(choice._meta) ? choice._meta : undefined;
	for (const candidate of [
		choice.maxTokens,
		choice.max_tokens,
		choice.maxOutputTokens,
		choice.max_output_tokens,
		meta?.maxTokens,
		meta?.max_tokens,
	]) {
		if (isPositiveInteger(candidate)) return candidate;
	}
	return null;
}

function extractInputModalities(choice: AcpConfigOptionChoice): ("text" | "image")[] {
	const meta = isPlainObject(choice._meta) ? choice._meta : undefined;
	if (choice.supportsImages === false || meta?.supportsImages === false) {
		return ["text"];
	}
	for (const candidate of [choice.input, choice.modalities, choice.inputModalities, meta?.input]) {
		if (Array.isArray(candidate) && candidate.some((item) => typeof item === "string")) {
			const normalized = candidate.filter((item): item is "text" | "image" => item === "text" || item === "image");
			if (normalized.length > 0) return [...new Set(normalized)];
			return ["text"];
		}
	}
	return ["text", "image"];
}

function buildDiscoveredModel(
	choice: AcpConfigOptionChoice,
	thoughtValues: readonly string[],
	observedContextWindow: number | null = null,
): DiscoveredAntigravityModel {
	const { reasoning, supportedThinkingLevels, thinkingLevelMap } = buildThinkingConfigFromRawValues(thoughtValues);
	const displayName = typeof choice.name === "string" && choice.name.trim() ? choice.name.trim() : choice.value;
	const explicitContextWindow = extractContextWindow(choice);
	const contextWindow = explicitContextWindow ?? observedContextWindow;
	const contextWindowSource: AntigravityContextWindowSource | undefined =
		explicitContextWindow !== null
			? "explicit"
			: observedContextWindow !== null
				? "usage_update"
				: undefined;
	return {
		id: choice.value,
		name: displayName,
		reasoning,
		supportedThinkingLevels,
		thinkingLevelMap,
		input: extractInputModalities(choice),
		contextWindow,
		...(contextWindowSource ? { contextWindowSource } : {}),
		maxTokens: extractMaxTokens(choice),
	};
}

const VALID_RUNTIME_SOURCES = new Set<AntigravityRuntimeSource>([
	"env",
	"custom",
	"managed",
	"cli",
]);
const VALID_RUNTIME_KINDS = new Set<AntigravityRuntimeKind>(["acp-server", "cli"]);

function sanitizeCachedRuntime(raw: unknown): AntigravityModelsCacheRuntime | undefined {
	if (!isPlainObject(raw)) return undefined;
	const source =
		typeof raw.source === "string" && VALID_RUNTIME_SOURCES.has(raw.source as AntigravityRuntimeSource)
			? (raw.source as AntigravityRuntimeSource)
			: null;
	const kind =
		typeof raw.kind === "string" && VALID_RUNTIME_KINDS.has(raw.kind as AntigravityRuntimeKind)
			? (raw.kind as AntigravityRuntimeKind)
			: null;
	const executablePath =
		typeof raw.executablePath === "string" && raw.executablePath.trim() ? raw.executablePath : null;
	const version =
		raw.version === null
			? null
			: typeof raw.version === "string" && raw.version.trim()
				? raw.version.trim()
				: undefined;
	if (!source || !kind || !executablePath || version === undefined) return undefined;
	return { source, kind, version, executablePath };
}

function sanitizeCachedModel(raw: unknown): DiscoveredAntigravityModel | null {
	if (!isPlainObject(raw)) return null;
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	if (!id || isUnsupportedAntigravityModelId(id)) return null;
	const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
	const reasoning = raw.reasoning === true;

	const rawMap = isPlainObject(raw.thinkingLevelMap) ? raw.thinkingLevelMap : {};
	const thinkingLevelMap: ThinkingLevelMap = {
		off: null,
		minimal: null,
		low: null,
		medium: null,
		high: null,
		xhigh: null,
		max: null,
	};
	if (reasoning) {
		for (const level of ALL_THINKING_LEVELS) {
			const val = rawMap[level];
			thinkingLevelMap[level] = typeof val === "string" && val.trim() ? val.trim() : null;
		}
	}

	const supportedThinkingLevels = reasoning
		? ALL_THINKING_LEVELS.filter((level) => thinkingLevelMap[level] !== null)
		: (["off"] as ThinkingLevel[]);

	const effectiveReasoning = reasoning && supportedThinkingLevels.some((level) => level !== "off");
	if (!effectiveReasoning) {
		for (const level of ALL_THINKING_LEVELS) thinkingLevelMap[level] = null;
	}

	const rawInput = Array.isArray(raw.input) ? raw.input : ["text", "image"];
	const inputSet = new Set<"text" | "image">();
	for (const entry of rawInput) {
		if (entry === "text" || entry === "image") inputSet.add(entry);
	}
	if (inputSet.size === 0) inputSet.add("text");

	const contextWindow = isPositiveInteger(raw.contextWindow) ? raw.contextWindow : null;
	const contextWindowSource: AntigravityContextWindowSource | undefined =
		contextWindow !== null && (raw.contextWindowSource === "explicit" || raw.contextWindowSource === "usage_update")
			? raw.contextWindowSource
			: undefined;
	const nativeContextWindow = raw.nativeContextWindow;

	return {
		id,
		name,
		reasoning: effectiveReasoning,
		supportedThinkingLevels: effectiveReasoning ? supportedThinkingLevels : ["off"],
		thinkingLevelMap,
		input: [...inputSet],
		contextWindow,
		...(contextWindowSource ? { contextWindowSource } : {}),
		...(isPositiveInteger(nativeContextWindow) && Number.isSafeInteger(nativeContextWindow) ? { nativeContextWindow } : {}),
		maxTokens: isPositiveInteger(raw.maxTokens) ? raw.maxTokens : null,
	};
}

export function readAntigravityModelsCache(
	options: { dataDir?: string; env?: Record<string, string | undefined> } = {},
): AntigravityModelsCache | null {
	const cachePath = antigravityModelsCachePath(options);
	try {
		const raw = JSON.parse(fs.readFileSync(cachePath, "utf8")) as unknown;
		if (!isPlainObject(raw) || raw.version !== 1 || !Array.isArray(raw.models)) return null;
		const models = raw.models.map(sanitizeCachedModel).filter((m): m is DiscoveredAntigravityModel => m !== null);
		if (models.length === 0) return null;
		const runtime = sanitizeCachedRuntime(raw.runtime);
		return {
			version: 1,
			updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
			...(runtime ? { runtime } : {}),
			models,
		};
	} catch {
		return null;
	}
}

export function readAntigravityNativeContextLimits(
	runtime: AntigravityModelsCacheRuntime | null | undefined,
	options: { dataDir?: string; env?: Record<string, string | undefined> } = {},
): Map<string, number> {
	const limits = new Map<string, number>();
	if (!runtime) return limits;
	const cache = readAntigravityModelsCache(options);
	if (!cache || !sameAntigravityRuntime(cache.runtime, runtime)) return limits;
	for (const model of cache.models) {
		if (model.nativeContextWindow !== undefined) limits.set(model.id, model.nativeContextWindow);
	}
	return limits;
}

export function hasCachedAntigravityModels(
	options: { dataDir?: string; env?: Record<string, string | undefined> } = {},
): boolean {
	const cache = readAntigravityModelsCache(options);
	return cache !== null && cache.models.length > 0;
}

export function writeAntigravityModelsCache(
	models: DiscoveredAntigravityModel[],
	options: {
		dataDir?: string;
		env?: Record<string, string | undefined>;
		updatedAt?: string;
		runtime?: AntigravityModelsCacheRuntime;
	} = {},
): AntigravityModelsCache {
	const runtime = options.runtime
		? {
				source: options.runtime.source,
				kind: options.runtime.kind,
				version: options.runtime.version,
				executablePath: options.runtime.executablePath,
			}
		: undefined;
	const cache: AntigravityModelsCache = {
		version: 1,
		updatedAt: options.updatedAt ?? new Date().toISOString(),
		...(runtime ? { runtime } : {}),
		models,
	};
	const cachePath = antigravityModelsCachePath(options);
	fs.mkdirSync(path.dirname(cachePath), { recursive: true });
	writeFileAtomicSync(cachePath, `${JSON.stringify(cache, null, "\t")}\n`, { mode: 0o644 });
	return cache;
}

export interface DiscoverAntigravityModelsOptions {
	authFile?: string;
	dataDir?: string;
	env?: Record<string, string | undefined>;
	homeDir?: string;
	platform?: NodeJS.Platform;
	spawnProcess?: typeof spawn;
	modelProbeTimeoutMs?: number;
	stdoutDrainMs?: number;
	disableTelemetry?: boolean;
	signal?: AbortSignal;
}

export async function discoverAntigravityModels(
	runtime: ResolvedAntigravityRuntime,
	options: DiscoverAntigravityModelsOptions = {},
): Promise<AntigravityModelsCache> {
	options.signal?.throwIfAborted();
	const lease = acquireAntigravityProcessLease(runtime.executablePath, undefined, {
		env: options.env,
		homeDir: options.homeDir,
		platform: options.platform,
	});
	try {
		return await readAntigravityModelsFromAcp(runtime, options, lease);
	} finally {
		lease.release();
	}
}

async function readAntigravityModelsFromAcp(
	runtime: ResolvedAntigravityRuntime,
	options: DiscoverAntigravityModelsOptions,
	lease: ReturnType<typeof acquireAntigravityProcessLease>,
): Promise<AntigravityModelsCache> {
	const { signal } = options;
	signal?.throwIfAborted();
	const platform = options.platform ?? process.platform;
	const baseEnv = options.env ?? process.env;
	const modelProbeTimeoutMs = options.modelProbeTimeoutMs ?? ANTIGRAVITY_MODEL_PROBE_TIMEOUT_MS;
	// Google's pinned managed agy_acp_server (1.4.5) awaits _send_usage_update
	// before replying to session/set_config_option when switching to a different model,
	// omitting it only when get_context_window_size(model_id) returns None (unknown limit),
	// and returns early without _send_usage_update when model_id === current_model_id.
	// Pre-reply ordering is verified only for that pinned managed build; custom, external,
	// or unpinned acp-server binaries and standalone agy (kind === "cli") never infer
	// contextWindow from usage_update (keeping explicit choice metadata or null; live
	// turns capture cliContextWindow in stream.ts).
	const allowUsageUpdateInference = isVerifiedManagedUsageUpdateRuntime(runtime);

	const profileDir = ensureAntigravityProfile({
		authFile: options.authFile,
		env: baseEnv,
		homeDir: options.homeDir,
		platform,
	});

	const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-models-"));
	// Windows can still hold the ACP worker's directory briefly after exit.
	const removeRunDir = () => fs.promises.rm(runDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
	const cwd = path.join(runDir, "cwd");
	const tempDir = path.join(runDir, "tmp");
	fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
	fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });

	const env = buildAntigravityEnvironment({
		baseEnv,
		geminiHome: profileDir,
		tempDir,
		harnessPath: runtime.harnessPath,
		platform,
	});

	let activeSessionId: string | null = null;
	let latestConfigOptions: AcpConfigOption[] | undefined;
	let configUpdateGeneration = 0;
	let initialModelId: string | null = null;
	let activeModelId: string | null = null;
	let initialSessionContextWindow: number | null = null;
	let usageStreamTainted = false;
	let inModelProbe = false;
	let completedAtLeastOneProbe = false;
	let usageUpdatesInCurrentProbe = 0;
	let usageWindowInCurrentProbe: number | null = null;

	const discovered: DiscoveredAntigravityModel[] = [];
	const knownModelWindows = new Map<string, number>();
	const initialSessionInferredIndices = new Set<number>();

	const preSessionConfigOptions = new Map<string, AcpConfigOption[]>();
	const preSessionUsageWindow = new Map<string, number>();

	const taintForOutOfOrderUsage = (): void => {
		usageStreamTainted = true;
		initialSessionContextWindow = null;
		knownModelWindows.clear();
		usageWindowInCurrentProbe = null;
		usageUpdatesInCurrentProbe = 0;
		// Any earlier entry that relied on session/new + same-model silence assumed strict
		// pre-reply ordering; clear those back to null while preserving explicit choice
		// metadata and directly observed single-update entries.
		for (const idx of initialSessionInferredIndices) {
			const entry = discovered[idx];
			if (entry) {
				const clearedEntry: DiscoveredAntigravityModel = { ...entry, contextWindow: null };
				delete clearedEntry.contextWindowSource;
				discovered[idx] = clearedEntry;
			}
		}
		initialSessionInferredIndices.clear();
	};

	const clientOptions: CreateAcpClientOptions = {
		cwd,
		env,
		runtime,
		profileDir,
		disableTelemetry: options.disableTelemetry,
		platform,
		spawnProcess: options.spawnProcess,
		lease,
		onRpcSettled: (method) => {
			if (method === "session/set_config_option") {
				inModelProbe = false;
				completedAtLeastOneProbe = true;
			}
		},
		onSessionUpdate: (sessionId, update) => {
			if (activeSessionId !== null) {
				if (sessionId !== undefined && sessionId !== activeSessionId) {
					return;
				}
				if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
					latestConfigOptions = update.configOptions;
					configUpdateGeneration++;
				}
				if (allowUsageUpdateInference && update.sessionUpdate === "usage_update") {
					const size = update.size;
					if (typeof size === "number" && Number.isFinite(size) && size > 0) {
						const rounded = Math.round(size);
						if (usageStreamTainted) {
							return;
						}
						if (inModelProbe) {
							usageUpdatesInCurrentProbe++;
							if (usageUpdatesInCurrentProbe > 1) {
								// Multiple usage_update notifications landed during a single probe
								// (e.g., a delayed update from a prior switch overlapped this one).
								taintForOutOfOrderUsage();
								return;
							}
							usageWindowInCurrentProbe = rounded;
							return;
						}
						if (completedAtLeastOneProbe) {
							// Out-of-band usage_update arrived outside an active probe after a
							// completed model switch (including in the same stdout chunk after
							// the reply), violating pre-reply ordering.
							taintForOutOfOrderUsage();
							return;
						}
						// Deferred initial usage_update from session/new before the first probe begins.
						initialSessionContextWindow = rounded;
					}
				}
				return;
			}

			// Before session/new returns sessionId, buffer per-session updates so only
			// notifications matching the created sessionId (or sessionless ones) apply.
			const key = sessionId ?? "";
			if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
				preSessionConfigOptions.set(key, update.configOptions);
			}
			if (allowUsageUpdateInference && update.sessionUpdate === "usage_update") {
				const size = update.size;
				if (typeof size === "number" && Number.isFinite(size) && size > 0) {
					preSessionUsageWindow.set(key, Math.round(size));
				}
			}
		},
	};
	let client: ReturnType<typeof spawnAcpClient>;
	try {
		client = spawnAcpClient(clientOptions);
	} catch (error) {
		await removeRunDir();
		throw error;
	}

	const probeModelConfig = async (sessionId: string, configId: string, value: string) => {
		inModelProbe = true;
		usageUpdatesInCurrentProbe = 0;
		usageWindowInCurrentProbe = null;
		const generation = configUpdateGeneration;
		try {
			const result = await client.setConfigOption(sessionId, configId, value, modelProbeTimeoutMs);
			assertAntigravityModelAcknowledged(value, configId, result.configOptions,
				configUpdateGeneration > generation ? latestConfigOptions : undefined);
			return result;
		} finally {
			inModelProbe = false;
			completedAtLeastOneProbe = true;
		}
	};

	const resolveObservedContextWindow = (
		modelId: string,
		prevActiveModelId: string | null,
	): { contextWindow: number | null; inferredFromInitial: boolean } => {
		if (!allowUsageUpdateInference || usageStreamTainted) {
			return { contextWindow: null, inferredFromInitial: false };
		}
		if (usageUpdatesInCurrentProbe === 1 && usageWindowInCurrentProbe !== null) {
			knownModelWindows.set(modelId, usageWindowInCurrentProbe);
			return {
				contextWindow: usageWindowInCurrentProbe,
				inferredFromInitial: prevActiveModelId === modelId && modelId === initialModelId,
			};
		}
		// Only a confirmed same-model no-op (prevActiveModelId === modelId) may reuse a
		// known window or the deferred session/new window. Switching to a different model
		// that replies silently means unknown limit (None) and must preserve null.
		if (usageUpdatesInCurrentProbe === 0 && prevActiveModelId === modelId) {
			const known = knownModelWindows.get(modelId);
			if (known !== undefined) {
				return { contextWindow: known, inferredFromInitial: false };
			}
			if (modelId === initialModelId && initialSessionContextWindow !== null) {
				knownModelWindows.set(modelId, initialSessionContextWindow);
				return { contextWindow: initialSessionContextWindow, inferredFromInitial: true };
			}
		}
		return { contextWindow: null, inferredFromInitial: false };
	};

	const handleProbeFailure = (err: unknown): void => {
		activeModelId = null;
		usageWindowInCurrentProbe = null;
		usageUpdatesInCurrentProbe = 0;
		// A non-RPC-error rejection (such as AcpTimeoutError) leaves the server-side
		// switch in flight, so a late usage_update cannot be unambiguously attributed
		// to subsequent models on this session.
		if (!(err instanceof AcpRpcError)) {
			usageStreamTainted = true;
		}
	};

	const abort = () => { void terminateAcpProcess(client.child, { forceTerm: true }); };
	signal?.addEventListener("abort", abort, { once: true });
	try {
		await client.initialize();
		signal?.throwIfAborted();
		const sessionResult = await client.sessionNew({
			cwd,
			mcpServers: [],
			disabledTools: [...ANTIGRAVITY_DISABLED_TOOLS],
		});

		activeSessionId = sessionResult.sessionId;
		const bufferedConfig = preSessionConfigOptions.get(activeSessionId) ?? preSessionConfigOptions.get("");
		if (bufferedConfig) {
			latestConfigOptions = bufferedConfig;
			configUpdateGeneration++;
		}
		if (allowUsageUpdateInference) {
			const bufferedUsage = preSessionUsageWindow.get(activeSessionId) ?? preSessionUsageWindow.get("");
			if (bufferedUsage !== undefined) {
				initialSessionContextWindow = bufferedUsage;
			}
		}
		preSessionConfigOptions.clear();
		preSessionUsageWindow.clear();

		const initialConfigOptions = Array.isArray(sessionResult.configOptions)
			? sessionResult.configOptions
			: (latestConfigOptions ?? []);

		const modelOption = findModelConfigOption(initialConfigOptions);
		const supportedChoices = (modelOption?.choices ?? []).filter(
			(choice) => !isUnsupportedAntigravityModelId(choice.value),
		);
		if (!modelOption || supportedChoices.length === 0) {
			throw new Error("Antigravity ACP did not advertise any supported models.");
		}

		initialModelId = modelOption.currentValue;
		activeModelId = initialModelId;

		const initialThoughtOption = findThoughtLevelConfigOption(initialConfigOptions);
		const fallbackThoughtValues = initialThoughtOption?.values ?? [];

		const backfillCandidates: Array<{ index: number; choice: AcpConfigOptionChoice }> = [];

		for (const choice of supportedChoices) {
			signal?.throwIfAborted();
			if (client.isClosed()) {
				throw new Error("Antigravity ACP server exited unexpectedly during model discovery.");
			}

			if (!allowUsageUpdateInference && choice.value === initialModelId && initialThoughtOption !== null) {
				discovered.push(buildDiscoveredModel(choice, initialThoughtOption.values, null));
				continue;
			}

			const genBefore = configUpdateGeneration;
			const prevActiveModelId = activeModelId;
			try {
				const res = await probeModelConfig(sessionResult.sessionId, modelOption.configId, choice.value);
				activeModelId = choice.value;

				let perModelOptions: AcpConfigOption[] | undefined;
				if (Array.isArray(res.configOptions)) {
					perModelOptions = res.configOptions;
				} else if (configUpdateGeneration > genBefore && latestConfigOptions) {
					perModelOptions = latestConfigOptions;
				}

				const thoughtValues = perModelOptions
					? (findThoughtLevelConfigOption(perModelOptions)?.values ?? [])
					: fallbackThoughtValues;
				const explicitContextWindow = extractContextWindow(choice);
				const observed = resolveObservedContextWindow(choice.value, prevActiveModelId);
				const modelEntry = buildDiscoveredModel(choice, thoughtValues, observed.contextWindow);
				const idx = discovered.push(modelEntry) - 1;
				if (explicitContextWindow === null && observed.inferredFromInitial) {
					initialSessionInferredIndices.add(idx);
				}
				if (
					allowUsageUpdateInference &&
					modelEntry.contextWindow === null &&
					(prevActiveModelId === choice.value || prevActiveModelId === null)
				) {
					backfillCandidates.push({ index: idx, choice });
				}
			} catch (err) {
				// Graceful fallback per model on bounded timeout or per-model error,
				// but fail discovery if the ACP process died mid-probe.
				handleProbeFailure(err);
				if (client.isClosed()) {
					throw new Error("Antigravity ACP server exited unexpectedly during model discovery.");
				}
				if (!(err instanceof AntigravityModelMismatchError)) {
					discovered.push(buildDiscoveredModel(choice, fallbackThoughtValues));
				}
			}
		}

		// Re-probe any same-model no-op candidates that stayed null (e.g., the initial active
		// model when session/new had not emitted usage_update before Pass 1) once a switch to
		// another model has changed activeModelId.
		if (allowUsageUpdateInference && !usageStreamTainted && backfillCandidates.length > 0 && !client.isClosed()) {
			for (const { index, choice } of backfillCandidates) {
				signal?.throwIfAborted();
				if (client.isClosed() || usageStreamTainted) break;
				if (discovered[index]?.contextWindow !== null) continue;
				if (activeModelId === choice.value) continue;
				const prevActiveModelId = activeModelId;
				try {
					await probeModelConfig(sessionResult.sessionId, modelOption.configId, choice.value);
					activeModelId = choice.value;
					const observed = resolveObservedContextWindow(choice.value, prevActiveModelId);
					if (observed.contextWindow !== null) {
						discovered[index] = {
							...discovered[index]!,
							contextWindow: observed.contextWindow,
							contextWindowSource: "usage_update",
						};
						if (observed.inferredFromInitial) {
							initialSessionInferredIndices.add(index);
						}
					}
				} catch (err) {
					// Keep null on bounded timeout or error during backfill and invalidate active model tracking.
					handleProbeFailure(err);
				}
			}
		}

		// Close and drain the ACP child/reader before writing models.json so any
		// trailing out-of-order usage_update arriving during shutdown taints
		// `discovered` before disk persistence (matching the returned cache). If
		// stdout cannot drain within the bounded window, taint session-inferred
		// entries conservatively.
		await client.close({ stdoutDrainMs: options.stdoutDrainMs }).catch(() => {});
		if (!client.isStdoutDrained()) {
			taintForOutOfOrderUsage();
		}

		const cacheOptions = { dataDir: options.dataDir, env: baseEnv };
		const nativeLimits = readAntigravityNativeContextLimits(runtime, cacheOptions);
		for (const model of discovered) {
			const limit = nativeLimits.get(model.id);
			if (limit !== undefined) model.nativeContextWindow = limit;
		}
		signal?.throwIfAborted();
		if (discovered.length === 0) throw new Error("Antigravity did not confirm any advertised models. Refresh the model list and try again.");
		return writeAntigravityModelsCache(discovered, { ...cacheOptions, runtime });
	} finally {
		signal?.removeEventListener("abort", abort);
		await client.close({ stdoutDrainMs: options.stdoutDrainMs }).catch(() => {});
		await removeRunDir();
	}
}
