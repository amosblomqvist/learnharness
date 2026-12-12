import { execFile } from "node:child_process";
import * as os from "node:os";
import {
	createProvider,
	type Api,
	type Model,
	type ModelThinkingLevel,
	type Provider,
	type SimpleStreamOptions,
	type StreamFunction,
} from "@earendil-works/pi-ai";
import { antigravityCliEnv } from "./auth.ts";
import { getAntigravityLaunch, type AntigravityLaunchSpec } from "./binary.ts";
import { ANTIGRAVITY_CLI_API, ANTIGRAVITY_CLI_PROVIDER } from "./constants.ts";

const MODELS_STORE_KEY = Symbol.for("lh.antigravity-cli.models");
const CACHE_TTL_MS = 60_000;

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
type EffortLevel = (typeof EFFORT_LEVELS)[number];

const SHARED_MODEL_FIELDS = {
	api: ANTIGRAVITY_CLI_API,
	provider: ANTIGRAVITY_CLI_PROVIDER,
	baseUrl: "",
	input: ["text", "image"] as ("text" | "image")[],
	// CLI controls billing; zeroed placeholder matches Claude Code CLI so pricing reports unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: true,
	contextWindow: 1_048_576,
	maxTokens: 65_536,
};

function buildThinkingMap(levels: Iterable<EffortLevel>): Record<ModelThinkingLevel, string | null> {
	const allowed = new Set(levels);
	return {
		off: null,
		minimal: null,
		low: allowed.has("low") ? "low" : null,
		medium: allowed.has("medium") ? "medium" : null,
		high: allowed.has("high") ? "high" : null,
		xhigh: allowed.has("xhigh") ? "xhigh" : null,
		max: allowed.has("max") ? "max" : null,
	};
}

const DEFAULT_EFFORTS: readonly EffortLevel[] = ["low", "medium", "high", "xhigh"];
const CLAUDE_EFFORTS: readonly EffortLevel[] = ["low", "medium", "high"];

export const DEFAULT_ANTIGRAVITY_MODELS: readonly Model<Api>[] = [
	{ ...SHARED_MODEL_FIELDS, id: "gemini-4-neon", name: "Gemini 4 Neon", thinkingLevelMap: buildThinkingMap(DEFAULT_EFFORTS) },
	{ ...SHARED_MODEL_FIELDS, id: "gemini-4-carbon", name: "Gemini 4 Carbon", thinkingLevelMap: buildThinkingMap(CLAUDE_EFFORTS) },
	{ ...SHARED_MODEL_FIELDS, id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", thinkingLevelMap: buildThinkingMap(DEFAULT_EFFORTS) },
	{ ...SHARED_MODEL_FIELDS, id: "claude-opus-5-5", name: "Claude Opus 5.5", thinkingLevelMap: buildThinkingMap(CLAUDE_EFFORTS) },
	{ ...SHARED_MODEL_FIELDS, id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", thinkingLevelMap: buildThinkingMap(CLAUDE_EFFORTS) },
];

type ModelsStore = {
	models: Model<Api>[];
	fetchedAt: number;
	inflight?: Promise<readonly Model<Api>[]>;
};

function store(): ModelsStore {
	const globalObj = globalThis as typeof globalThis & { [MODELS_STORE_KEY]?: ModelsStore };
	if (!globalObj[MODELS_STORE_KEY]) {
		globalObj[MODELS_STORE_KEY] = { models: [...DEFAULT_ANTIGRAVITY_MODELS], fetchedAt: 0 };
	}
	return globalObj[MODELS_STORE_KEY];
}

function stripEffortDisplaySuffix(displayName: string): string {
	return displayName.replace(/\s*\((?:low|medium|high|xhigh|max)\)\s*$/i, "").trim();
}

/**
 * Parse `agy models` stdout (`<slug>\t<displayName>`), grouping trailing effort variants
 * (`-(low|medium|high|xhigh|max)`) into a single base model entry with exact supported levels.
 */
export function parseAgyModelsOutput(output: string): Model<Api>[] {
	const grouped = new Map<string, { name: string; levels: Set<EffortLevel>; hasBare: boolean }>();

	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || /^fetching\b/i.test(line)) continue;
		const tabIdx = line.indexOf("\t");
		const slug = (tabIdx >= 0 ? line.slice(0, tabIdx) : line.split(/\s{2,}/)[0] ?? "").trim();
		const displayName = (tabIdx >= 0 ? line.slice(tabIdx + 1) : line.slice(slug.length)).trim();
		if (!slug || !/^[a-z0-9._-]+$/i.test(slug)) continue;

		const suffixMatch = /^(.*)-(low|medium|high|xhigh|max)$/i.exec(slug);
		if (suffixMatch) {
			const baseId = suffixMatch[1]!;
			const level = suffixMatch[2]!.toLowerCase() as EffortLevel;
			const cleanName = stripEffortDisplaySuffix(displayName) || baseId;
			const existing = grouped.get(baseId);
			if (existing) {
				existing.levels.add(level);
			} else {
				grouped.set(baseId, { name: cleanName, levels: new Set([level]), hasBare: false });
			}
		} else {
			const existing = grouped.get(slug);
			const cleanName = displayName || slug;
			if (existing) {
				existing.hasBare = true;
			} else {
				grouped.set(slug, { name: cleanName, levels: new Set(), hasBare: true });
			}
		}
	}

	const models: Model<Api>[] = [];
	for (const [id, entry] of grouped) {
		models.push({
			...SHARED_MODEL_FIELDS,
			id,
			name: entry.name,
			thinkingLevelMap: buildThinkingMap(entry.levels),
		});
	}
	return models;
}

