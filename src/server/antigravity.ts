import { AntigravityAuthError, createAntigravityAuthManager } from "../agent/antigravity/auth.ts";
import {
	createAntigravityInstallerManager,
	resolveAntigravityRuntime,
	resolveAntigravityRuntimeSync,
	type AntigravityResolutionResult,
	type ResolvedAntigravityRuntime,
} from "../agent/antigravity/installation.ts";
import { shutdownAntigravityProcesses } from "../agent/antigravity/live-processes.ts";
import { piModels } from "../agent/models.ts";
import type { AntigravitySettings, AntigravityStatus } from "../core/contracts/antigravity.ts";
import {
	ANTIGRAVITY_AUTH_KEY,
	antigravityBinaryPath,
	antigravityDisableTelemetry,
	antigravityEnabled,
	antigravitySignedIn,
	invalidateAntigravityKeyringCache,
} from "./antigravity-config.ts";
import { createAntigravityModelsManager } from "./antigravity-provider.ts";
import { reconcileBackgroundFollowUps } from "./jobs.ts";
import { initAuthEnv } from "./keys.ts";
import { subscriptionRequestOrigin } from "./web-subscription-http.ts";
import { createAntigravityUpdateManager } from "../agent/antigravity/updates.ts";
import { readAntigravityModelsCache, sameAntigravityRuntime } from "../agent/antigravity/models-discovery.ts";
import { settingsStore } from "../store/settings.ts";
import { AntigravityProfileBusyError, AntigravityUpdateInProgressError } from "../agent/antigravity/process-gate.ts";

import { antigravityAccountStatusTooOld, readAntigravityAccountEmail, readAntigravityUsage } from "../agent/antigravity/account.ts";
import { resolveAntigravityProfileDir } from "../agent/antigravity/profile.ts";

export { shutdownAntigravityProcesses };

type AntigravityAccountSnapshot = {
	accountEmail: string | null;
	usage: AntigravityStatus["usage"];
};

const ACCOUNT_READS_KEY = Symbol.for("lh.antigravityAccountReads");
const ACCOUNT_CACHE_KEY = Symbol.for("lh.antigravityAccountCache");
const ACCOUNT_CACHE_TTL_MS = 15 * 60_000;
/** A "stale" refresh (Session stats opening) re-reads only an older cache. */
const ACCOUNT_STALE_AFTER_MS = 5 * 60_000;

interface AntigravityAccountCacheEntry {
	key: string;
	expiresAt: number;
	accountEmail: string | null;
	usage: AntigravityStatus["usage"];
}

function accountReadsMap(): Map<string, Promise<AntigravityAccountSnapshot>> {
	const g = globalThis as Record<symbol, Map<string, Promise<AntigravityAccountSnapshot>> | undefined>;
	return g[ACCOUNT_READS_KEY] ??= new Map();
}

function accountCacheKey(
	runtime: ResolvedAntigravityRuntime,
	profileDir: string,
	attemptId: string | null,
	disableTelemetry: boolean,
): string {
	return JSON.stringify([runtime, profileDir, attemptId, disableTelemetry]);
}

function readCachedAntigravityAccount(key: string, now = Date.now()): AntigravityAccountSnapshot | null {
	const cacheStore = globalThis as Record<symbol, AntigravityAccountCacheEntry | null | undefined>;
	const cached = cacheStore[ACCOUNT_CACHE_KEY];
	if (cached && cached.key === key && now < cached.expiresAt) {
		return { accountEmail: cached.accountEmail, usage: cached.usage };
	}
	return null;
}

function cachedAntigravityAccountFor(
	authState: ReturnType<AntigravityAuthManager["getState"]>,
	binaryPath: string | undefined,
	auth?: Pick<AntigravityAuthManager, "isSigningOut">,
	options: {
		enabled?: () => boolean;
		resolveRuntimeSync?: typeof resolveAntigravityRuntimeSync;
		profileDir?: string;
		disableTelemetry?: () => boolean;
	} = {},
): AntigravityAccountSnapshot | null {
	if (!(options.enabled ?? antigravityEnabled)() || !authState.signedIn || auth?.isSigningOut()) return null;
	const runtime = (options.resolveRuntimeSync ?? resolveAntigravityRuntimeSync)({ binaryPath });
	if (!runtime || antigravityAccountStatusTooOld(runtime)) return null;
	const key = accountCacheKey(
		runtime,
		options.profileDir ?? resolveAntigravityProfileDir(),
		authState.attemptId,
		(options.disableTelemetry ?? antigravityDisableTelemetry)(),
	);
	return readCachedAntigravityAccount(key);
}

