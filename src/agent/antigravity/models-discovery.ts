import type { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	classifyAntigravityRpcError,
	spawnAcpClient,
	type AcpConfigOption,
	type AcpConfigOptionChoice,
	type AcpConfigOptionGroup,
	type AcpSessionNewResult,
} from "./acp-client.ts";
import type { AntigravityRuntimeSource } from "../../core/contracts/antigravity.ts";
import { ANTIGRAVITY_MODEL_PROBE_TIMEOUT_MS } from "./constants.ts";
import type { ResolvedAntigravityRuntime } from "./installation.ts";
import {
	registerActiveAntigravityProcess,
	registerActiveAntigravitySessionId,
	sweepOrDeferUnassignedAntigravitySessionFiles,
	trackUnassignedAntigravitySessionNew,
	unregisterActiveAntigravityProcess,
	unregisterActiveAntigravitySessionId,
	type LiveAntigravityProcess,
} from "./live-processes.ts";
import {
	antigravityModelsCachePath,
	buildAntigravityEnvironment,
	ensureAntigravityProfile,
	listAntigravitySessionIds,
	removeAntigravitySessionFiles,
} from "./profile.ts";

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

export interface DiscoveredAntigravityModel {
	id: string;
	name: string;
	reasoning: boolean;
	supportedThinkingLevels: ThinkingLevel[];
	thinkingLevelMap: ThinkingLevelMap;
	input: ("text" | "image")[];
	contextWindow: number | null;
	maxTokens: number | null;
}

export interface AntigravityModelsCacheRuntime {
	source: AntigravityRuntimeSource;
	version: string | null;
	executablePath: string;
}

