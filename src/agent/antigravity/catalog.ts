import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import packageMetadata from "../../../package.json" with { type: "json" };
import { externalCliEnv } from "../../core/auth-env.ts";
import { AcpClient } from "./acp-client.ts";
import { ANTIGRAVITY_API, ANTIGRAVITY_PROVIDER } from "./constants.ts";
import { assertAntigravityRuntime } from "./installation.ts";
import { acpEffortOption, acpModelOption, acpSessionId, effortLevelMap, setAdvertisedModel, type AcpOffer, type AcpSelect, type AcpSelectionClient } from "./model-selection.ts";

const CATALOG_KEY = Symbol.for("lh.antigravity.models");
const ADMISSION_KEY = Symbol.for("lh.antigravity.runtime-admission");
const INVALIDATE_KEY = Symbol.for("lh.antigravity.catalog-invalidate");
const catalogGlobal = globalThis as typeof globalThis & {
	[CATALOG_KEY]?: readonly Model<Api>[];
	[ADMISSION_KEY]?: () => boolean;
	[INVALIDATE_KEY]?: () => void;
};

/** Server-composed fresh opt-in and installation check. Unconfigured agent
 * contexts cannot launch the native CLI, even given catalog metadata. */
export function setAntigravityRuntimeAdmission(provider: () => boolean): void {
	catalogGlobal[ADMISSION_KEY] = provider;
}
export function antigravityRuntimeAllowed(): boolean {
	return catalogGlobal[ADMISSION_KEY]?.() === true;
}

/** Server-composed catalog cache invalidator invoked when a fresh runtime
 * session reports that a selected model is no longer advertised. */
export function setAntigravityCatalogInvalidator(invalidator: (() => void) | undefined): void {
	if (invalidator) catalogGlobal[INVALIDATE_KEY] = invalidator;
	else delete catalogGlobal[INVALIDATE_KEY];
}
export function notifyAntigravityModelNotAdvertised(): void {
	catalogGlobal[INVALIDATE_KEY]?.();
}

/** One in-memory catalog shared by picker and engine across Next route modules. */
export function antigravityModels(): readonly Model<Api>[] {
	return catalogGlobal[CATALOG_KEY] ?? [];
}
export function antigravityModel(id: string): Model<Api> | undefined {
	return antigravityModels().find((model) => model.id === id);
}
export function setAntigravityModels(models: readonly Model<Api>[]): void {
	catalogGlobal[CATALOG_KEY] = models;
}

export function modelFromAntigravityOffer(offer: AcpOffer, effort?: AcpSelect, imageInput = true): Model<Api> {
	const thinkingLevelMap = effortLevelMap(effort);
	return {
		id: offer.id,
		name: offer.name,
		api: ANTIGRAVITY_API,
		provider: ANTIGRAVITY_PROVIDER,
		baseUrl: "",
		input: imageInput ? ["text", "image"] : ["text"],
		reasoning: Object.entries(thinkingLevelMap).some(([level, value]) => level !== "off" && value !== null),
		thinkingLevelMap,
		// Pi requires these placeholders. Client/catalog accounting reports
		// unknown pricing and context limits; the CLI owns actual routing.
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_536,
	};
}

/** Ask for per-model effort choices only. These RPCs never request inference.
 * The initial model's choices must not leak onto the rest of the catalog. */
export async function surveyAntigravityModels(client: AcpSelectionClient, session: unknown, imageInput: boolean, budgetMs = 15_000, signal?: AbortSignal): Promise<Model<Api>[]> {
	acpSessionId(session);
	const modelOption = acpModelOption(session);
	if (!modelOption?.values.length) throw new Error("Antigravity did not advertise any models.");
	const efforts = new Map<string, AcpSelect | undefined>();
	if (modelOption.currentValue) efforts.set(modelOption.currentValue, acpEffortOption(session));
	const deadline = Date.now() + budgetMs;
	let selected = session;
	if (modelOption.configId) {
		for (const model of modelOption.values) {
			if (efforts.has(model.id)) continue;
			const remaining = deadline - Date.now();
			if (remaining <= 0 || signal?.aborted) break;
			try {
				selected = await setAdvertisedModel(client, selected, model.id, { timeoutMs: remaining, signal });
				efforts.set(model.id, acpEffortOption(selected));
			} catch {
				// A failed switch may have changed the session already. Stop rather
				// than infer the next model's currently active effort selector.
				break;
			}
		}
	}
	return modelOption.values.map((model) => modelFromAntigravityOffer(model, efforts.get(model.id), imageInput));
}

export type RunCatalogCli = (binary: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams;
const runCatalogCli: RunCatalogCli = (binary, args, options) => spawn(binary, args, {
	...options, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
});

export class AntigravityCatalogRetirementError extends Error {
	constructor() { super("Could not confirm that the Antigravity metadata process stopped."); }
}

/** Use the user's installed, unmodified CLI and its native sign-in. No
 * authenticate, session/prompt, MCP tools, or credential-file inspection. */
export async function probeAntigravityModels(binary: string, run: RunCatalogCli = runCatalogCli, signal?: AbortSignal): Promise<Model<Api>[]> {
	const cwd = await mkdtemp(join(tmpdir(), "lh-agy-catalog-"));
	let client: AcpClient | undefined;
	try {
		signal?.throwIfAborted();
		const child = run(binary, ["acp", "--stdio", "--include-default-customizations=false", "--sandbox", "--process-per-session"], { cwd, env: { ...externalCliEnv(), AGY_CLI_DISABLE_AUTO_UPDATE: "true" } });
		// Group ownership follows only our own detached spawn, not an injected
		// runner. Retire its worker(s), not just the ACP supervisor.
		client = new AcpClient(child, () => false, run === runCatalogCli);
		const initialized = await client.request<{ agentCapabilities?: { promptCapabilities?: { image?: boolean }; sessionCapabilities?: { close?: unknown } } }>("initialize", {
			protocolVersion: 1,
			clientCapabilities: {},
			clientInfo: { name: packageMetadata.name, version: packageMetadata.version },
		}, { timeoutMs: 90_000, signal });
		assertAntigravityRuntime(initialized);
		const session = await client.request("session/new", { cwd, mcpServers: [] }, { timeoutMs: 90_000, signal });
		const models = await surveyAntigravityModels(client, session, initialized.agentCapabilities?.promptCapabilities?.image === true, 15_000, signal);
		signal?.throwIfAborted();
		const close = initialized.agentCapabilities?.sessionCapabilities?.close;
		if (close && typeof close === "object" && !Array.isArray(close)) await client.closeSession(acpSessionId(session));
		signal?.throwIfAborted();
		return models;
	} finally {
		// Failure to establish retirement invalidates the discovered offers.
		// Do not remove the scratch cwd while an owned writer may remain.
		if (client && !await client.closeAndWait()) throw new AntigravityCatalogRetirementError();
		await rm(cwd, { recursive: true, force: true }).catch(() => {});
	}
}