async function probeAntigravityAccount(
	runtime: ResolvedAntigravityRuntime,
	auth: Pick<AntigravityAuthManager, "getState" | "isSigningOut">,
	options: {
		binaryPath: string | undefined;
		attemptId: string | null;
		profileDir?: string;
		disableTelemetry?: boolean;
		enabled?: () => boolean;
		currentBinaryPath?: () => string | undefined;
		readEmail?: typeof readAntigravityAccountEmail;
		readUsage?: typeof readAntigravityUsage;
		now?: () => number;
	},
): Promise<AntigravityAccountSnapshot> {
	if (antigravityAccountStatusTooOld(runtime)) return { accountEmail: null, usage: null };
	const profileDir = options.profileDir ?? resolveAntigravityProfileDir();
	const disableTelemetry = options.disableTelemetry ?? antigravityDisableTelemetry();
	const key = accountCacheKey(runtime, profileDir, options.attemptId, disableTelemetry);
	const reads = accountReadsMap();
	let pending = reads.get(key);
	if (!pending) {
		const readEmail = options.readEmail ?? readAntigravityAccountEmail;
		const readUsage = options.readUsage ?? readAntigravityUsage;
		pending = readEmail(runtime, { profileDir })
			.then(async (email) => ({
				accountEmail: email,
				usage: email ? await readUsage(runtime, { profileDir }) : null,
			}))
			.finally(() => {
				reads.delete(key);
			});
		reads.set(key, pending);
	}
	const snapshot = await pending.catch((error: unknown) => {
		if (error instanceof AntigravityProfileBusyError) return null;
		throw error;
	});
	if (!snapshot) return readCachedAntigravityAccount(key, (options.now ?? Date.now)()) ?? { accountEmail: null, usage: null };
	const isEnabled = options.enabled ?? antigravityEnabled;
	const currentBinaryPath = options.currentBinaryPath ?? antigravityBinaryPath;
	const postAuth = auth.getState();
	if (
		isEnabled() &&
		options.binaryPath === currentBinaryPath() &&
		postAuth.signedIn &&
		!auth.isSigningOut() &&
		postAuth.attemptId === options.attemptId
	) {
		const now = (options.now ?? Date.now)();
		const cacheStore = globalThis as Record<symbol, AntigravityAccountCacheEntry | null | undefined>;
		cacheStore[ACCOUNT_CACHE_KEY] = {
			key,
			expiresAt: now + ACCOUNT_CACHE_TTL_MS,
			accountEmail: snapshot.accountEmail,
			usage: snapshot.usage,
		};
	}
	return snapshot;
}

export function invalidateAntigravityAccountCache(): void {
	(globalThis as Record<symbol, AntigravityAccountCacheEntry | null | undefined>)[ACCOUNT_CACHE_KEY] = null;
}

const INSTALLER_KEY = Symbol.for("lh.antigravityInstaller");
const MODELS_KEY = Symbol.for("lh.antigravityModels");
const UPDATES_KEY = Symbol.for("lh.antigravityUpdates");
const MAINTENANCE_KEY = Symbol.for("lh.antigravityMaintenance");
const PENDING_REFRESH_KEY = Symbol.for("lh.antigravityPendingCatalogRefreshes");
const MAX_AUTH_BODY_BYTES = 16_384;

function pendingRefreshCount(): number {
	return (globalThis as Record<symbol, number | undefined>)[PENDING_REFRESH_KEY] ?? 0;
}

function setPendingRefreshCount(delta: number): void {
	const g = globalThis as Record<symbol, number | undefined>;
	g[PENDING_REFRESH_KEY] = Math.max(0, (g[PENDING_REFRESH_KEY] ?? 0) + delta);
}

function scheduleCatalogRefresh(after: Promise<void>, logLabel: string): void {
	setPendingRefreshCount(1);
	void after
		.then(refreshAntigravityCatalogIfNeeded)
		.catch((error: unknown) => {
			console.error(logLabel, error);
		})
		.finally(() => {
			setPendingRefreshCount(-1);
		});
}

function modelsStatusWithPending(
	models: AntigravityModelsManager,
	enabled: boolean,
	signedIn: boolean,
) {
	const base = models.getStatus();
	return enabled && signedIn && pendingRefreshCount() > 0 && !base.discovering
		? { ...base, discovering: true }
		: base;
}

