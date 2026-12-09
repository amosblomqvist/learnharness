import { getAntigravityBinary } from "../agent/antigravity/binary.ts";
import { antigravityModels, probeAntigravityModels, setAntigravityModels } from "../agent/antigravity/catalog.ts";
import { inspectAntigravityInstallation } from "../agent/antigravity/installation.ts";
import { ANTIGRAVITY_MINIMUM_VERSION, type AntigravityStatus } from "../core/contracts/antigravity.ts";
import { settingsStore } from "../store/settings.ts";
import { initAuthEnv } from "./keys.ts";

/** Fresh admission state, not a process-wide cache. */
export function antigravityEnabled(): boolean {
	return settingsStore.readSettings()?.antigravity?.enabled === true;
}

interface CatalogCache {
	binary: string | null;
	status?: AntigravityStatus;
	checkedAt: number;
	inflight?: Promise<AntigravityStatus>;
	controller?: AbortController;
}
const STATE_KEY = Symbol.for("lh.antigravity.catalog-state");
const stateGlobal = globalThis as typeof globalThis & { [STATE_KEY]?: CatalogCache };
function clearCache(): void {
	stateGlobal[STATE_KEY]?.controller?.abort();
	delete stateGlobal[STATE_KEY];
	setAntigravityModels([]);
}

/** Installation, opt-in and discovered models only, never quota readiness. */
export function antigravityAvailable(): boolean {
	const cache = stateGlobal[STATE_KEY];
	return antigravityEnabled() && !!cache?.binary && cache.binary === getAntigravityBinary()
		&& cache.status?.state === "meets-minimum" && antigravityModels().length > 0;
}

export function antigravityCatalogError(): string | undefined {
	const status = stateGlobal[STATE_KEY]?.status;
	return antigravityEnabled() ? status?.catalogError : undefined;
}

const SUCCESS_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 15_000;
const DISCOVERY_ERROR = "Could not discover Antigravity models. Check that the installed CLI is signed in, then try again.";

/** Only an enabled provider can initiate discovery. Keep credentials and
 * metadata in their owning CLI; this process caches only the advertised
 * model list and a sanitized installation/discovery status. */
export async function refreshAntigravityCatalog({ force = false }: { force?: boolean } = {}): Promise<AntigravityStatus> {
	const base = { minimumVersion: ANTIGRAVITY_MINIMUM_VERSION, version: null };
	if (!antigravityEnabled()) {
		clearCache();
		return { ...base, state: "version-unchecked" };
	}
	const binary = getAntigravityBinary();
	if (!binary) {
		clearCache();
		return { ...base, state: "not-found" };
	}
	let cache = stateGlobal[STATE_KEY];
	if (!cache || cache.binary !== binary) {
		clearCache();
		cache = { binary, checkedAt: 0 };
		stateGlobal[STATE_KEY] = cache;
	}
	if (cache.inflight) return cache.inflight;
	if (!force && cache.status && Date.now() - cache.checkedAt < (cache.status.modelCount ? SUCCESS_TTL_MS : FAILURE_TTL_MS)) return cache.status;
	const target = cache;
	const controller = new AbortController();
	target.controller = controller;
	target.inflight = (async (): Promise<AntigravityStatus> => {
		initAuthEnv();
		let status = await inspectAntigravityInstallation(() => binary);
		let models: Awaited<ReturnType<typeof probeAntigravityModels>> = [];
		if (status.state === "meets-minimum" && !controller.signal.aborted) {
			try {
				models = await probeAntigravityModels(binary, undefined, controller.signal);
				if (!models.length) throw new Error("No models");
				status = { ...status, modelCount: models.length };
			} catch {
				status = { ...status, catalogError: DISCOVERY_ERROR };
			}
		}
		// A disabled or changed installation must not publish a late result.
		if (stateGlobal[STATE_KEY] === target) {
			if (!antigravityEnabled() || binary !== getAntigravityBinary()) clearCache();
			else {
				setAntigravityModels(models);
				target.status = status;
				target.checkedAt = Date.now();
			}
		}
		return status;
	})().finally(() => {
		delete target.inflight;
		delete target.controller;
	});
	return target.inflight;
}