export type RunAgyModels = (launch: AntigravityLaunchSpec) => Promise<string>;

const defaultRunModels: RunAgyModels = (launch) =>
	new Promise((resolve, reject) => {
		execFile(
			launch.command,
			[...launch.prefixArgs, "models"],
			{
				cwd: os.tmpdir(),
				env: antigravityCliEnv(),
				windowsHide: true,
				timeout: 20_000,
				killSignal: "SIGKILL",
				maxBuffer: 64 * 1024,
			},
			(error, stdout, stderr) => {
				if (error) reject(error);
				else resolve(`${stdout}\n${stderr}`);
			},
		);
	});

export function getAntigravityModels(): readonly Model<Api>[] {
	return store().models;
}

export function resetAntigravityModelsCache(): void {
	const current = store();
	current.models = [...DEFAULT_ANTIGRAVITY_MODELS];
	current.fetchedAt = 0;
	current.inflight = undefined;
}

export async function refreshAntigravityModels(deps: {
	force?: boolean;
	findLaunch?: () => AntigravityLaunchSpec | null;
	runModels?: RunAgyModels;
} = {}): Promise<readonly Model<Api>[]> {
	const current = store();
	const customDeps = Boolean(deps.findLaunch || deps.runModels);
	if (!deps.force && current.fetchedAt > 0 && Date.now() - current.fetchedAt < CACHE_TTL_MS) {
		return current.models;
	}
	if (!customDeps && !deps.force && current.inflight) {
		return current.inflight;
	}
	const launch = (deps.findLaunch ?? getAntigravityLaunch)();
	if (!launch) return current.models;

	const run = (async (): Promise<readonly Model<Api>[]> => {
		try {
			const output = await (deps.runModels ?? defaultRunModels)(launch);
			const parsed = parseAgyModelsOutput(output);
			if (parsed.length > 0) {
				current.models = parsed;
				current.fetchedAt = Date.now();
			}
		} catch {
			// Retain last known or fallback catalog on transient discovery failures.
		}
		return current.models;
	})();

	if (!customDeps) {
		current.inflight = run;
		void run.finally(() => {
			if (current.inflight === run) current.inflight = undefined;
		});
	}
	return run;
}

export function createAntigravityCliProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	const base = createProvider({
		id: ANTIGRAVITY_CLI_PROVIDER,
		name: "Antigravity CLI",
		auth: { apiKey: { name: "Antigravity CLI", resolve: async () => ({ auth: {}, source: "agy CLI" }) } },
		models: [...DEFAULT_ANTIGRAVITY_MODELS],
		api: { stream: streamSimple, streamSimple },
	});
	return {
		...base,
		getModels: () => [...getAntigravityModels()],
		getAllModels: () => [...getAntigravityModels()],
	};
}