export type AntigravityInstallerManager = ReturnType<typeof createAntigravityInstallerManager>;
export type AntigravityAuthManager = ReturnType<typeof createAntigravityAuthManager>;
export type AntigravityModelsManager = ReturnType<typeof createAntigravityModelsManager>;
export type AntigravityUpdateManager = ReturnType<typeof createAntigravityUpdateManager>;

export function antigravityUpdates(): AntigravityUpdateManager {
	const g = globalThis as Record<symbol, AntigravityUpdateManager | undefined>;
	return g[UPDATES_KEY] ??= createAntigravityUpdateManager({
		currentRuntime: () => resolveAntigravityRuntimeSync({ binaryPath: antigravityBinaryPath() }),
		enabled: antigravityEnabled,
		hasOverride: () => Boolean(antigravityBinaryPath() || process.env.LH_ANTIGRAVITY_BIN?.trim()),
		autoUpdate: () => settingsStore.readSettings()?.antigravity?.autoUpdate !== false,
		onSuccess: async ({ automatic, changed }) => {
			if (!automatic || changed) await refreshAntigravityCatalogIfNeeded();
		},
	});
}

async function refreshAntigravityCatalogIfNeeded(): Promise<void> {
	if (!antigravityEnabled() || !antigravitySignedIn()) return;
	const binaryPath = antigravityBinaryPath();
	const { runtime } = await resolveAntigravityRuntime({ binaryPath });
	if (!runtime || !antigravityEnabled() || binaryPath !== antigravityBinaryPath() ||
		antigravityAuth().isSigningOut() || !antigravitySignedIn()) return;
	const cache = readAntigravityModelsCache();
	if (cache?.models.length && sameAntigravityRuntime(cache.runtime, runtime)) return;
	await antigravityModels().refresh(runtime);
}

/** Startup and idle retries only; status GETs never install or update software. */
export function initializeAntigravityMaintenance(): void {
	if (process.env.NODE_ENV === "test" || process.env.NEXT_PHASE === "phase-production-build") return;
	const g = globalThis as Record<symbol, NodeJS.Timeout | undefined>;
	if (g[MAINTENANCE_KEY]) return;
	const tick = () => {
		if (antigravityEnabled() && !antigravityInstaller().isBusy()) {
			initAuthEnv();
			antigravityUpdates().startUpdate({ automatic: true });
		}
	};
	g[MAINTENANCE_KEY] = setInterval(tick, 60_000);
	g[MAINTENANCE_KEY].unref();
	tick();
}

export function antigravityInstaller(): AntigravityInstallerManager {
	const g = globalThis as Record<symbol, AntigravityInstallerManager | undefined>;
	if (!g[INSTALLER_KEY]) {
		g[INSTALLER_KEY] = createAntigravityInstallerManager({
			disableTelemetry: antigravityDisableTelemetry,
		});
	}
	return g[INSTALLER_KEY];
}

export function antigravityModels(): AntigravityModelsManager {
	const g = globalThis as Record<symbol, AntigravityModelsManager | undefined>;
	if (!g[MODELS_KEY]) {
		g[MODELS_KEY] = createAntigravityModelsManager({
			currentRuntime: () => resolveAntigravityRuntimeSync({ binaryPath: antigravityBinaryPath() }),
			disableTelemetry: antigravityDisableTelemetry,
		});
	}
	return g[MODELS_KEY];
}

export function antigravityAuth(): AntigravityAuthManager {
	const g = globalThis as Record<symbol, AntigravityAuthManager | undefined>;
	if (!g[ANTIGRAVITY_AUTH_KEY]) {
		const models = antigravityModels();
		g[ANTIGRAVITY_AUTH_KEY] = createAntigravityAuthManager({
			isSignedIn: antigravitySignedIn,
			disableTelemetry: antigravityDisableTelemetry,
			onAuthStateChanged: () => {
				invalidateAntigravityKeyringCache();
				invalidateAntigravityAccountCache();
			},
			onSignedIn: async (runtime) => {
				invalidateAntigravityKeyringCache();
				invalidateAntigravityAccountCache();
				const auth = g[ANTIGRAVITY_AUTH_KEY];
				if (!antigravityEnabled() || auth?.isSigningOut()) return;
				await models.refresh(runtime);
				if (!antigravityEnabled() || auth?.isSigningOut() || !antigravitySignedIn()) return;
				const authState = auth?.getState();
				if (!auth || !authState) return;
				const binaryPath = antigravityBinaryPath();
				const cacheRuntime = resolveAntigravityRuntimeSync({ binaryPath }) ?? runtime;
				await probeAntigravityAccount(cacheRuntime, auth, {
					binaryPath,
					attemptId: authState.attemptId,
				}).catch(() => undefined);
			},
		});
	}
	return g[ANTIGRAVITY_AUTH_KEY];
}