export interface AntigravityModelsCache {
	version: 2;
	updatedAt: string;
	runtime?: AntigravityModelsCacheRuntime;
	models: DiscoveredAntigravityModel[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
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

export function findModelConfigOption(
	configOptions: readonly AcpConfigOption[],
): { configId: string; choices: AcpConfigOptionChoice[]; currentValue: string | null } | null {
	for (const option of configOptions) {
		const id = configOptionId(option);
		if (option.category === "model" || id === "model") {
			const choices = flattenChoices(option);
			if (choices.length > 0) {
				const rawCurrent =
					typeof option.currentValue === "string" && option.currentValue.trim()
						? option.currentValue.trim()
						: typeof option.value === "string" && option.value.trim()
							? option.value.trim()
							: null;
				return { configId: id || "model", choices, currentValue: rawCurrent };
			}
		}
	}
	return null;
}

export function resolveSessionModelChoices(
	sessionResult: AcpSessionNewResult,
	fallbackConfigOptions: readonly AcpConfigOption[] = [],
): { configId: string; choices: AcpConfigOptionChoice[]; currentValue: string | null } | null {
	const initialConfigOptions = Array.isArray(sessionResult.configOptions)
		? sessionResult.configOptions
		: fallbackConfigOptions;
	const fromConfig = findModelConfigOption(initialConfigOptions);
	if (fromConfig && fromConfig.choices.length > 0) return fromConfig;

	const available = sessionResult.models?.availableModels;
	if (!Array.isArray(available) || available.length === 0) return null;

	const seen = new Set<string>();
	const choices: AcpConfigOptionChoice[] = [];
	for (const item of available) {
		if (!isPlainObject(item) || typeof item.modelId !== "string") continue;
		const modelId = item.modelId.trim();
		if (!modelId || seen.has(modelId)) continue;
		seen.add(modelId);
		choices.push({
			value: modelId,
			name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : modelId,
			...(typeof item.description === "string" ? { description: item.description } : {}),
			...(isPlainObject(item._meta) ? { _meta: item._meta } : {}),
		});
	}
	if (choices.length === 0) return null;
	const currentValue =
		typeof sessionResult.models?.currentModelId === "string" && sessionResult.models.currentModelId.trim()
			? sessionResult.models.currentModelId.trim()
			: null;
	return { configId: "model", choices, currentValue };
}

export function findThoughtLevelConfigOption(
	configOptions: readonly AcpConfigOption[],
): { configId: string; values: string[] } | null {
	for (const option of configOptions) {
		const id = configOptionId(option);
		const choices = flattenChoices(option);
		if (
			option.category === "thought_level" ||
			(option.category === "thinking" && choices.length > 0) ||
			id === "thought_level" ||
			id === "thinking_level" ||
			id === "reasoning_effort"
		) {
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
	displayName: string,
): DiscoveredAntigravityModel {
	const { reasoning, supportedThinkingLevels, thinkingLevelMap } = buildThinkingConfigFromRawValues(thoughtValues);
	return {
		id: choice.value,
		name: displayName,
		reasoning,
		supportedThinkingLevels,
		thinkingLevelMap,
		input: extractInputModalities(choice),
		contextWindow: extractContextWindow(choice),
		maxTokens: extractMaxTokens(choice),
	};
}

const VALID_RUNTIME_SOURCES = new Set<AntigravityRuntimeSource>([
	"env",
	"custom",
	"managed",
	"cli",
	"t3-external",
]);

function sanitizeCachedRuntime(raw: unknown): AntigravityModelsCacheRuntime | undefined {
	if (!isPlainObject(raw)) return undefined;
	const source =
		typeof raw.source === "string" && VALID_RUNTIME_SOURCES.has(raw.source as AntigravityRuntimeSource)
			? (raw.source as AntigravityRuntimeSource)
			: null;
	const executablePath =
		typeof raw.executablePath === "string" && raw.executablePath.trim() ? raw.executablePath : null;
	const version =
		raw.version === null
			? null
			: typeof raw.version === "string" && raw.version.trim()
				? raw.version.trim()
				: undefined;
	if (!source || !executablePath || version === undefined) return undefined;
	return { source, version, executablePath };
}

function sanitizeCachedModel(raw: unknown): DiscoveredAntigravityModel | null {
	if (!isPlainObject(raw)) return null;
	const id = typeof raw.id === "string" ? raw.id.trim() : "";
	if (!id) return null;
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

	return {
		id,
		name,
		reasoning: effectiveReasoning,
		supportedThinkingLevels: effectiveReasoning ? supportedThinkingLevels : ["off"],
		thinkingLevelMap,
		input: [...inputSet],
		contextWindow,
		maxTokens: isPositiveInteger(raw.maxTokens) ? raw.maxTokens : null,
	};
}

export function readAntigravityModelsCache(
	options: { dataDir?: string; env?: Record<string, string | undefined> } = {},
): AntigravityModelsCache | null {
	const cachePath = antigravityModelsCachePath(options);
	try {
		const raw = JSON.parse(fs.readFileSync(cachePath, "utf8")) as unknown;
		if (!isPlainObject(raw) || raw.version !== 2 || !Array.isArray(raw.models)) return null;
		const models = raw.models.map(sanitizeCachedModel).filter((m): m is DiscoveredAntigravityModel => m !== null);
		if (models.length === 0) return null;
		const runtime = sanitizeCachedRuntime(raw.runtime);
		return {
			version: 2,
			updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
			...(runtime ? { runtime } : {}),
			models,
		};
	} catch {
		return null;
	}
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
				version: options.runtime.version,
				executablePath: options.runtime.executablePath,
			}
		: undefined;
	const cache: AntigravityModelsCache = {
		version: 2,
		updatedAt: options.updatedAt ?? new Date().toISOString(),
		...(runtime ? { runtime } : {}),
		models,
	};
	const cachePath = antigravityModelsCachePath(options);
	fs.mkdirSync(path.dirname(cachePath), { recursive: true });
	const tmp = `${cachePath}.tmp.${process.pid}.${randomUUID()}`;
	fs.writeFileSync(tmp, `${JSON.stringify(cache, null, "\t")}\n`, { encoding: "utf8", mode: 0o644 });
	fs.renameSync(tmp, cachePath);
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
	eofGraceMs?: number;
	stdoutDrainMs?: number;
}

export async function discoverAntigravityModels(
	runtime: ResolvedAntigravityRuntime,
	options: DiscoverAntigravityModelsOptions = {},
): Promise<AntigravityModelsCache> {
	const platform = options.platform ?? process.platform;
	const baseEnv = options.env ?? process.env;
	const modelProbeTimeoutMs = options.modelProbeTimeoutMs ?? ANTIGRAVITY_MODEL_PROBE_TIMEOUT_MS;

	const profileDir = ensureAntigravityProfile({
		authFile: options.authFile,
		env: baseEnv,
		homeDir: options.homeDir,
		platform,
	});

	let runDir: string | null = fs.mkdtempSync(path.join(os.tmpdir(), "lh-agy-models-"));
	const cwd = path.join(runDir, "cwd");
	const tempDir = path.join(runDir, "tmp");
	fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
	fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });

	const env = buildAntigravityEnvironment({
		baseEnv,
		geminiHome: profileDir,
		tempDir,
		platform,
	});

	let activeSessionId: string | null = null;
	let registeredActiveSessionId: string | null = null;
	let preSessionNewIds: Set<string> | null = null;
	let sessionNewStarted = false;
	let releaseUnassignedSessionNew: (() => void) | null = null;
	let stopping = false;
	let closingInFlight = false;
	let closed = false;
	const clearUnassignedSessionNew = () => {
		const release = releaseUnassignedSessionNew;
		releaseUnassignedSessionNew = null;
		release?.();
	};
	const clearRegisteredActiveSessionId = () => {
		if (registeredActiveSessionId) {
			const sid = registeredActiveSessionId;
			registeredActiveSessionId = null;
			unregisterActiveAntigravitySessionId(profileDir, sid);
		}
	};
	let latestConfigOptions: AcpConfigOption[] | undefined;
	let configUpdateGeneration = 0;

	const discovered: DiscoveredAntigravityModel[] = [];
	const preSessionConfigOptions = new Map<string, AcpConfigOption[]>();

	const cleanupSessionArtifacts = () => {
		try {
			if (activeSessionId) {
				removeAntigravitySessionFiles(profileDir, activeSessionId, { expectedCwd: cwd });
			} else if (sessionNewStarted) {
				sweepOrDeferUnassignedAntigravitySessionFiles(profileDir, {
					expectedCwd: cwd,
					preExistingSessionIds: preSessionNewIds ?? undefined,
					allowSnapshotDiff: true,
					excludeProcess: discoveryProc,
					excludeUnassignedRelease: releaseUnassignedSessionNew ?? undefined,
				});
			}
		} finally {
			clearUnassignedSessionNew();
			clearRegisteredActiveSessionId();
		}
	};

	const finalizePostExitCleanup = () => {
		if (closed) {
			unregisterActiveAntigravityProcess(discoveryProc);
			return;
		}
		closed = true;
		try {
			cleanupSessionArtifacts();
		} catch {
			// ignore post-exit cleanup errors
		}
		if (runDir) {
			const dir = runDir;
			runDir = null;
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				// ignore temp dir cleanup errors
			}
		}
		unregisterActiveAntigravityProcess(discoveryProc);
	};

