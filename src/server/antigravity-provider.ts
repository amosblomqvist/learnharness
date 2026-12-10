import { piModels } from "../agent/models.ts";
import { ANTIGRAVITY_PROVIDER } from "../agent/antigravity/constants.ts";
import {
	resolveAntigravityRuntimeSync,
	type ResolvedAntigravityRuntime,
} from "../agent/antigravity/installation.ts";
import {
	discoverAntigravityModels,
	isUnsupportedAntigravityModelId,
	isVerifiedManagedUsageUpdateRuntime,
	readAntigravityModelsCache,
	readAntigravityNativeContextLimits,
	sameAntigravityRuntime,
	type AntigravityModelsCache,
	type DiscoverAntigravityModelsOptions,
} from "../agent/antigravity/models-discovery.ts";
import { configureAntigravitySource } from "../agent/models.ts";
import { createAntigravityProvider } from "../agent/antigravity/provider.ts";
import { createAntigravityStream } from "../agent/antigravity/stream.ts";
import type { AntigravityModelsStatus } from "../core/contracts/antigravity.ts";
import {
	antigravityAckContextPreloading,
	antigravityAutoRetryEmptyResponses,
	antigravityBackgroundAllowed,
	antigravityBinaryPath,
	antigravityDisableTelemetry,
	antigravityEnabled,
	antigravityPluginInferenceAllowed,
	antigravityProviderSignedIn,
} from "./antigravity-config.ts";

/** Display-only native limits; execution continues to use the provider model unchanged. */
export function antigravityNativeContextLimits(): Map<string, number> {
	const runtime = resolveAntigravityRuntimeSync({ binaryPath: antigravityBinaryPath() });
	return runtime ? readAntigravityNativeContextLimits(runtime) : new Map();
}

export interface AntigravityAvailabilityDeps {
	enabled?: () => boolean;
	allowBackgroundUse?: () => boolean;
	allowPluginInference?: () => boolean;
	isSignedIn?: () => boolean;
	readCache?: () => AntigravityModelsCache | null;
	binaryPath?: () => string | undefined;
	disableTelemetry?: () => boolean;
	ackContextPreloading?: () => boolean;
	autoRetryEmptyResponses?: () => boolean;
	resolveRuntimeSync?: (binaryPath?: string) => ResolvedAntigravityRuntime | null;
}

/** Strict 4-part readiness gate: Antigravity must be enabled, signed in with
 *  Google, backed by a non-empty discovered `models.json`, and have a
 *  synchronously resolvable runtime. Never spawns ACP. */
export function antigravityAvailable(deps: AntigravityAvailabilityDeps = {}): boolean {
	const enabled = deps.enabled ?? antigravityEnabled;
	if (!enabled()) return false;

	const signedIn = deps.isSignedIn ?? antigravityProviderSignedIn;
	if (!signedIn()) return false;

	const cache = (deps.readCache ?? readAntigravityModelsCache)();
	const supported = cache?.models.filter((m) => !isUnsupportedAntigravityModelId(m.id)) ?? [];
	if (!cache || supported.length === 0) return false;

	const binaryPath = (deps.binaryPath ?? antigravityBinaryPath)();
	const resolveSync =
		deps.resolveRuntimeSync ?? ((bin?: string) => resolveAntigravityRuntimeSync({ binaryPath: bin }));
	return sameAntigravityRuntime(cache.runtime, resolveSync(binaryPath));
}

/** Installs the Antigravity catalog synchronization source into `piModels()`.
 *  Syncs purely from disk/settings (no ACP spawning on boot or `GET /api/models`). */
export function installAntigravityProviderSource(deps: AntigravityAvailabilityDeps = {}): void {
	const enabled = deps.enabled ?? antigravityEnabled;
	const isSignedIn = deps.isSignedIn ?? antigravityProviderSignedIn;
	const readCache = deps.readCache ?? (() => readAntigravityModelsCache());
	const getBinaryPath = deps.binaryPath ?? antigravityBinaryPath;
	const getDisableTelemetry = deps.disableTelemetry ?? antigravityDisableTelemetry;
	const getAckContextPreloading = deps.ackContextPreloading ?? antigravityAckContextPreloading;
	const getAutoRetryEmptyResponses = deps.autoRetryEmptyResponses ?? antigravityAutoRetryEmptyResponses;
	const getAllowBackgroundUse = deps.allowBackgroundUse ?? antigravityBackgroundAllowed;
	const getAllowPluginInference = deps.allowPluginInference ?? antigravityPluginInferenceAllowed;
	const resolveSync =
		deps.resolveRuntimeSync ?? ((bin?: string) => resolveAntigravityRuntimeSync({ binaryPath: bin }));

	const streamSimple = createAntigravityStream({
		isEnabled: enabled,
		allowBackgroundUse: getAllowBackgroundUse,
		allowPluginInference: getAllowPluginInference,
		binaryPath: getBinaryPath,
		disableTelemetry: getDisableTelemetry,
		ackContextPreloading: getAckContextPreloading,
		autoRetryEmptyResponses: getAutoRetryEmptyResponses,
		isSignedIn,
		resolveRuntime: resolveSync,
	});

	let fingerprint: string | undefined;

	configureAntigravitySource((models) => {
		const isEnabled = enabled();
		const signedIn = isEnabled && isSignedIn();
		const cache = signedIn ? readCache() : null;
		const filteredCacheModels = cache?.models.filter((m) => !isUnsupportedAntigravityModelId(m.id)) ?? [];
		const binaryPath = getBinaryPath() ?? null;
		const runtime =
			isEnabled && signedIn && filteredCacheModels.length > 0 ? resolveSync(binaryPath ?? undefined) : null;
		const ready = sameAntigravityRuntime(cache?.runtime, runtime);
		const allowInferredContextWindow = isVerifiedManagedUsageUpdateRuntime(runtime);
		const effectiveModels =
			ready && cache
				? allowInferredContextWindow
					? filteredCacheModels
					: filteredCacheModels.map((m) =>
							m.contextWindowSource === "usage_update" ? { ...m, contextWindow: null } : m,
						)
				: [];

		const next = ready
			? JSON.stringify([
					true,
					cache!.updatedAt,
					runtime!.source,
					runtime!.kind,
					runtime!.version,
					runtime!.executablePath,
					allowInferredContextWindow,
					effectiveModels.map((m) => [
						m.id,
						m.name,
						m.reasoning,
						m.supportedThinkingLevels,
						m.input,
						m.contextWindow,
						m.maxTokens,
					]),
				])
			: "disabled";

		if (next === fingerprint) return;
		if (ready) {
			models.setProvider(createAntigravityProvider(streamSimple, effectiveModels));
		} else {
			models.deleteProvider(ANTIGRAVITY_PROVIDER);
		}
		fingerprint = next;
	});
}