export async function antigravitySettingsChanged(
	previous: AntigravitySettings | undefined,
	current: AntigravitySettings | undefined,
): Promise<void> {
	if (current?.enabled === true) initializeAntigravityMaintenance();
	if (current?.enabled === true && previous?.enabled !== true && process.env.NODE_ENV !== "test") {
		if (!antigravityInstaller().isBusy()) {
			initAuthEnv();
			antigravityUpdates().startUpdate({ automatic: true });
		}
	}
	if ((previous?.allowBackgroundUse === true) !== (current?.allowBackgroundUse === true) ||
		(previous?.enabled === true) !== (current?.enabled === true)) {
		reconcileBackgroundFollowUps();
	}
	if (previous?.enabled !== true ||
		(current?.enabled === true && previous.binaryPath === current.binaryPath)) {
		if ((previous?.disableTelemetry !== false) !== (current?.disableTelemetry !== false)) {
			invalidateAntigravityAccountCache();
		}
		return;
	}

	invalidateAntigravityAccountCache();
	antigravityInstaller().abortInstall();
	const models = antigravityModels();
	const cancelled = models.cancelRefresh();
	models.clearError();
	const auth = antigravityAuth();
	const { phase } = auth.getState();
	if (phase === "starting" || phase === "waiting" || phase === "verifying") await auth.cancelAuth();
	await cancelled;
	await shutdownAntigravityProcesses();
	piModels();
}

const HEADERS = {
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
	"X-Content-Type-Options": "nosniff",
};

function isAuthorized(request: Request): boolean {
	const origin = subscriptionRequestOrigin(request);
	const supplied = request.headers.get("origin");
	return Boolean(
		origin &&
			request.headers.get("x-learnharness-antigravity") === "1" &&
			request.headers.get("sec-fetch-site") !== "cross-site" &&
			(supplied === null || supplied === origin),
	);
}

async function readBoundedJsonBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; status: number; error: string }> {
	if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
		return { ok: false, status: 415, error: "Expected application/json." };
	}
	if (Number(request.headers.get("content-length")) > MAX_AUTH_BODY_BYTES) {
		return { ok: false, status: 413, error: "Request body too large." };
	}
	const reader = request.body?.getReader();
	if (!reader) {
		return { ok: false, status: 400, error: "Expected JSON body." };
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const next = await reader.read();
			if (next.done) break;
			total += next.value.byteLength;
			if (total > MAX_AUTH_BODY_BYTES) {
				await reader.cancel();
				return { ok: false, status: 413, error: "Request body too large." };
			}
			chunks.push(next.value);
		}
	} finally {
		reader.releaseLock();
	}
	try {
		return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
	} catch {
		return { ok: false, status: 400, error: "Invalid JSON body." };
	}
}