	let client: ReturnType<typeof spawnAcpClient>;
	try {
		client = spawnAcpClient({
			cwd,
			env,
			runtime,
			profileDir,
			platform,
			spawnProcess: options.spawnProcess,
			onSessionUpdate: (sessionId, update) => {
				if (activeSessionId !== null) {
					if (sessionId !== undefined && sessionId !== activeSessionId) {
						return;
					}
					if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
						latestConfigOptions = update.configOptions;
						configUpdateGeneration++;
					}
					return;
				}

				// Before session/new returns sessionId, buffer per-session updates so only
				// notifications matching the created sessionId (or sessionless ones) apply.
				const key = sessionId ?? "";
				if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
					preSessionConfigOptions.set(key, update.configOptions);
				}
			},
			onClose: () => {
				if (closed) return;
				if (stopping && !closingInFlight && client.isChildExited()) {
					finalizePostExitCleanup();
				}
			},
		});
	} catch (err) {
		if (runDir) {
			const dir = runDir;
			runDir = null;
			try {
				fs.rmSync(dir, { recursive: true, force: true });
			} catch {
				// ignore
			}
		}
		throw err;
	}

	const discoveryProc: LiveAntigravityProcess = {
		owner: Symbol("antigravity discovery owner"),
		sessionId: undefined,
		toolCallIds: [],
		getCleanupSessionInfo: () => ({
			profileDir,
			acpSessionId: activeSessionId,
			awaitingSessionNew: releaseUnassignedSessionNew !== null && !activeSessionId && !closed,
		}),
		kill: async () => {
			if (closed) {
				unregisterActiveAntigravityProcess(discoveryProc);
				return;
			}
			stopping = true;
			if (!closingInFlight) {
				closingInFlight = true;
				try {
					await client
						.close({ eofGraceMs: options.eofGraceMs, stdoutDrainMs: options.stdoutDrainMs })
						.catch(() => {});
				} finally {
					closingInFlight = false;
					if (client.isChildExited()) {
						finalizePostExitCleanup();
					}
				}
			}
		},
		forceCleanupSync: () => {
			if (closed) {
				unregisterActiveAntigravityProcess(discoveryProc);
				return;
			}
			closed = true;
			stopping = true;
			unregisterActiveAntigravityProcess(discoveryProc);
			try {
				client.child.stdin?.end();
			} catch {
				// ignore
			}
			if (!client.isChildExited()) {
				try {
					client.child.kill("SIGKILL");
				} catch {
					// ignore
				}
			}
			try {
				cleanupSessionArtifacts();
			} catch {
				// ignore
			}
			if (runDir) {
				const dir = runDir;
				runDir = null;
				try {
					fs.rmSync(dir, { recursive: true, force: true });
				} catch {
					// ignore
				}
			}
		},
	};
	registerActiveAntigravityProcess(discoveryProc);

	try {
		let currentMethod: "initialize" | "session/new" = "initialize";
		let sessionResult: AcpSessionNewResult;
		try {
			await client.initialize();
			currentMethod = "session/new";
			preSessionNewIds = listAntigravitySessionIds(profileDir);
			sessionNewStarted = true;
			releaseUnassignedSessionNew = trackUnassignedAntigravitySessionNew(profileDir);
			sessionResult = await client.sessionNew({
				cwd,
				mcpServers: [],
			});
			activeSessionId = sessionResult.sessionId;
			if (closed) {
				removeAntigravitySessionFiles(profileDir, activeSessionId, { expectedCwd: cwd });
				clearUnassignedSessionNew();
				throw new Error("Antigravity model discovery was aborted.");
			}
			registerActiveAntigravitySessionId(profileDir, activeSessionId);
			registeredActiveSessionId = activeSessionId;
			clearUnassignedSessionNew();
		} catch (err) {
			throw new Error(
				classifyAntigravityRpcError(err, {
					method: currentMethod,
					phase: "discovery",
					stderrTail: client.stderrTail(),
					platform,
				}),
			);
		}

		const bufferedConfig = preSessionConfigOptions.get(activeSessionId) ?? preSessionConfigOptions.get("");
		if (bufferedConfig) {
			latestConfigOptions = bufferedConfig;
			configUpdateGeneration++;
		}
		preSessionConfigOptions.clear();

		const initialConfigOptions = Array.isArray(sessionResult.configOptions)
			? sessionResult.configOptions
			: (latestConfigOptions ?? []);

		const modelOption = resolveSessionModelChoices(sessionResult, initialConfigOptions);
		if (!modelOption || modelOption.choices.length === 0) {
			throw new Error("Antigravity ACP did not advertise any available models.");
		}

		const initialThoughtOption = findThoughtLevelConfigOption(initialConfigOptions);
		const fallbackThoughtValues = initialThoughtOption?.values ?? [];

		const usedNames = new Set<string>();
		const nextDisplayName = (choice: AcpConfigOptionChoice): string => {
			const base = typeof choice.name === "string" && choice.name.trim() ? choice.name.trim() : choice.value;
			let candidate = base;
			if (usedNames.has(candidate)) {
				candidate = `${base} (${choice.value})`;
			}
			let suffix = 2;
			while (usedNames.has(candidate)) {
				candidate = `${base} (${choice.value} #${suffix++})`;
			}
			usedNames.add(base);
			usedNames.add(candidate);
			return candidate;
		};

		for (const choice of modelOption.choices) {
			const displayName = nextDisplayName(choice);
			if (client.isClosed()) {
				discovered.push(buildDiscoveredModel(choice, fallbackThoughtValues, displayName));
				continue;
			}

			const genBefore = configUpdateGeneration;
			try {
				const res = await client.setConfigOption(
					sessionResult.sessionId,
					modelOption.configId,
					choice.value,
					modelProbeTimeoutMs,
				);

				let perModelOptions: AcpConfigOption[] | undefined;
				if (Array.isArray(res.configOptions)) {
					perModelOptions = res.configOptions;
				} else if (configUpdateGeneration > genBefore && latestConfigOptions) {
					perModelOptions = latestConfigOptions;
				}

				const thoughtValues = perModelOptions
					? (findThoughtLevelConfigOption(perModelOptions)?.values ?? [])
					: fallbackThoughtValues;
				discovered.push(buildDiscoveredModel(choice, thoughtValues, displayName));
			} catch {
				// Graceful fallback per model on bounded timeout or per-model error.
				discovered.push(buildDiscoveredModel(choice, fallbackThoughtValues, displayName));
			}
		}

		return writeAntigravityModelsCache(discovered, {
			dataDir: options.dataDir,
			env: baseEnv,
			runtime: {
				source: runtime.source,
				version: runtime.version,
				executablePath: runtime.executablePath,
			},
		});
	} finally {
		stopping = true;
		closingInFlight = true;
		try {
			if (activeSessionId && !client.isClosed()) {
				await client.sessionClose(activeSessionId).catch(() => {});
			}
			await client
				.close({ eofGraceMs: options.eofGraceMs, stdoutDrainMs: options.stdoutDrainMs })
				.catch(() => {});
		} finally {
			closingInFlight = false;
			if (client.isChildExited()) {
				finalizePostExitCleanup();
			} else if (!closed) {
				// Child survived past SIGKILL/close timeout: retain active process registration,
				// session ownership markers, session files, and runDir until exit or sync shutdown.
				client.child.once("exit", () => {
					if (!closed && stopping && !closingInFlight && client.isChildExited()) {
						finalizePostExitCleanup();
					}
				});
			}
		}
	}
}
