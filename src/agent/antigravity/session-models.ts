/**
 * The models agy offers this account, and the turn-time choice of model and
 * thinking level, read from the ACP session the way T3 Code does: agy 1.4+
 * reports a "model" select option, and a "thought_level" option for the model
 * currently selected. The list is cached on the LearnHarness profile, so it is
 * per account and goes away on sign-out. Until agy has reported a list, the
 * built-in one in provider.ts is offered.
 *
 * Adapted from T3 Code's Antigravity provider
 * (apps/server/src/provider/acp/AntigravityAcpSupport.ts and
 * AntigravityProvider.ts, MIT License, Copyright (c) 2026 T3 Tools Inc.;
 * https://github.com/pingdotgg/t3code).
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

import type { Api, Model, ThinkingLevel } from "@earendil-works/pi-ai";

import packageMetadata from "../../../package.json" with { type: "json" };
import { AcpClient } from "./acp-client.ts";
import { ACP_SETUP_TIMEOUT_MS, AntigravityError } from "./constants.ts";
import { antigravityLaunch, antigravityProfileDirectory, spawnSignedInAgy } from "./profile.ts";
import { ANTIGRAVITY_MODELS, ANTIGRAVITY_MODEL_FIELDS, toAcpModelId } from "./provider.ts";

export type AcpSelectValue = { value: string; name?: string };

/** An ACP session config option, as agy reports it on session/new and session/set_config_option. */
export type AcpConfigOption = {
	id: string;
	name?: string;
	category?: string;
	type?: string;
	currentValue?: string;
	options?: Array<AcpSelectValue | { options?: AcpSelectValue[] }>;
};

export type AcpSessionSetup = {
	sessionId: string;
	configOptions?: AcpConfigOption[] | null;
	models?: { currentModelId?: string; availableModels?: Array<{ modelId?: string; name?: string }> } | null;
};

/** One model on the account. `thinking` is null until agy has reported it (it does so only for the selected model). */
export interface DiscoveredModel {
	id: string;
	name: string;
	thinking: AcpSelectValue[] | null;
}

const CACHE_FILE = "learnharness-models.json";

function selectValues(option: AcpConfigOption | undefined): AcpSelectValue[] {
	if (option?.type !== "select" || !Array.isArray(option.options)) return [];
	return option.options
		.flatMap((entry) => entry && typeof entry === "object" && "value" in entry ? [entry] : (entry as { options?: AcpSelectValue[] })?.options ?? [])
		.filter((value): value is AcpSelectValue => typeof value?.value === "string" && value.value.trim() !== "");
}

function modelOption(options: AcpConfigOption[] | null | undefined): AcpConfigOption | undefined {
	const option = options?.find((candidate) => candidate?.id === "model" || candidate?.category === "model");
	return option?.type === "select" ? option : undefined;
}

function thoughtOption(options: AcpConfigOption[] | null | undefined): AcpConfigOption | undefined {
	const option = options?.find((candidate) => candidate?.category === "thought_level");
	return option?.type === "select" ? option : undefined;
}

/** The account's models from one report; the selected model's thinking is fresh, the others' kept. */
function modelsFromConfig(options: AcpConfigOption[] | null | undefined, previous: DiscoveredModel[] | null): DiscoveredModel[] | undefined {
	const option = modelOption(options);
	const values = selectValues(option);
	if (values.length === 0) return undefined;
	const known = new Map((previous ?? []).map((model) => [model.id, model]));
	const thinking = selectValues(thoughtOption(options));
	const seen = new Set<string>();
	return values.flatMap((value) => {
		if (seen.has(value.value)) return [];
		seen.add(value.value);
		return [{
			id: value.value,
			name: value.name?.trim() || value.value,
			thinking: value.value === option?.currentValue ? thinking : known.get(value.value)?.thinking ?? null,
		}];
	});
}

// ---- The cache on the profile ------------------------------------------------

type Cached = { models: DiscoveredModel[]; pi: readonly Model<Api>[] } | null;
const CACHE_KEY = Symbol.for("lh.antigravity.discovered-models");

function memo(): Map<string, Cached> {
	const holder = globalThis as typeof globalThis & { [CACHE_KEY]?: Map<string, Cached> };
	return holder[CACHE_KEY] ??= new Map();
}