/** Initialize credential provenance before any child env is copied. */
export async function antigravityStatus(
	installer: AntigravityInstallerManager = antigravityInstaller(),
	auth: AntigravityAuthManager = antigravityAuth(),
	models: AntigravityModelsManager = antigravityModels(),
	options: {
		/** true re-reads the account; "stale" only when the cache is missing or older than 5 minutes. */
		forceRefresh?: boolean | "stale";
		enabled?: () => boolean;
		binaryPath?: () => string | undefined;
		disableTelemetry?: () => boolean;
		profileDir?: string;
		resolveRuntimeSync?: typeof resolveAntigravityRuntimeSync;
		readAccountEmail?: typeof readAntigravityAccountEmail;
		readUsage?: typeof readAntigravityUsage;
		now?: () => number;
	} = {},
): Promise<AntigravityStatus> {
	initAuthEnv();
	invalidateAntigravityKeyringCache();
	const isEnabled = options.enabled ?? antigravityEnabled;
	const currentBinaryPath = options.binaryPath ?? antigravityBinaryPath;
	const getDisableTelemetry = options.disableTelemetry ?? antigravityDisableTelemetry;
	const resolveSync = options.resolveRuntimeSync ?? resolveAntigravityRuntimeSync;
	const enabled = isEnabled();
	const authState = auth.getState();
	const binaryPath = currentBinaryPath();
	const base = await installer.getStatus({
		enabled,
		binaryPath: binaryPath ?? null,
		auth: authState,
	});
	const modelsStatus = modelsStatusWithPending(models, enabled, authState.signedIn);
	let accountEmail: string | null = null;
	let usage: AntigravityStatus["usage"] = null;
	let usageUnavailableReason: AntigravityStatus["usageUnavailableReason"];
	if (enabled && authState.signedIn && base.state === "ready" && !base.busy &&
		!modelsStatus.discovering && !auth.isSigningOut() && !antigravityUpdates().getStatus().busy &&
		(authState.phase === "idle" || authState.phase === "succeeded")) {
		const runtime = resolveSync({ binaryPath });
		if (runtime && antigravityAccountStatusTooOld(runtime)) {
			usageUnavailableReason = "cli-version";
		} else if (runtime) {
			const profileDir = options.profileDir ?? resolveAntigravityProfileDir();
			const disableTelemetry = getDisableTelemetry();
			const key = accountCacheKey(runtime, profileDir, authState.attemptId, disableTelemetry);
			const now = (options.now ?? Date.now)();
			const cached = readCachedAntigravityAccount(key, now);
			const cachedAt = (globalThis as Record<symbol, AntigravityAccountCacheEntry | null | undefined>)[ACCOUNT_CACHE_KEY]?.expiresAt;
			const stale = !cached || cachedAt === undefined || now - (cachedAt - ACCOUNT_CACHE_TTL_MS) >= ACCOUNT_STALE_AFTER_MS;
			if (options.forceRefresh === true || (options.forceRefresh === "stale" && stale)) {
				({ accountEmail, usage } = await probeAntigravityAccount(runtime, auth, {
					binaryPath,
					attemptId: authState.attemptId,
					profileDir,
					disableTelemetry,
					enabled: isEnabled,
					currentBinaryPath,
					readEmail: options.readAccountEmail,
					readUsage: options.readUsage,
					now: options.now,
				}));
			} else if (cached) {
				accountEmail = cached.accountEmail;
				usage = cached.usage;
			}
		}
	}
	const currentAuth = auth.getState();
	if (!isEnabled() || binaryPath !== currentBinaryPath() ||
		!currentAuth.signedIn || auth.isSigningOut() || currentAuth.attemptId !== authState.attemptId) {
		accountEmail = null;
		usage = null;
		usageUnavailableReason = undefined;
	}
	return {
		...base,
		auth: { ...currentAuth, accountEmail },
		usage,
		...(usageUnavailableReason ? { usageUnavailableReason } : {}),
		models: modelsStatusWithPending(models, enabled, currentAuth.signedIn),
		updates: antigravityUpdates().getStatus(),
	};
}

export async function antigravityUpdateResponse(
	request: Request,
	deps: {
		enabled?: () => boolean;
		updates?: AntigravityUpdateManager;
		inspect?: () => Promise<AntigravityStatus>;
		installing?: () => boolean;
	} = {},
): Promise<Response> {
	if (request.method !== "POST") return Response.json({ error: "Unsupported method." }, { status: 405, headers: HEADERS });
	if (!isAuthorized(request)) return Response.json({ error: "Antigravity updates require a same-origin LearnHarness request." }, { status: 403, headers: HEADERS });
	if (!(deps.enabled ?? antigravityEnabled)()) return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers: HEADERS });
	if ((deps.installing ?? (() => antigravityInstaller().isBusy()))()) return Response.json({ error: "Installation is currently in progress." }, { status: 409, headers: HEADERS });
	initAuthEnv();
	const result = (deps.updates ?? antigravityUpdates()).startUpdate({ automatic: false });
	if (!result.started && result.reason === "unavailable") return Response.json({ error: "LearnHarness could not access the Antigravity CLI update state." }, { status: 503, headers: HEADERS });
	if (!result.started) return Response.json({ error: result.reason === "busy"
		? "Antigravity is in use. Try updating after the current session finishes."
		: "Update this installation through its package manager, or use the official CLI installation." }, { status: 409, headers: HEADERS });
	return Response.json(await (deps.inspect ?? antigravityStatus)(), { status: 202, headers: HEADERS });
}

export async function antigravityStatusResponse(
	request: Request,
	inspect: (forceRefresh?: boolean | "stale") => Promise<AntigravityStatus> = (forceRefresh) =>
		antigravityStatus(undefined, undefined, undefined, { forceRefresh }),
	enabled: () => boolean = antigravityEnabled,
): Promise<Response> {
	if (request.method !== "GET") {
		return Response.json({ error: "Unsupported method." }, { status: 405, headers: HEADERS });
	}
	if (!isAuthorized(request)) {
		return Response.json(
			{ error: "Antigravity checks require a same-origin LearnHarness request." },
			{ status: 403, headers: HEADERS },
		);
	}
	if (!enabled()) {
		return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers: HEADERS });
	}
	const url = new URL(request.url, "http://localhost");
	const refreshHeader = request.headers.get("x-learnharness-antigravity-refresh");
	const forceRefresh = url.searchParams.get("refresh") === "1" || refreshHeader === "1" ? true : refreshHeader === "stale" ? "stale" : false;
	return Response.json(await inspect(forceRefresh), { headers: HEADERS });
}

