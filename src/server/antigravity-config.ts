import { statSync } from "node:fs";
import { getAntigravityBinary } from "../agent/antigravity/binary.ts";
import { awaitAntigravityUsage, beginAntigravityOperation } from "../agent/antigravity/activity.ts";
import { AntigravityCatalogRetirementError, antigravityModels, probeAntigravityModels, setAntigravityModels, setAntigravityRuntimeAdmission } from "../agent/antigravity/catalog.ts";
import { inspectAntigravityInstallation } from "../agent/antigravity/installation.ts";
import { ANTIGRAVITY_MINIMUM_VERSION, type AntigravityStatus } from "../core/contracts/antigravity.ts";
import { settingsStore } from "../store/settings.ts";
import { initAuthEnv } from "./keys.ts";

/** Fresh admission state, not a process-wide cache. */
export function antigravityEnabled(): boolean {
	return settingsStore.readSettings()?.antigravity?.enabled === true;
}

interface Installation { binary: string; revision: string }

/** An updater can replace agy without changing its PATH. Tie version evidence
 * to that installed file, without reading its contents or starting a probe. */
function currentInstallation(): Installation | null {
	const binary = getAntigravityBinary();
	if (!binary) return null;
	try {
		const file = statSync(binary, { bigint: true });
		return file.isFile() ? { binary, revision: `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}` } : null;
	} catch { return null; }
}
function sameInstallation(a: Installation | null | undefined, b: Installation | null): boolean {
	return !!a && !!b && a.binary === b.binary && a.revision === b.revision;
}

interface CatalogCache {
	installation: Installation;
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

/** Explicit opt-in, supported installation and discovered metadata, not
 * proof of quota, inference success or native tool confinement. */
export function antigravityAvailable(): boolean {
	return verifiedAntigravityInstallation() !== null && antigravityModels().length > 0;
}
setAntigravityRuntimeAdmission(antigravityAvailable);

/** Read the verified installation without launching a probe or requiring a model list. */
export function verifiedAntigravityInstallation(): Readonly<Installation> | null {
	const cache = stateGlobal[STATE_KEY];
	return antigravityEnabled() && !!cache && sameInstallation(cache.installation, currentInstallation())
		&& cache.status?.state === "meets-minimum" && cache.status.minimumVersion === ANTIGRAVITY_MINIMUM_VERSION ? cache.installation : null;
}

/** Cold start only. Clients may request the dedicated status route without
 * delaying or repeatedly probing through the shared catalog GET. */
export function antigravityDiscoveryNeeded(): boolean {
	if (!antigravityEnabled()) return false;
	const installed = currentInstallation();
	const cache = stateGlobal[STATE_KEY];
	return !!installed && (!sameInstallation(cache?.installation, installed) || !cache?.status || cache.status.minimumVersion !== ANTIGRAVITY_MINIMUM_VERSION);
}

export function antigravityCatalogError(): string | undefined {
	if (!antigravityEnabled()) return undefined;
	const status = stateGlobal[STATE_KEY]?.status;
	return status?.catalogError;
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
	const installed = currentInstallation();
	if (!installed) {
		clearCache();
		return { ...base, state: "not-found" };
	}
	const { binary } = installed;
	let cache = stateGlobal[STATE_KEY];
	if (!cache || !sameInstallation(cache.installation, installed)) {
		clearCache();
		cache = { installation: installed, checkedAt: 0 };
		stateGlobal[STATE_KEY] = cache;
	}
	if (cache.inflight) return cache.inflight;
	if (!force && cache.status?.minimumVersion === ANTIGRAVITY_MINIMUM_VERSION && Date.now() - cache.checkedAt < (cache.status.modelCount ? SUCCESS_TTL_MS : FAILURE_TTL_MS)) return cache.status;
	const target = cache;
	const controller = new AbortController();
	const operation = beginAntigravityOperation();
	const stillCurrent = () => !controller.signal.aborted && antigravityEnabled() && sameInstallation(target.installation, currentInstallation());
	target.controller = controller;
	target.inflight = (async (): Promise<AntigravityStatus> => {
		if (operation.wait) {
			const idle = await awaitAntigravityUsage(operation.wait, controller.signal).then(() => true, () => false);
			if (!stillCurrent()) {
				if (stateGlobal[STATE_KEY] === target) clearCache();
				return { ...base, state: "version-unchecked" };
			}
			if (!idle) return { ...(target.status ?? { ...base, state: "version-unchecked" }), catalogError: "Antigravity is still finishing a usage check. Try again when it is idle." };
		}
		initAuthEnv();
		let status = await inspectAntigravityInstallation(() => binary);
		let models: Awaited<ReturnType<typeof probeAntigravityModels>> = [];
		if (status.state === "meets-minimum" && stillCurrent()) {
			try {
				models = await probeAntigravityModels(binary, undefined, controller.signal);
				if (!models.length) throw new Error("No models");
				status = { ...status, modelCount: models.length };
			} catch (error) {
				status = { ...status, catalogError: error instanceof AntigravityCatalogRetirementError ? error.message : DISCOVERY_ERROR };
			}
		}
		// A disabled or changed installation must not publish a late result.
		if (stateGlobal[STATE_KEY] !== target || !stillCurrent()) {
			if (stateGlobal[STATE_KEY] === target) clearCache();
			return { ...base, state: "version-unchecked" };
		}
		setAntigravityModels(models);
		target.status = status;
		target.checkedAt = Date.now();
		return status;
	})().finally(() => {
		operation.release();
		delete target.inflight;
		delete target.controller;
	});
	return target.inflight;
}