function parseCache(text: string): DiscoveredModel[] | null {
	const value = JSON.parse(text) as { version?: unknown; models?: unknown };
	if (value?.version !== 1 || !Array.isArray(value.models)) return null;
	const models = value.models.filter((model): model is DiscoveredModel =>
		typeof model?.id === "string" && model.id !== "" && typeof model.name === "string"
		&& (model.thinking === null || (Array.isArray(model.thinking) && model.thinking.every((t: AcpSelectValue) => typeof t?.value === "string"))));
	return models.length > 0 ? models : null;
}

function load(directory: string): Cached {
	const cache = memo();
	if (cache.has(directory)) return cache.get(directory)!;
	let models: DiscoveredModel[] | null = null;
	try { models = parseCache(fs.readFileSync(path.join(directory, CACHE_FILE), "utf8")); } catch { /* none yet, or unreadable */ }
	const entry = models ? { models, pi: models.map(toPiModel) } : null;
	cache.set(directory, entry);
	return entry;
}

function save(directory: string, models: DiscoveredModel[]): void {
	const file = path.join(directory, CACHE_FILE);
	const temporary = `${file}.${process.pid}.tmp`;
	fs.mkdirSync(directory, { recursive: true });
	fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, models }, null, 1)}\n`);
	fs.renameSync(temporary, file);
	memo().set(directory, { models, pi: models.map(toPiModel) });
}

/** The models to offer: this account's, once agy has reported them, else the built-in list. Hot path: no I/O after the first read. */
export function antigravityModels(directory: string = antigravityProfileDirectory()): readonly Model<Api>[] {
	return load(directory)?.pi ?? ANTIGRAVITY_MODELS;
}

/** How many of this account's models are known; 0 means the built-in list is in use. */
export function discoveredModelCount(directory: string = antigravityProfileDirectory()): number {
	return load(directory)?.models.length ?? 0;
}

/** After sign-out: the profile, and the list on it, are gone. */
export function forgetDiscoveredModels(directory: string = antigravityProfileDirectory()): void {
	memo().delete(directory);
}

/** Keep the cached list in step with what a live session reports. Never fails the turn. */
export function recordSessionModels(options: AcpConfigOption[] | null | undefined, directory: string = antigravityProfileDirectory()): void {
	try {
		const previous = load(directory)?.models ?? null;
		const next = modelsFromConfig(options, previous);
		if (next && JSON.stringify(next) !== JSON.stringify(previous)) save(directory, next);
	} catch { /* the next session tries again */ }
}

// ---- pi models -----------------------------------------------------------------

type Level = ThinkingLevel | "off";
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly Level[];
const LEVEL_NAMES: Record<Level, readonly string[]> = {
	off: ["off", "none"], minimal: ["minimal"], low: ["low"], medium: ["medium"], high: ["high"], xhigh: ["xhigh", "extrahigh"], max: ["max", "maximum"],
};
const normalized = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Map pi's thinking levels onto the values agy offers; an unmatched value stays agy's own default. */
function thinkingLevelMap(values: AcpSelectValue[] | null): Model<Api>["thinkingLevelMap"] | undefined {
	if (!values?.length) return undefined;
	const matches = (level: Level, value: AcpSelectValue) =>
		LEVEL_NAMES[level].includes(normalized(value.value)) || (value.name !== undefined && LEVEL_NAMES[level].includes(normalized(value.name)));
	const map = Object.fromEntries(LEVELS.map((level) => [level, values.find((value) => matches(level, value))?.value ?? null])) as NonNullable<Model<Api>["thinkingLevelMap"]>;
	return LEVELS.some((level) => map[level] !== null) ? map : undefined;
}

function toPiModel(model: DiscoveredModel): Model<Api> {
	const map = thinkingLevelMap(model.thinking);
	return { ...ANTIGRAVITY_MODEL_FIELDS, id: model.id, name: model.name, reasoning: map !== undefined, ...(map ? { thinkingLevelMap: map } : {}) };
}

// ---- Choosing the model on a session -------------------------------------------

/** What a session is set to: agy's own options (1.4+), or an older agy's model id. */
export interface AcpModelState {
	configOptions?: AcpConfigOption[];
	legacyModelId?: string;
}

export function sessionModelState(setup: AcpSessionSetup): AcpModelState {
	return modelOption(setup.configOptions) ? { configOptions: setup.configOptions! } : { legacyModelId: setup.models?.currentModelId };
}

async function setOption(client: AcpClient, sessionId: string, options: AcpConfigOption[], configId: string, value: string): Promise<AcpConfigOption[]> {
	const result = await client.request<{ configOptions?: AcpConfigOption[] | null } | null>(
		"session/set_config_option", { sessionId, configId, value }, { timeoutMs: ACP_SETUP_TIMEOUT_MS });
	if (Array.isArray(result?.configOptions)) return result.configOptions;
	return options.map((option) => option.id === configId ? { ...option, currentValue: value } : option);
}

/** Put the session on this model and thinking level (`level` undefined = off). Returns what is now in force. */
export async function applyAcpModel(client: AcpClient, sessionId: string, state: AcpModelState, model: Model<Api>, level: ThinkingLevel | undefined): Promise<AcpModelState> {
	let options = state.configOptions;
	const choice = modelOption(options);
	if (!options || !choice) {
		const modelId = toAcpModelId(model.id, level);
		if (state.legacyModelId !== modelId) {
			await client.request("session/set_model", { sessionId, modelId }, { timeoutMs: ACP_SETUP_TIMEOUT_MS });
		}
		return { legacyModelId: modelId };
	}
	if (choice.currentValue !== model.id) options = await setOption(client, sessionId, options, choice.id, model.id);
	const thought = thoughtOption(options);
	const wanted = model.thinkingLevelMap?.[level ?? "off"];
	if (thought && typeof wanted === "string" && thought.currentValue !== wanted && selectValues(thought).some((value) => value.value === wanted)) {
		options = await setOption(client, sessionId, options, thought.id, wanted);
	}
	recordSessionModels(options);
	return { configOptions: options };
}

// ---- Reading the whole list after sign-in ---------------------------------------

export type RunAgy = (args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams | null;

/** One throwaway session, no prompt: list the models, select each once to read its
 *  thinking levels, then leave agy on the model it started with. */
export async function discoverAntigravityModels(input: {
	baseEnv: Record<string, string | undefined>;
	profileDirectory?: string;
	run?: RunAgy;
}): Promise<DiscoveredModel[]> {
	const directory = input.profileDirectory ?? antigravityProfileDirectory();
	const cwd = await mkdtemp(path.join(tmpdir(), "lh-agy-models-"));
	let client: AcpClient | undefined;
	try {
		const launch = antigravityLaunch({ profileDirectory: directory, baseEnv: input.baseEnv });
		const child = (input.run ?? spawnSignedInAgy)(launch.args, { cwd, env: launch.env });
		if (!child) throw new Error(AntigravityError.NotInstalled);
		client = new AcpClient(child, () => false);
		await client.request("initialize", {
			protocolVersion: 1,
			clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
			clientInfo: { name: packageMetadata.name, version: packageMetadata.version },
		}, { timeoutMs: ACP_SETUP_TIMEOUT_MS });
		const setup = await client.request<AcpSessionSetup>("session/new", { cwd, mcpServers: [] }, { timeoutMs: ACP_SETUP_TIMEOUT_MS });
		const choice = modelOption(setup.configOptions);
		let models = modelsFromConfig(setup.configOptions, null);
		if (models && choice) {
			const original = choice.currentValue;
			for (const model of models) {
				if (model.id === original) continue;
				const result = await client.request<{ configOptions?: AcpConfigOption[] | null } | null>(
					"session/set_config_option", { sessionId: setup.sessionId, configId: choice.id, value: model.id }, { timeoutMs: ACP_SETUP_TIMEOUT_MS });
				// Without a fresh report the levels stay unknown rather than borrowed from another model.
				if (Array.isArray(result?.configOptions)) model.thinking = selectValues(thoughtOption(result.configOptions));
			}
			if (original && models.length > 1) await setOption(client, setup.sessionId, setup.configOptions!, choice.id, original).catch(() => undefined);
		} else {
			models = (setup.models?.availableModels ?? [])
				.filter((model) => typeof model?.modelId === "string" && model.modelId !== "")
				.map((model) => ({ id: model.modelId!, name: model.name?.trim() || model.modelId!, thinking: null }));
		}
		if (models.length === 0) throw new Error("Antigravity reported no models.");
		save(directory, models);
		return models;
	} finally {
		client?.close();
		await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
	}
}