export async function antigravityInstallResponse(
	request: Request,
	deps: {
		enabled?: () => boolean;
		binaryPath?: () => string | undefined;
		installer?: AntigravityInstallerManager;
		auth?: AntigravityAuthManager;
		models?: AntigravityModelsManager;
		updates?: () => Pick<AntigravityUpdateManager, "getStatus">;
		resolveRuntimeSync?: typeof resolveAntigravityRuntimeSync;
		profileDir?: string;
		disableTelemetry?: () => boolean;
	} = {},
): Promise<Response> {
	if (request.method !== "POST" && request.method !== "DELETE") {
		return Response.json({ error: "Unsupported method." }, { status: 405, headers: HEADERS });
	}
	if (!isAuthorized(request)) {
		return Response.json(
			{ error: "Antigravity actions require a same-origin LearnHarness request." },
			{ status: 403, headers: HEADERS },
		);
	}
	const enabled = deps.enabled ?? antigravityEnabled;
	if (!enabled()) {
		return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers: HEADERS });
	}

	initAuthEnv();
	const installer = deps.installer ?? antigravityInstaller();
	const auth = deps.auth ?? antigravityAuth();
	const models = deps.models ?? antigravityModels();
	const getBinaryPath = deps.binaryPath ?? antigravityBinaryPath;
	const getUpdates = deps.updates ?? antigravityUpdates;
	const resolveSync = deps.resolveRuntimeSync ?? resolveAntigravityRuntimeSync;

	if (request.method === "POST") {
		if (!installer.isBusy() && getUpdates().getStatus().busy) {
			return Response.json({ error: "Antigravity CLI update is in progress." }, { status: 409, headers: HEADERS });
		}
		invalidateAntigravityAccountCache();
		const install = installer.startInstall(getBinaryPath());
		if (!install.started && !installer.isBusy()) return Response.json({ error: "Clear the explicit binary path before installing the official CLI." }, { status: 409, headers: HEADERS });
		if (install.started && !deps.installer) {
			scheduleCatalogRefresh(installer.waitForIdle(), "[antigravity] Could not load models after installation:");
		}
		const authState = auth.getState();
		const status = await installer.getStatus({
			enabled: true,
			binaryPath: getBinaryPath() ?? null,
			auth: authState,
		});
		return Response.json(
			{
				...status,
				models: modelsStatusWithPending(models, true, authState.signedIn),
				updates: getUpdates().getStatus(),
			},
			{ status: 202, headers: HEADERS },
		);
	}

	if (installer.isBusy()) {
		return Response.json({ error: "Installation is currently in progress." }, { status: 409, headers: HEADERS });
	}
	if (getUpdates().getStatus().busy) {
		return Response.json({ error: "Antigravity CLI update is in progress." }, { status: 409, headers: HEADERS });
	}
	const beforeRuntime = resolveSync({ binaryPath: getBinaryPath() });
	const removed = installer.remove();
	if (removed.conflict) {
		return Response.json({ error: "Installation is currently in progress." }, { status: 409, headers: HEADERS });
	}
	const currentBinaryPath = getBinaryPath();
	const afterRuntime = resolveSync({ binaryPath: currentBinaryPath });
	if (!sameAntigravityRuntime(beforeRuntime, afterRuntime)) {
		invalidateAntigravityAccountCache();
	}
	piModels();
	const authState = auth.getState();
	const status = await installer.getStatus({
		enabled: true,
		binaryPath: currentBinaryPath ?? null,
		auth: authState,
	});
	const cached = cachedAntigravityAccountFor(authState, currentBinaryPath, auth, {
		enabled,
		resolveRuntimeSync: resolveSync,
		profileDir: deps.profileDir,
		disableTelemetry: deps.disableTelemetry,
	});
	return Response.json(
		{
			...status,
			...(cached ? { auth: { ...status.auth, accountEmail: cached.accountEmail }, usage: cached.usage } : {}),
			models: models.getStatus(),
			updates: getUpdates().getStatus(),
			removed: removed.removed,
		},
		{ headers: HEADERS },
	);
}