export interface AntigravityModelsManagerDeps {
	discover?: (runtime: ResolvedAntigravityRuntime, options?: DiscoverAntigravityModelsOptions) => Promise<AntigravityModelsCache>;
	readCache?: () => AntigravityModelsCache | null;
	currentRuntime?: () => ResolvedAntigravityRuntime | null;
	disableTelemetry?: () => boolean;
	onUpdated?: () => void;
}

export type AntigravityModelsRefreshResult =
	| { ok: true; status: AntigravityModelsStatus; cache: AntigravityModelsCache }
	| { ok: false; error: string; status: AntigravityModelsStatus; cancelled?: true };

/** Coordinates model refreshes for the currently selected runtime. */
export function createAntigravityModelsManager(deps: AntigravityModelsManagerDeps = {}) {
	const discover = deps.discover ?? discoverAntigravityModels;
	const readCache = deps.readCache ?? (() => readAntigravityModelsCache());
	const onUpdated = deps.onUpdated ?? (() => void piModels());

	let lastError: string | null = null;
	let inFlight: {
		runtime: ResolvedAntigravityRuntime;
		controller: AbortController;
		promise: Promise<AntigravityModelsRefreshResult>;
	} | null = null;

	function getStatus(runtime = deps.currentRuntime?.()): AntigravityModelsStatus {
		const cache = readCache();
		const matchingCache = runtime === undefined || sameAntigravityRuntime(cache?.runtime, runtime) ? cache : null;
		const supportedCount =
			matchingCache?.models.filter((m) => !isUnsupportedAntigravityModelId(m.id)).length ?? 0;
		return {
			count: supportedCount,
			updatedAt: matchingCache?.updatedAt ?? null,
			discovering: Boolean(inFlight && !inFlight.controller.signal.aborted &&
				(runtime === undefined || sameAntigravityRuntime(inFlight.runtime, runtime))),
			error: lastError,
		};
	}

	function clearError(): void {
		lastError = null;
	}

	function cancelRefresh(): Promise<void> | undefined {
		const current = inFlight;
		current?.controller.abort(new Error("Antigravity model refresh was cancelled."));
		return current?.promise.then(() => {});
	}

	function refresh(
		runtime: ResolvedAntigravityRuntime,
		options?: Omit<DiscoverAntigravityModelsOptions, "signal">,
	): Promise<AntigravityModelsRefreshResult> {
		if (inFlight && !inFlight.controller.signal.aborted && sameAntigravityRuntime(inFlight.runtime, runtime)) {
			return inFlight.promise;
		}
		const cancelled = cancelRefresh();
		lastError = null;
		const controller = new AbortController();
		const { signal } = controller;

		const promise = Promise.resolve().then(async (): Promise<AntigravityModelsRefreshResult> => {
			try {
				await cancelled;
				signal.throwIfAborted();
				const cache = await discover(runtime, {
					disableTelemetry: deps.disableTelemetry ? deps.disableTelemetry() : true,
					...options,
					signal,
				});
				signal.throwIfAborted();
				inFlight = null;
				onUpdated();
				return { ok: true, status: getStatus(), cache };
			} catch (err) {
				if (inFlight?.controller === controller) inFlight = null;
				if (signal.aborted) {
					return { ok: false, error: (signal.reason as Error).message, status: getStatus(), cancelled: true };
				}
				const message = err instanceof Error ? err.message : "Could not discover Antigravity models.";
				lastError = message;
				onUpdated();
				return { ok: false, error: message, status: getStatus() };
			}
		});
		inFlight = { runtime, controller, promise };
		return promise;
	}

	return {
		getStatus,
		clearError,
		cancelRefresh,
		refresh,
	};
}