export async function antigravityAuthResponse(
	request: Request,
	deps: {
		enabled?: () => boolean;
		binaryPath?: () => string | undefined;
		installer?: AntigravityInstallerManager;
		auth?: AntigravityAuthManager;
		models?: AntigravityModelsManager;
		resolveRuntime?: (binaryPath?: string) => Promise<AntigravityResolutionResult>;
	} = {},
): Promise<Response> {
	if (request.method !== "POST" && request.method !== "DELETE") {
		return Response.json({ error: "Unsupported method." }, { status: 405, headers: HEADERS });
	}
	if (!isAuthorized(request)) {
		return Response.json(
			{ error: "Antigravity auth actions require a same-origin LearnHarness request." },
			{ status: 403, headers: HEADERS },
		);
	}
	const enabled = deps.enabled ?? antigravityEnabled;
	if (!enabled()) {
		return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers: HEADERS });
	}

	initAuthEnv();
	const installer = deps.installer ?? antigravityInstaller();
	const auth = deps.auth ?? antigravityAuth();
	const models = deps.models ?? antigravityModels();
	const getBinaryPath = deps.binaryPath ?? antigravityBinaryPath;
	const resolveRuntime = deps.resolveRuntime ?? ((bin?: string) => resolveAntigravityRuntime({ binaryPath: bin }));

	const respondWithStatus = async (authState: ReturnType<AntigravityAuthManager["getState"]>, httpStatus = 200) => {
		const currentBinaryPath = getBinaryPath();
		const status = await installer.getStatus({
			enabled: true,
			binaryPath: currentBinaryPath ?? null,
			auth: authState,
		});
		const cached = cachedAntigravityAccountFor(authState, currentBinaryPath, auth);
		return Response.json(
			{
				...status,
				...(cached ? { auth: { ...status.auth, accountEmail: cached.accountEmail }, usage: cached.usage } : {}),
				models: models.getStatus(),
				updates: antigravityUpdates().getStatus(),
			},
			{ status: httpStatus, headers: HEADERS },
		);
	};

	const performLogout = async () => {
		try {
			invalidateAntigravityAccountCache();
			if (antigravityUpdates().getStatus().busy) throw new AntigravityUpdateInProgressError();
			const binaryPath = getBinaryPath();
			const cancelled = models.cancelRefresh();
			const authState = await auth.logout(async () => {
				await cancelled;
				return (await resolveRuntime(binaryPath)).runtime;
			});
			return respondWithStatus(authState, 200);
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Could not sign out of Antigravity.";
			return Response.json({ error: msg }, { status: err instanceof AntigravityUpdateInProgressError || err instanceof AntigravityProfileBusyError ? 409 : 502, headers: HEADERS });
		} finally {
			invalidateAntigravityAccountCache();
			models.clearError();
			piModels();
		}
	};

	if (request.method === "DELETE") {
		return performLogout();
	}

	const parsed = await readBoundedJsonBody(request);
	if (!parsed.ok) {
		return Response.json({ error: parsed.error }, { status: parsed.status, headers: HEADERS });
	}
	if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
		return Response.json({ error: "Invalid JSON command." }, { status: 400, headers: HEADERS });
	}

	const body = parsed.body as Record<string, unknown>;
	const action = body.action;
	const attemptId = typeof body.attemptId === "string" && body.attemptId.trim() ? body.attemptId.trim() : undefined;

	if (action === "start") {
		if (installer.isBusy() || antigravityUpdates().getStatus().busy) return Response.json({ error: "Antigravity CLI installation or update is in progress." }, { status: 409, headers: HEADERS });
		const binaryPath = getBinaryPath();
		const resolution = await resolveRuntime(binaryPath);
		if (!enabled() || binaryPath !== getBinaryPath() || auth.isSigningOut()) {
			return Response.json({ error: "Antigravity settings or sign-in state changed. Try again." }, { status: 409, headers: HEADERS });
		}
		if (!resolution.runtime) {
			return Response.json(
				{ error: resolution.error ?? "Install or configure an Antigravity runtime before signing in." },
				{ status: 409, headers: HEADERS },
			);
		}
		const authState = await auth.startAuth(resolution.runtime);
		const httpStatus = authState.phase === "starting" || authState.phase === "waiting" ? 202 : 200;
		return respondWithStatus(authState, httpStatus);
	}

	if (action === "callback") {
		if (typeof body.callbackUrl !== "string") {
			return Response.json({ error: "callbackUrl must be a string." }, { status: 400, headers: HEADERS });
		}
		try {
			const authState = await auth.submitCallback(body.callbackUrl, attemptId);
			return respondWithStatus(authState, 200);
		} catch (err) {
			if (err instanceof AntigravityAuthError) {
				return Response.json({ error: err.message }, { status: err.statusCode, headers: HEADERS });
			}
			const msg = err instanceof Error ? err.message : "Failed forwarding OAuth callback.";
			return Response.json({ error: msg }, { status: 500, headers: HEADERS });
		}
	}

	if (action === "cancel") {
		try {
			const authState = await auth.cancelAuth(attemptId);
			return respondWithStatus(authState, 200);
		} catch (err) {
			if (err instanceof AntigravityAuthError) {
				return Response.json({ error: err.message }, { status: err.statusCode, headers: HEADERS });
			}
			const msg = err instanceof Error ? err.message : "Could not cancel Antigravity sign-in.";
			return Response.json({ error: msg }, { status: 500, headers: HEADERS });
		}
	}

	if (action === "logout") {
		return performLogout();
	}

	return Response.json({ error: "Unsupported Antigravity auth action." }, { status: 400, headers: HEADERS });
}

export async function antigravityModelsResponse(
	request: Request,
	deps: {
		enabled?: () => boolean;
		binaryPath?: () => string | undefined;
		installer?: AntigravityInstallerManager;
		auth?: AntigravityAuthManager;
		models?: AntigravityModelsManager;
		resolveRuntime?: (binaryPath?: string) => Promise<AntigravityResolutionResult>;
	} = {},
): Promise<Response> {
	if (request.method !== "POST") {
		return Response.json({ error: "Unsupported method." }, { status: 405, headers: HEADERS });
	}
	if (!isAuthorized(request)) {
		return Response.json(
			{ error: "Antigravity model refresh requires a same-origin LearnHarness request." },
			{ status: 403, headers: HEADERS },
		);
	}
	const enabled = deps.enabled ?? antigravityEnabled;
	if (!enabled()) {
		return Response.json({ error: "Antigravity is disabled." }, { status: 403, headers: HEADERS });
	}

	initAuthEnv();
	const installer = deps.installer ?? antigravityInstaller();
	const auth = deps.auth ?? antigravityAuth();
	const models = deps.models ?? antigravityModels();
	const getBinaryPath = deps.binaryPath ?? antigravityBinaryPath;
	const resolveRuntime = deps.resolveRuntime ?? ((bin?: string) => resolveAntigravityRuntime({ binaryPath: bin }));

	if (installer.isBusy() || antigravityUpdates().getStatus().busy) return Response.json({ error: "Antigravity CLI installation or update is in progress." }, { status: 409, headers: HEADERS });
	if (auth.isSigningOut() || !auth.getState().signedIn) {
		return Response.json(
			{ error: "Sign in with Google before refreshing Antigravity models." },
			{ status: 409, headers: HEADERS },
		);
	}

	const binaryPath = getBinaryPath();
	const resolution = await resolveRuntime(binaryPath);
	if (!enabled() || binaryPath !== getBinaryPath() || auth.isSigningOut() || !auth.getState().signedIn) {
		return Response.json({ error: "Antigravity settings or sign-in state changed. Try again." }, { status: 409, headers: HEADERS });
	}
	if (!resolution.runtime) {
		return Response.json(
			{ error: resolution.error ?? "Install or configure an Antigravity runtime before refreshing models." },
			{ status: 409, headers: HEADERS },
		);
	}

	const result = await models.refresh(resolution.runtime);
	const currentAuth = auth.getState();
	const currentBinaryPath = getBinaryPath();
	const status = await installer.getStatus({
		enabled: true,
		binaryPath: currentBinaryPath ?? null,
		auth: currentAuth,
	});
	const cached = cachedAntigravityAccountFor(currentAuth, currentBinaryPath, auth);
	const enrichedStatus = cached
		? { ...status, auth: { ...status.auth, accountEmail: cached.accountEmail }, usage: cached.usage }
		: status;

	const modelsStatus = models.getStatus();
	if (!result.ok) {
		return Response.json(
			{ ...enrichedStatus, models: modelsStatus, updates: antigravityUpdates().getStatus(), error: result.error },
			{ status: result.cancelled ? 409 : 502, headers: HEADERS },
		);
	}

	return Response.json({ ...enrichedStatus, models: modelsStatus, updates: antigravityUpdates().getStatus() }, { status: 200, headers: HEADERS });
}
